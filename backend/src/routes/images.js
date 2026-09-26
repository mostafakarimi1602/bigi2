const express = require('express');
const { db } = require('../config/db');
const { authenticateToken } = require('../middleware/auth');
const { checkImageLimit, recordImageUsage } = require('../middleware/usageLimitMiddleware');
const { cancelUsageReservation } = require('../services/usageService');
const { analyzeImageWithGroq } = require('../services/groqService');
const { generateImagePrompt } = require('../services/imagePromptService');
const { generateImage } = require('../services/cloudflareImageService');

const router = express.Router();

const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
const MAX_IMAGE_BASE64_BYTES = parseInt(process.env.MAX_IMAGE_BASE64_BYTES, 10) || 12 * 1024 * 1024;
const MAX_CHAT_MESSAGE_LENGTH = parseInt(process.env.MAX_CHAT_MESSAGE_LENGTH, 10) || 4000;

/**
 * POST /api/images/analyze
 * Analyzes an uploaded or base64 image
 */
router.post('/analyze', authenticateToken, checkImageLimit, async (req, res) => {
  const userId = req.user.id;
  try {
    const { image_base64, mime_type, prompt, conversation_id, chat_id } = req.body;

    if (!image_base64 || typeof image_base64 !== 'string') {
      return res.status(400).json({
        success: false,
        error: 'تصویر جهت تحلیل ارسال نشده است.'
      });
    }

    const cleanBase64 = image_base64.replace(/^data:image\/[a-z]+;base64,/, '').trim();
    if (cleanBase64.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'داده‌های تصویر ارسالی خالی می‌باشد.'
      });
    }

    const approximateBytes = Math.ceil((cleanBase64.length * 3) / 4);
    if (approximateBytes > MAX_IMAGE_BASE64_BYTES) {
      return res.status(413).json({
        success: false,
        error: `حجم تصویر ارسالی بیش از حد مجاز است. حداکثر ${Math.round(MAX_IMAGE_BASE64_BYTES / (1024 * 1024))} مگابایت مجاز می‌باشد.`
      });
    }

    const normalizedMime = (mime_type || 'image/jpeg').toLowerCase();
    if (!ALLOWED_MIME_TYPES.includes(normalizedMime)) {
      return res.status(400).json({
        success: false,
        error: 'فرمت تصویر پشتیبانی نمی‌شود. فقط فرمت‌های JPEG، PNG و WEBP مجاز هستند.'
      });
    }

    const userPrompt = typeof prompt === 'string' && prompt.trim().length > 0
      ? prompt.trim()
      : 'این تصویر را به دقت تحلیل و توصیف کن.';

    // Resolve or auto-create conversation
    const rawConvId = conversation_id || chat_id;
    let effectiveConvId = rawConvId ? Number(rawConvId) : null;
    try {
      if (effectiveConvId) {
        await db.touchConversation(effectiveConvId);
      } else {
        const title = userPrompt.slice(0, 36) || 'تحلیل تصویر';
        const newConv = await db.createConversation(userId, title);
        if (newConv) effectiveConvId = newConv.id;
      }
    } catch (cErr) {
      console.warn('Could not ensure conversation for images route:', cErr.message);
    }

    // Save user message to database
    try {
      await db.saveMessage({
        conversation_id: effectiveConvId,
        chat_id: effectiveConvId,
        user_id: userId,
        sender: 'user',
        role: 'user',
        content: userPrompt,
        image_url: 'embedded:base64'
      });
    } catch (dbErr) {
      console.warn('Could not save image user message to DB:', dbErr.message);
    }

    // Save image to images table with 24-hour auto-purge
    try {
      await db.saveImageRecord({
        user_id: userId,
        chat_id: effectiveConvId,
        image_data: cleanBase64,
        mime_type: normalizedMime
      });
    } catch (imgDbErr) {
      console.warn('Could not save image record in images route:', imgDbErr.message);
    }

    let result;
    try {
      result = await analyzeImageWithGroq({
        imageBase64: cleanBase64,
        mimeType: normalizedMime,
        prompt: userPrompt
      });
    } catch (aiErr) {
      cancelUsageReservation(userId, 'image');
      throw aiErr;
    }

    // Save AI response to DB
    try {
      await db.saveMessage({
        conversation_id: effectiveConvId,
        chat_id: effectiveConvId,
        user_id: userId,
        sender: 'assistant',
        role: 'assistant',
        content: result.text,
        image_url: null
      });
      if (effectiveConvId) {
        await db.touchConversation(effectiveConvId);
      }
    } catch (dbErr) {
      console.warn('Could not save vision AI response in images route:', dbErr.message);
    }

    // Record daily image usage
    const usageStats = await recordImageUsage(userId, req.isUnlimited);

    return res.json({
      success: true,
      action: 'analyze',
      message: {
        role: 'assistant',
        sender: 'assistant',
        content: result.text
      },
      analysis: result.text,
      reply: result.text,
      model: result.model,
      chatRemaining: usageStats ? usageStats.chatRemaining : 100,
      chat_remaining: usageStats ? usageStats.chatRemaining : 100,
      imageRemaining: usageStats ? usageStats.imageRemaining : 5,
      image_remaining: usageStats ? usageStats.imageRemaining : 5,
      usage: usageStats || null,
      conversation_id: effectiveConvId,
      chat_id: effectiveConvId,
      created_at: new Date().toISOString()
    });
  } catch (error) {
    if (req.usageChecked) {
      cancelUsageReservation(req.user && req.user.id, 'image');
    }
    console.error('Image analysis error:', error);
    const statusCode = error.statusCode || 500;
    return res.status(statusCode).json({
      success: false,
      error: error.message || 'خطا در تحلیل تصویر.'
    });
  }
});

