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
      timeout: 45000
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

async function runDetailedE2E() {
  console.log('=== [1] HEALTH CHECK ===');
  const health = await request('GET', '/health');
  console.log('Health:', health.statusCode, health.body);

  console.log('\n=== [2] AUTHENTICATION / REGISTRATION ===');
  const userEmail = `e2e_user_${Date.now()}@bigigpt.test`;
  const regRes = await request('POST', '/api/auth/register', {
    name: 'علی تستی',
    email: userEmail,
    password: 'Password123'
  });
  console.log('Register HTTP status:', regRes.statusCode);
  console.log('Register user ID:', regRes.body?.user?.id, 'Name:', regRes.body?.user?.name);
  const token = regRes.body?.token;
  if (!token) {
    console.error('Registration failed:', regRes.body);
    process.exit(1);
  }

  console.log('\n=== [3] TEST B: TEXT CHAT ("سلام، حالت چطوره؟") ===');
  const textChat = await request('POST', '/api/chat', {
    message: 'سلام، حالت چطوره؟'
  }, {
    'Authorization': `Bearer ${token}`
  });
  console.log('Text Chat HTTP status:', textChat.statusCode);
  console.log('Intent:', textChat.body?.intent || textChat.body?.type || 'chat');
  console.log('Text Response snippet:', (textChat.body?.reply || textChat.body?.message || JSON.stringify(textChat.body)).slice(0, 200));

  console.log('\n=== [4] TEST C: IMAGE INTENT ("یک گربه سفید با چشم‌های آبی بساز") ===');
  const imgChat1 = await request('POST', '/api/chat', {
    message: 'یک گربه سفید با چشم‌های آبی بساز'
  }, {
    'Authorization': `Bearer ${token}`
  });
  console.log('Image Chat 1 HTTP status:', imgChat1.statusCode);
  console.log('Intent:', imgChat1.body?.intent || imgChat1.body?.type);
  console.log('Prompt used:', imgChat1.body?.prompt || imgChat1.body?.english_prompt || imgChat1.body?.meta?.prompt);
  console.log('Image URL/Data present:', Boolean(imgChat1.body?.imageUrl || imgChat1.body?.image || imgChat1.body?.image_url));
  console.log('Full Body summary:', {
    success: imgChat1.body?.success,
    type: imgChat1.body?.type,
    model: imgChat1.body?.model,
    prompt: imgChat1.body?.prompt,
    hasImage: Boolean(imgChat1.body?.imageUrl || imgChat1.body?.image),
    imageUrl: (imgChat1.body?.imageUrl || '').slice(0, 80)
  });

  console.log('\n=== [5] TEST D: SHORT IMAGE INTENT ("گربه بساز") ===');
  const imgChat2 = await request('POST', '/api/chat', {
    message: 'گربه بساز'
  }, {
    'Authorization': `Bearer ${token}`
  });
  console.log('Image Chat 2 HTTP status:', imgChat2.statusCode);
  console.log('Intent:', imgChat2.body?.intent || imgChat2.body?.type);
  console.log('Prompt used:', imgChat2.body?.prompt || imgChat2.body?.english_prompt || imgChat2.body?.meta?.prompt);
  console.log('Image URL/Data present:', Boolean(imgChat2.body?.imageUrl || imgChat2.body?.image || imgChat2.body?.image_url));
  console.log('Prompt summary for "گربه بساز":', imgChat2.body?.prompt);

  console.log('\n=== [6] TEST E: NON-IMAGE QUESTION ("چطور می‌توانم یک تصویر زیبا از گربه بسازم؟") ===');
  const nonImgChat = await request('POST', '/api/chat', {
    message: 'چطور می‌توانم یک تصویر زیبا از گربه بسازم؟'
  }, {
    'Authorization': `Bearer ${token}`
  });
  console.log('Non-Image HTTP status:', nonImgChat.statusCode);
  console.log('Intent:', nonImgChat.body?.intent || nonImgChat.body?.type || 'chat');
  console.log('Did it call Cloudflare/generate image?:', Boolean(nonImgChat.body?.imageUrl || nonImgChat.body?.image));
  console.log('Answer snippet:', (nonImgChat.body?.reply || nonImgChat.body?.message || '').slice(0, 150));
}

runDetailedE2E().catch(console.error);
