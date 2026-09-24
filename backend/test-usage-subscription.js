/**
 * Phase 5 Unit & Integration Tests:
 * 1. Daily usage 24h reset test
 * 2. Reaching 100 chat messages limit returns HTTP 429 with DAILY_LIMIT_REACHED
 * 3. Reaching 6 image analysis limit returns HTTP 429 with IMAGE_LIMIT_REACHED
 * 4. User with active paid subscription (BUY_MONTH / BUY_YEARS) bypasses FREE limits
 * 5. Expired subscription auto-downgrades to FREE
 * 6. GET /api/subscription/status endpoint returns correct schema and remaining counts
 */

const assert = require('assert');
const { db } = require('./src/config/db');
const subscriptionService = require('./src/services/subscriptionService');
const usageService = require('./src/services/usageService');
const {
  checkChatLimit,
  checkImageLimit,
  recordChatUsage,
  recordImageUsage
} = require('./src/middleware/usageLimitMiddleware');

// Set environment limits for test isolation
process.env.FREE_DAILY_CHAT_LIMIT = '100';
process.env.FREE_DAILY_IMAGE_LIMIT = '6';

async function runTests() {
  console.log('🧪 Starting Phase 5: Usage Limit & Subscription Tests...\n');

  // --- Test 1: Daily Usage Reset Test (> 24 hours ago) ---
  console.log('--- Test 1: Daily Usage 24-Hour Reset ---');
  const user1Id = 101;
  // Create old usage from 2 days ago with maxed counters
  const pastDate = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString().split('T')[0];
  await db.createUserUsage(user1Id, {
    chat_count: 100,
    image_analysis_count: 6,
    last_reset_date: pastDate
  });

  const usageBefore = await db.getUserUsage(user1Id);
  assert.strictEqual(usageBefore.chat_count, 100, 'Chat count should initially be 100');
  assert.strictEqual(usageBefore.image_analysis_count, 6, 'Image count should initially be 6');

  // getOrCreateAndResetUsage should detect that >24h elapsed and reset counters to 0
  const resetUsage = await usageService.getOrCreateAndResetUsage(user1Id);
  assert.strictEqual(resetUsage.chat_count, 0, 'Chat count must reset to 0 after 24h');
  assert.strictEqual(resetUsage.image_analysis_count, 0, 'Image count must reset to 0 after 24h');
  console.log('✅ Test 1 Passed: Daily usage successfully reset after > 24 hours.\n');

  // --- Test 2: Reaching 100 Messages Limit returns HTTP 429 ---
  console.log('--- Test 2: Chat Daily Limit Reached (100 messages) ---');
  const user2Id = 102;
  const todayStr = new Date().toISOString().split('T')[0];

  // Initialize with 99 messages
  await db.createUserUsage(user2Id, {
    chat_count: 99,
    image_analysis_count: 0,
    last_reset_date: todayStr
  });

  // Mock req & res for 100th message (allowed)
  let req = { user: { id: user2Id }, body: { message: 'Hello' } };
  let nextCalled = false;
  let resStatus = null;
  let resJson = null;

  const resMock = {
    status(code) {
      resStatus = code;
      return this;
    },
    json(data) {
      resJson = data;
      return this;
    }
  };

  await checkChatLimit(req, resMock, () => { nextCalled = true; });
  assert.strictEqual(nextCalled, true, 'Message 100 should be allowed through');
  await recordChatUsage(user2Id); // Increments to 100

  // 101st message: limit is now reached (chat_count = 100 >= 100)
  nextCalled = false;
  resStatus = null;
  resJson = null;
  await checkChatLimit(req, resMock, () => { nextCalled = true; });

  assert.strictEqual(nextCalled, false, 'Message over limit should NOT proceed to next()');
  assert.strictEqual(resStatus, 429, 'Status code must be 429');
  assert.strictEqual(resJson.error, 'DAILY_LIMIT_REACHED', 'Error code must be DAILY_LIMIT_REACHED');
  assert.strictEqual(resJson.message, 'سهمیه پیام روزانه شما تمام شده است.');
  console.log('✅ Test 2 Passed: 100-message chat limit correctly rejected with HTTP 429 and Persian message.\n');

  // --- Test 3: Reaching 6 Images Limit returns HTTP 429 ---
  console.log('--- Test 3: Image Daily Limit Reached (6 images) ---');
  const user3Id = 103;
  await db.createUserUsage(user3Id, {
    chat_count: 0,
    image_analysis_count: 5,
    last_reset_date: todayStr
  });

  req = { user: { id: user3Id }, body: { image_base64: 'fakebase64' } };
  nextCalled = false;
  resStatus = null;
  resJson = null;

  // 6th image (allowed)
  await checkImageLimit(req, resMock, () => { nextCalled = true; });
  assert.strictEqual(nextCalled, true, '6th image should be allowed');
  await recordImageUsage(user3Id); // Increments to 6

  // 7th image: limit reached (image_analysis_count = 6 >= 6)
  nextCalled = false;
  resStatus = null;
  resJson = null;
  await checkImageLimit(req, resMock, () => { nextCalled = true; });

  assert.strictEqual(nextCalled, false, '7th image should NOT proceed to next()');
  assert.strictEqual(resStatus, 429, 'Status code must be 429');
  assert.strictEqual(resJson.error, 'IMAGE_LIMIT_REACHED', 'Error code must be IMAGE_LIMIT_REACHED');
  assert.strictEqual(resJson.message, 'سهمیه تحلیل تصویر امروز شما تمام شده است.');
  console.log('✅ Test 3 Passed: 6-image vision limit correctly rejected with HTTP 429 and Persian message.\n');

  // --- Test 4: Active Paid Subscription Bypasses FREE Limits ---
  console.log('--- Test 4: Paid Subscription (BUY_MONTH / BUY_YEARS) Limit Bypass ---');
  const user4Id = 104;
  // Set usage already maxed out
  await db.createUserUsage(user4Id, {
    chat_count: 150,
    image_analysis_count: 20,
    last_reset_date: todayStr
  });

  // Activate BUY_MONTH subscription for 30 days
  await subscriptionService.activateSubscription(user4Id, {
    plan_id: subscriptionService.PLANS.BUY_MONTH,
    durationDays: 30
  });

  const isPaid = await subscriptionService.isPaidSubscription(user4Id);
  assert.strictEqual(isPaid, true, 'User should be recognized as active paid subscriber');

  // Try sending chat message despite chat_count = 150
  req = { user: { id: user4Id }, body: { message: 'Paid message' } };
  nextCalled = false;
  resStatus = null;
  await checkChatLimit(req, resMock, () => { nextCalled = true; });
  assert.strictEqual(nextCalled, true, 'Paid subscriber must bypass chat limit');
  assert.strictEqual(req.isUnlimited, true, 'req.isUnlimited flag should be set');

  // Try sending image analysis despite image_count = 20
  req = { user: { id: user4Id }, body: { image_base64: 'fake' } };
  nextCalled = false;
  await checkImageLimit(req, resMock, () => { nextCalled = true; });
  assert.strictEqual(nextCalled, true, 'Paid subscriber must bypass image limit');
  console.log('✅ Test 4 Passed: Paid subscriber successfully bypassed all free limits.\n');

  // --- Test 5: Expired Subscription Auto-downgrades to FREE ---
  console.log('--- Test 5: Expired Subscription Auto-downgrades to FREE ---');
  const user5Id = 105;
  // Subscription expired yesterday
  const expiredDate = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  await db.createSubscription({
    user_id: user5Id,
    plan_id: subscriptionService.PLANS.BUY_MONTH,
    status: 'ACTIVE',
    expire_date: expiredDate
  });

  const subStatus = await subscriptionService.getUserSubscription(user5Id);
  assert.strictEqual(subStatus.plan, 'FREE', 'Expired subscription must return FREE plan');
  assert.strictEqual(subStatus.isActive, false, 'Expired subscription must have isActive: false');
  assert.strictEqual(subStatus.expireDate, null, 'Expired subscription expireDate must be null');
  console.log('✅ Test 5 Passed: Expired subscription cleanly fell back to FREE.\n');

  // --- Test 6: GET /api/subscription/status output format ---
  console.log('--- Test 6: Subscription Status Route Output ---');
  const user6Id = 106;
  await db.createUserUsage(user6Id, {
    chat_count: 25,
    image_analysis_count: 2,
    last_reset_date: todayStr
  });

  const remaining = await usageService.getRemaining(user6Id);
  assert.strictEqual(remaining.chatRemaining, 75, '100 - 25 = 75 remaining');
  assert.strictEqual(remaining.imageRemaining, 4, '6 - 2 = 4 remaining');

  // Simulate GET /api/subscription/status handler logic
  const subInfo = await subscriptionService.getUserSubscription(user6Id);
  const responseData = {
    plan: subInfo.plan,
    expireDate: subInfo.expireDate,
    chatRemaining: remaining.chatRemaining,
    imageRemaining: remaining.imageRemaining
  };

  assert.deepStrictEqual(responseData, {
    plan: 'FREE',
    expireDate: null,
    chatRemaining: 75,
    imageRemaining: 4
  }, 'Status response must match exact specification format');
  console.log('✅ Test 6 Passed: Subscription status matches exact format { plan, expireDate, chatRemaining, imageRemaining }.\n');

  console.log('🎉 ALL 6 PHASE 5 TESTS PASSED SUCCESSFULLY!');
}

runTests().catch((err) => {
  console.error('❌ Phase 5 Test Failed:', err);
  process.exit(1);
});