/**
 * POST /api/images/generate
 * Generates an image using Groq prompt engineering + Cloudflare Workers AI
 */
router.post('/generate', authenticateToken, checkImageLimit, async (req, res) => {
  const userId = req.user.id;
  try {
    const { prompt, options, conversation_id, chat_id } = req.body;

    if (!prompt || typeof prompt !== 'string' || prompt.trim() === '') {
      if (req.usageChecked) {
        cancelUsageReservation(userId, 'image');
      }
      return res.status(400).json({
        success: false,
        error: 'لطفاً توضیحات تصویر مورد نظر خود را وارد کنید.'
      });
    }

    const trimmedPrompt = prompt.trim();

    // 1. Resolve or auto-create conversation so history includes this generation
    const rawConvId = conversation_id || chat_id;
    let effectiveConvId = rawConvId ? Number(rawConvId) : null;
    try {
      if (effectiveConvId) {
        await db.touchConversation(effectiveConvId);
      } else {
        const title = trimmedPrompt.slice(0, 36) || 'تولید تصویر';
        const newConv = await db.createConversation(userId, title);
        if (newConv) effectiveConvId = newConv.id;
      }
    } catch (cErr) {
      console.warn('Could not ensure conversation for generate route:', cErr.message);
    }

    // 2. Save user prompt message to database
    try {
      await db.saveMessage({
        conversation_id: effectiveConvId,
        chat_id: effectiveConvId,
        user_id: userId,
        sender: 'user',
        role: 'user',
        content: trimmedPrompt,
        image_url: null
      });
    } catch (dbErr) {
      console.warn('Could not save user image prompt message to DB:', dbErr.message);
    }

    // 3. Transform user's natural prompt (Persian, English, etc.) into a professional English prompt with Groq
    const promptResult = await generateImagePrompt(trimmedPrompt, { isExplicit: true });

    if (!promptResult.isImageRequest) {
      if (req.usageChecked) {
        cancelUsageReservation(userId, 'image');
      }
      return res.status(400).json({
        success: false,
        error: promptResult.error || 'درخواست ارسالی مربوط به تولید تصویر نمی‌باشد.'
      });
    }

    const englishPrompt = promptResult.englishPrompt;

    // 4. Generate image using Cloudflare Workers AI Smart Router
    let imageResult;
    try {
      imageResult = await generateImage(englishPrompt, options);
    } catch (cfErr) {
      if (req.usageChecked) {
        cancelUsageReservation(userId, 'image');
      }
      throw cfErr;
    }

    // 5. Save generated image in images table with 24-hour retention
    let imageSaved = false;
    try {
      await db.saveImageRecord({
        user_id: userId,
        chat_id: effectiveConvId,
        image_data: imageResult.image_base64,
        mime_type: imageResult.mime_type
      });
      imageSaved = true;
    } catch (imgDbErr) {
      console.warn('Could not save generated image record to DB:', imgDbErr.message);
    }

    // 6. Save AI generated image message to conversation history
    try {
      const dataUri = `data:${imageResult.mime_type};base64,${imageResult.image_base64}`;
      await db.saveMessage({
        conversation_id: effectiveConvId,
        chat_id: effectiveConvId,
        user_id: userId,
        sender: 'assistant',
        role: 'assistant',
        content: `تصویر تولید شده با هوش مصنوعی برای: "${trimmedPrompt}"\n\nمدل: ${imageResult.model_used}`,
        image_url: dataUri
      });
      if (effectiveConvId) {
        await db.touchConversation(effectiveConvId);
      }
    } catch (msgDbErr) {
      console.warn('Could not save assistant image message to DB:', msgDbErr.message);
    }

    // 7. Record image generation usage against user's daily quota
    const usageStats = await recordImageUsage(userId, req.isUnlimited);

    return res.json({
      success: true,
      action: 'generate',
      prompt: trimmedPrompt,
      revised_prompt: englishPrompt,
      image_base64: imageResult.image_base64,
      mime_type: imageResult.mime_type,
      model_used: imageResult.model_used,
      image_saved: imageSaved,
      conversation_id: effectiveConvId,
      chat_id: effectiveConvId,
      chatRemaining: usageStats ? usageStats.chatRemaining : 100,
      chat_remaining: usageStats ? usageStats.chatRemaining : 100,
      imageRemaining: usageStats ? usageStats.imageRemaining : 5,
      image_remaining: usageStats ? usageStats.imageRemaining : 5,
      usage: usageStats || null,
      created_at: new Date().toISOString()
    });
  } catch (error) {
    if (req.usageChecked) {
      cancelUsageReservation(req.user && req.user.id, 'image');
    }
    console.error('Image generation error:', error);
    const statusCode = error.statusCode || 500;
    return res.status(statusCode).json({
      success: false,
      error: error.message || 'خطا در تولید تصویر.'
    });
  }
});

/**
 * POST /api/images/edit
 * Architecture ready for future Image Editing
 */
router.post('/edit', authenticateToken, async (req, res) => {
  try {
    const { prompt, image_base64 } = req.body;

    if (!prompt || !image_base64) {
      return res.status(400).json({
        success: false,
        error: 'لطفاً تصویر و دستور ویرایش را ارسال نمایید.'
      });
    }

    return res.json({
      success: true,
      action: 'edit',
      prompt,
      message: 'سرویس ویرایش تصویر در فاز بعدی توسعه فعال خواهد شد.',
      status: 'queued_or_ready'
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: 'خطا در پردازش ویرایش تصویر.'
    });
  }
});

module.exports = router;
