const { callGroqChat, getChatModel } = require('./groqService');

const SYSTEM_PROMPT = `You are an expert AI prompt engineer specializing in text-to-image models (FLUX.1-schnell, SDXL).
Your task is to convert the user's natural language request (in Persian/Farsi, English, or any language) into a single, high-quality, highly accurate English image generation prompt.

STRICT MANDATORY RULES:
1. Exact Subject Preservation: The core subject requested by the user MUST be preserved with 100% fidelity. Never replace, omit, or alter the subject (e.g., if the user requests a cat, NEVER generate a flower, dog, human, or car).
2. Exact Subject Count: Keep the exact count of subjects requested (e.g., single/one cat, two cars, three people).
3. Explicit Attributes & Colors: Preserve all user-specified colors, textures, materials, and traits (e.g., "white cat with blue eyes", "red sports car").
4. Background & Setting: The background and environment must accurately reflect what the user asked for (e.g., "on a red couch", "snowy mountain", "cyberpunk street").
5. Art Style & Lighting: Match the requested style and lighting (photorealistic, 8k, cinematic lighting, anime, digital art, studio shot).
6. No Unsolicited Subjects: Do NOT add new dominant subjects that the user did not request.
7. Concise for Short Requests: For short requests like "یک گربه بساز" (make a cat), do NOT overload with unnecessary conflicting details; provide a clean, focused, high-quality prompt for that subject.
8. Output Format: Strictly output ONLY the final English prompt string. Never output conversational responses, greetings, explanations, markdown code fences, or prefixes like "Prompt:".

FEW-SHOT EXAMPLES:
User: "یک گربه سفید با چشم‌های آبی بساز"
Output: A single white cat with blue eyes, realistic fur, clearly visible feline features, detailed composition.

User: "یک گربه بساز"
Output: A beautiful domestic cat, detailed fur, expressive eyes, realistic lighting, sharp focus.

User: "یک ماشین قرمز اسپرت طراحی کن"
Output: A sleek red modern sports car, aerodynamic curves, glossy paint, dynamic reflections, cinematic lighting.

User: "یک منظره کوهستانی برفی بساز"
Output: A majestic snowy mountain landscape, snow-capped rocky peaks, cold crisp atmosphere, dramatic natural lighting, 8k landscape photography.

User: "چطور می‌توانم تصویر گربه بسازم؟"
Output: NOT_AN_IMAGE_REQUEST

User: "بهترین مدل هوش مصنوعی برای ساخت عکس چیست؟"
Output: NOT_AN_IMAGE_REQUEST`;

