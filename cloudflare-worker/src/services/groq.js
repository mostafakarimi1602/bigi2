/**
 * Groq AI Service for Cloudflare Worker
 * Supports OpenAI-compatible chat completions, fallback models, configurable timeouts,
 * hidden reasoning handling, <think> tag removal, and Vision analysis via Groq Cloud API.
 */

import { isValidSecret } from './auth.js';

export const DEFAULT_CHAT_MODEL = 'openai/gpt-oss-120b';
export const DEFAULT_FALLBACK_MODEL = 'llama-3.1-8b-instant';
export const DEFAULT_VISION_MODEL = 'qwen/qwen3.8-27b';
export const DEFAULT_GROQ_TIMEOUT_MS = 35000;
export const DEFAULT_GROQ_VISION_TIMEOUT_MS = 45000;

export const DEFAULT_SYSTEM_PROMPT =
  'You are BIGI GPT, a polite, smart, state-of-the-art AI assistant. You answer clearly, accurately, with a friendly tone, and fluently in the language of the user (e.g., Persian / Farsi, English, etc.).';

export function parsePositiveInt(rawValue, fallback) {
  if (rawValue === undefined || rawValue === null || rawValue === '') return fallback;
  const parsed = Number.parseInt(String(rawValue), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function getGroqTimeouts(env) {
  return {
    textTimeoutMs: parsePositiveInt(env?.GROQ_TIMEOUT_MS, DEFAULT_GROQ_TIMEOUT_MS),
    visionTimeoutMs: parsePositiveInt(env?.GROQ_VISION_TIMEOUT_MS, DEFAULT_GROQ_VISION_TIMEOUT_MS)
  };
}

/**
 * Strips any <think>...</think> blocks (or unclosed trailing <think> sections)
 * so internal model reasoning is never exposed to users.
 */
export function stripThinkBlocks(rawText) {
  if (typeof rawText !== 'string') return '';
  return rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*$/gi, '')
    .trim();
}

function supportsReasoningFormat(modelName) {
  if (typeof modelName !== 'string') return false;
  const lower = modelName.toLowerCase();
  if (lower.includes('gpt-oss')) return false;
  return lower.includes('qwen') || lower.includes('deepseek');
}

/**
 * Call Groq Text Chat Completion
 */
export async function callGroqChat(messages, env, options = {}) {
  const apiKey = env?.GROQ_API_KEY;
  if (!isValidSecret(apiKey)) {
    const error = new Error('تنظیمات کلید ارتباط با سرویس هوش مصنوعی ناقص است.');
    error.statusCode = 503;
    throw error;
  }

  const configuredModel = typeof env?.GROQ_MODEL === 'string' && env.GROQ_MODEL.trim()
    ? env.GROQ_MODEL.trim()
    : DEFAULT_CHAT_MODEL;
  const model = (typeof options.model === 'string' && options.model.trim())
    ? options.model.trim()
    : configuredModel;
  const systemPrompt = env?.AI_SYSTEM_PROMPT || DEFAULT_SYSTEM_PROMPT;
  const { textTimeoutMs } = getGroqTimeouts(env);
  const requestTimeoutMs = parsePositiveInt(options.timeoutMs, textTimeoutMs);

  // Format messages array with system prompt prepended if not present
  const formattedMessages = [];
  if (!messages.some(m => m.role === 'system')) {
    formattedMessages.push({ role: 'system', content: systemPrompt });
  }
  for (const m of messages) {
    formattedMessages.push({
      role: m.role || m.sender || 'user',
      content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content)
    });
  }

  const payload = {
    model,
    messages: formattedMessages,
    temperature: options.temperature !== undefined ? options.temperature : 0.7,
    max_tokens: options.max_tokens || 3000
  };

  if (supportsReasoningFormat(model)) {
    payload.reasoning_format = options.reasoning_format || 'hidden';
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), requestTimeoutMs);

  try {
    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey.trim()}`
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      const status = response.status;
      let errorBody = '';
      let parsedError = null;
      try {
        errorBody = await response.text();
        parsedError = JSON.parse(errorBody);
      } catch (e) {
        errorBody = errorBody || response.statusText;
      }

      const errorCode = parsedError?.error?.code;
      if (
        (status === 404 || status === 400 || errorCode === 'model_not_found') &&
        !options._hasRetried &&
        model.toLowerCase().includes('gpt-oss')
      ) {
        const fallbackModel = (typeof env?.GROQ_FALLBACK_MODEL === 'string' && env.GROQ_FALLBACK_MODEL.trim())
          ? env.GROQ_FALLBACK_MODEL.trim()
          : DEFAULT_FALLBACK_MODEL;
        if (fallbackModel && fallbackModel !== model) {
          return callGroqChat(messages, env, {
            ...options,
            model: fallbackModel,
            _hasRetried: true
          });
        }
      }

      if (status === 401 || status === 403) {
        const err = new Error('خطای دسترسی به سرویس هوش مصنوعی (۴۰۱/۴۰۳). لطفاً تنظیمات کلید را بررسی کنید.');
        err.statusCode = 502;
        throw err;
      }
      if (status === 429) {
        const err = new Error('ترافیک سرویس هوش مصنوعی بالاست. لطفاً چند لحظه دیگر تلاش کنید.');
        err.statusCode = 429;
        throw err;
      }
      if (status >= 500) {
        const err = new Error('سرور سرویس هوش مصنوعی موقتاً با اختلال روبروست. لطفاً دقایقی دیگر امتحان کنید.');
        err.statusCode = 502;
        throw err;
      }

      const err = new Error(`خطای دریافت پاسخ از هوش مصنوعی (کد ${status}).`);
      err.statusCode = status;
      throw err;
    }

    const data = await response.json();
    const rawReply = data.choices?.[0]?.message?.content || '';
    const replyText = stripThinkBlocks(rawReply);

    if (!replyText) {
      const err = new Error('پاسخ متنی معتبری از هوش مصنوعی دریافت نشد.');
      err.statusCode = 502;
      throw err;
    }

    return {
      text: replyText,
      model: data.model || model,
      usage: data.usage
    };
  } catch (error) {
    clearTimeout(timeoutId);
    if (error.name === 'AbortError') {
      const timeoutErr = new Error('پاسخ‌دهی سرویس هوش مصنوعی بیش از حد طول کشید (Timeout).');
      timeoutErr.statusCode = 504;
      throw timeoutErr;
    }
    throw error;
  }
}

/**
 * Call Groq Vision API with Base64 image
 */
export async function analyzeImageWithGroq({ imageBase64, mimeType = 'image/jpeg', prompt }, env) {
  const apiKey = env?.GROQ_API_KEY;
  if (!isValidSecret(apiKey)) {
    const error = new Error('تنظیمات کلید ارتباط با سرویس هوش مصنوعی ناقص است.');
    error.statusCode = 503;
    throw error;
  }

  const model = (typeof env?.GROQ_VISION_MODEL === 'string' && env.GROQ_VISION_MODEL.trim())
    ? env.GROQ_VISION_MODEL.trim()
    : DEFAULT_VISION_MODEL;
  const { visionTimeoutMs } = getGroqTimeouts(env);
  const userPrompt = prompt && prompt.trim().length > 0
    ? prompt.trim()
    : 'این تصویر را به دقت تحلیل کن و جزئیات، اشیا و پیام آن را به زبان فارسی روان توصیف نما.';

  const cleanBase64 = imageBase64.replace(/^data:image\/[a-z]+;base64,/, '').trim();
  const imageUrlData = `data:${mimeType};base64,${cleanBase64}`;

  const messages = [
    {
      role: 'user',
      content: [
        { type: 'text', text: userPrompt },
        { type: 'image_url', image_url: { url: imageUrlData } }
      ]
    }
  ];

  const payload = {
    model,
    messages,
    temperature: 0.5,
    max_tokens: 2500
  };

  if (supportsReasoningFormat(model)) {
    payload.reasoning_format = 'hidden';
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), visionTimeoutMs);

  try {
    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey.trim()}`
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      const status = response.status;
      if (status === 401 || status === 403) {
        const err = new Error('خطای دسترسی به سرویس هوش مصنوعی (۴۰۱/۴۰۳).');
        err.statusCode = 502;
        throw err;
      }
      if (status === 429) {
        const err = new Error('محدودیت نرخ ارسال درخواست به هوش مصنوعی ویژن. لطفاً کمی صبر کنید.');
        err.statusCode = 429;
        throw err;
      }
      if (status >= 500) {
        const err = new Error('سرور تحلیل تصویر موقتاً با اختلال روبروست. لطفاً دقایقی دیگر امتحان کنید.');
        err.statusCode = 502;
        throw err;
      }
      const err = new Error(`خطای تحلیل تصویر در سرویس هوش مصنوعی (کد ${status}).`);
      err.statusCode = status;
      throw err;
    }

    const data = await response.json();
    const rawReply = data.choices?.[0]?.message?.content || '';
    const replyText = stripThinkBlocks(rawReply);

    if (!replyText) {
      const err = new Error('پاسخ معتبری برای تحلیل تصویر از هوش مصنوعی دریافت نشد.');
      err.statusCode = 502;
      throw err;
    }

    return {
      text: replyText,
      model: data.model || model
    };
  } catch (error) {
    clearTimeout(timeoutId);
    if (error.name === 'AbortError') {
      const timeoutErr = new Error('تحلیل تصویر به دلیل اتمام زمان مجاز لغو شد (Timeout).');
      timeoutErr.statusCode = 504;
      throw timeoutErr;
    }
    throw error;
  }
}
