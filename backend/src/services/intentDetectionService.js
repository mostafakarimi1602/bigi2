const { callGroqChat, getChatModel } = require('./groqService');

const INTENT_CLASSIFICATION_SYSTEM_PROMPT = `You are the core intent classification engine for BIGI GPT.
Analyze the user message (which may be in Persian, English, or any language) and classify the user's intent into EXACTLY ONE of the following categories:

1. "chat": The user wants a standard text conversation, factual answer, explanation, advice, programming code, story, math help, greeting, or is asking a question ABOUT images/models/how-to.
   CRITICAL EXAMPLES:
   - "چطور میتوانم یک تصویر زیبا از گربه بسازم؟" -> chat (User is asking a HOW-TO question, seeking advice, NOT commanding image creation)
   - "بهترین مدل برای تولید تصویر چیست؟" -> chat (Informational question about AI models)
   - "گربه‌ها چه غذایی می‌خورند؟" -> chat (General question)
   - "پایتون چیست؟" -> chat
   - "یک شعر درباره پاییز بنویس" -> chat (Requests to write poems/stories/code are chat)
   - "یک پرامپت خوب برای عکس جنگل به من بده" -> chat (Prompt advice is chat)

2. "generate_image": The user explicitly commands, requests, or asks the AI to CREATE, DRAW, RENDER, or DESIGN a new visual image/artwork right now.
   CRITICAL EXAMPLES:
   - "یک عکس گربه بساز" -> generate_image
   - "برام یک تصویر از یک ماشین اسپرت قرمز بساز" -> generate_image
   - "میخوام عکس یک جنگل پاییزی داشته باشم" -> generate_image
   - "یک گربه در فضا با لباس فضانوردی طراحی کن" -> generate_image
   - "عکس گربه میخوام" -> generate_image
   - "تصویر یک گل رز سرخ بکش" -> generate_image
   - "Draw a cyberpunk city at night" -> generate_image
   - "یک لوگو برای شرکت فناوری طراحی کن" -> generate_image

3. "analyze_image": The user is asking to analyze, describe, or query an image/photo.
   Examples:
   - "این عکس چه چیزی را نشان می‌دهد؟" -> analyze_image
   - "توی این تصویر چی نوشته؟" -> analyze_image
   - "این عکس را به دقت تحلیل کن" -> analyze_image

4. "edit_image": The user is asking to modify, adjust, edit, alter colors, change background, or manipulate an existing image.
   Examples:
   - "پس‌زمینه این عکس را عوض کن" -> edit_image
   - "رنگ ماشین را به آبی تغییر بده" -> edit_image
   - "این شخص را از عکس حذف کن" -> edit_image

5. "ambiguous": The request is completely vague or just one meaningless word.
   Examples:
   - "عکس؟" -> ambiguous

Output MUST be a single raw JSON object (no markdown formatting, no backticks):
{
  "intent": "chat" | "generate_image" | "analyze_image" | "edit_image" | "ambiguous",
  "confidence": number between 0 and 1,
  "visual_prompt": string or null,
  "clarification_question": string or null
}`;

/**
 * Detects / classifies the user's intent using the Groq text model.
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
  const lower = cleanText.toLowerCase();

  // If an image is attached and the text asks to edit it:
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

  // Pre-filter: Clear questions about image generation or informational queries are CHAT
  const isQuestion = cleanText.includes('چطور') || cleanText.includes('چگونه') ||
                     cleanText.includes('چیست') || cleanText.includes('چیه') ||
                     cleanText.includes('آیا') || cleanText.includes('کدام') ||
                     cleanText.includes('چرا') || cleanText.endsWith('؟') || cleanText.endsWith('?') ||
                     cleanText.includes('راهنمایی') || cleanText.includes('آموزش') ||
                     cleanText.includes('بهترین مدل') || cleanText.includes('توضیح بده');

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
      max_tokens: 250
    });

    const rawResponse = (response.text || '').trim();

    // If Groq API key is unconfigured and returns placeholder guide
    if (response.model === 'system-guide' || rawResponse.includes('GROQ_API_KEY')) {
      return getRuleBasedIntent(cleanText, isQuestion);
    }

    // Extract JSON object safely even if wrapped with text or markdown
    const jsonMatch = rawResponse.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      return getRuleBasedIntent(cleanText, isQuestion);
    }

    const parsed = JSON.parse(jsonMatch[0]);
    const validIntents = ['chat', 'generate_image', 'analyze_image', 'edit_image', 'ambiguous'];
    let detectedIntent = validIntents.includes(parsed.intent) ? parsed.intent : 'chat';

    // Safety guard: questions must never be falsely marked as generate_image
    if (detectedIntent === 'generate_image' && isQuestion) {
      detectedIntent = 'chat';
    }

    return {
      intent: detectedIntent,
      confidence: typeof parsed.confidence === 'number' ? parsed.confidence : 0.9,
      visualPrompt: parsed.visual_prompt || cleanText,
      clarificationQuestion: parsed.clarification_question || null
    };
  } catch (error) {
    console.warn('[IntentDetectionService] Groq intent classification error, using high-precision fallback:', error.message);
    return getRuleBasedIntent(cleanText, isQuestion);
  }
}

/**
 * High precision rule-based fallback when Groq is unreachable.
 * Never misclassifies informational questions as image generation.
 */
function getRuleBasedIntent(cleanText, isQuestion) {
  const lower = cleanText.toLowerCase();

  // If it's a question or informational inquiry, it's CHAT
  if (isQuestion) {
    return {
      intent: 'chat',
      confidence: 0.9,
      visualPrompt: null,
      clarificationQuestion: null
    };
  }

  // Explicit creation commands without being a question
  const hasVisualTerm =
    cleanText.includes('عکس') ||
    cleanText.includes('تصویر') ||
    cleanText.includes('پوستر') ||
    cleanText.includes('لوگو') ||
    cleanText.includes('نقاشی') ||
    cleanText.includes('طرح');

  const hasCreationVerb =
    cleanText.includes('بساز') ||
    cleanText.includes('بکش') ||
    cleanText.includes('طراحی کن') ||
    cleanText.includes('تولید کن') ||
    cleanText.includes('داشته باشم') ||
    cleanText.includes('می‌خوام') ||
    cleanText.includes('میخوام') ||
    cleanText.includes('خلق کن') ||
    cleanText.includes('رندر کن');

  const isExplicitGen =
    (hasVisualTerm && hasCreationVerb) ||
    cleanText.endsWith('بساز') ||
    cleanText.endsWith('بکش') ||
    cleanText.endsWith('طراحی کن') ||
    cleanText.endsWith('تولید کن') ||
    lower.startsWith('draw ') ||
    lower.startsWith('generate image') ||
    lower.startsWith('create image') ||
    lower.startsWith('paint ');

  if (isExplicitGen) {
    return {
      intent: 'generate_image',
      confidence: 0.85,
      visualPrompt: cleanText,
      clarificationQuestion: null
    };
  }

  if (cleanText.includes('تحلیل') && (cleanText.includes('عکس') || cleanText.includes('تصویر'))) {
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

// Export both names for backwards compatibility and explicit naming
module.exports = {
  detectUserIntent,
  classifyUserIntent: detectUserIntent,
  INTENT_CLASSIFICATION_SYSTEM_PROMPT
};
