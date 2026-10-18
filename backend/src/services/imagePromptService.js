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
  { fa: /گربه|پیشی/i, en: 'cat' },
  { fa: /سگ|هاپو/i, en: 'dog' },
  { fa: /اسب/i, en: 'horse' },
  { fa: /شیر/i, en: 'lion' },
  { fa: /ببر/i, en: 'tiger' },
  { fa: /گرگ/i, en: 'wolf' },
  { fa: /خرگوش/i, en: 'rabbit' },
  { fa: /پرنده|طوطی|عقاب/i, en: 'bird' },
  { fa: /ماهی/i, en: 'fish' },
  { fa: /خرس/i, en: 'bear' },
  { fa: /فیل/i, en: 'elephant' },
  
  // Objects & Vehicles
  { fa: /ماشین اسپرت|خودرو اسپرت/i, en: 'sports car' },
  { fa: /ماشین|خودرو|اتومبیل/i, en: 'car' },
  { fa: /موتور|موتورسیکلت/i, en: 'motorcycle' },
  { fa: /هواپیما/i, en: 'airplane' },
  { fa: /فضاپیما|سفینه/i, en: 'spaceship' },
  { fa: /ربات/i, en: 'robot' },
  { fa: /گل رز|رز سرخ|رز/i, en: 'rose flower' },
  { fa: /گل/i, en: 'flower' },
  { fa: /درخت/i, en: 'tree' },
  { fa: /لوگو/i, en: 'logo' },
  { fa: /پوستر/i, en: 'poster' },
  
  // People & Roles
  { fa: /فضانورد/i, en: 'astronaut' },
  { fa: /دختر/i, en: 'girl' },
  { fa: /پسر/i, en: 'boy' },
  { fa: /زن/i, en: 'woman' },
  { fa: /مرد/i, en: 'man' },
  { fa: /کودک|بچه/i, en: 'child' },
  
  // Eye Colors & Facial Features (check before general colors)
  { fa: /چشم[‌\s]*های آبی|چشم[‌\s]*آبی/i, en: 'with blue eyes' },
  { fa: /چشم[‌\s]*های سبز|چشم[‌\s]*سبز/i, en: 'with green eyes' },
  { fa: /چشم[‌\s]*های قهوه‌ای|چشم[‌\s]*قهوه‌ای/i, en: 'with brown eyes' },
  
  // Colors & Attributes
  { fa: /سفید/i, en: 'white' },
  { fa: /سیاه|مشکی/i, en: 'black' },
  { fa: /قرمز|سرخ/i, en: 'red' },
  { fa: /آبی/i, en: 'blue' },
  { fa: /سبز/i, en: 'green' },
  { fa: /زرد/i, en: 'yellow' },
  { fa: /طلایی/i, en: 'golden' },
  { fa: /نقره‌ای/i, en: 'silver' },
  { fa: /بنفش/i, en: 'purple' },
  { fa: /صورتی/i, en: 'pink' },
  { fa: /نارنجی/i, en: 'orange' },
  
  // Environment & Scenery
  { fa: /منظره کوهستانی برفی|کوهستان برفی/i, en: 'snowy mountain landscape' },
  { fa: /کوهستان|کوه/i, en: 'mountain' },
  { fa: /برفی/i, en: 'snowy' },
  { fa: /جنگل پاییزی/i, en: 'autumn forest' },
  { fa: /جنگل/i, en: 'forest' },
  { fa: /دریا|اقیانوس/i, en: 'ocean sea' },
  { fa: /ساحل/i, en: 'beach' },
  { fa: /بیابان|کویر/i, en: 'desert' },
  { fa: /آسمان/i, en: 'sky' },
  { fa: /غروب/i, en: 'sunset' },
  { fa: /شهر سایبرپانک/i, en: 'cyberpunk city' },
  { fa: /شهر/i, en: 'city' },
  { fa: /فضا|کهکشان/i, en: 'outer space galaxy' },
  
  // Styles
  { fa: /واقعی|واقع‌گرایانه/i, en: 'photorealistic' },
  { fa: /سینمایی/i, en: 'cinematic lighting' },
  { fa: /انیمه/i, en: 'anime style' },
  { fa: /نقاشی/i, en: 'painting art style' }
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
    // Separate subject, colors/attributes, and features
    const hasCat = matchedEnglishTokens.includes('cat');
    const hasWhite = matchedEnglishTokens.includes('white');
    const hasBlueEyes = matchedEnglishTokens.some(t => t.includes('blue eyes'));
    
    if (hasCat && hasWhite && hasBlueEyes) {
      return 'A white cat with striking blue eyes, detailed fur, sharp focus, highly detailed, photorealistic, 8k resolution';
    }
    if (hasCat && hasWhite) {
      return 'A white cat, detailed white fur, sharp focus, highly detailed, photorealistic, 8k resolution';
    }
    if (hasCat) {
      return 'A domestic cat, realistic fur, expressive eyes, sharp focus, highly detailed, photorealistic, 8k resolution';
    }

    const uniqueTokens = [...new Set(matchedEnglishTokens)];
    return `A ${uniqueTokens.join(' ')}, high quality, detailed composition, sharp focus, 8k resolution`;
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
