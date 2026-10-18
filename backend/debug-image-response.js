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
      headers: { 'Content-Type': 'application/json', ...headers },
      timeout: 45000
    };
    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(data) }); }
        catch (e) { resolve({ status: res.statusCode, body: data }); }
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

async function debugImageResponse() {
  const reg = await request('POST', '/api/auth/register', {
    name: 'تست تصویر',
    email: `img_debug_${Date.now()}@test.com`,
    password: 'Password123'
  });
  const token = reg.body.token;
  console.log('Got token');

  const chat = await request('POST', '/api/chat', {
    message: 'یک گربه سفید با چشم‌های آبی بساز'
  }, { 'Authorization': `Bearer ${token}` });

  console.log('STATUS:', chat.status);
  console.log('KEYS:', Object.keys(chat.body));
  console.log('RAW BODY JSON:');
  console.log(JSON.stringify(chat.body, null, 2));
}

debugImageResponse().catch(console.error);
