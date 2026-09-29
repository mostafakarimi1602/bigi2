const express = require('express');
const { db } = require('../config/db');
const { authenticateToken } = require('../middleware/auth');
const {
  checkChatLimit,
  checkImageLimit,
  checkImageAnalysisLimit,
  checkImageGenerationLimit,
  recordChatUsage,
  recordImageUsage,
  recordImageAnalysisUsage,
  recordImageGenerationUsage,
  cancelUsageReservation,
  QUOTA_EXHAUSTED_MESSAGE
} = require('../middleware/usageLimitMiddleware');
const {
  callGroqChat,
  analyzeImageWithGroq,
  DEFAULT_SYSTEM_PROMPT
} = require('../services/groqService');
const { detectUserIntent, classifyUserIntent } = require('../services/intentDetectionService');
const { generateImagePrompt } = require('../services/imagePromptService');
const { generateImage } = require('../services/cloudflareImageService');
const usageService = require('../services/usageService');
const subscriptionService = require('../services/subscriptionService');

const router = express.Router();

// Configuration from Environment Variables
const MAX_CHAT_MESSAGE_LENGTH = parseInt(process.env.MAX_CHAT_MESSAGE_LENGTH, 10) || 4000;
const CHAT_RATE_LIMIT = parseInt(process.env.CHAT_RATE_LIMIT, 10) || 30; // Max requests
const CHAT_RATE_WINDOW = parseInt(process.env.CHAT_RATE_WINDOW, 10) || 60000; // Window in ms (1 min)
const VISION_RATE_LIMIT = parseInt(process.env.VISION_RATE_LIMIT, 10) || 15; // Max vision requests per window
const MAX_IMAGE_BASE64_BYTES = parseInt(process.env.MAX_IMAGE_BASE64_BYTES, 10) || 12 * 1024 * 1024; // 12 MB payload limit

const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];

// In-memory rate limiting map: identifier -> [timestamp, ...]
const requestTimestamps = new Map();

function checkRateLimit(identifier, limit = CHAT_RATE_LIMIT) {
  const now = Date.now();
  const timestamps = requestTimestamps.get(identifier) || [];
  const validTimestamps = timestamps.filter(ts => now - ts < CHAT_RATE_WINDOW);

  if (validTimestamps.length >= limit) {
    requestTimestamps.set(identifier, validTimestamps);
    return false;
  }

  validTimestamps.push(now);
  requestTimestamps.set(identifier, validTimestamps);
  return true;
}

/**
 * Validates image payload before processing
 */
function validateImagePayload(imageBase64, mimeType) {
  if (!imageBase64 || typeof imageBase64 !== 'string') {
    const err = new Error('تصویر جهت تحلیل ارسال نشده است.');
    err.statusCode = 400;
    throw err;
  }

  const cleanBase64 = imageBase64.replace(/^data:image\/[a-z]+;base64,/, '').trim();
  if (cleanBase64.length === 0) {
    const err = new Error('داده‌های تصویر ارسالی خالی می‌باشد.');
    err.statusCode = 400;
    throw err;
  }

  // Check approximate size: length * 3/4
  const approximateBytes = Math.ceil((cleanBase64.length * 3) / 4);
  if (approximateBytes > MAX_IMAGE_BASE64_BYTES) {
    const err = new Error(`حجم تصویر ارسالی بیش از حد مجاز است. حداکثر ${Math.round(MAX_IMAGE_BASE64_BYTES / (1024 * 1024))} مگابایت مجاز می‌باشد.`);
    err.statusCode = 413;
    throw err;
  }

  const normalizedMime = (mimeType || 'image/jpeg').toLowerCase();
  if (!ALLOWED_MIME_TYPES.includes(normalizedMime)) {
    const err = new Error('فرمت تصویر پشتیبانی نمی‌شود. فقط فرمت‌های JPEG، PNG و WEBP مجاز هستند.');
    err.statusCode = 400;
    throw err;
  }

  return { cleanBase64, mimeType: normalizedMime };
}

