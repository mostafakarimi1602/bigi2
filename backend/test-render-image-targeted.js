const https = require('https');

const RENDER_BASE_URL = 'https://bigi-gpt.onrender.com';

function request(method, path, body = null, headers = {}, timeoutMs = 70000) {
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
      timeout: timeoutMs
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
      reject(new Error(`Request timed out after ${timeoutMs}ms`));
    });

    if (body) {
      req.write(typeof body === 'string' ? body : JSON.stringify(body));
    }
    req.end();
  });
}

async function runTest() {
  console.log('--- Step 1: Register temporary user for testing ---');
  const email = `test_img_${Date.now()}@test.com`;
  const regRes = await request('POST', '/api/auth/register', {
    name: 'تست کننده',
    email,
    password: 'Password123'
  });
  console.log('Register response:', regRes.statusCode, regRes.body?.success ? 'SUCCESS' : 'FAILED');
  const token = regRes.body?.token;
  if (!token) {
    console.error('Cannot proceed without token:', regRes.body);
    return;
  }

  console.log('\n--- Step 2: Testing Non-Image Question ("چطور میتوانم یک تصویر زیبا از گربه بسازم؟") ---');
  const t0 = Date.now();
  const nonImgRes = await request('POST', '/api/chat', {
    message: 'چطور میتوانم یک تصویر زیبا از گربه بسازم؟'
  }, { 'Authorization': `Bearer ${token}` });
  console.log(`Non-image took ${Date.now() - t0}ms, status:`, nonImgRes.statusCode);
  console.log('Non-image response body:', JSON.stringify(nonImgRes.body, null, 2));

  console.log('\n--- Step 3: Testing Image Request ("یک گربه سفید با چشمهای آبی بساز") ---');
  const t1 = Date.now();
  const imgRes = await request('POST', '/api/chat', {
    message: 'یک گربه سفید با چشمهای آبی بساز'
  }, { 'Authorization': `Bearer ${token}` }, 90000);
  console.log(`Image request took ${Date.now() - t1}ms, status:`, imgRes.statusCode);
  if (imgRes.body) {
    const b = imgRes.body;
    console.log('Image action:', b.action);
    console.log('Image revised_prompt:', b.revised_prompt);
    console.log('Image prompt:', b.prompt);
    console.log('Image success:', b.success);
    console.log('Has image_base64:', Boolean(b.image_base64));
    if (b.image_base64) {
      console.log('image_base64 length:', b.image_base64.length);
      console.log('mime_type:', b.mime_type);
    }
    if (b.error) {
      console.log('Error returned:', b.error);
    }
  }
}

runTest().catch(console.error);
