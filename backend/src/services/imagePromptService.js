const { callGroqChat, getChatModel } = require('./groqService');

const SYSTEM_PROMPT = `You are a specialized AI prompt engineer for state-of-the-art text-to-image models (FLUX.1, SDXL).
Your task is to convert the user's natural language request (in Persian/Farsi, English, or any language) into a single, high-quality, descriptive English image generation prompt.

MANDATORY RULES:
1. Preserve the user's exact intent and core direction without dropping any user-specified requirement.
2. Specifically capture and express:
   - Main subject (exact appearance, materials, characteristics, expression)
   - Exact count of objects or people (e.g. one, two, a group of three)
   - Physical appearance & visual traits
   - Colors and color palette
   - Clothing, attire, and accessories (if any person/character)
   - Background, setting, and environment
   - Art style (photorealistic, 8k, digital art, cinematic, oil painting, anime, etc.)
   - Camera angle (eye-level, wide shot, close-up, low-angle, top-down)
   - Composition and framing
   - Lighting (golden hour, volumetric rays, cinematic lighting, studio illumination)
   - Specific details requested by the user
   - Aspect ratio or dimensions if mentioned by the user (e.g., 16:9 widescreen, 1:1 square, 9:16 portrait)
3. Do NOT omit any important detail specified by the user.
4. Do NOT add new details that contradict the user's request.
5. Output must be strictly in ENGLISH.
6. The output must contain ONLY the final English visual prompt text. Do NOT include greetings, conversational intros, explanations, quotation marks, or prefixes like "Prompt:".
7. If the user message is purely conversational chit-chat with no visual creation intent (e.g. "سلام", "پایتون چیست؟", "یک شعر بنویس"), reply with EXACTLY: NOT_AN_IMAGE_REQUEST`;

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
      temperature: 0.6,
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
        englishPrompt: cleanInput
      };
    }

    if (rawText.toUpperCase().includes('NOT_AN_IMAGE_REQUEST')) {
      return {
        isImageRequest: false,
        error: 'درخواست ارسالی مربوط به تولید تصویر نمی‌باشد. لطفاً تصویری که مد نظر دارید را توصیف کنید.'
      };
    }

    if (!rawText || rawText.length === 0) {
      // Fallback to original input if Groq returned empty
      return {
        isImageRequest: true,
        englishPrompt: cleanInput
      };
    }

    return {
      isImageRequest: true,
      englishPrompt: rawText
    };
  } catch (error) {
    console.warn('[ImagePromptService] Groq prompt enhancement failed, using sanitized input:', error.message);
    // If Groq service temporarily failed or is unconfigured, fallback gracefully to original input
    return {
      isImageRequest: true,
      englishPrompt: cleanInput
    };
  }
}

module.exports = {
  generateImagePrompt
};
