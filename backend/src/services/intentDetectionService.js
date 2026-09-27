const { callGroqChat, getChatModel } = require('./groqService');

const INTENT_CLASSIFICATION_SYSTEM_PROMPT = `You are the core intent classification engine for BIGI GPT.
Analyze the user message (which may be in Persian, English, or any language) and classify the user's intent into EXACTLY ONE of the following categories:

1. "chat": The user wants a standard text conversation, factual answer, explanation, programming code, story, math help, greeting, or conversational reply.
   Examples:
   - "سلام چطوری؟" -> chat
   - "پایتون چیست؟" -> chat
   - "یک شعر درباره پاییز بنویس" -> chat
   - "راهنمایی برای سفر به شیراز" -> chat
   IMPORTANT: Requests to write poems, stories, code, or essays are "chat", NOT image generation.

2. "generate_image": The user explicitly requests to generate, create, draw, design, or render a NEW visual image, photo, painting, or artwork.
   Examples:
   - "یک گربه فضانورد بساز" -> generate_image
   - "عکس یک باغ پر از گل بکش" -> generate_image
   - "تصویر یک ماشین اسپرت مدرن در شب" -> generate_image
   - "Draw a cyberpunk city" -> generate_image
   - "یک لوگو برای شرکت طراحی کن" -> generate_image

3. "analyze_image": The user is asking about, querying, or asking to analyze or describe an image/photo.
   Examples:
   - "این عکس چه چیزی را نشان می‌دهد؟" -> analyze_image
   - "توی این تصویر چی نوشته؟" -> analyze_image
   - "این عکس را تحلیل کن" -> analyze_image

4. "edit_image": The user is asking to modify, adjust, edit, alter colors, change background, or manipulate an image.
   Examples:
   - "پس‌زمینه این عکس را عوض کن" -> edit_image
   - "رنگ ماشین را به قرمز تغییر بده" -> edit_image
   - "این شیء را از تصویر حذف کن" -> edit_image

5. "ambiguous": The request is vague, incomplete, or ambiguous so it cannot be determined with certainty.
   Examples:
   - "تصویر" -> ambiguous
   - "عکس؟" -> ambiguous

Output MUST be a single raw JSON object (without markdown, backticks, or explanation):
{
  "intent": "chat" | "generate_image" | "analyze_image" | "edit_image" | "ambiguous",
  "confidence": number between 0 and 1,
  "visual_prompt": string or null (the extracted visual prompt if generate_image or edit_image),
  "clarification_question": string or null (polite question in Persian if ambiguous, otherwise null)
}`;

/**
 * Detects the user's intent using the Groq text model.
 * @param {string} text - User's input text
 * @param {boolean} hasAttachedImage - Whether user uploaded/attached an image
 * @returns {Promise<{ intent: string, confidence: number, visualPrompt?: string, clarificationQuestion?: string }>}
 */
async function detectUserIntent(text, hasAttachedImage = false) {
  if (!text || typeof text !== 'string' || text.trim().length === 0) {
    if (hasAttachedImage) {
      return {
        intent: 'analyze_image',
        confidence: 1.0,
        visualPrompt: null,
        clarificationQuestion: null
      };
    }
    return {
      intent: 'chat',
      confidence: 1.0,
      visualPrompt: null,
      clarificationQuestion: null
    };
  }

  const cleanText = text.trim();

  // If an image is attached and the text asks to edit it:
  const lower = cleanText.toLowerCase();
  const isEditFarsi = cleanText.includes('عوض کن') || cleanText.includes('تغییر بده') ||
                      cleanText.includes('ویرایش') || cleanText.includes('حذف کن') ||
                      cleanText.includes('اضافه کن') || cleanText.includes('رنگش را');

  if (hasAttachedImage && isEditFarsi) {
    return {
      intent: 'edit_image',
      confidence: 0.95,
      visualPrompt: cleanText,
      clarificationQuestion: null
    };
  }

  if (hasAttachedImage && !isEditFarsi) {
    return {
      intent: 'analyze_image',
      confidence: 0.95,
      visualPrompt: cleanText,
      clarificationQuestion: null
    };
  }

  // Use Groq text model for intelligent intent detection
  try {
    const chatModel = getChatModel();
    const messages = [
      { role: 'system', content: INTENT_CLASSIFICATION_SYSTEM_PROMPT },
      { role: 'user', content: cleanText }
    ];

    const response = await callGroqChat(messages, {
      model: chatModel,
      temperature: 0.1,
      max_tokens: 150
    });

    const rawResponse = (response.text || '').trim();

    // Clean JSON markdown fences if present
    const cleanedJson = rawResponse
      .replace(/^```[a-z]*\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();

    const parsed = JSON.parse(cleanedJson);
    const validIntents = ['chat', 'generate_image', 'analyze_image', 'edit_image', 'ambiguous'];
    const detectedIntent = validIntents.includes(parsed.intent) ? parsed.intent : 'chat';

    return {
      intent: detectedIntent,
      confidence: typeof parsed.confidence === 'number' ? parsed.confidence : 0.9,
      visualPrompt: parsed.visual_prompt || cleanText,
      clarificationQuestion: parsed.clarification_question || null
    };
  } catch (error) {
    console.warn('[IntentDetectionService] Groq intent detection failed, falling back to rule-based:', error.message);

    // High precision fallback rules
    const isExplicitGen = cleanText.endsWith('بساز') || cleanText.endsWith('بکش') || cleanText.endsWith('طراحی کن') ||
      cleanText.startsWith('تصویر ') || cleanText.startsWith('عکس ') || cleanText.startsWith('نقاشی ') ||
      cleanText.includes('تصویر بساز') || cleanText.includes('عکس بساز') ||
      lower.startsWith('draw ') || lower.startsWith('generate image') || lower.startsWith('paint ');

    if (isExplicitGen) {
      return {
        intent: 'generate_image',
        confidence: 0.85,
        visualPrompt: cleanText,
        clarificationQuestion: null
      };
    }

    if (cleanText.includes('تحلیل') && cleanText.includes('عکس')) {
      return {
        intent: 'analyze_image',
        confidence: 0.8,
        visualPrompt: cleanText,
        clarificationQuestion: 'لطفاً تصویری که مد نظر دارید را ارسال فرمایید تا آن را تحلیل کنم.'
      };
    }

    return {
      intent: 'chat',
      confidence: 0.8,
      visualPrompt: null,
      clarificationQuestion: null
    };
  }
}

module.exports = {
  detectUserIntent,
  INTENT_CLASSIFICATION_SYSTEM_PROMPT
};
