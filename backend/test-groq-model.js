const assert = require('assert');

// Test 1: When GROQ_MODEL is explicitly set, getChatModel() must return exactly that model
process.env.GROQ_MODEL = 'openai/gpt-oss-120b';
delete require.cache[require.resolve('./src/services/groqService')];
const groqService = require('./src/services/groqService');

assert.strictEqual(
  groqService.getChatModel(),
  'openai/gpt-oss-120b',
  'getChatModel() should return the exact value from process.env.GROQ_MODEL'
);
console.log('✅ Test 1 passed: GROQ_MODEL=openai/gpt-oss-120b successfully read from process.env.GROQ_MODEL');

// Test 2: When GROQ_MODEL is changed dynamically at runtime, getChatModel() immediately reflects the new model
process.env.GROQ_MODEL = 'custom-user-model/v1';
assert.strictEqual(
  groqService.getChatModel(),
  'custom-user-model/v1',
  'getChatModel() should dynamically reflect changed process.env.GROQ_MODEL'
);
console.log('✅ Test 2 passed: Runtime changes to process.env.GROQ_MODEL are immediately picked up without caching');

// Test 3: When GROQ_MODEL is unset or empty, getChatModel() throws a clear configuration error and DOES NOT fallback to any hardcoded model
delete process.env.GROQ_MODEL;
delete process.env.GROQ_CHAT_MODEL;

let errorThrown = false;
try {
  groqService.getChatModel();
} catch (err) {
  errorThrown = true;
  assert(
    err.message.includes('GROQ_MODEL environment variable is not configured'),
    `Expected clear error message, got: ${err.message}`
  );
  assert.strictEqual(err.statusCode, 500);
}
assert.strictEqual(errorThrown, true, 'Should throw error when GROQ_MODEL is missing');
console.log('✅ Test 3 passed: Unset GROQ_MODEL throws clear configuration error without falling back');

// Test 4: Verify no hardcoded llama-3.3-70b-versatile in groqService source
const fs = require('fs');
const path = require('path');
const groqServiceContent = fs.readFileSync(path.join(__dirname, 'src/services/groqService.js'), 'utf8');
assert(
  !groqServiceContent.includes('llama-3.3-70b-versatile'),
  'groqService.js must not contain llama-3.3-70b-versatile'
);
console.log('✅ Test 4 passed: Zero references to old model in groqService.js');

// Test 5: When GROQ_VISION_MODEL is explicitly set to qwen/qwen3.8-27b, getVisionModel() must return that model
process.env.GROQ_VISION_MODEL = 'qwen/qwen3.8-27b';
assert.strictEqual(
  groqService.getVisionModel(),
  'qwen/qwen3.8-27b',
  'getVisionModel() should return the exact value from process.env.GROQ_VISION_MODEL'
);
console.log('✅ Test 5 passed: GROQ_VISION_MODEL=qwen/qwen3.8-27b successfully read from process.env');

// Test 6: When GROQ_VISION_MODEL is unset or empty, getVisionModel() throws clear 500 configuration error
delete process.env.GROQ_VISION_MODEL;
let visionErrorThrown = false;
try {
  groqService.getVisionModel();
} catch (err) {
  visionErrorThrown = true;
  assert(
    err.message.includes('GROQ_VISION_MODEL environment variable is not configured'),
    `Expected clear vision error message, got: ${err.message}`
  );
  assert.strictEqual(err.statusCode, 500);
}
assert.strictEqual(visionErrorThrown, true, 'Should throw error when GROQ_VISION_MODEL is missing');
console.log('✅ Test 6 passed: Unset GROQ_VISION_MODEL throws clear configuration error without falling back');

// Test 7: Verify no active reference to old vision model in backend codebase
const renderYaml = fs.readFileSync(path.join(__dirname, 'render.yaml'), 'utf8');
const envExample = fs.readFileSync(path.join(__dirname, '.env.example'), 'utf8');
const readme = fs.readFileSync(path.join(__dirname, 'README.md'), 'utf8');
const oldVisionModel = 'llama-3.2-11b-vision-preview';

