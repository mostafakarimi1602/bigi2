const https = require('https');
const http = require('http');

const GROQ_API_URL = 'https://api.groq.com/openai/v1/chat/completions';
const DEFAULT_SYSTEM_PROMPT = process.env.AI_SYSTEM_PROMPT || 'You are BIGI GPT, a polite, smart, state-of-the-art AI assistant. You answer clearly, accurately, with a friendly tone, and fluently in the language of the user (e.g., Persian / Farsi, English, etc.).';
const GROQ_TIMEOUT_MS = parseInt(process.env.GROQ_TIMEOUT_MS, 10) || 35000;
const GROQ_VISION_TIMEOUT_MS = parseInt(process.env.GROQ_VISION_TIMEOUT_MS, 10) || 45000;

const DEFAULT_CHAT_MODEL = 'openai/gpt-oss-120b';
const DEFAULT_VISION_MODEL = 'qwen/qwen3.8-27b';

// Log configured models at startup without revealing any secrets
const configuredChatModel = process.env.GROQ_MODEL ? process.env.GROQ_MODEL.trim() : DEFAULT_CHAT_MODEL;
console.log(`🤖 Groq chat model configured: ${configuredChatModel}`);

const configuredVisionModel = process.env.GROQ_VISION_MODEL ? process.env.GROQ_VISION_MODEL.trim() : DEFAULT_VISION_MODEL;
console.log(`🤖 Groq vision model configured: ${configuredVisionModel}`);

/**
 * Returns the configured Groq chat model from process.env.GROQ_MODEL or fallback to default.
 */
function getChatModel() {
  const model = process.env.GROQ_MODEL ? process.env.GROQ_MODEL.trim() : '';
  return model || DEFAULT_CHAT_MODEL;
}

/**
 * Returns the configured Groq vision model from process.env.GROQ_VISION_MODEL or fallback to default.
 */
function getVisionModel() {
  const model = process.env.GROQ_VISION_MODEL ? process.env.GROQ_VISION_MODEL.trim() : '';
  return model || DEFAULT_VISION_MODEL;
}

/**
 * Sends a chat completion request to GROQ API
 * @param {Array} messages - [{ role: 'system'|'user'|'assistant', content: string|Array }]
 * @param {Object} options - { model, temperature, max_tokens, reasoning_format }
 */
