const assert = require('assert');
const { detectUserIntent, classifyUserIntent } = require('./src/services/intentDetectionService');
const { generateImagePrompt } = require('./src/services/imagePromptService');
const groqService = require('./src/services/groqService');

async function runTests() {
  console.log('🧪 Starting BIGI GPT Comprehensive Intent & Chat Flow Verification...');

  // Set test environment
  process.env.GROQ_MODEL = 'openai/gpt-oss-120b';

  // 1. Verify classifyUserIntent is exported and identical to detectUserIntent
  assert.strictEqual(typeof classifyUserIntent, 'function');
  assert.strictEqual(classifyUserIntent, detectUserIntent);
  console.log('✅ Test 1 Passed: classifyUserIntent is properly exported and functional.');

  // 2. Test Rule-based / Fallback intent detection with the user's exact examples
  const imageGenerationExamples = [
    'یک عکس گربه بساز',
    'برام یک تصویر از یک ماشین اسپرت قرمز بساز',
    'می‌خوام عکس یک جنگل پاییزی داشته باشم',
    'یک گربه در فضا با لباس فضانوردی طراحی کن',
    'عکس گربه می‌خوام',
    'عکس گربه میخوام',
    'تصویر یک گل رز سرخ بکش'
  ];

  for (const text of imageGenerationExamples) {
    const res = await detectUserIntent(text, false);
    assert.strictEqual(
      res.intent,
      'generate_image',
      `Expected generate_image for "${text}", but got "${res.intent}"`
    );
  }
  console.log('✅ Test 2 Passed: All image generation commands accurately classified as generate_image.');

  // 3. Test Question / Chat queries that mention image keywords but are NOT creation commands
  const chatExamples = [
    'چطور می‌توانم یک تصویر زیبا از گربه بسازم؟',
    'بهترین مدل برای تولید تصویر چیست؟',
    'گربه‌ها چه غذایی می‌خورند؟',
    'پایتون چیست؟',
    'یک شعر درباره پاییز بنویس',
    'چگونه عکس خوب بگیریم؟'
  ];

  for (const text of chatExamples) {
    const res = await detectUserIntent(text, false);
    assert.strictEqual(
      res.intent,
      'chat',
      `Expected chat for question "${text}", but got "${res.intent}"`
    );
  }
  console.log('✅ Test 3 Passed: Questions about images/models correctly classified as chat.');

  // 4. Test Persian prompt to English prompt translation pipeline
  const persianInput = 'یک گربه سفید با چشم‌های آبی که روی مبل قرمز نشسته و نور سینمایی دارد، بساز.';
  const promptResult = await generateImagePrompt(persianInput, { isExplicit: true });
  assert.strictEqual(promptResult.isImageRequest, true);
  assert(promptResult.englishPrompt && promptResult.englishPrompt.length > 0);
  console.log(`✅ Test 4 Passed: Persian input processed. Output English prompt: "${promptResult.englishPrompt}"`);

  // 5. Verify Groq call payload parameters for openai/gpt-oss-120b
  const https = require('https');
  const originalRequest = https.request;
  let capturedPayload = null;

  https.request = function (options, callback) {
    const EventEmitter = require('events');
    const reqMock = new EventEmitter();
    reqMock.write = function (chunk) {
      capturedPayload = JSON.parse(chunk);
    };
    reqMock.end = function () {
      const resMock = new EventEmitter();
      resMock.statusCode = 200;
      callback(resMock);
      resMock.emit('data', JSON.stringify({
        id: 'chatcmpl-test',
        model: 'openai/gpt-oss-120b',
        choices: [
          { message: { role: 'assistant', content: 'سلام! حال شما چطوره؟ چطور می‌توانم کمکتان کنم؟' } }
        ]
      }));
      resMock.emit('end');
    };
    reqMock.destroy = function () {};
    return reqMock;
  };

  process.env.GROQ_API_KEY = 'gsk_mock_valid_key_for_testing';
  const chatReply = await groqService.callGroqChat([
    { role: 'user', content: 'سلام' }
  ]);

  https.request = originalRequest;

  // Assertions on Groq API payload structure
  assert.strictEqual(capturedPayload.model, 'openai/gpt-oss-120b');
  assert.strictEqual(capturedPayload.max_tokens, 2048, 'Should use max_tokens on Groq');
  assert.strictEqual(capturedPayload.max_completion_tokens, undefined, 'Should NOT send max_completion_tokens to Groq');
  assert.strictEqual(capturedPayload.reasoning_format, undefined, 'Should NOT send reasoning_format to openai/gpt-oss-120b');
  assert.strictEqual(chatReply.text, 'سلام! حال شما چطوره؟ چطور می‌توانم کمکتان کنم؟');

  console.log('✅ Test 5 Passed: Groq chat payload strictly compliant without unsupported parameters.');

  // 6. Test Groq Intent Detection when Groq returns JSON mode response
  https.request = function (options, callback) {
    const EventEmitter = require('events');
    const reqMock = new EventEmitter();
    reqMock.write = function () {};
    reqMock.end = function () {
      const resMock = new EventEmitter();
      resMock.statusCode = 200;
      callback(resMock);
      resMock.emit('data', JSON.stringify({
        id: 'chatcmpl-test-intent',
        model: 'openai/gpt-oss-120b',
        choices: [
          {
            message: {
              role: 'assistant',
              content: '{"intent": "generate_image", "confidence": 0.98, "visual_prompt": "a white cat on sofa", "clarification_question": null}'
            }
          }
        ]
      }));
      resMock.emit('end');
    };
    reqMock.destroy = function () {};
    return reqMock;
  };

  const groqIntent = await detectUserIntent('برام یک نقاشی زیبا بکش', false);
  https.request = originalRequest;

  assert.strictEqual(groqIntent.intent, 'generate_image');
  assert.strictEqual(groqIntent.confidence, 0.98);
  console.log('✅ Test 6 Passed: Groq LLM JSON intent classification successfully parsed.');

  // 7. Test Groq Image Prompt Generation with English conversion
  https.request = function (options, callback) {
    const EventEmitter = require('events');
    const reqMock = new EventEmitter();
    reqMock.write = function () {};
    reqMock.end = function () {
      const resMock = new EventEmitter();
      resMock.statusCode = 200;
      callback(resMock);
      resMock.emit('data', JSON.stringify({
        id: 'chatcmpl-test-prompt',
        model: 'openai/gpt-oss-120b',
        choices: [
          {
            message: {
              role: 'assistant',
              content: 'Here is your prompt: A beautiful white cat with blue eyes sitting on a red sofa, cinematic lighting, realistic fur, detailed composition, high-quality photography.'
            }
          }
        ]
      }));
      resMock.emit('end');
    };
    reqMock.destroy = function () {};
    return reqMock;
  };

  const translatedPrompt = await generateImagePrompt(persianInput, { isExplicit: true });
  https.request = originalRequest;

  assert.strictEqual(translatedPrompt.isImageRequest, true);
  assert.strictEqual(
    translatedPrompt.englishPrompt,
    'A beautiful white cat with blue eyes sitting on a red sofa, cinematic lighting, realistic fur, detailed composition, high-quality photography.',
    'Prefixes like "Here is your prompt:" must be completely stripped'
  );
  console.log('✅ Test 7 Passed: Groq translated Persian request to clean English prompt without conversational prefixes.');

  console.log('\n🎉 ALL INTENT AND CHAT FLOW TESTS COMPLETED SUCCESSFULLY!');
}

runTests().catch(err => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