// Dictionary for robust offline/fallback Persian to English subject & attribute translation
const FA_EN_TERMS = [
  // Animals
  { fa: /گربه|پیشی/g, en: 'cat' },
  { fa: /سگ|هاپو/g, en: 'dog' },
  { fa: /اسب/g, en: 'horse' },
  { fa: /شیر/g, en: 'lion' },
  { fa: /ببر/g, en: 'tiger' },
  { fa: /گرگ/g, en: 'wolf' },
  { fa: /خرگوش/g, en: 'rabbit' },
  { fa: /پرنده|طوطی|عقاب/g, en: 'bird' },
  { fa: /ماهی/g, en: 'fish' },
  { fa: /خرس/g, en: 'bear' },
  { fa: /فیل/g, en: 'elephant' },
  
  // Objects & Vehicles
  { fa: /ماشین اسپرت|خودرو اسپرت/g, en: 'sports car' },
  { fa: /ماشین|خودرو|اتومبیل/g, en: 'car' },
  { fa: /موتور|موتورسیکلت/g, en: 'motorcycle' },
  { fa: /هواپیما/g, en: 'airplane' },
  { fa: /فضاپیما|سفینه/g, en: 'spaceship' },
  { fa: /ربات/g, en: 'robot' },
  { fa: /گل رز|رز سرخ|رز/g, en: 'rose flower' },
  { fa: /گل/g, en: 'flower' },
  { fa: /درخت/g, en: 'tree' },
  { fa: /لوگو/g, en: 'logo' },
  { fa: /پوستر/g, en: 'poster' },
  
  // People & Roles
  { fa: /فضانورد/g, en: 'astronaut' },
  { fa: /دختر/g, en: 'girl' },
  { fa: /پسر/g, en: 'boy' },
  { fa: /زن/g, en: 'woman' },
  { fa: /مرد/g, en: 'man' },
  { fa: /کودک|بچه/g, en: 'child' },
  
  // Colors & Attributes
  { fa: /سفید/g, en: 'white' },
  { fa: /سیاه|مشکی/g, en: 'black' },
  { fa: /قرمز|سرخ/g, en: 'red' },
  { fa: /آبی/g, en: 'blue' },
  { fa: /سبز/g, en: 'green' },
  { fa: /زرد/g, en: 'yellow' },
  { fa: /طلایی/g, en: 'golden' },
  { fa: /نقره‌ای/g, en: 'silver' },
  { fa: /بنفش/g, en: 'purple' },
  { fa: /صورتی/g, en: 'pink' },
  { fa: /نارنجی/g, en: 'orange' },
  { fa: /چشم‌های آبی|چشم آبی/g, en: 'blue eyes' },
  { fa: /چشم‌های سبز|چشم سبز/g, en: 'green eyes' },
  { fa: /چشم‌های قهوه‌ای|چشم قهوه‌ای/g, en: 'brown eyes' },
  
  // Environment & Scenery
  { fa: /منظره کوهستانی برفی|کوهستان برفی/g, en: 'snowy mountain landscape' },
  { fa: /کوهستان|کوه/g, en: 'mountain' },
  { fa: /برفی/g, en: 'snowy' },
  { fa: /جنگل پاییزی/g, en: 'autumn forest' },
  { fa: /جنگل/g, en: 'forest' },
  { fa: /دریا|اقیانوس/g, en: 'ocean sea' },
  { fa: /ساحل/g, en: 'beach' },
  { fa: /بیابان|کویر/g, en: 'desert' },
  { fa: /آسمان/g, en: 'sky' },
  { fa: /غروب/g, en: 'sunset' },
  { fa: /شهر سایبرپانک/g, en: 'cyberpunk city' },
  { fa: /شهر/g, en: 'city' },
  { fa: /فضا|کهکشان/g, en: 'outer space galaxy' },
  
  // Styles
  { fa: /واقعی|واقع‌گرایانه/g, en: 'photorealistic' },
  { fa: /سینمایی/g, en: 'cinematic lighting' },
  { fa: /انیمه/g, en: 'anime style' },
  { fa: /نقاشی/g, en: 'painting art style' }
];

/**
 * Builds a clean, reliable English prompt from Persian input when Groq is unavailable
 */
function buildEnglishFallbackPrompt(faText) {
  let matchedEnglishTokens = [];
  let workingText = faText.toLowerCase();

  // Strip common command phrases
  workingText = workingText
    .replace(/یک\s+/g, 'a ')
    .replace(/(بساز|بکش|طراحی کن|تولید کن|خلق کن|رندر کن|می‌خوام|میخوام|برام|تصویر|عکس|طرح)/gi, '')
    .trim();

  for (const { fa, en } of FA_EN_TERMS) {
    if (fa.test(workingText)) {
      matchedEnglishTokens.push(en);
    }
  }

  if (matchedEnglishTokens.length > 0) {
    const uniqueTokens = [...new Set(matchedEnglishTokens)];
    return `${uniqueTokens.join(' ')}, high quality, detailed composition, sharp focus, 8k resolution`;
  }

  // If input was already English or no direct match found
  const isAscii = /^[\x00-\x7F]+$/.test(workingText);
  if (isAscii && workingText.length > 2) {
    return `${workingText}, high quality, detailed render`;
  }

  return 'A high quality, beautifully composed, detailed artistic image';
}

