import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import worker from '../src/index.js';
import { generateToken, hashToken, DEFAULT_SESSION_TTL_SECONDS } from '../src/services/auth.js';

async function issueSessionToken(sqlite, payload, secret) {
  const token = await generateToken(payload, secret, DEFAULT_SESSION_TTL_SECONDS);
  const tokenHash = await hashToken(token);
  const nowMs = Date.now();
  sqlite.prepare(
    `INSERT INTO sessions (user_id, token_hash, created_at, expires_at, revoked_at)
     VALUES (?, ?, ?, ?, NULL)`
  ).run(
    payload.id,
    tokenHash,
    toSqliteUtc(new Date(nowMs)),
    toSqliteUtc(new Date(nowMs + DEFAULT_SESSION_TTL_SECONDS * 1000))
  );
  return token;
}
import { getRemainingQuota } from '../src/services/quota.js';
import { toSqliteUtc } from '../src/services/subscription.js';
import { getCampaignDetails } from '../src/services/campaign.js';
import { detectUserIntent } from '../src/services/intentDetection.js';
import { buildEnglishFallbackPrompt, generateImagePrompt } from '../src/services/imagePrompt.js';
import {
  resolveImageModelCandidates,
  generateImageWithWorkersAI,
  IMAGE_MODELS
} from '../src/services/cloudflareAI.js';
import { callGroqChat, stripThinkBlocks } from '../src/services/groq.js';
import { runScheduledCleanup } from '../src/services/cleanup.js';
import { CONVERSATION_EXPIRED_MESSAGE } from '../src/routes/conversations.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKER_ROOT = path.resolve(__dirname, '..');
const MIGRATIONS_DIR = path.join(WORKER_ROOT, 'migrations');

const SQL_0001 = fs.readFileSync(path.join(MIGRATIONS_DIR, '0001_initial_schema.sql'), 'utf8');
const SQL_0002 = fs.readFileSync(path.join(MIGRATIONS_DIR, '0002_d1_staging_schema.sql'), 'utf8');
const SQL_0003 = fs.readFileSync(path.join(MIGRATIONS_DIR, '0003_subscription_ledger_alignment.sql'), 'utf8');
const SQL_0004 = fs.readFileSync(path.join(MIGRATIONS_DIR, '0004_usage_event_reservation_identity.sql'), 'utf8');
const SQL_0005 = fs.readFileSync(path.join(MIGRATIONS_DIR, '0005_user_registration_state.sql'), 'utf8');

function createSqliteD1(sqlite) {
  function createPrepared(query) {
    let params = [];
    const stmt = sqlite.prepare(query);
    const runner = {
      _query: query,
      _stmt: stmt,
      _getParams() {
        return params;
      },
      bind(...args) {
        if (args.length > 100) {
          throw new Error(`D1_TOO_MANY_BINDS: ${args.length} exceeds 100 parameter limit`);
        }
        params = args.map((v) => (v === undefined ? null : v));
        return runner;
      },
      async first(colName) {
        const row = stmt.get(...params);
        if (!row) return null;
        if (colName) return row[colName] ?? null;
        return row;
      },
      async all() {
        const rows = stmt.all(...params);
        return {
          success: true,
          results: rows,
          meta: {}
        };
      },
      async run() {
        const info = stmt.run(...params);
        return {
          success: true,
          meta: {
            changes: Number(info.changes ?? 0),
            last_row_id: Number(info.lastInsertRowid ?? 0)
          }
        };
      }
    };
    return runner;
  }

  return {
    prepare(query) {
      return createPrepared(query);
    },
    async batch(statements) {
      sqlite.exec('BEGIN;');
      try {
        const results = [];
        for (const s of statements) {
          const info = s._stmt.run(...s._getParams());
          results.push({
            success: true,
            results: [],
            meta: {
              changes: Number(info.changes ?? 0),
              last_row_id: Number(info.lastInsertRowid ?? 0)
            }
          });
        }
        sqlite.exec('COMMIT;');
        return results;
      } catch (err) {
        try {
          sqlite.exec('ROLLBACK;');
        } catch {
          // ignore
        }
        throw err;
      }
    }
  };
}

function createMigratedDatabase() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(SQL_0001);
  sqlite.exec(SQL_0002);
  sqlite.exec('BEGIN;');
  sqlite.exec(SQL_0003);
  sqlite.exec('COMMIT;');
  sqlite.exec('BEGIN;');
  sqlite.exec(SQL_0004);
  sqlite.exec('COMMIT;');
  sqlite.exec('BEGIN;');
  sqlite.exec(SQL_0005);
  sqlite.exec('COMMIT;');
  return { sqlite, db: createSqliteD1(sqlite) };
}

