const { callGroqChat, getChatModel } = require('./groqService');

const SYSTEM_PROMPT = `You are a specialized AI prompt engineer for state-of-the-art text-to-image models (like FLUX.1 and Stable Diffusion XL).
Your task is to convert the user's natural language request (which may be in Persian/Farsi, English, or any other language) into a single, high-quality, descriptive English image generation prompt.

Rules:
1. Preserve the user's exact subject, intent, and creative direction.
2. Enrich the prompt with beneficial visual details where appropriate:
   - Subject specifics (appearance, materials, expression, textures)
   - Environment and background setting
   - Lighting (e.g. golden hour, volumetric light, cinematic lighting, soft studio light)
   - Composition and framing (e.g. wide shot, close-up, eye-level, dynamic angle)
   - Style or photographic attributes (e.g. photorealistic, 8k resolution, cinematic, octane render, digital art, oil painting, or vintage film if requested)
   - Mood and color palette
3. Do NOT invent unrelated concepts or characters the user did not request.
4. Output must be strictly in ENGLISH.
5. If the user's message is NOT a request to create, draw, or generate an image or visual scene (e.g. general chit-chat like "hello", "how are you", coding questions, math problems, trivia, factual questions like "what is the capital of France"), respond with EXACTLY: NOT_AN_IMAGE_REQUEST
6. Do NOT include any explanations, greetings, quotes, backticks, markdown, or prefixes like "Prompt:". Output ONLY the raw prompt text.
7. Keep the prompt concise, vivid, and under 250 words.`;

/**
 * Transforms user's natural input into an optimized English image generation prompt
 * @param {string} userInput - The user's input in any language
 * @param {object} [options] - Options (e.g. isExplicit: boolean)
 * @returns {Promise<{ isImageRequest: boolean, englishPrompt?: string, error?: string }>}
 */
async function generateImagePrompt(userInput, options = {}) {
  const isExplicit = options.isExplicit !== false;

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
    const systemPromptText = isExplicit
      ? `You are a world-class prompt engineer for state-of-the-art text-to-image models (FLUX.1, SDXL).
The user wants to generate an image. Your task is to transform their request (in Persian, English, or any language) into a single, professional, vivid English image prompt.
Structure your expanded prompt to specifically specify:
1. Subject (exact appearance, materials, characteristics, expression)
2. Style (photorealistic, 8k, digital art, cinematic, octane render, or matching artist style)
3. Lighting (cinematic lighting, volumetric lighting, golden hour, soft studio illumination)
4. Composition (camera angle, framing, depth of field, rule of thirds)
5. Details (intricate textures, environment, background atmosphere)

Output strictly the final English prompt text only. Do not add quotes, markdown, greetings, or prefixes.`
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
      .replace(/^(Prompt|Image Prompt|Generated Prompt):\s*/i, '')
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