async function callGroqChat(messages, options = {}) {
  const rawApiKey = process.env.GROQ_API_KEY || '';
  const apiKey = rawApiKey.trim().replace(/^["']|["']$/g, '').trim();

  if (!apiKey || apiKey === '' || apiKey.includes('your_groq_api_key_here')) {
    return {
      text: "سلام! من BIGI GPT هستم. کلید GROQ_API_KEY هنوز در متغیرهای محیطی Render یا سرور Backend تنظیم نشده است.\n\nبرای فعال‌سازی پاسخ‌های زنده هوش مصنوعی:\n1. وارد داشبورد Render شوید\n2. در بخش Environment Variables کلید GROQ_API_KEY خود را از console.groq.com وارد کنید.\n3. پس از ذخیره، پاسخ‌ها توسط مدل Groq تولید خواهند شد.",
      model: "system-guide",
      usage: null
    };
  }

  // Model is strictly read from process.env.GROQ_MODEL (or explicit option, e.g. for vision)
  const model = options.model || getChatModel();
  const temperature = options.temperature !== undefined ? options.temperature : 0.7;
  const max_tokens = options.max_tokens || 2048;

  const payload = {
    model,
    messages,
    temperature,
    max_tokens
  };

  // Only pass reasoning_format if explicitly supported by model family (e.g. Qwen or DeepSeek-R1)
  // Never pass reasoning_format to openai/gpt-oss models as Groq strictly rejects it with 400 Bad Request
  if (options.reasoning_format && (model.toLowerCase().includes('qwen') || model.toLowerCase().includes('deepseek'))) {
    payload.reasoning_format = options.reasoning_format;
  } else if ((model.toLowerCase().includes('qwen') || model.toLowerCase().includes('deepseek')) && !model.toLowerCase().includes('gpt-oss')) {
    payload.reasoning_format = 'hidden';
  }

  const requestBody = JSON.stringify(payload);

  const requestTimeout = options.timeout || GROQ_TIMEOUT_MS;

  return new Promise((resolve, reject) => {
    const url = new URL(GROQ_API_URL);
    const reqOptions = {
      hostname: url.hostname,
      port: 443,
      path: url.pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey.trim()}`,
        'Content-Length': Buffer.byteLength(requestBody)
      },
      timeout: requestTimeout
    };

    const req = https.request(reqOptions, (res) => {
      let data = '';
      res.on('data', (chunk) => {
        data += chunk;
      });

      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          if (res.statusCode >= 200 && res.statusCode < 300) {
            const rawReply = parsed.choices?.[0]?.message?.content || '';
            // Clean any <think>...</think> tags if present in the response
            let reply = typeof rawReply === 'string'
              ? rawReply.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
              : '';

            if (!reply && parsed.choices?.[0]?.message?.reasoning) {
              reply = parsed.choices[0].message.reasoning.trim();
            }

            if (!reply) {
              reply = 'پاسخی از مدل هوش مصنوعی دریافت نشد.';
            }

            resolve({
              text: reply,
              model: parsed.model || model,
              usage: parsed.usage || null
            });
          } else {
            // Log safely on server without exposing API key
            const rawErrMsg = parsed.error?.message || `Groq status ${res.statusCode}`;
            console.error(`[Groq Error ${res.statusCode}]:`, rawErrMsg.replace(/gsk_[a-zA-Z0-9_-]+/g, '[REDACTED]'));

            // If model is openai/gpt-oss-120b and failed with 404 or 400, attempt automatic fallback
            if ((res.statusCode === 404 || res.statusCode === 400 || (parsed.error && parsed.error.code === 'model_not_found')) && !options._hasRetried && model.includes('gpt-oss')) {
              const fallbackModel = process.env.GROQ_FALLBACK_MODEL || 'llama-3.1-8b-instant';
              console.warn(`[Groq Fallback] Model ${model} returned ${res.statusCode}. Seamlessly retrying with ${fallbackModel}...`);
              return resolve(callGroqChat(messages, { ...options, model: fallbackModel, _hasRetried: true }));
            }

            let sanitizedMessage;
            if (res.statusCode === 429) {
              sanitizedMessage = 'سرویس هوش مصنوعی در حال حاضر شلوغ است (Rate Limit). لطفاً چند لحظه بعد مجدداً امتحان کنید.';
            } else if (res.statusCode === 401 || res.statusCode === 403) {
              const cleanReason = rawErrMsg.replace(/gsk_[a-zA-Z0-9_-]+/g, '[REDACTED]');
              sanitizedMessage = `کلید دسترسی هوش مصنوعی (GROQ_API_KEY) در متغیرهای سرور Render نیازمند بررسی است (${cleanReason}).`;
            } else if (res.statusCode === 404) {
              sanitizedMessage = `مدل هوش مصنوعی (${model}) در سرور یافت نشد یا تغییر کرده است.`;
            } else if (res.statusCode === 400) {
              sanitizedMessage = 'درخواست ارسالی به مدل هوش مصنوعی دارای ساختار یا پارامتر نامعتبر است.';
            } else if (res.statusCode >= 500) {
              sanitizedMessage = 'سرویس‌دهنده هوش مصنوعی موقتاً با اختلال مواجه شده است. لطفاً دقایقی دیگر تلاش کنید.';
            } else {
              sanitizedMessage = 'در حال حاضر امکان دریافت پاسخ از هوش مصنوعی میسر نیست. لطفاً مجدداً تلاش کنید.';
            }

            const error = new Error(sanitizedMessage);
            // Upstream AI provider errors are 502 Bad Gateway or 429 Rate Limit. NEVER return 401/403 to Android client.
            error.statusCode = res.statusCode === 429 ? 429 : 502;
            reject(error);
          }
        } catch (parseErr) {
          console.error('[Groq JSON Parse Error]:', parseErr.message);
          const error = new Error('پاسخ نامعتبر از سرور هوش مصنوعی دریافت شد.');
          error.statusCode = 502;
          reject(error);
        }
      });
    });

    req.on('error', (err) => {
      console.error('[Groq Network Error]:', err.message);
      const error = new Error('خطا در اتصال به سرویس هوش مصنوعی. لطفاً اینترنت سرور را بررسی کنید.');
      error.statusCode = 503;
      reject(error);
    });

    req.on('timeout', () => {
      req.destroy();
      console.error(`[Groq Timeout]: Request timed out after ${requestTimeout}ms`);
      const error = new Error('زمان انتظار برای دریافت پاسخ هوش مصنوعی به پایان رسید (Timeout).');
      error.statusCode = 504;
      reject(error);
    });

    req.write(requestBody);
    req.end();
  });
}

/**
 * Image Analysis using Groq Vision Model strictly from process.env.GROQ_VISION_MODEL
 */
async function analyzeImageWithGroq({ imageBase64, mimeType, prompt }) {
  const userPrompt = prompt || 'لطفاً این تصویر را با دقت و به زبان فارسی تحلیل و توصیف کن.';
  const mediaType = (mimeType || 'image/jpeg').toLowerCase();
  const cleanBase64 = imageBase64.replace(/^data:image\/[a-z]+;base64,/, '').trim();
  const dataUrl = `data:${mediaType};base64,${cleanBase64}`;

  const messages = [
    {
      role: 'user',
      content: [
        { type: 'text', text: userPrompt },
        {
          type: 'image_url',
          image_url: {
            url: dataUrl
          }
        }
      ]
    }
  ];

  // Strictly use getVisionModel() without any silent hardcoded model fallback
  const visionModel = getVisionModel();
  return callGroqChat(messages, {
    model: visionModel,
    timeout: GROQ_VISION_TIMEOUT_MS,
    reasoning_format: 'hidden'
  });
}

module.exports = {
  callGroqChat,
  analyzeImageWithGroq,
  getChatModel,
  getVisionModel,
  DEFAULT_SYSTEM_PROMPT,
  GROQ_TIMEOUT_MS,
  GROQ_VISION_TIMEOUT_MS
};
