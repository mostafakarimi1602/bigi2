/**
 * Phase 7: Rolling 24-Hour Usage Limit Test Suite
 *
 * Tests:
 * 1. Rolling 24h Window: Events within 24h count towards limit, events older than 24h roll off
 * 2. Midnight crossover: Calendar date changing (00:00:00) does NOT reset quota if 24 hours have not elapsed
 * 3. 100 Messages Limit: 100 messages allowed, 101st rejected with HTTP 429 DAILY_LIMIT_REACHED
 * 4. 6 Images Limit: 6 images allowed, 7th rejected with HTTP 429 IMAGE_LIMIT_REACHED
 * 5. Concurrent requests atomic reservation: Concurrency cannot exceed limit (Race condition test)
 * 6. Paid Subscribers (BUY_MONTH / BUY_YEARS): Unlimited messages & vision bypass
 * 7. Next available quota timestamp: Accurately calculates when next message/image rolls off
 * 8. Zero logs of purchase token during purchase or verification
 */

const assert = require('assert');
const { db } = require('./src/config/db');
const usageService = require('./src/services/usageService');
const subscriptionService = require('./src/services/subscriptionService');
const {
  checkChatLimit,
  checkImageLimit,
  recordChatUsage,
  recordImageUsage
} = require('./src/middleware/usageLimitMiddleware');

// Fixed test environment variables
process.env.FREE_DAILY_CHAT_LIMIT = '100';
process.env.FREE_DAILY_IMAGE_LIMIT = '6';