function createBaseEnv(db, overrides = {}) {
  return {
    DB: db,
    ENVIRONMENT: 'staging',
    JWT_SECRET: 'b5d_test_jwt_secret_a1b2c3d4e5f60718293a',
    ADMIN_SECRET: 'b5d_test_admin_secret_9z8y7x6w5v4u3t2s',
    GROQ_API_KEY: 'gsk_b5d_test_valid_groq_key_1234567890',
    MYKET_ACCESS_TOKEN: 'b5d_test_myket_access_token_xyz',
    MYKET_PACKAGE_NAME: 'com.bigigpt.chr',
    GROQ_MODEL: 'openai/gpt-oss-120b',
    GROQ_FALLBACK_MODEL: 'llama-3.1-8b-instant',
    GROQ_VISION_MODEL: 'qwen/qwen3.8-27b',
    GROQ_TIMEOUT_MS: '35000',
    GROQ_VISION_TIMEOUT_MS: '45000',
    FREE_DAILY_CHAT_LIMIT: '100',
    FREE_DAILY_IMAGE_ANALYSIS_LIMIT: '8',
    FREE_DAILY_IMAGE_GENERATION_LIMIT: '8',
    CONVERSATION_EXPIRATION_DAYS: '7',
    IMAGE_EXPIRATION_HOURS: '24',
    MAX_CHAT_MESSAGE_LENGTH: '4000',
    MAX_IMAGE_BASE64_BYTES: '12582912',
    FRIDAY_DISCOUNT_ENABLED: 'false',
    FRIDAY_DISCOUNT_MIN: '20',
    FRIDAY_DISCOUNT_MAX: '70',
    FRIDAY_DISCOUNT_PERCENT: '40',
    CLOUDFLARE_IMAGE_MODEL: 'AUTO',
    MAX_IMAGE_MODEL_ATTEMPTS: '3',
    CLOUDFLARE_TIMEOUT_MS: '45000',
    ...overrides
  };
}

function insertUser(sqlite, id, name, email) {
  sqlite.prepare(
    `INSERT INTO users (id, name, email, password_hash) VALUES (?, ?, ?, 'pbkdf2:salt:hash')`
  ).run(id, name, email);
}

