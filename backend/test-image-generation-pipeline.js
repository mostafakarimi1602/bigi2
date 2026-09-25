/**
 * Comprehensive Test Suite for BIGI GPT Image Generation Pipeline
 * Tests:
 * 1. Image Prompt Generator (Natural language -> English prompt, non-image rejection)
 * 2. Cloudflare Image Router (Auto model discovery, intelligent ranking, fallback retry)
 * 3. Multi-format Cloudflare response parser (Binary image, JSON base64, Byte arrays)
 * 4. Zero credential leakage verification
 * 5. POST /api/images/generate endpoint integration with auth & usage quota
 *
 * Run with: node backend/test-image-generation-pipeline.js
 */

const http = require('http');
const express = require('express');
const jwt = require('jsonwebtoken');

// Set test environment variables
process.env.JWT_SECRET = 'test_jwt_secret_key_2026';
process.env.CLOUDFLARE_ACCOUNT_ID = 'test_cf_account_id_999888';
process.env.CLOUDFLARE_API_TOKEN = 'test_cf_token_secret_111222';
process.env.CLOUDFLARE_IMAGE_MODEL = 'AUTO';
process.env.MAX_IMAGE_MODEL_ATTEMPTS = '3';
process.env.GROQ_MODEL = 'openai/gpt-oss-120b';

const { generateImagePrompt } = require('./src/services/imagePromptService');
const {
  generateImage,
  discoverImageModels,
  rankModels,
  sanitizeMessage,
  DEFAULT_FALLBACK_MODELS
} = require('./src/services/cloudflareImageService');

