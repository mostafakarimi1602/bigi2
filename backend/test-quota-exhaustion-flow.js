/**
 * Test Quota Exhaustion & Server Enforcement
 * Verifies that when a FREE user exhausts chatRemaining or imageRemaining,
 * the backend middleware strictly rejects further usage with HTTP 429 and limit error codes.
 */

const { checkChatLimit, checkImageLimit, recordChatUsage, recordImageUsage } = require('./src/middleware/usageLimitMiddleware');
const usageService = require('./src/services/usageService');

async function testQuotaEnforcement() {
  console.log('🧪 Starting Quota Exhaustion & Middleware Enforcement Tests...');

  function createMockReqRes(user) {
    const req = { user, body: {} };
    const res = {
      statusCode: 200,
      jsonBody: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(data) {
        this.jsonBody = data;
        return this;
      }
    };
    return { req, res };
  }

  // 1. Paid user bypasses checkChatLimit and checkImageLimit
  const paidUser = { id: 9999, plan: 'BUY_YEARS' };
  let calledNext = false;
  const { req: pReq, res: pRes } = createMockReqRes(paidUser);
  await checkChatLimit(pReq, pRes, () => { calledNext = true; });

  if (calledNext && pRes.statusCode === 200) {
    console.log('✅ [Paid User] BUY_YEARS user bypasses chat limits cleanly.');
  } else {
    throw new Error('Paid user was unexpectedly blocked!');
  }

  // 2. Free user with zero chat quota
  const testUserId = 77770 + Math.floor(Math.random() * 1000);
  const freeUser = { id: testUserId, plan: 'FREE' };

  // Artificially record 100 chat messages to exhaust limit
  for (let i = 0; i < 100; i++) {
    await recordChatUsage(testUserId);
  }

  // Now attempt 101st message
  calledNext = false;
  const { req: fReq, res: fRes } = createMockReqRes(freeUser);
  await checkChatLimit(fReq, fRes, () => { calledNext = true; });

  if (!calledNext && fRes.statusCode === 429 && (fRes.jsonBody.error === 'CHAT_LIMIT_REACHED' || fRes.jsonBody.code === 'CHAT_LIMIT_REACHED')) {
    console.log('✅ [Chat Quota Exhaustion] HTTP 429 CHAT_LIMIT_REACHED returned when limit reached.');
    console.log(`   Message: ${fRes.jsonBody.message}`);
  } else {
    throw new Error(`Expected HTTP 429 CHAT_LIMIT_REACHED, got ${fRes.statusCode} calledNext=${calledNext} body=${JSON.stringify(fRes.jsonBody)}`);
  }

  // 3. Free user image quota exhaustion
  const testImgUserId = 88880 + Math.floor(Math.random() * 1000);
  const freeImgUser = { id: testImgUserId, plan: 'FREE' };

  // Record 8 image analyses
  for (let i = 0; i < 8; i++) {
    await recordImageUsage(testImgUserId);
  }

  // Attempt 9th image analysis
  calledNext = false;
  const { req: iReq, res: iRes } = createMockReqRes(freeImgUser);
  await checkImageLimit(iReq, iRes, () => { calledNext = true; });

  if (!calledNext && iRes.statusCode === 429 && (iRes.jsonBody.error === 'IMAGE_LIMIT_REACHED' || iRes.jsonBody.code === 'IMAGE_LIMIT_REACHED' || iRes.jsonBody.code === 'IMAGE_ANALYSIS_LIMIT_REACHED')) {
    console.log('✅ [Image Quota Exhaustion] HTTP 429 IMAGE_LIMIT_REACHED returned when limit reached.');
    console.log(`   Message: ${iRes.jsonBody.message}`);
  } else {
    throw new Error(`Expected HTTP 429 IMAGE_LIMIT_REACHED, got ${iRes.statusCode} calledNext=${calledNext} body=${JSON.stringify(iRes.jsonBody)}`);
  }

  console.log('\n🎉 ALL QUOTA ENFORCEMENT BACKEND TESTS PASSED SUCCESSFULLY!');
}

testQuotaEnforcement().catch(err => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