/**
 * Transforms user's natural input into an optimized English image generation prompt
 * @param {string} userInput - The user's input in any language
 * @param {object} [options] - Options (e.g. isExplicit: boolean, isEdit: boolean)
 * @returns {Promise<{ isImageRequest: boolean, englishPrompt?: string, error?: string }>}
 */
async function generateImagePrompt(userInput, options = {}) {
  const isExplicit = options.isExplicit !== false;
  const isEdit = options.isEdit === true;

  if (!userInput || typeof userInput !== 'string' || userInput.trim().length === 0) {
    return {
      isImageRequest: false,
      error: 'متن درخواستی جهت ساخت تصویر خالی می‌باشد.'
    };
  }

  const cleanInput = userInput.trim();

  // If input is purely punctuation or very short non-descriptive tokens
  if (cleanInput.length < 2) {
    return {
      isImageRequest: false,
      error: 'لطفاً توصیف کامل‌تری از تصویر مورد نظر خود وارد کنید.'
    };
  }

  try {
    const chatModel = getChatModel();
    const systemPromptText = isEdit
      ? `You are an expert prompt engineer specializing in image editing descriptions.
The user wants to edit/modify an existing image (in Persian or English).
Transform their edit request into a precise English description of the modified image:
- Clearly state the desired modification (e.g. changing background, altering colors, adding/removing objects, modifying lighting).
- Keep all other original visual elements intact without changing them.
- Output ONLY the final English descriptive prompt text.`
      : SYSTEM_PROMPT;

    const messages = [
      { role: 'system', content: systemPromptText },
      { role: 'user', content: cleanInput }
    ];

    const response = await callGroqChat(messages, {
      model: chatModel,
      temperature: 0.3,
      max_tokens: 300
    });

    let rawText = response.text ? response.text.trim() : '';

    // Strip quotation marks, markdown wrappers, or common prefixes
    rawText = rawText
      .replace(/^```[a-z]*\s*/i, '')
      .replace(/\s*```$/i, '')
      .replace(/^"(.*)"$/s, '$1')
      .replace(/^'(.*)'$/s, '$1')
      .replace(/^(Here is your prompt|Here's your prompt|Here is the prompt|Here's the prompt|Prompt|Image Prompt|Generated Prompt|English Prompt):\s*/i, '')
      .trim();

    // If Groq API key is unconfigured and returns the system-guide placeholder
    if (response.model === 'system-guide' || rawText.includes('GROQ_API_KEY')) {
      return {
        isImageRequest: true,
        englishPrompt: buildEnglishFallbackPrompt(cleanInput)
      };
    }

    if (rawText.toUpperCase().includes('NOT_AN_IMAGE_REQUEST')) {
      return {
        isImageRequest: false,
        error: 'درخواست ارسالی مربوط به تولید تصویر نمی‌باشد. لطفاً تصویری که مد نظر دارید را توصیف کنید.'
      };
    }

    if (!rawText || rawText.length === 0) {
      // Fallback to English dictionary translation
      return {
        isImageRequest: true,
        englishPrompt: buildEnglishFallbackPrompt(cleanInput)
      };
    }

    // Safety check: ensure rawText doesn't contain Persian characters (Cloudflare requires English)
    const containsPersian = /[\u0600-\u06FF]/.test(rawText);
    const finalPrompt = containsPersian ? buildEnglishFallbackPrompt(cleanInput) : rawText;

    return {
      isImageRequest: true,
      englishPrompt: finalPrompt
    };
  } catch (error) {
    console.warn('[ImagePromptService] Groq prompt enhancement failed, using dictionary English translation:', error.message);
    // Never send raw Persian text to Cloudflare; use reliable translation dictionary
    return {
      isImageRequest: true,
      englishPrompt: buildEnglishFallbackPrompt(cleanInput)
    };
  }
}

module.exports = {
  generateImagePrompt,
  buildEnglishFallbackPrompt
};
