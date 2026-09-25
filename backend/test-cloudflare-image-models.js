/**
 * Automated test suite for GET /api/cloudflare/image-models/test
 * Verifies diagnostic endpoint behavior, security, model discovery, and routing.
 */
const http = require('http');
const express = require('express');
const cloudflareRouter = require('./src/routes/cloudflare');

async function runTests() {
  console.log('🧪 Starting Cloudflare Image Models Diagnostic Endpoint Tests...');
  let passed = 0;
  let failed = 0;

  function assert(condition, message) {
    if (condition) {
      console.log(`  ✅ PASS: ${message}`);
      passed++;
    } else {
      console.error(`  ❌ FAIL: ${message}`);
      failed++;
    }
  }

  // Setup express test server
  const app = express();
  app.use(express.json());
  app.use('/api/cloudflare', cloudflareRouter);

  const server = app.listen(0);
  const port = server.address().port;
  const url = `http://localhost:${port}/api/cloudflare/image-models/test`;

  function makeRequest() {
    return new Promise((resolve, reject) => {
      http.get(url, (res) => {
        let body = '';
        res.on('data', chunk => body += chunk);
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, data: JSON.parse(body) });
          } catch (e) {
            resolve({ status: res.statusCode, raw: body });
          }
        });
      }).on('error', reject);
    });
  }

  // Test 1: Missing credentials should return 400
  delete process.env.CLOUDFLARE_ACCOUNT_ID;
  delete process.env.CLOUDFLARE_API_TOKEN;
  const res1 = await makeRequest();
  assert(res1.status === 400, 'Missing credentials returns status 400');
  assert(res1.data?.cloudflare === 'error', 'Missing credentials indicates cloudflare error');

  // Test 2: Mock fetch for 401 Unauthorized
  const originalFetch = global.fetch;
  const dummyAccId = 'test_acc_id_98765';
  const dummyToken = 'secret_token_12345';
  process.env.CLOUDFLARE_ACCOUNT_ID = dummyAccId;
  process.env.CLOUDFLARE_API_TOKEN = dummyToken;

  global.fetch = async () => ({
    ok: false,
    status: 401,
    json: async () => ({ errors: [{ message: `Unauthorized with token ${dummyToken}` }] })
  });

  const res2 = await makeRequest();
  assert(res2.status === 401, 'Invalid token returns status 401');
  assert(!JSON.stringify(res2.data).includes(dummyToken), 'Response never leaks API token on 401');
  assert(!JSON.stringify(res2.data).includes(dummyAccId), 'Response never leaks Account ID on 401');

  // Test 3: Mock fetch for 403 Forbidden
  global.fetch = async () => ({
    ok: false,
    status: 403,
    json: async () => ({ errors: [{ message: 'Forbidden' }] })
  });

  const res3 = await makeRequest();
  assert(res3.status === 403, 'Forbidden returns status 403');

  // Test 4: Successful model discovery with AUTO routing
  process.env.CLOUDFLARE_IMAGE_MODEL = 'AUTO';
  global.fetch = async (reqUrl) => {
    assert(reqUrl.includes('models/search?task=Text-to-Image'), 'Cloudflare AI search URL contains task=Text-to-Image');
    return {
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        result: [
          {
            id: '@cf/black-forest-labs/flux-1-schnell',
            name: 'FLUX.1 Schnell',
            task: { id: 'text-to-image', name: 'Text-to-Image' }
          },
          {
            id: '@cf/bytedance/stable-diffusion-xl-lightning',
            name: 'SDXL Lightning',
            task: { id: 'text-to-image', name: 'Text-to-Image' }
          },
          {
            id: '@cf/meta/llama-3-8b-instruct',
            name: 'Llama 3',
            task: { id: 'text-generation', name: 'Text Generation' }
          }
        ]
      })
    };
  };

  const res4 = await makeRequest();
  assert(res4.status === 200, 'Successful discovery returns status 200');
  assert(res4.data?.success === true, 'Response success is true');
  assert(res4.data?.image_models?.has_available_image_model === true, 'has_available_image_model is true');
  assert(res4.data?.image_models?.total_discovered_models === 2, 'Filtered only Text-to-Image models (2 of 3)');
  assert(res4.data?.image_models?.routing?.mode === 'AUTO', 'Routing mode is AUTO');
  assert(res4.data?.image_models?.routing?.selected_model === '@cf/black-forest-labs/flux-1-schnell', 'Highest ranked model chosen in AUTO');
  assert(!JSON.stringify(res4.data).includes(dummyToken), 'No token leak in successful response');
  assert(!JSON.stringify(res4.data).includes(dummyAccId), 'No account ID leak in successful response');

  // Test 5: Manual model override
  process.env.CLOUDFLARE_IMAGE_MODEL = '@cf/stabilityai/stable-diffusion-xl-base-1.0';
  const res5 = await makeRequest();
  assert(res5.data?.image_models?.routing?.mode === 'MANUAL', 'Routing mode is MANUAL when configured');
  assert(res5.data?.image_models?.routing?.selected_model === '@cf/stabilityai/stable-diffusion-xl-base-1.0', 'Selected model matches configured model in MANUAL mode');

  // Test 6: Fallback when discovery returns 0 models
  process.env.CLOUDFLARE_IMAGE_MODEL = 'AUTO';
  global.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ success: true, result: [] })
  });

  const res6 = await makeRequest();
  assert(res6.status === 200, 'Empty discovery returns 200 with safe fallbacks');
  assert(res6.data?.image_models?.using_fallback === true, 'using_fallback flag is set to true');
  assert(!!res6.data?.image_models?.routing?.selected_model, 'Router selects a valid fallback model');

  // Cleanup
  global.fetch = originalFetch;
  server.close();

  console.log(`\n📋 Test Results: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  } else {
    console.log('🎉 All Cloudflare Image Models diagnostic tests passed successfully!\n');
  }
}

runTests().catch(err => {
  console.error('Fatal error in tests:', err);
  process.exit(1);
});