async function sendRequest(pathname, options = {}, env) {
  const req = new Request(`https://staging-test.local${pathname}`, {
    method: options.method || 'GET',
    headers: {
      'CF-Connecting-IP': options.ip || '198.51.100.55',
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined
  });

  const res = await worker.fetch(req, env, { waitUntil() {} });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}

const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

describe('BIGI GPT Phase B5D — Render-to-Cloudflare Parity & Regression Suite', () => {
  let sqlite;
  let db;
  let env;
  let originalFetch;
  let user1Token;
  let user2Token;

  beforeEach(async () => {
    const migrated = createMigratedDatabase();
    sqlite = migrated.sqlite;
    db = migrated.db;
    env = createBaseEnv(db);
    originalFetch = globalThis.fetch;

    insertUser(sqlite, 1, 'کاربر اول', 'user1@example.com');
    insertUser(sqlite, 2, 'کاربر دوم', 'user2@example.com');
    user1Token = await issueSessionToken(sqlite, { id: 1, email: 'user1@example.com', name: 'کاربر اول' }, env.JWT_SECRET);
    user2Token = await issueSessionToken(sqlite, { id: 2, email: 'user2@example.com', name: 'کاربر دوم' }, env.JWT_SECRET);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    sqlite.close();
  });

  it('1. Android synthetic conversation_id resolves cleanly on /images/analyze, /images/generate, and /chat while preserving ownership & expiry guards', async () => {
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('api.groq.com')) {
        const body = JSON.parse(init.body);
        const sysContent = body.messages?.[0]?.content || '';
        if (sysContent.includes('prompt engineer')) {
          return new Response(
            JSON.stringify({ choices: [{ message: { content: 'A sleek red sports car in sunlight, 8k' } }] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({ choices: [{ message: { content: 'تحلیل و پاسخ موفق' } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    const aiEnv = createBaseEnv(db, {
      AI: {
        async run() {
          return new Uint8Array(256).fill(11).buffer;
        }
      }
    });

    // A. POST /api/images/analyze with synthetic ID 849201 -> creates canonical conversation & persists messages
    const analyzeRes = await sendRequest('/api/images/analyze', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: {
        conversation_id: 849201,
        image_base64: TINY_PNG_BASE64,
        mime_type: 'image/png',
        prompt: 'این تصویر چیست؟'
      }
    }, aiEnv);

    assert.equal(analyzeRes.status, 200);
    assert.equal(analyzeRes.json.success, true);
    const canonicalAnalyzeId = analyzeRes.json.conversation_id;
    assert.equal(Number.isInteger(canonicalAnalyzeId) && canonicalAnalyzeId > 0, true);
    assert.equal(analyzeRes.json.chat_id, canonicalAnalyzeId);
    assert.equal(analyzeRes.json.conversationId, canonicalAnalyzeId);

    const msgsAnalyze = sqlite.prepare(`SELECT sender, content FROM messages WHERE conversation_id = ? ORDER BY id ASC`).all(canonicalAnalyzeId);
    assert.equal(msgsAnalyze.length, 2);
    assert.equal(msgsAnalyze[0].sender, 'user');
    assert.equal(msgsAnalyze[1].sender, 'assistant');

    // Follow-up using canonical ID works and continues same conversation
    const followUp = await sendRequest('/api/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: { conversation_id: canonicalAnalyzeId, message: 'ادامه بده' }
    }, aiEnv);
    assert.equal(followUp.status, 200);
    assert.equal(followUp.json.conversation_id, canonicalAnalyzeId);
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM messages WHERE conversation_id = ?`).get(canonicalAnalyzeId).c, 4);

    // B. POST /api/images/generate with synthetic ID 774123
    const genRes = await sendRequest('/api/images/generate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: {
        conversation_id: 774123,
        prompt: 'یک ماشین اسپرت قرمز بساز'
      }
    }, aiEnv);
    assert.equal(genRes.status, 200);
    assert.equal(genRes.json.revised_prompt, 'A sleek red sports car in sunlight, 8k');
    assert.equal(Number.isInteger(genRes.json.conversation_id) && genRes.json.conversation_id > 0, true);
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM messages WHERE conversation_id = ?`).get(genRes.json.conversation_id).c, 2);

    // C. POST /api/chat with synthetic ID 551908
    const chatSynthetic = await sendRequest('/api/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: { conversation_id: 551908, message: 'سلام دنیا' }
    }, aiEnv);
    assert.equal(chatSynthetic.status, 200);
    assert.equal(Number.isInteger(chatSynthetic.json.conversation_id) && chatSynthetic.json.conversation_id > 0, true);

    // D. Cross-user ownership preserved: User 2 sending User 1's conversation ID MUST fail with 404
    const crossUserRes = await sendRequest('/api/images/analyze', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user2Token}` },
      body: {
        conversation_id: canonicalAnalyzeId,
        image_base64: TINY_PNG_BASE64,
        mime_type: 'image/png',
        prompt: 'دسترسی غیرمجاز'
      }
    }, aiEnv);
    assert.equal(crossUserRes.status, 404);

    // E. Expired (7d) and soft-deleted conversations MUST return 404 and NEVER be recreated
    const oldUtc = toSqliteUtc(new Date(Date.now() - 8 * 24 * 3600 * 1000));
    sqlite.prepare(
      `INSERT INTO conversations (id, user_id, title, last_accessed_at, last_activity_at, created_at, updated_at)
       VALUES (900, 1, 'منقضی', ?, ?, ?, ?)`
    ).run(oldUtc, oldUtc, oldUtc, oldUtc);
    sqlite.prepare(
      `INSERT INTO conversations (id, user_id, title, last_accessed_at, last_activity_at, deleted_at, created_at, updated_at)
       VALUES (901, 1, 'حذف شده', ?, ?, ?, ?, ?)`
    ).run(toSqliteUtc(new Date()), toSqliteUtc(new Date()), toSqliteUtc(new Date()), toSqliteUtc(new Date()), toSqliteUtc(new Date()));

    const expiredPost = await sendRequest('/api/images/generate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: { conversation_id: 900, prompt: 'عکس دریا' }
    }, aiEnv);
    assert.equal(expiredPost.status, 404);
    assert.equal(expiredPost.json.error, CONVERSATION_EXPIRED_MESSAGE);

    const deletedPost = await sendRequest('/api/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: { conversation_id: 901, message: 'سلام' }
    }, aiEnv);
    assert.equal(deletedPost.status, 404);

    // F. Failed AI on synthetic ID must NOT create ghost conversation
    const convsBeforeFail = sqlite.prepare(`SELECT COUNT(*) AS c FROM conversations`).get().c;
    globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: 'fail' } }), { status: 500 });

    const failSynthetic = await sendRequest('/api/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: { conversation_id: 665544, message: 'پیام ناموفق' }
    }, aiEnv);
    assert.equal(failSynthetic.status >= 400, true);
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM conversations`).get().c, convsBeforeFail);
  });

  it('2. Authentication error contract matches Android session-clear rules and isolates upstream AI 401/403 from user JWT clearing', async () => {
    // Missing header -> 401 with 'توکن احراز هویت'
    const missingAuth = await sendRequest('/api/conversations', {}, env);
    assert.equal(missingAuth.status, 401);
    assert.equal(missingAuth.json.error.includes('توکن احراز هویت'), true);

    // Malformed header -> 401 with 'توکن احراز هویت'
    const badHeader = await sendRequest('/api/conversations', {
      headers: { Authorization: 'Basic xyz' }
    }, env);
    assert.equal(badHeader.status, 401);
    assert.equal(badHeader.json.error.includes('توکن احراز هویت'), true);

    // Invalid JWT -> 401 with exact Android substring 'نشست کاربری شما نامعتبر'
    const invalidJwt = await sendRequest('/api/chat', {
      method: 'POST',
      headers: { Authorization: 'Bearer invalid.jwt.token' },
      body: { message: 'سلام' }
    }, env);
    assert.equal(invalidJwt.status, 401);
    assert.equal(invalidJwt.json.error.includes('نشست کاربری شما نامعتبر'), true);

    // Expired JWT -> 401 with exact Android substring 'نشست کاربری شما نامعتبر'
    const headerB64 = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
    const payloadB64 = btoa(JSON.stringify({ id: 1, exp: Math.floor(Date.now() / 1000) - 60 })).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', enc.encode(env.JWT_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const sig = await crypto.subtle.sign('HMAC', key, enc.encode(`${headerB64}.${payloadB64}`));
    const sigB64 = btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
    const expiredJwt = `${headerB64}.${payloadB64}.${sigB64}`;

    const expiredRes = await sendRequest('/api/conversations', {
      headers: { Authorization: `Bearer ${expiredJwt}` }
    }, env);
    assert.equal(expiredRes.status, 401);
    assert.equal(expiredRes.json.error.includes('نشست کاربری شما نامعتبر'), true);

    // Missing/placeholder JWT_SECRET -> 503 fail-closed (does NOT emit user logout substrings)
    const misconfigured = await sendRequest('/api/conversations', {
      headers: { Authorization: `Bearer ${user1Token}` }
    }, { ...env, JWT_SECRET: 'your_jwt_secret_here' });
    assert.equal(misconfigured.status, 503);
    assert.equal(misconfigured.json.error.includes('نشست کاربری شما نامعتبر'), false);

    // Upstream Groq 401 -> mapped to 502 and does NOT clear Android user session
    globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: 'Invalid API Key' } }), { status: 401 });
    const upstreamAuthErr = await sendRequest('/api/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: { message: 'سلام' }
    }, env);
    assert.equal(upstreamAuthErr.status, 502);
    assert.equal(upstreamAuthErr.json.error.includes('نشست کاربری شما نامعتبر'), false);
    assert.equal(upstreamAuthErr.json.error.includes('توکن احراز هویت'), false);
  });

  it('3. Intent detection separates informational questions from image generation, skips image quota on questions, and never double-counts', async () => {
    // Exhaust all 8 FREE image_generation slots for user 1
    for (let i = 0; i < 8; i++) {
      sqlite.prepare(
        `INSERT INTO usage_events (user_id, event_type, created_at) VALUES (1, 'image_generation', datetime('now', '-5 minutes'))`
      ).run();
    }

    let workersAiCalled = false;
    const aiEnv = createBaseEnv(db, {
      AI: {
        async run() {
          workersAiCalled = true;
          return new Uint8Array(256).fill(5).buffer;
        }
      }
    });

    // Simulate even an aggressive classifier trying to mark an informational question as generate_image
    globalThis.fetch = async (url, init) => {
      const body = JSON.parse(init.body);
      const sys = body.messages?.[0]?.content || '';
      if (sys.includes('intent classification engine')) {
        return new Response(
          JSON.stringify({
            choices: [{
              message: {
                content: JSON.stringify({
                  intent: 'generate_image',
                  confidence: 0.99,
                  visual_prompt: 'cat',
                  clarification_question: null
                })
              }
            }]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: 'برای ساخت عکس گربه می‌توانید از دستور تصویر بساز استفاده کنید.' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    // Informational question MUST succeed (consume chat quota, NOT image_generation quota even when image_generation == 0)
    const infoQuestionRes = await sendRequest('/api/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: { message: 'چطور می‌توانم یک عکس گربه بسازم؟' }
    }, aiEnv);

    assert.equal(infoQuestionRes.status, 200);
    assert.equal(infoQuestionRes.json.action, 'chat');
    assert.equal(workersAiCalled, false);
    assert.equal(infoQuestionRes.json.chatRemaining, 99);
    assert.equal(infoQuestionRes.json.imageGenerationRemaining, 0);

    // Explicit image generation command for User 2 consumes ONLY image_generation quota (1), leaving chatRemaining untouched (100)
    let workersPromptReceived = null;
    const aiEnv2 = createBaseEnv(db, {
      AI: {
        async run(model, input) {
          workersAiCalled = true;
          workersPromptReceived = input.prompt;
          return new Uint8Array(256).fill(9).buffer;
        }
      }
    });

    globalThis.fetch = async (url, init) => {
      const body = JSON.parse(init.body);
      const sys = body.messages?.[0]?.content || '';
      if (sys.includes('intent classification engine')) {
        return new Response(
          JSON.stringify({
            choices: [{
              message: {
                content: JSON.stringify({
                  intent: 'generate_image',
                  confidence: 0.98,
                  visual_prompt: 'یک گربه سفید با چشم‌های آبی بساز',
                  clarification_question: null
                })
              }
            }]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (sys.includes('prompt engineer')) {
        return new Response(
          JSON.stringify({ choices: [{ message: { content: 'A white cat with blue eyes, photorealistic, 8k' } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error('Should not run text chat for explicit image generation');
    };

    const explicitGenRes = await sendRequest('/api/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user2Token}` },
      body: { message: 'یک گربه سفید با چشم‌های آبی بساز' }
    }, aiEnv2);

    assert.equal(explicitGenRes.status, 200);
    assert.equal(explicitGenRes.json.action, 'generate');
    assert.equal(workersAiCalled, true);
    assert.equal(workersPromptReceived, 'A white cat with blue eyes, photorealistic, 8k');
    assert.equal(explicitGenRes.json.revised_prompt, 'A white cat with blue eyes, photorealistic, 8k');
    assert.equal(explicitGenRes.json.imageGenerationRemaining, 7);
    assert.equal(explicitGenRes.json.chatRemaining, 100);

    // Direct unit check on informational detection rule fallback
    const ruleInfo = await detectUserIntent('بهترین مدل برای ساخت عکس چیست؟', false, { GROQ_API_KEY: 'invalid' });
    assert.equal(ruleInfo.intent, 'chat');
  });

  it('4. Image prompt translation falls back to clean English dictionary when Groq leaks Persian or fails, and NOT_AN_IMAGE_REQUEST cancels reservation', async () => {
    // 1. Dictionary fallback when Groq returns Persian text
    globalThis.fetch = async () => new Response(
      JSON.stringify({ choices: [{ message: { content: 'یک گربه سفید زیبا' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
    const leakedResult = await generateImagePrompt('یک گربه سفید با چشم‌های آبی بساز', {}, env);
    assert.equal(leakedResult.isImageRequest, true);
    assert.equal(/[\u0600-\u06FF]/.test(leakedResult.englishPrompt), false);
    assert.equal(leakedResult.englishPrompt.toLowerCase().includes('white cat'), true);
    assert.equal(leakedResult.englishPrompt.toLowerCase().includes('blue eyes'), true);

    // 2. Fallback when Groq errors out
    const fallbackOnly = buildEnglishFallbackPrompt('یک ماشین اسپرت قرمز بکش');
    assert.equal(fallbackOnly.toLowerCase().includes('sports car'), true);
    assert.equal(fallbackOnly.toLowerCase().includes('red'), true);

    // 3. NOT_AN_IMAGE_REQUEST on /api/images/generate returns 400 and releases reservation
    globalThis.fetch = async () => new Response(
      JSON.stringify({ choices: [{ message: { content: 'NOT_AN_IMAGE_REQUEST' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
    const nonImgRes = await sendRequest('/api/images/generate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: { prompt: 'چطور عکس بسازم؟' }
    }, env);
    assert.equal(nonImgRes.status, 400);
    const quota = await getRemainingQuota(db, 1, env);
    assert.equal(quota.imageGenerationUsed, 0);
  });

  it('5. Groq service strips <think> blocks, omits reasoning_format on gpt-oss, adds hidden reasoning on Qwen/DeepSeek, retries GROQ_FALLBACK_MODEL on 404, and enforces timeouts', async () => {
    assert.equal(stripThinkBlocks('<think>secret chain of thought</think>\nسلام کاربر'), 'سلام کاربر');
    assert.equal(stripThinkBlocks('<think>unclosed reasoning'), '');

    const observedPayloads = [];
    globalThis.fetch = async (_url, init) => {
      const payload = JSON.parse(init.body);
      observedPayloads.push(payload);
      if (payload.model === 'openai/gpt-oss-120b') {
        return new Response(JSON.stringify({ error: { code: 'model_not_found' } }), { status: 404 });
      }
      if (payload.model === 'llama-3.1-8b-instant') {
        return new Response(
          JSON.stringify({
            model: 'llama-3.1-8b-instant',
            choices: [{ message: { content: '<think>hidden thought</think>پاسخ تمیز نهایی' } }]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          model: payload.model,
          choices: [{ message: { content: '<think>vision reasoning</think>تصویر یک درخت است.' } }]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const chatRes = await callGroqChat([{ role: 'user', content: 'سلام' }], env);
    assert.equal(chatRes.text, 'پاسخ تمیز نهایی');
    assert.equal(chatRes.model, 'llama-3.1-8b-instant');
    assert.equal(observedPayloads[0].model, 'openai/gpt-oss-120b');
    assert.equal(observedPayloads[0].reasoning_format, undefined); // MUST NOT send reasoning_format on gpt-oss
    assert.equal(observedPayloads[1].model, 'llama-3.1-8b-instant');

    // Qwen/DeepSeek model MUST receive reasoning_format: 'hidden'
    await callGroqChat([{ role: 'user', content: 'تست' }], { ...env, GROQ_MODEL: 'qwen/qwen3.8-27b' });
    assert.equal(observedPayloads[2].reasoning_format, 'hidden');

    // Vision analysis strips <think> tags and sends reasoning_format: 'hidden' on Qwen
    const visionRes = await sendRequest('/api/images/analyze', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: { image_base64: TINY_PNG_BASE64, mime_type: 'image/png', prompt: 'توضیح بده' }
    }, env);
    assert.equal(visionRes.status, 200);
    assert.equal(visionRes.json.analysis, 'تصویر یک درخت است.');
    assert.equal(observedPayloads[3].reasoning_format, 'hidden');

    // If Groq returns ONLY <think>...</think>, reject with 502 and never expose reasoning
    globalThis.fetch = async () => new Response(
      JSON.stringify({ choices: [{ message: { content: '<think>private reasoning only</think>' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
    const thinkOnlyRes = await sendRequest('/api/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: { message: 'سلام مجدد' }
    }, env);
    assert.equal(thinkOnlyRes.status, 502);
    assert.equal(thinkOnlyRes.text.includes('private reasoning only'), false);

    // Timeout enforcement via GROQ_TIMEOUT_MS
    globalThis.fetch = (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });
    const slowEnv = { ...env, GROQ_TIMEOUT_MS: '25' };
    const timeoutRes = await sendRequest('/api/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: { message: 'پاسخ کند' }
    }, slowEnv);
    assert.equal(timeoutRes.status, 504);
  });

  it('6. Workers AI image model priority, request.model allowlist, MAX_IMAGE_MODEL_ATTEMPTS, and CLOUDFLARE_TIMEOUT_MS behave safely', async () => {
    // Default order: flux-1-schnell -> sdxl-lightning -> sdxl-base-1.0
    assert.deepEqual(resolveImageModelCandidates({ env }), IMAGE_MODELS);

    // Supported requestedModel takes top priority; unsupported model is ignored safely
    assert.deepEqual(
      resolveImageModelCandidates({ requestedModel: 'sdxl-lightning', env }),
      [
        '@cf/bytedance/stable-diffusion-xl-lightning',
        '@cf/black-forest-labs/flux-1-schnell',
        '@cf/stabilityai/stable-diffusion-xl-base-1.0'
      ]
    );
    assert.deepEqual(
      resolveImageModelCandidates({ requestedModel: '@cf/evil/unsupported-model', env }),
      IMAGE_MODELS
    );

    // CLOUDFLARE_IMAGE_MODEL + MAX_IMAGE_MODEL_ATTEMPTS respected end-to-end
    const triedModels = [];
    const customEnv = createBaseEnv(db, {
      CLOUDFLARE_IMAGE_MODEL: 'sdxl-base-1.0',
      MAX_IMAGE_MODEL_ATTEMPTS: '2',
      AI: {
        async run(model) {
          triedModels.push(model);
          throw new Error('Synthetic failure');
        }
      }
    });

    await assert.rejects(
      () => generateImageWithWorkersAI({
        prompt: 'a blue mountain',
        userId: 1,
        db,
        ai: customEnv.AI,
        env: customEnv
      }),
      (err) => err.statusCode === 502
    );
    assert.deepEqual(triedModels, [
      '@cf/stabilityai/stable-diffusion-xl-base-1.0',
      '@cf/black-forest-labs/flux-1-schnell'
    ]);

    // CLOUDFLARE_TIMEOUT_MS triggers 504 when Workers AI hangs
    const slowAiEnv = createBaseEnv(db, {
      CLOUDFLARE_TIMEOUT_MS: '25',
      MAX_IMAGE_MODEL_ATTEMPTS: '1',
      AI: {
        run() {
          return new Promise(() => {}); // hangs indefinitely until timeout
        }
      }
    });
    await assert.rejects(
      () => generateImageWithWorkersAI({
        prompt: 'a red car',
        userId: 1,
        db,
        ai: slowAiEnv.AI,
        env: slowAiEnv
      }),
      (err) => err.statusCode === 504
    );
  });

  it('7. Rate limiting & payload size/MIME validation block oversized/invalid/flooded inputs before quota reservation', async () => {
    const tightEnv = createBaseEnv(db, {
      MAX_CHAT_MESSAGE_LENGTH: '20',
      MAX_IMAGE_BASE64_BYTES: '150'
    });

    // Long chat message -> 400 before quota
    const longChat = await sendRequest('/api/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: { message: 'این یک پیام بسیار طولانی بیش از بیست کاراکتر است' }
    }, tightEnv);
    assert.equal(longChat.status, 400);

    // Long image generation prompt -> 400 before quota
    const longGen = await sendRequest('/api/images/generate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: { prompt: 'این یک پرامپت بسیار طولانی بیش از بیست کاراکتر است' }
    }, tightEnv);
    assert.equal(longGen.status, 400);

    // Oversized base64 on BOTH /api/chat and /api/images/analyze -> 413 before quota
    const bigBase64 = 'A'.repeat(300);
    const bigAnalyze = await sendRequest('/api/images/analyze', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: { image_base64: bigBase64, mime_type: 'image/png', prompt: 'بررسی' }
    }, tightEnv);
    assert.equal(bigAnalyze.status, 413);

    const bigChatImg = await sendRequest('/api/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: { image_base64: bigBase64, mime_type: 'image/png', message: 'بررسی' }
    }, tightEnv);
    assert.equal(bigChatImg.status, 413);

    // Unsupported MIME -> 400
    const badMime = await sendRequest('/api/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: { image_base64: TINY_PNG_BASE64, mime_type: 'image/gif', message: 'بررسی' }
    }, tightEnv);
    assert.equal(badMime.status, 400);

    // Rate limit 429 on gen_, vision_, and chat_ endpoints without deducting quota
    const currentWindowStart = Date.now() - (Date.now() % 60000);
    sqlite.prepare(
      `INSERT INTO rate_limits (rate_key, request_count, window_start_ms) VALUES ('gen_1', 10, ?)
       ON CONFLICT(rate_key) DO UPDATE SET request_count = excluded.request_count, window_start_ms = excluded.window_start_ms`
    ).run(currentWindowStart);
    const genRateLimited = await sendRequest('/api/images/generate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: { prompt: 'گربه' }
    }, env);
    assert.equal(genRateLimited.status, 429);
    assert.equal(genRateLimited.json.error.includes('بیش از حد مجاز'), true);

    sqlite.prepare(
      `INSERT INTO rate_limits (rate_key, request_count, window_start_ms) VALUES ('vision_1', 15, ?)
       ON CONFLICT(rate_key) DO UPDATE SET request_count = excluded.request_count, window_start_ms = excluded.window_start_ms`
    ).run(currentWindowStart);
    const visionRateLimited = await sendRequest('/api/images/analyze', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: { image_base64: TINY_PNG_BASE64, mime_type: 'image/png', prompt: 'بررسی' }
    }, env);
    assert.equal(visionRateLimited.status, 429);

    sqlite.prepare(
      `INSERT INTO rate_limits (rate_key, request_count, window_start_ms) VALUES ('chat_1', 120, ?)
       ON CONFLICT(rate_key) DO UPDATE SET request_count = excluded.request_count, window_start_ms = excluded.window_start_ms`
    ).run(currentWindowStart);
    const chatRateLimited = await sendRequest('/api/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: { message: 'سلام' }
    }, env);
    assert.equal(chatRateLimited.status, 429);

    // Quota remained completely untouched
    const q = await getRemainingQuota(db, 1, env);
    assert.equal(q.chatUsed, 0);
    assert.equal(q.imageAnalysisUsed, 0);
    assert.equal(q.imageGenerationUsed, 0);
  });

  it('8. Friday campaign enforces Iran Standard Time (UTC+03:30) boundaries and identical /api/campaign & /api/subscription/campaign routes', async () => {
    // 2026-07-02 is Thursday; +03:30 turns into Friday 2026-07-03 00:00:00 IRST at 2026-07-02T20:30:00Z
    const beforeTehranMidnight = getCampaignDetails(env, { now: new Date('2026-07-02T20:29:59Z') });
    assert.equal(beforeTehranMidnight.fridayDiscountActive, false);
    assert.equal(beforeTehranMidnight.campaign.active, false);
    assert.equal(beforeTehranMidnight.discountPercentage, 0);
    assert.equal(beforeTehranMidnight.campaign.endsAt, null);

    const exactTehranFridayStart = getCampaignDetails(env, { now: new Date('2026-07-02T20:30:00Z') });
    assert.equal(exactTehranFridayStart.fridayDiscountActive, true);
    assert.equal(exactTehranFridayStart.campaign.active, true);
    assert.equal(exactTehranFridayStart.discountPercentage, 40);
    assert.equal(exactTehranFridayStart.campaign.endsAt, '2026-07-03T20:30:00.000Z');

    const beforeTehranFridayEnd = getCampaignDetails(env, { now: new Date('2026-07-03T20:29:59Z') });
    assert.equal(beforeTehranFridayEnd.fridayDiscountActive, true);
    assert.equal(beforeTehranFridayEnd.campaign.endsAt, '2026-07-03T20:30:00.000Z');

    const exactTehranSaturdayStart = getCampaignDetails(env, { now: new Date('2026-07-03T20:30:00Z') });
    assert.equal(exactTehranSaturdayStart.fridayDiscountActive, false);
    assert.equal(exactTehranSaturdayStart.campaign.endsAt, null);

    // FRIDAY_DISCOUNT_ENABLED=true activates on non-Friday and clamps percent into [min, max]
    const forcedEnv = createBaseEnv(db, {
      FRIDAY_DISCOUNT_ENABLED: 'true',
      FRIDAY_DISCOUNT_MIN: '25',
      FRIDAY_DISCOUNT_MAX: '60',
      FRIDAY_DISCOUNT_PERCENT: '85'
    });
    const forcedCampaign = getCampaignDetails(forcedEnv, { now: new Date('2026-07-01T10:00:00Z') });
    assert.equal(forcedCampaign.fridayDiscountActive, true);
    assert.equal(forcedCampaign.discountPercentage, 60);
    assert.equal(forcedCampaign.campaign.minDiscount, 25);
    assert.equal(forcedCampaign.campaign.maxDiscount, 60);
    assert.equal(typeof forcedCampaign.campaign.endsAt, 'string');
    assert.equal(new Date(forcedCampaign.campaign.endsAt).getTime() > new Date('2026-07-01T10:00:00Z').getTime(), true);

    // HTTP routes /api/campaign and /api/subscription/campaign return identical schema
    const r1 = await sendRequest('/api/campaign', {}, forcedEnv);
    const r2 = await sendRequest('/api/subscription/campaign', {}, forcedEnv);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.deepEqual(r1.json, r2.json);
    assert.equal(r1.json.campaign.discountPercent, 60);
    assert.equal(r1.json.fridayDiscountActive, true);
  });

  it('9. Wires CONVERSATION_EXPIRATION_DAYS and IMAGE_EXPIRATION_HOURS, omits fake R2 data when unbound, and supports R2 when bound', async () => {
    // Custom 3-day conversation expiration
    const shortConvEnv = createBaseEnv(db, {
      CONVERSATION_EXPIRATION_DAYS: '3',
      IMAGE_EXPIRATION_HOURS: '12',
      AI: {
        async run() {
          return new Uint8Array(256).fill(3).buffer;
        }
      }
    });

    const fourDaysAgo = toSqliteUtc(new Date(Date.now() - 4 * 24 * 3600 * 1000));
    const oneDayAgo = toSqliteUtc(new Date(Date.now() - 1 * 24 * 3600 * 1000));
    sqlite.prepare(
      `INSERT INTO conversations (id, user_id, title, last_accessed_at, last_activity_at, created_at, updated_at)
       VALUES (50, 1, 'چهار روزه', ?, ?, ?, ?)`
    ).run(fourDaysAgo, fourDaysAgo, fourDaysAgo, fourDaysAgo);
    sqlite.prepare(
      `INSERT INTO conversations (id, user_id, title, last_accessed_at, last_activity_at, created_at, updated_at)
       VALUES (51, 1, 'یک روزه', ?, ?, ?, ?)`
    ).run(oneDayAgo, oneDayAgo, oneDayAgo, oneDayAgo);

    const listRes = await sendRequest('/api/conversations', {
      headers: { Authorization: `Bearer ${user1Token}` }
    }, shortConvEnv);
    assert.equal(listRes.status, 200);
    assert.deepEqual(listRes.json.conversations.map(c => c.id), [51]);

    const cleanupRes = await runScheduledCleanup(shortConvEnv);
    assert.equal(cleanupRes.conversationsDeleted, 1);

    // Unbound R2: image generation returns base64, writes ZERO rows to `images`, stores NULL `image_url`, and GET /api/images/:key returns 503
    globalThis.fetch = async () => new Response(
      JSON.stringify({ choices: [{ message: { content: 'A cute cat' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );

    const genUnbound = await sendRequest('/api/images/generate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: { conversation_id: 987654, prompt: 'گربه ناز' }
    }, shortConvEnv);
    assert.equal(genUnbound.status, 200);
    assert.equal(typeof genUnbound.json.image_base64, 'string');
    assert.equal(genUnbound.json.r2_key, undefined);
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM images`).get().c, 0);
    const assistantMsg = sqlite.prepare(
      `SELECT image_url FROM messages WHERE conversation_id = ? AND sender = 'assistant'`
    ).get(genUnbound.json.conversation_id);
    assert.equal(assistantMsg.image_url, null);

    const getDisabledR2 = await sendRequest('/api/images/some_key.jpg', {
      headers: { Authorization: `Bearer ${user1Token}` }
    }, shortConvEnv);
    assert.equal(getDisabledR2.status, 503);
    assert.equal(getDisabledR2.json.code, 'R2_STORAGE_DISABLED');

    // IMAGE_EXPIRATION_HOURS=12 & R2 persistence when IMAGES_BUCKET IS bound
    const storedObjects = new Map();
    const boundEnv = createBaseEnv(db, {
      IMAGE_EXPIRATION_HOURS: '12',
      IMAGES_BUCKET: {
        async put(key, buf) {
          storedObjects.set(key, buf);
        }
      },
      AI: {
        async run() {
          return new Uint8Array(256).fill(4).buffer;
        }
      }
    });

    const fixedNow = new Date('2026-09-01T00:00:00Z');
    const r2Gen = await generateImageWithWorkersAI({
      prompt: 'A forest scene',
      userId: 1,
      conversationId: 51,
      db,
      r2: boundEnv.IMAGES_BUCKET,
      ai: boundEnv.AI,
      env: boundEnv,
      now: fixedNow
    });

    assert.equal(typeof r2Gen.r2_key, 'string');
    assert.equal(r2Gen.expires_at, '2026-09-01 12:00:00');
    assert.equal(storedObjects.has(r2Gen.r2_key), true);
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM images WHERE r2_key = ?`).get(r2Gen.r2_key).c, 1);

    // Bound R2 + synthetic conversation_id resolves deferred image metadata cleanly to canonical ID
    const deferredBoundRes = await sendRequest('/api/images/generate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user1Token}` },
      body: { conversation_id: 246810, prompt: 'جنگل سرسبز' }
    }, boundEnv);
    assert.equal(deferredBoundRes.status, 200);
    const canonicalBoundId = deferredBoundRes.json.conversation_id;
    const imgRow = sqlite.prepare(`SELECT conversation_id, r2_key FROM images WHERE conversation_id = ?`).get(canonicalBoundId);
    assert.equal(imgRow.conversation_id, canonicalBoundId);
    assert.equal(typeof imgRow.r2_key, 'string');
  });
});