assert(!groqServiceContent.includes(oldVisionModel), 'groqService.js must not contain ' + oldVisionModel);
assert(!renderYaml.includes(oldVisionModel), 'render.yaml must not contain ' + oldVisionModel);
assert(!envExample.includes(oldVisionModel), '.env.example must not contain ' + oldVisionModel);
assert(!readme.includes(oldVisionModel), 'README.md must not contain ' + oldVisionModel);
console.log('✅ Test 7 passed: Zero active references to ' + oldVisionModel + ' in backend files');

// Test 8: Integration Test - analyzeImageWithGroq sends GROQ_VISION_MODEL=qwen/qwen3.8-27b to Groq API
async function runVisionIntegrationTest() {
  const https = require('https');
  const originalRequest = https.request;

  process.env.GROQ_API_KEY = 'gsk_test_api_key_for_mocking';
  process.env.GROQ_VISION_MODEL = 'qwen/qwen3.8-27b';

  let capturedRequestBody = null;
  let capturedHeaders = null;

  https.request = function (options, callback) {
    capturedHeaders = options.headers;
    const EventEmitter = require('events');
    const reqMock = new EventEmitter();
    reqMock.write = function (chunk) {
      capturedRequestBody = JSON.parse(chunk);
    };
    reqMock.end = function () {
      const resMock = new EventEmitter();
      resMock.statusCode = 200;
      callback(resMock);
      // Simulate response with <think> reasoning tokens from Qwen model
      const mockGroqResponse = {
        id: 'chatcmpl-test-vision',
        model: 'qwen/qwen3.8-27b',
        choices: [
          {
            message: {
              role: 'assistant',
              content: '<think>Analyzing image features, colors, and layout...</think>این تصویر یک گربه خانگی سفید را نشان می‌دهد.'
            }
          }
        ],
        usage: { prompt_tokens: 150, completion_tokens: 45, total_tokens: 195 }
      };
      resMock.emit('data', JSON.stringify(mockGroqResponse));
      resMock.emit('end');
    };
    reqMock.destroy = function () {};
    return reqMock;
  };

  try {
    const result = await groqService.analyzeImageWithGroq({
      imageBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      mimeType: 'image/png',
      prompt: 'این تصویر چیست؟'
    });

    // Restore original https.request
    https.request = originalRequest;

    // Validate request body sent to Groq
    assert.strictEqual(capturedRequestBody.model, 'qwen/qwen3.8-27b', 'Request model must match GROQ_VISION_MODEL');
    assert.strictEqual(capturedRequestBody.reasoning_format, 'hidden', 'Reasoning format must be hidden for Qwen');
    assert(Array.isArray(capturedRequestBody.messages), 'messages must be an array');
    assert.strictEqual(capturedRequestBody.messages[0].role, 'user', 'First message role must be user');
    assert.strictEqual(capturedRequestBody.messages[0].content[0].text, 'این تصویر چیست؟');
    assert.strictEqual(capturedRequestBody.messages[0].content[1].type, 'image_url');
    assert(capturedRequestBody.messages[0].content[1].image_url.url.startsWith('data:image/png;base64,'), 'Data URL must maintain correct MIME type');

    // Validate result extraction (thinking tags stripped)
    assert.strictEqual(result.model, 'qwen/qwen3.8-27b');
    assert.strictEqual(result.text, 'این تصویر یک گربه خانگی سفید را نشان می‌دهد.', 'Reasoning <think> tags must be cleanly stripped');
    assert(!result.text.includes('<think>'), 'Response must not contain thinking tags');
    console.log('✅ Test 8 passed: Groq Vision multimodal request correctly formatted and sent with model=qwen/qwen3.8-27b and reasoning stripped');

    console.log('\n🎉 ALL BACKEND GROQ_MODEL & GROQ_VISION_MODEL TESTS PASSED SUCCESSFULLY!');
  } catch (err) {
    https.request = originalRequest;
    console.error('❌ Test 8 failed:', err);
    process.exit(1);
  }
}

runVisionIntegrationTest();
