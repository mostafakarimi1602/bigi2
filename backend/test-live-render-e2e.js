const https = require('https');

const RENDER_BASE_URL = 'https://bigi-gpt.onrender.com';

function request(method, path, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, RENDER_BASE_URL);
    const options = {
      hostname: url.hostname,
      port: 443,
      path: url.pathname + url.search,
      method: method,
      headers: {
        'Content-Type': 'application/json',
        ...headers
      },
      timeout: 30000
    };

    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        let parsed = null;
        try {
          parsed = JSON.parse(data);
        } catch (e) {
          parsed = data;
        }
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: parsed
        });
      });
    });

    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Request timed out'));
    });

    if (body) {
      req.write(typeof body === 'string' ? body : JSON.stringify(body));
    }
    req.end();
  });
}

async function runLiveTest() {
  console.log('====================================================');
  console.log('📡 Testing LIVE Render Backend: ' + RENDER_BASE_URL);
  console.log('====================================================\n');

  // 1. Health check
  console.log('--- Step 1: Health Check ---');
  const healthRes = await request('GET', '/health');
  console.log('Health Status:', healthRes.statusCode, JSON.stringify(healthRes.body));

  // 2. Test registration validation with 1-character name
  console.log('\n--- Step 2: Test Register with 1-char name ("م") ---');
  const reg1Char = await request('POST', '/api/auth/register', {
    name: 'م',
    email: `test_m_${Date.now()}@test.com`,
    password: 'Password123'
  });
  console.log('1-char name response:', reg1Char.statusCode, JSON.stringify(reg1Char.body));

  // 3. Test register without name (reproducing user issue)
  console.log('\n--- Step 3: Test Register WITHOUT name (what old Android sent) ---');
  const regNoName = await request('POST', '/api/auth/register', {
    email: `test_noname_${Date.now()}@test.com`,
    password: 'Password123'
  });
  console.log('No-name response:', regNoName.statusCode, JSON.stringify(regNoName.body));

  // 4. Test register with Persian name ("علی")
  console.log('\n--- Step 4: Test Register with Persian name ("علی") ---');
  const testEmail = `test_ali_${Date.now()}@test.com`;
  const regAli = await request('POST', '/api/auth/register', {
    name: 'علی',
    email: testEmail,
    password: 'Password123'
  });
  console.log('Register "علی" response:', regAli.statusCode, JSON.stringify(regAli.body));

  let token = regAli.body?.token;
  if (!token) {
    console.error('❌ Failed to get auth token for live testing.');
    return;
  }
  console.log('✅ Registered user "علی", received JWT token.');

  // 5. Test Chat with text: "سلام، حالت چطوره؟"
  console.log('\n--- Step 5: Live Chat Test ("سلام، حالت چطوره؟") ---');
  const chatRes = await request('POST', '/api/chat', {
    message: 'سلام، حالت چطوره؟'
  }, {
    'Authorization': `Bearer ${token}`
  });
  console.log('Chat Status:', chatRes.statusCode);
  console.log('Chat Response Body:', JSON.stringify(chatRes.body, null, 2));

  // 6. Test Image Intent: "یک گربه سفید با چشمهای آبی بساز"
  console.log('\n--- Step 6: Live Image Intent Test ("یک گربه سفید با چشمهای آبی بساز") ---');
  const imageChatRes = await request('POST', '/api/chat', {
    message: 'یک گربه سفید با چشمهای آبی بساز'
  }, {
    'Authorization': `Bearer ${token}`
  });
  console.log('Image Chat Status:', imageChatRes.statusCode);
  console.log('Image Chat Response Body:', JSON.stringify(imageChatRes.body, null, 2));

  // 7. Test Non-Image Question: "چطور میتوانم یک تصویر زیبا از گربه بسازم؟"
  console.log('\n--- Step 7: Live Non-Image Query ("چطور میتوانم یک تصویر زیبا از گربه بسازم؟") ---');
  const nonImageRes = await request('POST', '/api/chat', {
    message: 'چطور میتوانم یک تصویر زیبا از گربه بسازم؟'
  }, {
    'Authorization': `Bearer ${token}`
  });
  console.log('Non-Image Status:', nonImageRes.statusCode);
  console.log('Non-Image Response Body:', JSON.stringify(nonImageRes.body, null, 2));
}

runLiveTest().catch(console.error);
