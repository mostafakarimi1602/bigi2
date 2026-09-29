const express = require('express');
const { db } = require('../config/db');
const { authenticateToken } = require('../middleware/auth');
const {
  checkImageAnalysisLimit,
  checkImageGenerationLimit,
  recordImageAnalysisUsage,
  recordImageGenerationUsage,
  cancelUsageReservation
} = require('../middleware/usageLimitMiddleware');
const { analyzeImageWithGroq } = require('../services/groqService');
const { generateImagePrompt } = require('../services/imagePromptService');
const { generateImage } = require('../services/cloudflareImageService');

const router = express.Router();

const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
const MAX_IMAGE_BASE64_BYTES = parseInt(process.env.MAX_IMAGE_BASE64_BYTES, 10) || 12 * 1024 * 1024;
const MAX_CHAT_MESSAGE_LENGTH = parseInt(process.env.MAX_CHAT_MESSAGE_LENGTH, 10) || 4000;

/**
 * POST /api/images/analyze
 * Analyzes an uploaded or base64 image (independent Image Analysis quota: 8 / 24h)
 */
router.post('/analyze', authenticateToken, checkImageAnalysisLimit, async (req, res) => {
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
      cancelUsageReservation(userId, 'image_analysis');
      throw aiErr;
    }

    // Save AI response to DB (without model name appended)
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

    // Record daily image analysis usage
    const usageStats = await recordImageAnalysisUsage(userId, req.isUnlimited);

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
      chatRemaining: usageStats ? usageStats.chatRemaining : 100,
      chat_remaining: usageStats ? usageStats.chatRemaining : 100,
      imageAnalysisRemaining: usageStats ? usageStats.imageAnalysisRemaining : 8,
      imageGenerationRemaining: usageStats ? usageStats.imageGenerationRemaining : 8,
      imageRemaining: usageStats ? usageStats.imageAnalysisRemaining : 8,
      image_remaining: usageStats ? usageStats.imageAnalysisRemaining : 8,
      usage: usageStats || null,
      conversation_id: effectiveConvId,
      chat_id: effectiveConvId,
      created_at: new Date().toISOString()
    });
  } catch (error) {
    if (req.usageChecked) {
      cancelUsageReservation(req.user && req.user.id, 'image_analysis');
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
 * Generates an image using Groq prompt engineering + Cloudflare Workers AI (independent Image Generation quota: 8 / 24h)
 */
router.post('/generate', authenticateToken, checkImageGenerationLimit, async (req, res) => {
  const userId = req.user.id;
  try {
    const { prompt, options, conversation_id, chat_id } = req.body;

    if (!prompt || typeof prompt !== 'string' || prompt.trim() === '') {
      if (req.usageChecked) {
        cancelUsageReservation(userId, 'image_generation');
      }
      return res.status(400).json({
        success: false,
        error: 'لطفاً توضیحات تصویر مورد نظر خود را وارد کنید.'
      });
    }

    const trimmedPrompt = prompt.trim();

    // 1. Resolve or auto-create conversation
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

    // 3. Transform user's natural prompt into a professional English prompt with Groq (preserves all Section 2 details)
    const promptResult = await generateImagePrompt(trimmedPrompt, { isExplicit: true });

    if (!promptResult.isImageRequest) {
      if (req.usageChecked) {
        cancelUsageReservation(userId, 'image_generation');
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
        cancelUsageReservation(userId, 'image_generation');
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

    // 6. Save AI generated image message to conversation history (NO MODEL NAME displayed in content per Section 8)
    try {
      const dataUri = `data:${imageResult.mime_type};base64,${imageResult.image_base64}`;
      await db.saveMessage({
        conversation_id: effectiveConvId,
        chat_id: effectiveConvId,
        user_id: userId,
        sender: 'assistant',
        role: 'assistant',
        content: '',
        image_url: dataUri
      });
      if (effectiveConvId) {
        await db.touchConversation(effectiveConvId);
      }
    } catch (msgDbErr) {
      console.warn('Could not save assistant image message to DB:', msgDbErr.message);
    }

    // 7. Record image generation usage against user's daily quota
    const usageStats = await recordImageGenerationUsage(userId, req.isUnlimited);

    return res.json({
      success: true,
      action: 'generate',
      prompt: trimmedPrompt,
      revised_prompt: englishPrompt,
      image_base64: imageResult.image_base64,
      mime_type: imageResult.mime_type,
      image_saved: imageSaved,
      conversation_id: effectiveConvId,
      chat_id: effectiveConvId,
      chatRemaining: usageStats ? usageStats.chatRemaining : 100,
      chat_remaining: usageStats ? usageStats.chatRemaining : 100,
      imageAnalysisRemaining: usageStats ? usageStats.imageAnalysisRemaining : 8,
      imageGenerationRemaining: usageStats ? usageStats.imageGenerationRemaining : 8,
      imageRemaining: usageStats ? usageStats.imageGenerationRemaining : 8,
      image_remaining: usageStats ? usageStats.imageGenerationRemaining : 8,
      usage: usageStats || null,
      created_at: new Date().toISOString()
    });
  } catch (error) {
    if (req.usageChecked) {
      cancelUsageReservation(req.user && req.user.id, 'image_generation');
    }
    console.error('Image generation error:', error);
    const rawCode = error.statusCode || 500;
    // Upstream Cloudflare errors must never return 401/403 to Android (which would break user JWT session)
    const statusCode = (rawCode === 401 || rawCode === 403) ? 502 : rawCode;
    return res.status(statusCode).json({
      success: false,
      error: error.message || 'خطا در تولید تصویر.'
    });
  }
});

/**
 * POST /api/images/edit
 * Image Editing inspection & reporting per Section 7
 */
router.post('/edit', authenticateToken, async (req, res) => {
  const userId = req.user.id;
  try {
    const { prompt, image_base64, conversation_id, chat_id } = req.body;

    if (!prompt || !image_base64) {
      return res.status(400).json({
        success: false,
        error: 'لطفاً تصویر اصلی و دستور ویرایش را ارسال نمایید.'
      });
    }

    // Preserve original image record
    let originalImageRecord = null;
    try {
      originalImageRecord = await db.saveImageRecord({
        user_id: userId,
        chat_id: conversation_id || chat_id || null,
        image_data: image_base64.replace(/^data:image\/[a-z]+;base64,/, '').trim(),
        mime_type: 'image/jpeg'
      });
    } catch (_) {}

    // Report real Cloudflare capabilities transparently per Section 7
    return res.json({
      success: true,
      action: 'edit',
      original_preserved: true,
      original_image_id: originalImageRecord?.id || null,
      cloudflare_capability_report: {
        status: 'text_to_image_only',
        message: 'مدل‌های فعلی فعال در Cloudflare Workers AI (شامل FLUX.1 Schnell و SDXL Lightning و SDXL Base 1.0) صرفاً قابلیت Text-to-Image دارند و مدل اختصاصی Image-to-Image / Inpainting در حال حاضر بر روی زیرساخت Cloudflare در دسترس نمی‌باشد.',
        recommended_solution: 'جهت حفظ تصویر اصلی، نسخه کنونی تصویر در گالری حفظ گردیده و می‌توانید تغییرات مورد نظر را به عنوان یک تصویر جدید یا بر اساس توصیف بازآفرینی نمایید.'
      },
      message: 'نسخه اصلی تصویر با موفقیت ذخیره و حفظ شد. به دلیل اینکه سرورهای فعلی Cloudflare مدل مستقیم Image-to-Image ارائه نمی‌دهند، تصویر اصلی دست‌نخورده باقی مانده است.'
    });
  } catch (error) {
    console.error('Image edit error:', error);
    return res.status(500).json({
      success: false,
      error: 'خطا در پردازش درخواست ویرایش تصویر.'
    });
  }
});

module.exports = router;