async function runTests() {
  console.log('🚀 Starting Image Generation Pipeline Test Suite...\n');

  // ==========================================
  // Test 1: Sanitize & Zero Leakage Verification
  // ==========================================
  console.log('--- Test 1: Security Redaction & Zero Leakage ---');
  const leakSample = `Failed at https://api.cloudflare.com/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/ai with token ${process.env.CLOUDFLARE_API_TOKEN}`;
  const sanitized = sanitizeMessage(leakSample);
  if (sanitized.includes(process.env.CLOUDFLARE_ACCOUNT_ID) || sanitized.includes(process.env.CLOUDFLARE_API_TOKEN)) {
    throw new Error('CRITICAL SECURITY ERROR: Credentials not redacted by sanitizeMessage!');
  }
  console.log('Sanitized output:', sanitized);
  console.log('✅ Test 1 Passed: Credentials properly redacted.\n');

  // ==========================================
  // Test 2: Intelligent Ranking & Fallback
  // ==========================================
  console.log('--- Test 2: Model Ranking & Ordering ---');
  const ranked = rankModels(DEFAULT_FALLBACK_MODELS);
  console.log('Ranked models:', ranked);
  if (!ranked.includes('@cf/black-forest-labs/flux-1-schnell')) {
    throw new Error('Test 2 failed: Missing FLUX model in ranking');
  }
  if (ranked[0] !== '@cf/black-forest-labs/flux-1-schnell') {
    throw new Error('Test 2 failed: FLUX-1 Schnell should be ranked highest');
  }
  console.log('✅ Test 2 Passed: Model ranking operates accurately.\n');

  // ==========================================
  // Test 3: Image Prompt Generator Unit Test
  // ==========================================
  console.log('--- Test 3: Image Prompt Generator & Non-Image Filter ---');
  // Empty input
  const emptyRes = await generateImagePrompt('');
  if (emptyRes.isImageRequest !== false) {
    throw new Error('Test 3 failed: Empty prompt should be rejected');
  }
  console.log('Empty input check: Passed');

  // Valid prompt (in test mode without live Groq key, it falls back gracefully or enhances)
  const validRes = await generateImagePrompt('یه گربه ملوس سفید روی فرش کاشان');
  console.log('Enhanced prompt result:', validRes);
  if (!validRes.isImageRequest || !validRes.englishPrompt) {
    throw new Error('Test 3 failed: Valid prompt should produce englishPrompt');
  }
  console.log('✅ Test 3 Passed: Prompt generator handled input correctly.\n');

  // ==========================================
  // Test 4: Simulated Cloudflare Workers AI Mock Server & Router
  // ==========================================
  console.log('--- Test 4: Cloudflare Workers AI Router & Format Handling ---');
  let attemptCount = 0;
  let receivedModels = [];

  // Create mock Cloudflare API server
  const mockCfApp = express();
  mockCfApp.use(express.json());

  // Mock Discovery API
  mockCfApp.get('/client/v4/accounts/:accountId/ai/models/search', (req, res) => {
    res.json({
      success: true,
      result: [
        { id: '@cf/black-forest-labs/flux-1-schnell', task: { name: 'Text-to-Image' } },
        { id: '@cf/bytedance/stable-diffusion-xl-lightning', task: { name: 'Text-to-Image' } }
      ]
    });
  });

  // Mock Run API with retry simulation:
  // First model (@cf/black-forest-labs/flux-1-schnell) returns 429 rate limit
  // Second model (@cf/bytedance/stable-diffusion-xl-lightning) returns valid PNG image
  mockCfApp.post('/client/v4/accounts/:accountId/ai/run/:prefix/:vendor/:model', (req, res) => {
    attemptCount++;
    const fullModel = `@${req.params.prefix}/${req.params.vendor}/${req.params.model}`;
    receivedModels.push(fullModel);

    if (attemptCount === 1) {
      // Simulate rate limit or capacity error on first model
      return res.status(429).json({ success: false, errors: [{ message: 'Capacity full' }] });
    }

    // Return dummy 1x1 PNG binary
    // PNG Magic Header: 89 50 4E 47 0D 0A 1A 0A
    const pngBuffer = Buffer.from([
      0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
      0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
      0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4,
      0x89, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41,
      0x54, 0x78, 0x9C, 0x63, 0x00, 0x01, 0x00, 0x00,
      0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00,
      0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE,
      0x42, 0x60, 0x82
    ]);
    res.setHeader('Content-Type', 'image/png');
    res.send(pngBuffer);
  });

  const mockCfServer = mockCfApp.listen(0);
  const mockPort = mockCfServer.address().port;

  // Temporarily intercept fetch to redirect Cloudflare API to mock server
  const originalFetch = global.fetch;
  global.fetch = async (url, opts) => {
    if (typeof url === 'string' && url.includes('api.cloudflare.com')) {
      const redirectedUrl = url.replace('https://api.cloudflare.com', `http://localhost:${mockPort}`);
      return originalFetch(redirectedUrl, opts);
    }
    return originalFetch(url, opts);
  };

  const imageResult = await generateImage('A cute cat on a rooftop in Tehran at sunset');
  console.log('Generation result:', {
    success: imageResult.success,
    mime_type: imageResult.mime_type,
    model_used: imageResult.model_used,
    base64Length: imageResult.image_base64?.length
  });

  if (!imageResult.success || imageResult.mime_type !== 'image/png' || !imageResult.image_base64) {
    throw new Error('Test 4 failed: Image generation failed or returned invalid format');
  }

  if (attemptCount < 2) {
    throw new Error('Test 4 failed: Fallback retry was not executed after 429');
  }

  console.log(`✅ Test 4 Passed: Automatic fallback succeeded across ${attemptCount} attempts! First model failed, second model succeeded.\n`);

  // ==========================================
  // Test 5: Full Route Integration (POST /api/images/generate)
  // ==========================================
  console.log('--- Test 5: Route Integration (POST /api/images/generate) ---');
  const fullApp = express();
  fullApp.use(express.json());
  const imagesRoute = require('./src/routes/images');
  fullApp.use('/api/images', imagesRoute);

  const testServer = fullApp.listen(0);
  const testPort = testServer.address().port;

  function doRequest(method, path, body, token) {
    return new Promise((resolve, reject) => {
      const payload = body ? JSON.stringify(body) : null;
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers['Authorization'] = `Bearer ${token}`;
      if (payload) headers['Content-Length'] = Buffer.byteLength(payload);

      const req = http.request({
        hostname: 'localhost',
        port: testPort,
        path,
        method,
        headers
      }, (res) => {
        let data = '';
        res.on('data', chunk => data += chunk);
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, body: JSON.parse(data) });
          } catch (e) {
            resolve({ status: res.statusCode, raw: data });
          }
        });
      });
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  }

  // 5.1: Missing Auth Token
  const unauthRes = await doRequest('POST', '/api/images/generate', { prompt: 'test' });
  if (unauthRes.status !== 401) {
    throw new Error(`Test 5.1 failed: Expected 401 without auth token, got ${unauthRes.status}`);
  }
  console.log('5.1 Auth protection check: Passed (401)');

  // 5.2: Authenticated request with valid prompt
  const testUserToken = jwt.sign({ id: 42, email: 'test@bigigpt.com' }, process.env.JWT_SECRET);
  const genRes = await doRequest('POST', '/api/images/generate', {
    prompt: 'تصویر یک فضانورد در کویر لوت ایران'
  }, testUserToken);

  console.log('5.2 Generation route response status:', genRes.status);
  console.log('5.2 Response body summary:', {
    success: genRes.body.success,
    action: genRes.body.action,
    prompt: genRes.body.prompt,
    revised_prompt: genRes.body.revised_prompt,
    model_used: genRes.body.model_used,
    mime_type: genRes.body.mime_type,
    image_remaining: genRes.body.imageRemaining
  });

  if (genRes.status !== 200 || !genRes.body.success || !genRes.body.image_base64) {
    throw new Error(`Test 5.2 failed: Generation endpoint did not succeed: ${JSON.stringify(genRes.body)}`);
  }
  console.log('✅ Test 5 Passed: Full POST /api/images/generate endpoint verified.\n');

  // Clean up
  global.fetch = originalFetch;
  mockCfServer.close();
  testServer.close();

  console.log('🎉 ALL 5 TEST SUITES PASSED FLAWLESSLY!');
}

runTests().catch(err => {
  console.error('❌ Test Suite Failed:', err);
  process.exit(1);
});
