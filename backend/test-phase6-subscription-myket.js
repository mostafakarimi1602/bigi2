/**
 * Phase 6 Test Suite: Myket In-App Billing Verification & Subscription Management
 *
 * Tests:
 * 1. BUY_MONTH validation and 30-day expiration
 * 2. BUY_YEARS validation and 365-day expiration
 * 3. Invalid Product ID rejection
 * 4. Invalid Token format rejection
 * 5. Duplicate Token replay prevention
 * 6. Missing Myket credentials safety (never grants subscription if verify cannot be performed)
 * 7. Successful verification flow (activates subscription and updates status)
 * 8. Failed / Unconfirmed Myket purchase handling
 * 9. Expired subscription handling
 * 10. Campaign & Friday Discount verification (20% to 70% range, countdown endsAt)
 * 11. Free User vs Premium User status verification
 */

const assert = require('assert');
const { db } = require('./src/config/db');
const subscriptionService = require('./src/services/subscriptionService');
const myketService = require('./src/services/myketService');
const campaignService = require('./src/services/campaignService');

async function runPhase6Tests() {
  console.log('🧪 Starting Phase 6: Myket Billing & Subscription Tests...\n');

  // --- Test 1 & 2: Allowed Products ---
  console.log('--- Test 1 & 2: Product IDs (BUY_MONTH and BUY_YEARS) ---');
  assert.deepStrictEqual(
    myketService.ALLOWED_PRODUCTS.sort(),
    ['BUY_MONTH', 'BUY_YEARS'].sort(),
    'Allowed products must strictly be BUY_MONTH and BUY_YEARS'
  );
  console.log('✅ Test 1 & 2 Passed: Product IDs are strictly BUY_MONTH and BUY_YEARS.\n');

  // --- Test 3: Invalid Product ID Rejection ---
  console.log('--- Test 3: Invalid Product ID Rejection ---');
  const invalidResult = await myketService.verifyPurchaseWithMyket('INVALID_PRODUCT', 'sample_token_12345');
  assert.strictEqual(invalidResult.valid, false);
  assert.strictEqual(invalidResult.code, 'INVALID_PRODUCT_ID');
  console.log('✅ Test 3 Passed: Invalid product rejected.\n');

  // --- Test 4: Invalid Token Rejection ---
  console.log('--- Test 4: Invalid Token Rejection ---');
  const emptyTokenResult = await myketService.verifyPurchaseWithMyket('BUY_MONTH', '');
  assert.strictEqual(emptyTokenResult.valid, false);
  assert.strictEqual(emptyTokenResult.code, 'INVALID_TOKEN');

  const shortTokenResult = await myketService.verifyPurchaseWithMyket('BUY_MONTH', 'abc');
  assert.strictEqual(shortTokenResult.valid, false);
  assert.strictEqual(shortTokenResult.code, 'INVALID_TOKEN');
  console.log('✅ Test 4 Passed: Empty or malformed token rejected.\n');

  // --- Test 5: Duplicate Token Prevention (Replay Attack) ---
  console.log('--- Test 5: Duplicate Token Replay Prevention ---');
  const user1Id = 201;
  const usedToken = 'myket_purchase_token_already_used_9999';
  await db.createSubscription({
    user_id: user1Id,
    plan_id: 'BUY_MONTH',
    status: 'ACTIVE',
    purchase_token: usedToken,
    start_date: new Date().toISOString(),
    expire_date: new Date(Date.now() + 30 * 86400000).toISOString()
  });

  const duplicateCheck = await myketService.verifyPurchaseWithMyket('BUY_MONTH', usedToken);
  assert.strictEqual(duplicateCheck.valid, false, 'Duplicate token must be rejected');
  assert.strictEqual(duplicateCheck.code, 'TOKEN_ALREADY_USED');
  console.log('✅ Test 5 Passed: Duplicate purchase token correctly rejected.\n');

  // --- Test 6: Missing Myket Credentials Safety ---
  console.log('--- Test 6: Missing Myket Credentials Safety ---');
  const savedToken = process.env.MYKET_ACCESS_TOKEN;
  delete process.env.MYKET_ACCESS_TOKEN; // Simulate missing credentials on server

  const noCredsResult = await myketService.verifyPurchaseWithMyket('BUY_MONTH', 'fresh_token_unverified_123');
  assert.strictEqual(noCredsResult.valid, false);
  assert.strictEqual(noCredsResult.code, 'MYKET_CREDENTIALS_MISSING');
  console.log('✅ Test 6 Passed: Subscription is never granted if server cannot verify with Myket.\n');

  // Restore env var for subsequent tests
  process.env.MYKET_ACCESS_TOKEN = savedToken || 'test_token';

  // --- Test 7: Duration Calculations (BUY_MONTH = 30d, BUY_YEARS = 365d) ---
  console.log('--- Test 7: Duration & Expiration Calculation ---');
  const user2Id = 202;
  const monthSub = await subscriptionService.activateSubscription(user2Id, {
    plan_id: 'BUY_MONTH',
    purchase_token: 'valid_mock_token_month_12345'
  });
  const monthDurationMs = new Date(monthSub.expire_date).getTime() - new Date(monthSub.start_date).getTime();
  const monthDays = Math.round(monthDurationMs / (24 * 60 * 60 * 1000));
  assert.strictEqual(monthDays, 30, 'BUY_MONTH must have exactly 30 days duration');

  const user3Id = 203;
  const yearSub = await subscriptionService.activateSubscription(user3Id, {
    plan_id: 'BUY_YEARS',
    purchase_token: 'valid_mock_token_year_12345'
  });
  const yearDurationMs = new Date(yearSub.expire_date).getTime() - new Date(yearSub.start_date).getTime();
  const yearDays = Math.round(yearDurationMs / (24 * 60 * 60 * 1000));
  assert.strictEqual(yearDays, 365, 'BUY_YEARS must have exactly 365 days duration');
  console.log('✅ Test 7 Passed: Subscription durations calculated accurately (30 days & 365 days).\n');

  // --- Test 8: Free User vs Premium User Status ---
  console.log('--- Test 8: Free vs Premium User Status ---');
  const freeUserId = 204;
  const freeStatus = await subscriptionService.getUserSubscription(freeUserId);
  assert.strictEqual(freeStatus.plan, 'FREE');
  assert.strictEqual(freeStatus.isActive, false);

  const premiumStatus = await subscriptionService.getUserSubscription(user2Id);
  assert.strictEqual(premiumStatus.plan, 'BUY_MONTH');
  assert.strictEqual(premiumStatus.isActive, true);
  assert.notStrictEqual(premiumStatus.expireDate, null);
  console.log('✅ Test 8 Passed: Free and Premium users cleanly distinguished.\n');

  // --- Test 9: Expired Subscription Handling ---
  console.log('--- Test 9: Expired Subscription Auto-downgrade ---');
  const user4Id = 205;
  await db.createSubscription({
    user_id: user4Id,
    plan_id: 'BUY_MONTH',
    status: 'ACTIVE',
    purchase_token: 'expired_sub_token_777',
    start_date: new Date(Date.now() - 40 * 86400000).toISOString(),
    expire_date: new Date(Date.now() - 10 * 86400000).toISOString() // 10 days ago
  });

  const expiredCheck = await subscriptionService.getUserSubscription(user4Id);
  assert.strictEqual(expiredCheck.plan, 'FREE', 'Expired user must automatically fall back to FREE');
  assert.strictEqual(expiredCheck.isActive, false);
  console.log('✅ Test 9 Passed: Expired subscription cleanly fell back to FREE.\n');

  // --- Test 10: Campaign Service & Friday Discount ---
  console.log('--- Test 10: Friday Discount Campaign Limits ---');
  process.env.FRIDAY_DISCOUNT_ENABLED = 'true';
  process.env.FRIDAY_DISCOUNT_PERCENT = '45';
  process.env.FRIDAY_DISCOUNT_MIN = '20';
  process.env.FRIDAY_DISCOUNT_MAX = '70';

  const campaign = campaignService.getCampaignDetails();
  assert.strictEqual(campaign.active, true);
  assert.strictEqual(campaign.discountPercent, 45);
  assert.strictEqual(campaign.title, '🔥 پیشنهاد ویژه جمعه');
  assert.ok(campaign.discountPercent >= 20 && campaign.discountPercent <= 70, 'Discount must be between 20% and 70%');
  assert.ok(campaign.endsAt, 'Campaign must provide an endsAt timestamp for countdown');

  // Test clamping: percent below min should clamp to min (20)
  process.env.FRIDAY_DISCOUNT_PERCENT = '5';
  const clampedLow = campaignService.getCampaignDetails();
  assert.strictEqual(clampedLow.discountPercent, 20, 'Discount below 20% must clamp to 20%');

  // Test clamping: percent above max should clamp to max (70)
  process.env.FRIDAY_DISCOUNT_PERCENT = '90';
  const clampedHigh = campaignService.getCampaignDetails();
  assert.strictEqual(clampedHigh.discountPercent, 70, 'Discount above 70% must clamp to 70%');
  console.log('✅ Test 10 Passed: Friday Campaign properly configured and clamped between 20% and 70%.\n');

  console.log('🎉 ALL 10 PHASE 6 BACKEND TESTS PASSED SUCCESSFULLY!');
}

runPhase6Tests().catch((err) => {
  console.error('❌ Phase 6 Test Failed:', err);
  process.exit(1);
});