// Cleanup stale rate limit data every 10 minutes
setInterval(() => {
  const now = Date.now();
  for (const [key, timestamps] of requestTimestamps.entries()) {
    const valid = timestamps.filter(ts => now - ts < CHAT_RATE_WINDOW);
    if (valid.length === 0) {
      requestTimestamps.delete(key);
    } else {
      requestTimestamps.set(key, valid);
    }
  }
}, 600000);

/**
 * POST /api/chat/analyze-image
 * Dedicated endpoint for analyzing images using Groq Vision
 * Authenticated via JWT Bearer Token
 */
router.post('/analyze-image', authenticateToken, checkImageAnalysisLimit, async (req, res) => {
  try {
    const userId = req.user.id;
    const rateLimitKey = `vision_${userId}`;

    if (!checkRateLimit(rateLimitKey, VISION_RATE_LIMIT)) {
      return res.status(429).json({
        success: false,
        error: 'تعداد درخواست‌های تحلیل تصویر بیش از حد مجاز است. لطفاً چند لحظه بعد تلاش کنید.'
      });
    }

    const { image_base64, mime_type, prompt, conversation_id, chat_id } = req.body;
    const { cleanBase64, mimeType } = validateImagePayload(image_base64, mime_type);

    const userPrompt = typeof prompt === 'string' && prompt.trim().length > 0
      ? prompt.trim()
      : 'لطفاً این تصویر را با دقت و به زبان فارسی تحلیل و توصیف کن.';

    if (userPrompt.length > MAX_CHAT_MESSAGE_LENGTH) {
      return res.status(400).json({
        success: false,
        error: `طول پرامپت ارسالی بیش از حد مجاز است. حداکثر ${MAX_CHAT_MESSAGE_LENGTH} کاراکتر مجاز می‌باشد.`
      });
    }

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
      console.warn('Could not ensure conversation for vision:', cErr.message);
    }

    // Save user message to database
    let savedUserMsg = null;
    try {
      savedUserMsg = await db.saveMessage({
        conversation_id: effectiveConvId,
        chat_id: effectiveConvId,
        user_id: userId,
        sender: 'user',
        role: 'user',
        content: userPrompt,
        image_url: 'embedded:base64'
      });
    } catch (dbErr) {
      console.warn('Could not save vision user message to DB:', dbErr.message);
    }

    // Save image to images table with 24-hour auto-purge
    try {
      await db.saveImageRecord({
        user_id: userId,
        chat_id: effectiveConvId,
        image_data: cleanBase64,
        mime_type
      });
    } catch (imgDbErr) {
      console.warn('Could not save image record to images table:', imgDbErr.message);
    }

    let aiResult;
    try {
      aiResult = await analyzeImageWithGroq({
        imageBase64: cleanBase64,
        mimeType,
        prompt: userPrompt
      });
    } catch (aiErr) {
      cancelUsageReservation(userId, 'image_analysis');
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
        content: aiResult.text,
        image_url: null
      });
      if (effectiveConvId) {
        await db.touchConversation(effectiveConvId);
      }
    } catch (dbErr) {
      console.warn('Could not save vision AI response to DB:', dbErr.message);
    }

    // Record usage in DB only after successful AI call
    const usageStats = await recordImageAnalysisUsage(userId, req.isUnlimited);

    return res.json({
      success: true,
      action: 'analyze',
      message: {
        role: 'assistant',
        sender: 'assistant',
        content: aiResult.text
      },
      reply: aiResult.text,
      analysis: aiResult.text,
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
    console.error('Vision endpoint error:', error.message);
    const statusCode = error.statusCode || 500;
    return res.status(statusCode).json({
      success: false,
      error: error.message || 'خطا در تحلیل تصویر توسط هوش مصنوعی.'
    });
  }
});

/**
 * POST /api/chat
 * Primary chat endpoint for BIGI GPT (supports both text and image+text)
 * Authenticated via JWT Bearer Token
 */
