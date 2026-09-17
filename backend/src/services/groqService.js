const https = require('https');
const http = require('http');

const GROQ_API_URL = 'https://api.groq.com/openai/v1/chat/completions';
const DEFAULT_CHAT_MODEL = process.env.GROQ_MODEL || process.env.GROQ_CHAT_MODEL || 'llama-3.3-70b-versatile';
const DEFAULT_VISION_MODEL = process.env.GROQ_VISION_MODEL || 'llama-3.2-11b-vision-preview';
const DEFAULT_SYSTEM_PROMPT = process.env.AI_SYSTEM_PROMPT || 'You are BIGI GPT, a polite, smart, state-of-the-art AI assistant. You answer clearly, accurately, with a friendly tone, and fluently in the language of the user (e.g., Persian / Farsi, English, etc.).';
const GROQ_TIMEOUT_MS = parseInt(process.env.GROQ_TIMEOUT_MS, 10) || 35000;

/**
 * Sends a chat completion request to GROQ API
 * @param {Array} messages - [{ role: 'system'|'user'|'assistant', content: string|Array }]
 * @param {Object} options - { model, temperature, max_tokens }
 */
async function callGroqChat(messages, options = {}) {
  const apiKey = process.env.GROQ_API_KEY;

  if (!apiKey || apiKey.trim() === '' || apiKey.includes('your_groq_api_key_here')) {
    return {
      text: "سلام! من BIGI GPT هستم. کلید GROQ_API_KEY هنوز در متغیرهای محیطی Render یا سرور Backend تنظیم نشده است.\n\nبرای فعال‌سازی پاسخ‌های زنده هوش مصنوعی:\n1. وارد داشبورد Render شوید\n2. در بخش Environment Variables کلید GROQ_API_KEY خود را از console.groq.com وارد کنید.\n3. پس از ذخیره، پاسخ‌ها توسط مدل Groq تولید خواهند شد.",
      model: "system-guide",
      usage: null
    };
  }

  const model = options.model || DEFAULT_CHAT_MODEL;
  const temperature = options.temperature !== undefined ? options.temperature : 0.7;
  const max_tokens = options.max_tokens || 2048;

  const requestBody = JSON.stringify({
    model,
    messages,
    temperature,
    max_tokens
  });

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
      timeout: GROQ_TIMEOUT_MS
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
            const reply = parsed.choices?.[0]?.message?.content || 'پاسخی از مدل هوش مصنوعی دریافت نشد.';
            resolve({
              text: reply,
              model: parsed.model || model,
              usage: parsed.usage || null
            });
          } else {
            // Log safely on server without exposing API key
            const rawErrMsg = parsed.error?.message || `Groq status ${res.statusCode}`;
            console.error(`[Groq Error ${res.statusCode}]:`, rawErrMsg.replace(/gsk_[a-zA-Z0-9_-]+/g, '[REDACTED]'));

            let sanitizedMessage;
            if (res.statusCode === 429) {
              sanitizedMessage = 'سرویس هوش مصنوعی در حال حاضر شلوغ است (Rate Limit). لطفاً چند لحظه بعد مجدداً امتحان کنید.';
            } else if (res.statusCode === 401 || res.statusCode === 403) {
              sanitizedMessage = 'کلید دسترسی هوش مصنوعی در تنظیمات سرور نیازمند بررسی است.';
            } else if (res.statusCode >= 500) {
              sanitizedMessage = 'سرویس‌دهنده هوش مصنوعی موقتاً با اختلال مواجه شده است. لطفاً دقایقی دیگر تلاش کنید.';
            } else {
              sanitizedMessage = 'در حال حاضر امکان دریافت پاسخ از هوش مصنوعی میسر نیست. لطفاً مجدداً تلاش کنید.';
            }

            const error = new Error(sanitizedMessage);
            error.statusCode = res.statusCode >= 500 ? 502 : res.statusCode;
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
      console.error(`[Groq Timeout]: Request timed out after ${GROQ_TIMEOUT_MS}ms`);
      const error = new Error('زمان انتظار برای دریافت پاسخ هوش مصنوعی به پایان رسید (Timeout).');
      error.statusCode = 504;
      reject(error);
    });

    req.write(requestBody);
    req.end();
  });
}

/**
 * Image Analysis using Groq Vision Model
 */
async function analyzeImageWithGroq({ imageBase64, mimeType, prompt }) {
  const userPrompt = prompt || 'لطفاً این تصویر را با دقت و به زبان فارسی تحلیل و توصیف کن.';
  const mediaType = mimeType || 'image/jpeg';
  const cleanBase64 = imageBase64.replace(/^data:image\/[a-z]+;base64,/, '');
  const dataUrl = `data:${mediaType};base64,${cleanBase64}`;

  const messages = [
    {
      role: 'system',
      content: DEFAULT_SYSTEM_PROMPT
    },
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

  return callGroqChat(messages, { model: DEFAULT_VISION_MODEL });
}

module.exports = {
  callGroqChat,
  analyzeImageWithGroq,
  DEFAULT_CHAT_MODEL,
  DEFAULT_VISION_MODEL,
  DEFAULT_SYSTEM_PROMPT
};
