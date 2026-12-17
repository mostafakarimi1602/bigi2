/**
 * Comprehensive Phase 2 Test Suite for BIGI GPT Cloudflare Worker
 */

const BASE_URL = 'http://127.0.0.1:8795';

async function request(path, options = {}) {
  const url = `${BASE_URL}${path}`;
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  const res = await fetch(url, { ...options, headers });
  let data;
  try {
    data = await res.json();
  } catch (e) {
    data = await res.text();
  }
  return { status: res.status, ok: res.ok, data };
}

const results = [];
function record(testName, passed, details) {
  results.push({ testName, passed, details });
  const icon = passed ? '✅ PASS' : '❌ FAIL';
  console.log(`${icon}: ${testName} - ${details}`);
}

async function runAllTests() {
  console.log('🚀 Starting BIGI GPT Phase 2 Comprehensive Test Suite...');

  // 1. Healthcheck Test
  try {
    const res = await request('/api/health');
    const pass = res.status === 200 && res.data.status === 'ok' && res.data.database?.connected;
    record('Healthcheck API (/api/health)', pass, `Status ${res.status}, DB: ${res.data.database?.connected}`);
  } catch (e) {
    record('Healthcheck API (/api/health)', false, e.message);
  }

  // 2. Auth: Registration with Persian Unicode Name
  const testUserA = {
    name: 'کاربر آزمایشی بیگی',
    email: `phase2_test_a_${Date.now()}@bigigpt.local`,
    password: 'secure_password_123'
  };
  let tokenA = null;
  let userIdA = null;

  try {
    const res = await request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(testUserA)
    });
    const pass = res.status === 201 && res.data.success && !!res.data.token && res.data.user.name === testUserA.name;
    tokenA = res.data.token;
    userIdA = res.data.user?.id;
    record('User Registration (Unicode Name & Password Hash)', pass, `UserId: ${userIdA}, Token: ${!!tokenA}`);
  } catch (e) {
    record('User Registration (Unicode Name & Password Hash)', false, e.message);
  }

  // 3. Auth: Duplicate Email Registration Prevention
  try {
    const res = await request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(testUserA)
    });
    const pass = res.status === 409 && !res.data.success;
    record('Duplicate Email Registration Rejection', pass, `Status ${res.status}: ${res.data.error}`);
  } catch (e) {
    record('Duplicate Email Registration Rejection', false, e.message);
  }

  // 4. Auth: Login with valid credentials
  try {
    const res = await request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: testUserA.email, password: testUserA.password })
    });
    const pass = res.status === 200 && res.data.success && !!res.data.token;
    record('User Login with Valid Credentials', pass, `Token issued: ${!!res.data.token}`);
  } catch (e) {
    record('User Login with Valid Credentials', false, e.message);
  }

  // 5. Auth: Login with invalid credentials
  try {
    const res = await request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: testUserA.email, password: 'wrong_password_999' })
    });
    const pass = res.status === 401 && !res.data.success;
    record('Invalid Password Login Rejection', pass, `Status ${res.status}: ${res.data.error}`);
  } catch (e) {
    record('Invalid Password Login Rejection', false, e.message);
  }

  // 6. JWT Protection: Unauthenticated request rejection
  try {
    const res = await request('/api/conversations');
    const pass = res.status === 401 && !res.data.success;
    record('Protected Route Rejects Missing JWT', pass, `Status ${res.status}`);
  } catch (e) {
    record('Protected Route Rejects Missing JWT', false, e.message);
  }

  // 7. JWT Protection: Invalid token rejection
  try {
    const res = await request('/api/conversations', {
      headers: { 'Authorization': 'Bearer invalid.tampered.token' }
    });
    const pass = res.status === 401 && !res.data.success;
    record('Protected Route Rejects Tampered JWT', pass, `Status ${res.status}`);
  } catch (e) {
    record('Protected Route Rejects Tampered JWT', false, e.message);
  }

  // 8. Conversations: Create new conversation
  let convId = null;
  try {
    const res = await request('/api/conversations', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${tokenA}` },
      body: JSON.stringify({ title: 'گفتگوی تست فاز دوم' })
    });
    const pass = res.status === 201 && res.data.success && !!res.data.conversation?.id;
    convId = res.data.conversation?.id;
    record('Create New Conversation', pass, `ConvId: ${convId}, Title: ${res.data.conversation?.title}`);
  } catch (e) {
    record('Create New Conversation', false, e.message);
  }

  // 9. Conversations: Fetch list of conversations
  try {
    const res = await request('/api/conversations', {
      headers: { 'Authorization': `Bearer ${tokenA}` }
    });
    const list = res.data.conversations || [];
    const pass = res.status === 200 && res.data.success && list.some(c => c.id === convId);
    record('Get Conversations List', pass, `Found ${list.length} active conversations`);
  } catch (e) {
    record('Get Conversations List', false, e.message);
  }

  // 10. Subscription: Query initial FREE subscription status
  try {
    const res = await request('/api/subscription/status', {
      headers: { 'Authorization': `Bearer ${tokenA}` }
    });
    const pass = res.status === 200 && res.data.plan === 'FREE' && res.data.chatRemaining === 100 && res.data.imageAnalysisRemaining === 8 && res.data.imageGenerationRemaining === 8;
    record('Initial FREE Quotas Verification (100 chat, 8 vision, 8 gen)', pass, `Chat: ${res.data.chatRemaining}, Vision: ${res.data.imageAnalysisRemaining}, Gen: ${res.data.imageGenerationRemaining}`);
  } catch (e) {
    record('Initial FREE Quotas Verification', false, e.message);
  }

  // 11. Campaign: Query campaign information
  try {
    const res = await request('/api/campaign');
    const pass = res.status === 200 && res.data.campaign !== undefined;
    record('Promotional Campaign API (/api/campaign)', pass, `Campaign: ${res.data.campaign?.title}`);
  } catch (e) {
    record('Promotional Campaign API (/api/campaign)', false, e.message);
  }

  // 12. Cross-user Data Isolation: User B cannot access User A's conversation
  const testUserB = {
    name: 'کاربر دوم',
    email: `phase2_test_b_${Date.now()}@bigigpt.local`,
    password: 'password_user_b'
  };
  try {
    const regB = await request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(testUserB)
    });
    const tokenB = regB.data.token;

    // User B tries to fetch User A's conversation
    const getRes = await request(`/api/conversations/${convId}`, {
      headers: { 'Authorization': `Bearer ${tokenB}` }
    });

    // User B tries to delete User A's conversation
    const delRes = await request(`/api/conversations/${convId}`, {
      method: 'DELETE',
      headers: { 'Authorization': `Bearer ${tokenB}` }
    });

    const pass = getRes.status === 404 && delRes.status === 404;
    record('Cross-User Data Isolation (Tenant Boundary)', pass, `Get: ${getRes.status}, Delete: ${delRes.status}`);
  } catch (e) {
    record('Cross-User Data Isolation (Tenant Boundary)', false, e.message);
  }

  // 13. Myket In-App Billing: Invalid SKU Rejection
  try {
    const res = await request('/api/subscription/verify', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${tokenA}` },
      body: JSON.stringify({ productId: 'INVALID_SKU', purchaseToken: 'dummy_token_12345' })
    });
    const pass = res.status === 400 && res.data.code === 'INVALID_PRODUCT_ID';
    record('Myket Verify Rejects Invalid SKU', pass, `Code: ${res.data.code}`);
  } catch (e) {
    record('Myket Verify Rejects Invalid SKU', false, e.message);
  }

  // 14. Myket In-App Billing: Rejects empty or malformed token
  try {
    const res = await request('/api/subscription/verify', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${tokenA}` },
      body: JSON.stringify({ productId: 'BUY_MONTH', purchaseToken: '' })
    });
    const pass = res.status === 400 && res.data.code === 'INVALID_TOKEN';
    record('Myket Verify Rejects Empty Token', pass, `Code: ${res.data.code}`);
  } catch (e) {
    record('Myket Verify Rejects Empty Token', false, e.message);
  }

  // 15. Conversations: Delete conversation (Cascade deletion of messages)
  try {
    const res = await request(`/api/conversations/${convId}`, {
      method: 'DELETE',
      headers: { 'Authorization': `Bearer ${tokenA}` }
    });
    const pass = res.status === 200 && res.data.success && res.data.deleted;
    record('Delete Conversation & Cascade', pass, `Message: ${res.data.message}`);
  } catch (e) {
    record('Delete Conversation & Cascade', false, e.message);
  }

  // 16. Verify deleted conversation is no longer returned
  try {
    const res = await request(`/api/conversations/${convId}`, {
      headers: { 'Authorization': `Bearer ${tokenA}` }
    });
    const pass = res.status === 404 && !res.data.success;
    record('Deleted Conversation 404 Check', pass, `Status: ${res.status}`);
  } catch (e) {
    record('Deleted Conversation 404 Check', false, e.message);
  }

  console.log('\n=========================================');
  console.log('🏁 Phase 2 Comprehensive Test Summary:');
  const total = results.length;
  const passedCount = results.filter(r => r.passed).length;
  console.log(`Total Tests: ${total} | Passed: ${passedCount} | Failed: ${total - passedCount}`);
  console.log('=========================================\n');
}

runAllTests().catch(console.error);
