const express = require('express');
const { db } = require('../config/db');
const { authenticateToken } = require('../middleware/auth');
const {
  callGroqChat,
  analyzeImageWithGroq,
  DEFAULT_SYSTEM_PROMPT
} = require('../services/groqService');

const router = express.Router();

// Configuration from Environment Variables
const MAX_CHAT_MESSAGE_LENGTH = parseInt(process.env.MAX_CHAT_MESSAGE_LENGTH, 10) || 4000;
const CHAT_RATE_LIMIT = parseInt(process.env.CHAT_RATE_LIMIT, 10) || 30; // Max requests
const CHAT_RATE_WINDOW = parseInt(process.env.CHAT_RATE_WINDOW, 10) || 60000; // Window in ms (1 min)

// In-memory rate limiting map: userId -> [timestamp, ...]
const requestTimestamps = new Map();

function checkRateLimit(identifier) {
  const now = Date.now();
  const timestamps = requestTimestamps.get(identifier) || [];
  const validTimestamps = timestamps.filter(ts => now - ts < CHAT_RATE_WINDOW);

  if (validTimestamps.length >= CHAT_RATE_LIMIT) {
    requestTimestamps.set(identifier, validTimestamps);
    return false;
  }

  validTimestamps.push(now);
  requestTimestamps.set(identifier, validTimestamps);
  return true;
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
 * POST /api/chat
 * Primary chat endpoint for BIGI GPT
 * Authenticated via JWT Bearer Token
 */
router.post('/', authenticateToken, async (req, res) => {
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

    // 4. Save user message to database (graceful fallback if db unavailable)
    let savedUserMsg = null;
    try {
      savedUserMsg = await db.saveMessage({
        conversation_id,
        user_id: userId,
        sender: 'user',
        content: userPrompt || 'تحلیل تصویر',
        image_url: image_base64 ? 'embedded:base64' : null
      });
    } catch (dbErr) {
      console.warn('Could not save user message to DB:', dbErr.message);
    }

    let aiResult;

    if (image_base64) {
      // Vision Model Call
      aiResult = await analyzeImageWithGroq({
        imageBase64: image_base64,
        mimeType: mime_type || 'image/jpeg',
        prompt: userPrompt || 'لطفاً این تصویر را با دقت و به زبان فارسی تحلیل کن.'
      });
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

    // 5. Save AI response to DB (graceful fallback)
    let savedAiMsg = null;
    try {
      savedAiMsg = await db.saveMessage({
        conversation_id,
        user_id: userId,
        sender: 'assistant',
        content: aiResult.text,
        image_url: null
      });
    } catch (dbErr) {
      console.warn('Could not save AI response to DB:', dbErr.message);
    }

    // 6. Clean and extensible JSON response
    return res.json({
      success: true,
      message: {
        role: 'assistant',
        content: aiResult.text
      },
      reply: aiResult.text,
      model: aiResult.model,
      usage: aiResult.usage || null,
      conversation_id: conversation_id || (savedUserMsg ? savedUserMsg.conversation_id : null),
      created_at: new Date().toISOString()
    });
  } catch (error) {
    console.error('Chat endpoint error:', error.message);
    const statusCode = error.statusCode || 500;
    return res.status(statusCode).json({
      success: false,
      error: error.message || 'خطا در برقراری ارتباط با مدل هوش مصنوعی.'
    });
  }
});

module.exports = router;