router.post('/', authenticateToken, checkChatLimit, async (req, res) => {
  try {
    const userId = req.user.id;
    const rateLimitKey = `user_${userId}`;

    // 1. Rate Limit Check
    if (!checkRateLimit(rateLimitKey)) {
      return res.status(429).json({
        success: false,
        error: 'تعداد درخواست‌های شما بیش از حد مجاز است. لطفاً کمی صبر کنید.'
      });
    }

    const {
      message,
      messages: customMessages,
      conversation_id,
      chat_id,
      image_base64,
      mime_type,
      history
    } = req.body;

    // 2. Validate input presence
    let userPrompt = '';
    if (typeof message === 'string') {
      userPrompt = message.trim();
    } else if (Array.isArray(customMessages) && customMessages.length > 0) {
      const lastUser = customMessages.slice().reverse().find(m => m.role === 'user');
      userPrompt = lastUser && typeof lastUser.content === 'string' ? lastUser.content.trim() : '';
    }

    if (!userPrompt && !image_base64) {
      return res.status(400).json({
        success: false,
        error: 'متن پیام نمی‌تواند خالی باشد.'
      });
    }

    // 3. Validate input length
    if (userPrompt.length > MAX_CHAT_MESSAGE_LENGTH) {
      return res.status(400).json({
        success: false,
        error: `طول پیام ارسالی بیش از حد مجاز است. حداکثر ${MAX_CHAT_MESSAGE_LENGTH} کاراکتر مجاز می‌باشد.`
      });
    }

    // 4. Resolve or auto-create conversation
    const rawConvId = conversation_id || chat_id;
    let effectiveConvId = rawConvId ? Number(rawConvId) : null;
    try {
      if (effectiveConvId) {
        const existing = await db.getConversationById(effectiveConvId, userId);
        if (existing) {
          await db.touchConversation(effectiveConvId);
        } else {
          const title = (userPrompt || (image_base64 ? 'تحلیل تصویر' : 'گفتگوی جدید')).slice(0, 36);
          const newConv = await db.createConversation(userId, title);
          if (newConv) effectiveConvId = newConv.id;
        }
      } else {
        const title = (userPrompt || (image_base64 ? 'تحلیل تصویر' : 'گفتگوی جدید')).slice(0, 36);
        const newConv = await db.createConversation(userId, title);
        if (newConv) effectiveConvId = newConv.id;
      }
    } catch (cErr) {
      console.warn('Could not ensure conversation for chat:', cErr.message);
    }

    // Save user message to database (graceful fallback if db unavailable)
    let savedUserMsg = null;
    try {
      savedUserMsg = await db.saveMessage({
        conversation_id: effectiveConvId,
        chat_id: effectiveConvId,
        user_id: userId,
        sender: 'user',
        role: 'user',
        content: userPrompt || 'تحلیل تصویر',
        image_url: image_base64 ? 'embedded:base64' : null
      });
    } catch (dbErr) {
      console.warn('Could not save user message to DB:', dbErr.message);
    }

    let aiResult;
    try {
      if (image_base64) {
        const { cleanBase64, mimeType: validatedMime } = validateImagePayload(image_base64, mime_type);

        // Save image to images table with 24-hour auto-purge
        try {
          await db.saveImageRecord({
            user_id: userId,
            chat_id: effectiveConvId,
            image_data: cleanBase64,
            mime_type: validatedMime
          });
        } catch (imgErr) {
          console.warn('Could not save image to images table:', imgErr.message);
        }

        // Vision Model Call strictly using GROQ_VISION_MODEL
        aiResult = await analyzeImageWithGroq({
          imageBase64: cleanBase64,
          mimeType: validatedMime,
          prompt: userPrompt || 'لطفاً این تصویر را با دقت و به زبان فارسی تحلیل و توصیف کن.'
        });
      } else {
        // Section 1: Intelligent Intent Classification with Groq text model
        const intentResult = await detectUserIntent(userPrompt, false);

        if (intentResult.intent === 'generate_image') {
          // Check image generation quota before proceeding
          const isPaid = req.isUnlimited || await subscriptionService.isPaidSubscription(userId);
          let genCheck = { allowed: true };
          if (!isPaid) {
            genCheck = await usageService.checkLimit(userId, 'image_generation');
          }

          if (!genCheck.allowed) {
            cancelUsageReservation(userId, 'chat');
            return res.status(429).json({
              success: false,
              error: QUOTA_EXHAUSTED_MESSAGE,
              message: QUOTA_EXHAUSTED_MESSAGE,
              code: 'IMAGE_GENERATION_LIMIT_REACHED',
              chat_remaining: 0,
              image_generation_remaining: 0,
              imageGenerationRemaining: 0,
              imageRemaining: 0,
              image_remaining: 0
            });
          }

          // Release the chat reservation since this is image generation
          cancelUsageReservation(userId, 'chat');

          // Generate professional English prompt with Groq (Section 2)
          const promptResult = await generateImagePrompt(userPrompt, { isExplicit: true });
          const englishPrompt = promptResult.isImageRequest ? promptResult.englishPrompt : userPrompt;

          // Call Cloudflare Workers AI image generator
          const imageResult = await generateImage(englishPrompt);

          // Save generated image to DB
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

          const dataUri = `data:${imageResult.mime_type};base64,${imageResult.image_base64}`;
          const assistantReplyText = '';

          // Save assistant message to DB (NO MODEL NAME per Section 8, purely the image)
          try {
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

          // Record image generation usage
          const usageStats = await recordImageGenerationUsage(userId, isPaid);

          return res.json({
            success: true,
            action: 'generate',
            message: {
              role: 'assistant',
              sender: 'assistant',
              content: ''
            },
            reply: '',
            prompt: userPrompt,
            revised_prompt: englishPrompt,
            image_base64: imageResult.image_base64,
            mime_type: imageResult.mime_type,
            image_saved: imageSaved,
            chatRemaining: usageStats ? usageStats.chatRemaining : 100,
            chat_remaining: usageStats ? usageStats.chatRemaining : 100,
            imageAnalysisRemaining: usageStats ? usageStats.imageAnalysisRemaining : 8,
            imageGenerationRemaining: usageStats ? usageStats.imageGenerationRemaining : 8,
            imageRemaining: usageStats ? usageStats.imageGenerationRemaining : 8,
            image_remaining: usageStats ? usageStats.imageGenerationRemaining : 8,
            usage: usageStats || null,
            conversation_id: effectiveConvId,
            chat_id: effectiveConvId,
            created_at: new Date().toISOString()
          });
        }

        if (intentResult.intent === 'analyze_image') {
          // No image was attached, instruct the user politely
          aiResult = {
            text: 'لطفاً تصویری که مد نظر دارید را از طریق دکمه گالری پیوست نمایید تا آن را با دقت تحلیل و توصیف کنم.',
            model: 'intent-guide'
          };
        } else if (intentResult.intent === 'edit_image') {
          // No image was attached for editing
          aiResult = {
            text: 'لطفاً تصویری که قصد ویرایش آن را دارید انتخاب یا ارسال فرمایید تا تغییرات مورد نظرتان بررسی شود.',
            model: 'intent-guide'
          };
        } else if (intentResult.intent === 'ambiguous') {
          aiResult = {
            text: intentResult.clarificationQuestion || 'آیا تمایل دارید تصویری برای این موضوع بسازم یا به گفت‌وگوی متنی ادامه دهیم؟',
            model: 'intent-guide'
          };
        } else {
          // Standard Chat Model Call with System Prompt & Conversation Context
          const promptMessages = [
            {
              role: 'system',
              content: DEFAULT_SYSTEM_PROMPT
            }
          ];

          // Append custom structured messages if provided
          if (Array.isArray(customMessages) && customMessages.length > 0) {
            customMessages.forEach(m => {
              if (m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string') {
                promptMessages.push({ role: m.role, content: m.content });
              }
            });
          } else {
            // Or append recent conversation history
            if (Array.isArray(history)) {
              history.slice(-8).forEach((item) => {
                if (item && item.sender && typeof item.content === 'string') {
                  promptMessages.push({
                    role: item.sender === 'user' ? 'user' : 'assistant',
                    content: item.content
                  });
                }
              });
            }

            promptMessages.push({
              role: 'user',
              content: userPrompt
            });
          }

          aiResult = await callGroqChat(promptMessages);
        }
      }
    } catch (aiErr) {
      cancelUsageReservation(userId, image_base64 ? 'image_analysis' : 'chat');
      throw aiErr;
    }

    // 5. Save AI response to DB (graceful fallback, NO model name in text)
    try {
      await db.saveMessage({
        conversation_id: effectiveConvId,
        chat_id: effectiveConvId,
        user_id: userId,
        sender: 'assistant',
        role: 'assistant',
        content: aiResult.text,
        image_url: null
      });
      if (effectiveConvId) {
        await db.touchConversation(effectiveConvId);
      }
    } catch (dbErr) {
      console.warn('Could not save AI response to DB:', dbErr.message);
    }

    // Record daily usage for user only after success
    const usageStats = image_base64
      ? await recordImageAnalysisUsage(userId, req.isUnlimited)
      : await recordChatUsage(userId, req.isUnlimited);

    // 6. Clean and extensible JSON response
    return res.json({
      success: true,
      message: {
        role: 'assistant',
        sender: 'assistant',
        content: aiResult.text
      },
      reply: aiResult.text,
      chatRemaining: usageStats ? usageStats.chatRemaining : 99,
      chat_remaining: usageStats ? usageStats.chatRemaining : 99,
      imageAnalysisRemaining: usageStats ? usageStats.imageAnalysisRemaining : 8,
      imageGenerationRemaining: usageStats ? usageStats.imageGenerationRemaining : 8,
      imageRemaining: usageStats ? (image_base64 ? usageStats.imageAnalysisRemaining : usageStats.imageGenerationRemaining) : 8,
      image_remaining: usageStats ? (image_base64 ? usageStats.imageAnalysisRemaining : usageStats.imageGenerationRemaining) : 8,
      usage: usageStats || null,
      conversation_id: effectiveConvId,
      chat_id: effectiveConvId,
      created_at: new Date().toISOString()
    });
  } catch (error) {
    if (req.usageChecked) {
      cancelUsageReservation(req.user && req.user.id, req.usageType || 'chat');
    }
    console.error('Chat endpoint error:', error.message);
    const rawCode = error.statusCode || 500;
    // Upstream AI errors must never return 401/403 to Android (which would break user JWT session)
    const statusCode = (rawCode === 401 || rawCode === 403) ? 502 : rawCode;
    return res.status(statusCode).json({
      success: false,
      error: error.message || 'خطا در برقراری ارتباط با مدل هوش مصنوعی.'
    });
  }
});

/**
 * DELETE /api/chat/:id
 * Support deletion via /api/chat/:id as well as /api/conversations/:id
 */
router.delete('/:id', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const convId = Number(req.params.id);

    console.log(`BIGI_DELETE_DEBUG DELETE_CLICKED_ID=${convId}`);
    console.log(`BIGI_DELETE_DEBUG DELETE_CHAT_ID=${convId}`);
    console.log(`BIGI_DELETE_DEBUG DELETE_CONVERSATION_ID=${convId}`);
    console.log(`BIGI_DELETE_DEBUG DELETE_REQUEST_ID=${convId}`);

    if (!convId || isNaN(convId)) {
      console.log(`BIGI_DELETE_DEBUG DELETE_HTTP_STATUS=400`);
      console.log(`BIGI_DELETE_DEBUG DELETE_SERVER_RESULT=false`);
      return res.status(400).json({
        success: false,
        deleted: false,
        error: 'شناسه گفتگوی نامعتبر است.'
      });
    }

    const deleted = await db.deleteConversation(convId, userId);
    console.log(`BIGI_DELETE_DEBUG DELETE_DATABASE_RESULT=${deleted}`);
    console.log(`BIGI_DELETE_DEBUG DELETE_HTTP_STATUS=${deleted ? 200 : 404}`);
    console.log(`BIGI_DELETE_DEBUG DELETE_SERVER_RESULT=${Boolean(deleted)}`);

    if (!deleted) {
      return res.status(404).json({
        success: false,
        deleted: false,
        error: 'گفتگو یافت نشد یا متعلق به کاربر دیگری است.'
      });
    }

    return res.status(200).json({
      success: true,
      deleted: true,
      message: 'گفتگو با موفقیت حذف گردید.'
    });
  } catch (error) {
    console.error('Error deleting conversation in /api/chat:', error);
    return res.status(500).json({
      success: false,
      deleted: false,
      error: 'خطا در حذف گفتگو.'
    });
  }
});

module.exports = router;
