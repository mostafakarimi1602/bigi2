/**
 * Test Suite: Cloudflare Workers AI Image Generation Benchmark & Smart AUTO Router
 * Covers all 8 requirements:
 * 1. Missing Token / Account ID (400)
 * 2. Invalid Token / 401 handling
 * 3. Model Discovery via Workers AI Search
 * 4. Multi-model real benchmark execution with test prompt
 * 5. Scoring and Ranking calculation
 * 6. AUTO router selecting benchmark winner from 24h cache
 * 7. Fallback mechanism to next ranked model & default fallbacks
 * 8. Zero Leakage security verification
 */

const http = require('http');
const express = require('express');
const cloudflareRouter = require('./src/routes/cloudflare');
const {
  runBenchmark,
  calculateModelScore,
  generateImage,
  getBenchmarkCache,
  setBenchmarkCache,
  clearBenchmarkCache,
  DEFAULT_FALLBACK_MODELS,
  BENCHMARK_TEST_PROMPT
} = require('./src/services/cloudflareImageService');

async function runBenchmarkTestSuite() {
  console.log('🧪 Starting Cloudflare Image Models Benchmark & AUTO Router Test Suite...\n');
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
  const benchmarkUrl = `http://localhost:${port}/api/cloudflare/image-models/benchmark`;

  function makeBenchmarkRequest() {
    return new Promise((resolve, reject) => {
      http.get(benchmarkUrl, (res) => {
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

  const originalFetch = global.fetch;
  const dummyAccId = 'acc_cf_test_998877';
  const dummyToken = 'secret_cf_token_aabbcc1122';

  try {
    // -------------------------------------------------------------
    // Test 1: Missing Token & Account ID
    // -------------------------------------------------------------
    console.log('--- Test 1: بدون Token (Missing Credentials) ---');
    delete process.env.CLOUDFLARE_ACCOUNT_ID;
    delete process.env.CLOUDFLARE_API_TOKEN;
    clearBenchmarkCache();

    const res1 = await makeBenchmarkRequest();
    assert(res1.status === 400, 'Missing credentials returns status 400');
    assert(res1.data?.success === false, 'success is false');
    assert(res1.data?.cloudflare === 'error', 'cloudflare is error');
    assert(typeof res1.data?.error === 'string' && res1.data.error.includes('CLOUDFLARE_ACCOUNT_ID'), 'Persian error message mentions missing variables');

    // -------------------------------------------------------------
    // Test 2: Invalid Token (401 Unauthorized)
    // -------------------------------------------------------------
    console.log('\n--- Test 2: Token اشتباه (Invalid Token 401) ---');
    process.env.CLOUDFLARE_ACCOUNT_ID = dummyAccId;
    process.env.CLOUDFLARE_API_TOKEN = dummyToken;

    global.fetch = async (reqUrl) => {
      if (reqUrl.includes('/ai/models/search')) {
        return {
          ok: false,
          status: 401,
          json: async () => ({ errors: [{ message: `Invalid authentication token ${dummyToken}` }] })
        };
      }
      return {
        ok: false,
        status: 401,
        json: async () => ({ errors: [{ message: `Unauthorized with token ${dummyToken}` }] })
      };
    };

    const res2 = await makeBenchmarkRequest();
    assert(res2.status === 401, 'Invalid token returns status 401');
    assert(res2.data?.success === false, 'success is false on 401');
    assert(!JSON.stringify(res2.data).includes(dummyToken), 'Response never leaks dummyToken on 401');

    // -------------------------------------------------------------
    // Test 3: دریافت مدلها (Model Discovery)
    // -------------------------------------------------------------
    console.log('\n--- Test 3: دریافت مدلها (Model Discovery) ---');
    const mockModelList = [
      { id: '@cf/black-forest-labs/flux-1-schnell', task: { id: 'text-to-image', name: 'Text-to-Image' } },
      { id: '@cf/bytedance/stable-diffusion-xl-lightning', task: { id: 'text-to-image', name: 'Text-to-Image' } },
      { id: '@cf/stabilityai/stable-diffusion-xl-base-1.0', task: { id: 'text-to-image', name: 'Text-to-Image' } },
      { id: '@cf/meta/llama-3-8b-instruct', task: { id: 'text-generation', name: 'Text Generation' } } // Non-image, should be excluded
    ];

    let searchApiCalled = false;
    global.fetch = async (reqUrl) => {
      if (reqUrl.includes('/ai/models/search')) {
        searchApiCalled = true;
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, result: mockModelList })
        };
      }
      return { ok: false, status: 500 };
    };

    const { discoverImageModels } = require('./src/services/cloudflareImageService');
    const discovered = await discoverImageModels(dummyAccId, dummyToken);
    assert(searchApiCalled, 'Cloudflare AI search endpoint was queried');
    assert(discovered.length === 3, 'Filtered only Text-to-Image models (3 of 4)');
    assert(!discovered.includes('@cf/meta/llama-3-8b-instruct'), 'Non-image text model excluded');

    // -------------------------------------------------------------
    // Test 4: تست چند مدل (Multi-Model Benchmark Execution)
    // -------------------------------------------------------------
    console.log('\n--- Test 4: تست چند مدل (Multi-Model Benchmark Execution) ---');
    clearBenchmarkCache();

    // Prepare mock PNG image buffer (~400KB)
    const mockImagePngBuffer = Buffer.alloc(400 * 1024, 0xAA);
    mockImagePngBuffer[0] = 0x89;
    mockImagePngBuffer[1] = 0x50;
    mockImagePngBuffer[2] = 0x4E;
    mockImagePngBuffer[3] = 0x47; // PNG signature
    const mockBase64 = mockImagePngBuffer.toString('base64');

    let testedPrompts = [];
    let testedModels = [];

    global.fetch = async (reqUrl, options = {}) => {
      if (reqUrl.includes('/ai/models/search')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: [
              { id: '@cf/black-forest-labs/flux-1-schnell', task: { id: 'text-to-image' } },
              { id: '@cf/bytedance/stable-diffusion-xl-lightning', task: { id: 'text-to-image' } },
              { id: '@cf/stabilityai/stable-diffusion-xl-base-1.0', task: { id: 'text-to-image' } }
            ]
          })
        };
      }

      // Check model run URL
      const match = reqUrl.match(/\/ai\/run\/(.+)$/);
      if (match) {
        const modelId = decodeURIComponent(match[1]);
        testedModels.push(modelId);

        const body = options.body ? JSON.parse(options.body) : {};
        testedPrompts.push(body.prompt);

        // Model 1: FLUX 1 Schnell - Super fast (1100ms), High Quality (~400KB)
        if (modelId === '@cf/black-forest-labs/flux-1-schnell') {
          return {
            ok: true,
            status: 200,
            headers: new Map([['content-type', 'image/png']]),
            arrayBuffer: async () => mockImagePngBuffer
          };
        }

        // Model 2: SDXL Lightning - Fast (2200ms), Good Quality (~250KB)
        if (modelId === '@cf/bytedance/stable-diffusion-xl-lightning') {
          const smallerBuf = Buffer.alloc(250 * 1024, 0xBB);
          smallerBuf[0] = 0x89; smallerBuf[1] = 0x50; smallerBuf[2] = 0x4E; smallerBuf[3] = 0x47;
          return {
            ok: true,
            status: 200,
            headers: new Map([['content-type', 'application/json']]),
            text: async () => JSON.stringify({ result: { image: smallerBuf.toString('base64') } })
          };
        }

        // Model 3: Stability SDXL Base - Fails with capacity error
        if (modelId === '@cf/stabilityai/stable-diffusion-xl-base-1.0') {
          return {
            ok: false,
            status: 503,
            json: async () => ({ errors: [{ message: 'Model capacity temporarily exceeded' }] })
          };
        }

        // Other fallback models (runwayml) - also fails
        return {
          ok: false,
          status: 500,
          json: async () => ({ errors: [{ message: 'Internal error' }] })
        };
      }

      return { ok: false, status: 404 };
    };

    const res4 = await makeBenchmarkRequest();
    assert(res4.status === 200, 'Benchmark endpoint returns 200 OK');
    assert(res4.data?.success === true, 'Response success is true');
    assert(res4.data?.benchmark?.prompt === BENCHMARK_TEST_PROMPT, 'Benchmark uses the exact cyberpunk city prompt');
    assert(testedModels.length >= 3, 'At least 3 candidate models were tested');
    assert(testedPrompts[0] === BENCHMARK_TEST_PROMPT, 'Real prompt was passed in body');

    // -------------------------------------------------------------
    // Test 5: Ranking (Scoring Algorithm)
    // -------------------------------------------------------------
    console.log('\n--- Test 5: Ranking (Scoring Algorithm) ---');
    const benchmarkResults = res4.data?.benchmark;
    assert(benchmarkResults?.successful_count === 2, '2 models succeeded');
    assert(benchmarkResults?.failed_count >= 1, 'Failed models tracked');

    const fluxResult = benchmarkResults.models.find(m => m.model === '@cf/black-forest-labs/flux-1-schnell');
    const sdxlResult = benchmarkResults.models.find(m => m.model === '@cf/bytedance/stable-diffusion-xl-lightning');
    const failedModelResult = benchmarkResults.models.find(m => m.model === '@cf/stabilityai/stable-diffusion-xl-base-1.0');

    assert(fluxResult?.success === true, 'Flux model reported success=true');
    assert(fluxResult?.score > 0, `Flux score calculated: ${fluxResult?.score}`);
    assert(fluxResult?.image_size_kb > 300, `Flux image size recorded: ${fluxResult?.image_size_kb} KB`);
    assert(typeof fluxResult?.response_time_ms === 'number', `Flux response time recorded: ${fluxResult?.response_time_ms} ms`);

    assert(!failedModelResult, 'Failed model was completely removed from saved models list');
    assert(benchmarkResults.models.every(m => m.success === true), 'Only models with success=true are saved in Benchmark');

    // Verify ranking order: best model is flux-1-schnell
    assert(benchmarkResults.best_model === '@cf/black-forest-labs/flux-1-schnell', 'FLUX 1 Schnell ranked #1');
    assert(benchmarkResults.ranking[0] === '@cf/black-forest-labs/flux-1-schnell', 'Ranking list starts with FLUX 1 Schnell');
    assert(benchmarkResults.ranking.includes('@cf/bytedance/stable-diffusion-xl-lightning'), 'SDXL Lightning is in active ranking');
    assert(!benchmarkResults.ranking.includes('@cf/stabilityai/stable-diffusion-xl-base-1.0'), 'Failed model excluded from winning active ranking');

    // Verify 24-hour cache
    assert(benchmarkResults.cache_ttl_hours === 24, 'Cache TTL set to 24 hours');
    const cachedData = getBenchmarkCache();
    assert(cachedData !== null, 'Benchmark result is stored in 24h cache');
    assert(cachedData.best_model === '@cf/black-forest-labs/flux-1-schnell', 'Cached best_model is accurate');

    // -------------------------------------------------------------
    // Test 6: انتخاب AUTO (AUTO Selection via Benchmark Cache)
    // -------------------------------------------------------------
    console.log('\n--- Test 6: انتخاب AUTO (AUTO Selection via Benchmark Cache) ---');
    process.env.CLOUDFLARE_IMAGE_MODEL = 'AUTO';

    let autoFirstModelTried = null;
    global.fetch = async (reqUrl, options = {}) => {
      const match = reqUrl.match(/\/ai\/run\/(.+)$/);
      if (match) {
        const modelId = decodeURIComponent(match[1]);
        if (!autoFirstModelTried) autoFirstModelTried = modelId;

        // Model 1 succeeds
        return {
          ok: true,
          status: 200,
          headers: new Map([['content-type', 'image/png']]),
          arrayBuffer: async () => mockImagePngBuffer
        };
      }
      return { ok: false, status: 404 };
    };

    const genResult = await generateImage('A lovely cat playing in garden');
    assert(genResult.success === true, 'Image generated successfully');
    assert(autoFirstModelTried === '@cf/black-forest-labs/flux-1-schnell', 'AUTO mode chose benchmark #1 winner as first model');
    assert(genResult.model_used === '@cf/black-forest-labs/flux-1-schnell', 'Generated image with benchmark #1 winner');

    // -------------------------------------------------------------
    // Test 7: Fallback (Fallback to Next Ranked Model & Safe Defaults)
    // -------------------------------------------------------------
    console.log('\n--- Test 7: Fallback (Next Ranked Model on Runtime Failure) ---');
    let modelsAttempted = [];

    global.fetch = async (reqUrl) => {
      const match = reqUrl.match(/\/ai\/run\/(.+)$/);
      if (match) {
        const modelId = decodeURIComponent(match[1]);
        modelsAttempted.push(modelId);

        // #1 model fails temporarily
        if (modelId === '@cf/black-forest-labs/flux-1-schnell') {
          return {
            ok: false,
            status: 503,
            json: async () => ({ errors: [{ message: 'Overloaded' }] })
          };
        }

        // #2 model succeeds
        if (modelId === '@cf/bytedance/stable-diffusion-xl-lightning') {
          return {
            ok: true,
            status: 200,
            headers: new Map([['content-type', 'image/png']]),
            arrayBuffer: async () => mockImagePngBuffer
          };
        }
      }
      return { ok: false, status: 500 };
    };

    const fallbackGenResult = await generateImage('A majestic mountain landscape');
    assert(fallbackGenResult.success === true, 'Fallback generation succeeded');
    assert(modelsAttempted[0] === '@cf/black-forest-labs/flux-1-schnell', 'First attempted #1 ranked model');
    assert(modelsAttempted[1] === '@cf/bytedance/stable-diffusion-xl-lightning', 'Second attempted #2 ranked model from benchmark');
    assert(fallbackGenResult.model_used === '@cf/bytedance/stable-diffusion-xl-lightning', 'Successfully returned image from #2 ranked fallback');

    // -------------------------------------------------------------
    // Test 8: جلوگیری از نشت اطلاعات (Zero Leakage Check)
    // -------------------------------------------------------------
    console.log('\n--- Test 8: جلوگیری از نشت اطلاعات (Zero Leakage Verification) ---');
    const fullRes4Str = JSON.stringify(res4.data);
    assert(!fullRes4Str.includes(dummyAccId), 'Benchmark response has zero Account ID leakage');
    assert(!fullRes4Str.includes(dummyToken), 'Benchmark response has zero Token leakage');
    assert(!fullRes4Str.toLowerCase().includes('bearer'), 'No Authorization Bearer header leaked');

    // -------------------------------------------------------------
    // Test 9: Real Generation Test Endpoint (GET /api/cloudflare/image-generate/test)
    // -------------------------------------------------------------
    console.log('\n--- Test 9: اندپوینت تست تولید واقعی تصویر (/image-generate/test) ---');
    clearBenchmarkCache();
    let realTestGenCalled = false;
    global.fetch = async (reqUrl, options = {}) => {
      const match = reqUrl.match(/\/ai\/run\/(.+)$/);
      if (match) {
        realTestGenCalled = true;
        const body = options.body ? JSON.parse(options.body) : {};
        assert(body.prompt === 'A cute futuristic robot mascot for BIGI GPT app', 'Test prompt passed correctly to model');
        return {
          ok: true,
          status: 200,
          headers: new Map([['content-type', 'image/png']]),
          arrayBuffer: async () => mockImagePngBuffer
        };
      }
      return { ok: false, status: 404 };
    };

    const genTestUrl = `http://localhost:${port}/api/cloudflare/image-generate/test`;
    const genTestRes = await new Promise((resolve, reject) => {
      http.get(genTestUrl, (res) => {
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

    assert(genTestRes.status === 200, 'GET /image-generate/test returns 200 OK');
    assert(genTestRes.data?.success === true, 'success is true');
    assert(genTestRes.data?.image_received === true, 'image_received is true');
    assert(genTestRes.data?.model_used === '@cf/black-forest-labs/flux-1-schnell', 'model_used is flux-1-schnell');
    assert(typeof genTestRes.data?.response_time === 'number', 'response_time is a number');
    assert(realTestGenCalled, 'Workers AI inference was executed');

    console.log(`\n📋 Test Results: ${passed} passed, ${failed} failed`);
    if (failed > 0) {
      process.exit(1);
    } else {
      console.log('🎉 ALL 8 BENCHMARK & AUTO ROUTER TEST SUITES PASSED FLAWLESSLY!\n');
    }

  } finally {
    global.fetch = originalFetch;
    server.close();
  }
}

runBenchmarkTestSuite().catch(err => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