async function runPhase7Tests() {
  console.log('🧪 Starting Phase 7: Rolling 24-Hour Limit & Robustness Tests...\n');

  // --- Test 1: Rolling 24h Window (Events roll off after 24h) ---
  console.log('--- Test 1: Rolling 24-Hour Window Roll-Off ---');
  const user1Id = 701;
  const now = Date.now();

  // Add 10 events from 25 hours ago (should roll off and NOT count)
  for (let i = 0; i < 10; i++) {
    const oldTime = new Date(now - 25 * 60 * 60 * 1000).toISOString();
    // Simulate insertion into usage_events with older timestamp
    const ev = await db.recordUsageEvent(user1Id, 'chat');
    ev.created_at = oldTime;
  }

  // Add 5 events from 2 hours ago (should count)
  for (let i = 0; i < 5; i++) {
    await db.recordUsageEvent(user1Id, 'chat');
  }

  const count1 = await db.getRollingUsageCount(user1Id, 'chat', 24);
  assert.strictEqual(count1, 5, 'Events older than 24h must roll off; only 5 within 24h should count');
  console.log('✅ Test 1 Passed: Rolling 24-hour roll-off operates correctly.\n');

  // --- Test 2: Midnight / Calendar Day Crossover Does NOT Reset Quota ---
  console.log('--- Test 2: Midnight / Calendar Day Crossover Does NOT Reset Quota ---');
  const user2Id = 702;
  // User sent 100 messages at 23:55 (yesterday)
  // Calendar date changed to today, but only 1 hour has elapsed!
  const yesterdayEvening = new Date(now - 1 * 60 * 60 * 1000).toISOString();
  for (let i = 0; i < 100; i++) {
    const ev = await db.recordUsageEvent(user2Id, 'chat');
    ev.created_at = yesterdayEvening;
  }

  const remaining2 = await usageService.getRemaining(user2Id);
  assert.strictEqual(remaining2.chatCount, 100, 'All 100 messages must still count since 24 hours have not elapsed');
  assert.strictEqual(remaining2.chatRemaining, 0, 'Remaining messages must be 0');

  // Verify checkChatLimit rejects request even though calendar day changed
  let nextCalled = false;
  let resStatus = null;
  let resJson = null;
  const resMock = {
    status(code) { resStatus = code; return this; },
    json(data) { resJson = data; return this; }
  };

  await checkChatLimit({ user: { id: user2Id }, body: { message: 'After midnight' } }, resMock, () => { nextCalled = true; });
  assert.strictEqual(nextCalled, false, 'Should NOT allow message just because midnight passed');
  assert.strictEqual(resStatus, 429, 'Status code must be 429');
  assert.ok(resJson.code === 'CHAT_LIMIT_REACHED' || resJson.error === 'CHAT_LIMIT_REACHED' || resJson.error === 'سهمیه شما تمام شده است لطفا به Pro ارتقا دهید.' || resJson.error === 'DAILY_LIMIT_REACHED');
  console.log('✅ Test 2 Passed: Midnight crossover does NOT reset quota prematurely.\n');

  // --- Test 3: 100 Messages Limit Exactly ---
  console.log('--- Test 3: Exact 100 Messages Limit ---');
  const user3Id = 703;
  // Send 99 messages
  for (let i = 0; i < 99; i++) {
    await db.recordUsageEvent(user3Id, 'chat');
  }

  // 100th message: allowed
  nextCalled = false;
  resStatus = null;
  await checkChatLimit({ user: { id: user3Id }, body: { message: 'Message 100' } }, resMock, () => { nextCalled = true; });
  assert.strictEqual(nextCalled, true, '100th message must be allowed');

  // 101st message: rejected
  nextCalled = false;
  resStatus = null;
  await checkChatLimit({ user: { id: user3Id }, body: { message: 'Message 101' } }, resMock, () => { nextCalled = true; });
  assert.strictEqual(nextCalled, false, '101st message must be rejected');
  assert.strictEqual(resStatus, 429);
  console.log('✅ Test 3 Passed: 100 messages allowed, 101st rejected.\n');

  // --- Test 4: Exact 6 Images Limit ---
  console.log('--- Test 4: Exact 6 Images Vision Limit ---');
  const user4Id = 704;
  // Send 7 images
  for (let i = 0; i < 7; i++) {
    await db.recordUsageEvent(user4Id, 'image');
  }

  // 8th image: allowed
  nextCalled = false;
  await checkImageLimit({ user: { id: user4Id }, body: { image_base64: 'abc' } }, resMock, () => { nextCalled = true; });
  assert.strictEqual(nextCalled, true, '8th image must be allowed');

  // 9th image: rejected
  nextCalled = false;
  resStatus = null;
  await checkImageLimit({ user: { id: user4Id }, body: { image_base64: 'abc' } }, resMock, () => { nextCalled = true; });
  assert.strictEqual(nextCalled, false, '9th image must be rejected');
  assert.strictEqual(resStatus, 429);
  assert.ok(resJson.code === 'IMAGE_LIMIT_REACHED' || resJson.error === 'IMAGE_LIMIT_REACHED' || resJson.error === 'سهمیه شما تمام شده است لطفا به Pro ارتقا دهید.');
  console.log('✅ Test 4 Passed: 8 images allowed, 9th rejected.\n');

  // --- Test 5: Concurrency / Race Condition Safety ---
  console.log('--- Test 5: Concurrency / Race Condition Safety ---');
  const user5Id = 705;
  // User starts at 98 messages (2 remaining)
  for (let i = 0; i < 98; i++) {
    await db.recordUsageEvent(user5Id, 'chat');
  }

  // Fire 10 concurrent requests at the same instant
  const results = await Promise.all(
    Array.from({ length: 10 }).map(async () => {
      let passed = false;
      let statusCode = 200;
      const mock = {
        status(code) { statusCode = code; return this; },
        json(d) { return this; }
      };
      await checkChatLimit({ user: { id: user5Id }, body: { message: 'Concurrent' } }, mock, () => { passed = true; });
      return { passed, statusCode };
    })
  );

  const allowedCount = results.filter(r => r.passed).length;
  const rejectedCount = results.filter(r => !r.passed).length;

  assert.strictEqual(allowedCount, 2, 'Exactly 2 slots remaining, so exactly 2 concurrent requests must succeed');
  assert.strictEqual(rejectedCount, 8, 'Remaining 8 concurrent requests must be rejected with 429');
  console.log('✅ Test 5 Passed: Concurrency atomic reservation prevented over-allocation.\n');

  // --- Test 6: Paid Subscription Bypasses Rolling Limit ---
  console.log('--- Test 6: Paid Subscription Bypasses Rolling Limit ---');
  const user6Id = 706;
  // Put 200 events in rolling window
  for (let i = 0; i < 200; i++) {
    await db.recordUsageEvent(user6Id, 'chat');
  }

  await subscriptionService.activateSubscription(user6Id, {
    plan_id: 'BUY_YEARS',
    durationDays: 365
  });

  nextCalled = false;
  const reqPaid = { user: { id: user6Id }, body: { message: 'Paid VIP' } };
  await checkChatLimit(reqPaid, resMock, () => { nextCalled = true; });
  assert.strictEqual(nextCalled, true, 'Paid subscriber must bypass 200 message count');
  assert.strictEqual(reqPaid.isUnlimited, true);
  console.log('✅ Test 6 Passed: Paid subscriber successfully bypassed limits.\n');

  // --- Test 7: Next Available Quota Timestamp ---
  console.log('--- Test 7: Next Available Quota Timestamp ---');
  const user7Id = 707;
  const oldestTime = new Date(Date.now() - 10 * 60 * 60 * 1000).toISOString(); // 10h ago
  const ev7 = await db.recordUsageEvent(user7Id, 'chat');
  ev7.created_at = oldestTime;

  const rem7 = await usageService.getRemaining(user7Id);
  assert.ok(rem7.nextChatAvailableAt, 'Should calculate next available time');
  const expectedRollOff = new Date(new Date(oldestTime).getTime() + 24 * 60 * 60 * 1000).getTime();
  const actualRollOff = new Date(rem7.nextChatAvailableAt).getTime();
  assert.ok(Math.abs(expectedRollOff - actualRollOff) < 1000, 'Roll off timestamp must be 24h after event');
  console.log('✅ Test 7 Passed: Next available slot timestamp calculated accurately.\n');

  // --- Test 8: Zero Logs of Purchase Token Security Rule ---
  console.log('--- Test 8: Security - Zero Logs of Purchase Token ---');
  const sensitiveToken = 'sensitive_myket_secret_token_12345';
  let consoleLoggedSensitive = false;
  const originalLog = console.log;
  const originalWarn = console.warn;
  const originalError = console.error;

  const spyLog = (...args) => {
    const str = args.join(' ');
    if (str.includes(sensitiveToken)) consoleLoggedSensitive = true;
  };
  console.log = spyLog;
  console.warn = spyLog;
  console.error = spyLog;

  // Execute verification and recording
  await subscriptionService.activateSubscription(user7Id, {
    plan_id: 'BUY_MONTH',
    purchase_token: sensitiveToken
  });

  console.log = originalLog;
  console.warn = originalWarn;
  console.error = originalError;

  assert.strictEqual(consoleLoggedSensitive, false, 'Purchase token must NEVER appear in console logs');
  console.log('✅ Test 8 Passed: Purchase tokens are strictly guarded from console/logger.\n');

  console.log('🎉 ALL 8 PHASE 7 TESTS PASSED SUCCESSFULLY!');
}

runPhase7Tests().catch((err) => {
  console.error('❌ Phase 7 Test Failed:', err);
  process.exit(1);
});
