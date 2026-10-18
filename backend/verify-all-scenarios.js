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

async function verifyAll() {
  console.log('--- Registering new user ---');
  const reg = await request('POST', '/api/auth/register', {
    name: 'تست کننده سیستم',
    email: `verifier_${Date.now()}@test.com`,
    password: 'Password123'
  });
  const token = reg.body?.token;
  console.log('User registered with token prefix:', token ? token.substring(0, 15) + '...' : 'none');

  console.log('\n--- 1. Text message: "سلام، حالت چطوره؟" ---');
  const textRes = await request('POST', '/api/chat', {
    message: 'سلام، حالت چطوره؟'
  }, { 'Authorization': `Bearer ${token}` });
  console.log('Status:', textRes.status);
  console.log('Type:', textRes.body?.type || 'chat');
  console.log('Reply:', textRes.body?.reply);

  console.log('\n--- 2. Image request 1: "یک گربه سفید با چشم‌های آبی بساز" ---');
  const img1 = await request('POST', '/api/chat', {
    message: 'یک گربه سفید با چشم‌های آبی بساز'
  }, { 'Authorization': `Bearer ${token}` });
  console.log('Status:', img1.status);
  console.log('Type:', img1.body?.type);
  console.log('Original Prompt:', img1.body?.original_prompt);
  console.log('English Prompt:', img1.body?.prompt);
  console.log('Image Base64 length:', img1.body?.image ? img1.body.image.length : 0);
  console.log('Mime Type:', img1.body?.mime_type);

  console.log('\n--- 3. Image request 2 (short prompt): "گربه بساز" ---');
  const img2 = await request('POST', '/api/chat', {
    message: 'گربه بساز'
  }, { 'Authorization': `Bearer ${token}` });
  console.log('Status:', img2.status);
  console.log('Type:', img2.body?.type);
  console.log('Original Prompt:', img2.body?.original_prompt);
  console.log('English Prompt:', img2.body?.prompt);
  console.log('Image Base64 length:', img2.body?.image ? img2.body.image.length : 0);
  console.log('Mime Type:', img2.body?.mime_type);

  console.log('\n--- 4. Non-image question: "چطور می‌توانم یک تصویر زیبا از گربه بسازم؟" ---');
  const nonImg = await request('POST', '/api/chat', {
    message: 'چطور می‌توانم یک تصویر زیبا از گربه بسازم؟'
  }, { 'Authorization': `Bearer ${token}` });
  console.log('Status:', nonImg.status);
  console.log('Type:', nonImg.body?.type || 'chat');
  console.log('Is Image Returned?:', Boolean(nonImg.body?.image));
  console.log('Reply Preview:', (nonImg.body?.reply || '').substring(0, 150));
}

verifyAll().catch(console.error);
