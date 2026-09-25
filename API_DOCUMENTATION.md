# مستندات فنی و راهنمای کامل Backend و دیتابیس Render برای BIGI GPT

این سند شامل مشخصات فنی، معماری دیتابیس PostgreSQL، مسیرهای API احراز هویت (Authentication)، و راهنمای راه‌اندازی و دیپلوی روی سرویس **Render** می‌باشد.

---

## ۱. معماری کلی سیستم (System Architecture)

پروژه **BIGI GPT** از یک معماری تفکیک‌شده کلاینت-سرور با استانداردهای Production-Ready بهره می‌برد:

```
┌─────────────────────────────────────────────────────────┐
│                    Android Application                  │
│  - Jetpack Compose M3 UI (Dark Cyberpunk Theme)         │
│  - Retrofit + OkHttp + Moshi (JWT Bearer Auth)          │
│  - AuthPreferences (Local Encrypted/Private Storage)     │
└────────────────────────────┬────────────────────────────┘
                             │ HTTPS (JSON API)
                             ▼
┌─────────────────────────────────────────────────────────┐
│                 Node.js Express Backend                 │
│  - Helmet Security & CORS Configured                    │
│  - bcryptjs Password Hashing (Salt Rounds = 10)         │
│  - jsonwebtoken (30-day JWT signed with JWT_SECRET)    │
│  - RESTful Auth Endpoints & Health Check                │
└────────────────────────────┬────────────────────────────┘
                             │ SSL Connection Pool (pg)
                             ▼
┌─────────────────────────────────────────────────────────┐
│            Render PostgreSQL Managed Database           │
│  - Tables: users, conversations, messages, requests     │
│  - Indexes on email, user_id, conversation_id           │
│  - Auto-migration on server boot                        │
└─────────────────────────────────────────────────────────┘
```

---

## ۲. متغیرهای محیطی (Environment Variables)

برای دیپلوی روی Render یا اجرای محلی، این متغیرها در فایل `.env` یا در تب **Environment** داشبورد Render تنظیم می‌شوند:

| نام متغیر | توضیحات | مقدار نمونه |
| :--- | :--- | :--- |
| `PORT` | پورت سرور Express (به‌طور خودکار توسط Render تنظیم می‌شود) | `5000` یا `10000` |
| `NODE_ENV` | محیط اجرای برنامه | `production` |
| `DATABASE_URL` | آدرس اتصال به PostgreSQL در Render | `postgres://user:pass@dpg-xxx.render.com/bigigpt_db` |
| `JWT_SECRET` | کلید مخفی برای امضا و اعتبارسنجی توکن‌های JWT | یک رشته تصادفی و امن (حداقل ۳۲ کاراکتر) |
| `GROQ_API_KEY` | کلید دسترسی به سرویس هوش مصنوعی Groq | `gsk_...` |
| `GROQ_MODEL` | مدل زبانی چت (خوانده‌شده از متغیر محیطی بدون fallback هاردکد) | `openai/gpt-oss-120b` |
| `GROQ_VISION_MODEL` | مدل تحلیل تصاویر چندرسانه‌ای (خوانده‌شده از متغیر محیطی بدون fallback هاردکد) | `qwen/qwen3.8-27b` |

---

## ۳. طرح دیتابیس (Database Schema)

کدهای ساخت جداول در فایل `/backend/schema.sql` و همچنین به‌صورت خودکار در تابع `initDatabase()` در `/backend/src/config/db.js` پیاده‌سازی شده‌اند:

### جدول کاربران (`users`)
```sql
CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    name VARCHAR(120) NOT NULL,
    email VARCHAR(255) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
```

### جدول مکالمات (`conversations`)
```sql
CREATE TABLE IF NOT EXISTS conversations (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title VARCHAR(255) DEFAULT 'New Conversation',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
```

### جدول پیام‌ها (`messages`)
```sql
CREATE TABLE IF NOT EXISTS messages (
    id SERIAL PRIMARY KEY,
    conversation_id INTEGER REFERENCES conversations(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    sender VARCHAR(20) NOT NULL CHECK (sender IN ('user', 'assistant', 'system')),
    content TEXT NOT NULL,
    image_url TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
```

---

## ۴. مستندات کامل API احراز هویت (Authentication Endpoints)

تمام پاسخ‌ها با قالب استاندارد JSON ارسال می‌شوند.

### ۴.۱. ثبت‌نام کاربر جدید (`POST /api/auth/register`)

این متد برای ایجاد کاربر جدید در دیتابیس استفاده می‌شود. رمز عبور قبل از ذخیره‌سازی با الگوریتم bcrypt و salt rounds=10 هش می‌شود.

- **URL:** `/api/auth/register`
- **Method:** `POST`
- **Headers:** `Content-Type: application/json`
- **Request Body:**
```json
{
  "name": "علی رضایی",
  "email": "ali@example.com",
  "password": "mypassword123"
}
```

- **پاسخ موفق (HTTP 201 Created):**
```json
{
  "success": true,
  "message": "ثبت‌نام با موفقیت انجام شد.",
  "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "user": {
    "id": 1,
    "name": "علی رضایی",
    "email": "ali@example.com",
    "created_at": "2026-09-17T10:30:00.000Z"
  }
}
```

- **خطای اعتبارسنجی ورودی (HTTP 400 Bad Request):**
```json
{
  "success": false,
  "error": "رمز عبور باید حداقل ۶ کاراکتر باشد."
}
```

- **خطای ایمیل تکراری (HTTP 409 Conflict):**
```json
{
  "success": false,
  "error": "کاربری با این ایمیل قبلاً ثبت‌نام کرده است."
}
```

---

### ۴.۲. ورود به حساب کاربری (`POST /api/auth/login`)

بررسی وجود ایمیل و مقایسه امن رمز عبور هش‌شده با bcrypt.

- **URL:** `/api/auth/login`
- **Method:** `POST`
- **Headers:** `Content-Type: application/json`
- **Request Body:**
```json
{
  "email": "ali@example.com",
  "password": "mypassword123"
}
```

- **پاسخ موفق (HTTP 200 OK):**
```json
{
  "success": true,
  "message": "ورود موفقیت‌آمیز بود.",
  "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "user": {
    "id": 1,
    "name": "علی رضایی",
    "email": "ali@example.com",
    "created_at": "2026-09-17T10:30:00.000Z"
  }
}
```

- **خطای ورود / مشخصات نامعتبر (HTTP 401 Unauthorized):**
```json
{
  "success": false,
  "error": "ایمیل یا رمز عبور اشتباه است."
}
```

---

### ۴.۳. دریافت اطلاعات کاربر فعلی (`GET /api/auth/me`)

برای اعتبارسنجی توکن و بازخوانی اطلاعات پروفایل کاربر در زمان ورود مجدد.

- **URL:** `/api/auth/me`
- **Method:** `GET`
- **Headers:**
  - `Authorization: Bearer <YOUR_JWT_TOKEN>`

- **پاسخ موفق (HTTP 200 OK):**
```json
{
  "success": true,
  "user": {
    "id": 1,
    "name": "علی رضایی",
    "email": "ali@example.com",
    "created_at": "2026-09-17T10:30:00.000Z"
  }
}
```

- **خطای عدم وجود توکن (HTTP 401 Unauthorized):**
```json
{
  "success": false,
  "error": "توکن احراز هویت ارسال نشده است. لطفاً ابتدا وارد حساب کاربری خود شوید."
}
```

- **خطای توکن منقضی یا جعلی (HTTP 403 Forbidden):**
```json
{
  "success": false,
  "error": "نشست کاربری شما نامعتبر یا منقضی شده است. لطفاً دوباره وارد شوید."
}
```

---

### ۴.۴. خروج از حساب کاربری (`POST /api/auth/logout`)

- **URL:** `/api/auth/logout`
- **Method:** `POST`
- **Headers:**
  - `Authorization: Bearer <YOUR_JWT_TOKEN>`

- **پاسخ موفق (HTTP 200 OK):**
```json
{
  "success": true,
  "message": "خروج با موفقیت انجام شد."
}
```

---

### ۴.۵. بررسی سلامت سرور و دیتابیس (`GET /health` یا `GET /api/health`)

تست وضعیت اتصال به دیتابیس Render و سرور.

- **URL:** `/api/health` یا `/health`
- **Method:** `GET`

- **پاسخ موفق (HTTP 200 OK):**
```json
{
  "status": "ok",
  "app": "BIGI GPT Backend",
  "version": "1.0.0",
  "timestamp": "2026-09-17T10:35:12.000Z",
  "database": {
    "connected": true,
    "type": "PostgreSQL (Render)"
  },
  "groqConfigured": true,
  "dbConfigured": true
}
```

---

## ۵. مستندات چت هوش مصنوعی GROQ (`POST /api/chat`)

این اندپوینت مسئول دریافت پیام کاربر از اپلیکیشن اندروید، احراز هویت با JWT، اعمال محدودیت نرخ درخواست (Rate Limiting) و اعتبارسنجی طول پیام، ارسال به GROQ API و بازگرداندن پاسخ هوش مصنوعی است.

- **URL:** `/api/chat`
- **Method:** `POST`
- **Headers:**
  - `Content-Type: application/json`
  - `Authorization: Bearer <YOUR_JWT_TOKEN>`

### ۵.۱. ساختار درخواست (Request Body)

```json
{
  "message": "سلام، لطفاً یک ایده کسب‌وکار به من بده",
  "conversation_id": 1,
  "history": [
    { "sender": "user", "content": "سلام" },
    { "sender": "assistant", "content": "سلام! من BIGI GPT هستم. چطور می‌توانم کمکتان کنم؟" }
  ]
}
```

یا برای تحلیل چندرسانه‌ای با مدل Vision:
```json
{
  "message": "این تصویر را تحلیل کن",
  "image_base64": "<BASE64_IMAGE_STRING>",
  "mime_type": "image/jpeg"
}
```

### ۵.۲. ساختار پاسخ موفق (HTTP 200 OK)

```json
{
  "success": true,
  "message": {
    "role": "assistant",
    "content": "سلام! یک ایده عالی برای شروع کسب‌وکار ..."
  },
  "reply": "سلام! یک ایده عالی برای شروع کسب‌وکار ...",
  "model": "openai/gpt-oss-120b",
  "usage": {
    "prompt_tokens": 45,
    "completion_tokens": 120,
    "total_tokens": 165
  },
  "conversation_id": 1,
  "created_at": "2026-09-17T10:40:00.000Z"
}
```

### ۵.۳. اندپوینت اختصاصی تحلیل تصویر (`POST /api/chat/analyze-image` یا `POST /api/images/analyze`)

- **URL:** `/api/chat/analyze-image` (یا `/api/images/analyze`)
- **Method:** `POST`
- **Headers:**
  - `Content-Type: application/json`
  - `Authorization: Bearer <YOUR_JWT_TOKEN>`

**ساختار درخواست (Request Body):**
```json
{
  "image_base64": "<BASE64_STRING_WITHOUT_PREFIX>",
  "mime_type": "image/jpeg",
  "prompt": "لطفاً این تصویر را با دقت و به زبان فارسی تحلیل و توصیف کن.",
  "conversation_id": 1
}
```

**ساختار پاسخ موفق (HTTP 200 OK):**
```json
{
  "success": true,
  "analysis": "در این تصویر یک نمودار فنی با جزئیات...",
  "reply": "در این تصویر یک نمودار فنی با جزئیات...",
  "model": "qwen/qwen3.8-27b",
  "usage": {
    "prompt_tokens": 820,
    "completion_tokens": 180,
    "total_tokens": 1000
  },
  "conversation_id": 1,
  "created_at": "2026-09-17T10:42:00.000Z"
}
```

---

### ۵.۴. اندپوینت تولید تصویر با هوش مصنوعی (`POST /api/images/generate`)

این اندپوینت پایپ‌لاین تولید تصویر را طبق معماری زیر اجرا می‌کند:
1. دریافت درخواست طبیعی کاربر به هر زبانی (مثلاً فارسی)
2. تبدیل درخواست به پرامپت مهندسی‌شده انگلیسی با مدل Groq (`GROQ_MODEL`)
3. ارسال پرامپت به Cloudflare Workers AI با استفاده از Smart Router و انتخاب هوشمند مدل یا حالت خودکار (`CLOUDFLARE_IMAGE_MODEL=AUTO`)
4. استخراج تصویر در قالب استاندارد Base64 و کسر از سهمیه کاربر

- **URL:** `/api/images/generate`
- **Method:** `POST`
- **Headers:**
  - `Content-Type: application/json`
  - `Authorization: Bearer <YOUR_JWT_TOKEN>`

**ساختار درخواست (Request Body):**
```json
{
  "prompt": "یه گربه سفید روی پشت بوم تهران موقع غروب بساز",
  "options": {
    "width": 1024,
    "height": 1024
  }
}
```

**ساختار پاسخ موفق (HTTP 200 OK):**
```json
{
  "success": true,
  "action": "generate",
  "prompt": "یه گربه سفید روی پشت بوم تهران موقع غروب بساز",
  "revised_prompt": "A highly realistic white cat sitting on a rooftop in Tehran at sunset, warm golden-hour lighting, detailed fur, realistic urban environment, cinematic composition, natural shadows, photorealistic style, high detail.",
  "image_base64": "<BASE64_IMAGE_DATA>",
  "mime_type": "image/png",
  "model_used": "@cf/black-forest-labs/flux-1-schnell",
  "chatRemaining": 100,
  "chat_remaining": 100,
  "imageRemaining": 5,
  "image_remaining": 5,
  "usage": {
    "plan": "FREE",
    "imageUsed": 1,
    "imageRemaining": 5,
    "imageLimit": 6
  },
  "created_at": "2026-09-25T07:40:00.000Z"
}
```

---

### ۵.۵. تست اتصال به Cloudflare Workers AI (`GET /api/cloudflare/test`)

تست اتصال امن Backend به سرویس Workers AI کلودفلر بدون نشت توکن یا Account ID:

- **URL:** `/api/cloudflare/test`
- **Method:** `GET`
- **پاسخ موفق:**
```json
{
  "success": true,
  "cloudflare": "connected",
  "workers_ai": "available",
  "status": 200
}
```

---

### ۵.۶. تست تشخیصی مدل‌های تصویری Cloudflare (`GET /api/cloudflare/image-models/test`)

تست تشخیصی اختصاصی برای بررسی مدل‌های واقعی Text-to-Image در حساب کلودفلر و تصمیم روتر هوشمند:

- **URL:** `/api/cloudflare/image-models/test`
- **Method:** `GET`
- **بررسی‌ها:**
  - اعتبارسنجی اتصال و دسترسی با توکن و شناسه حساب فعلی سرور
  - استعلام مدل‌های Text-to-Image واقعی فعال در کلودفلر
  - مشخص کردن وضعیت در دسترس بودن حداقل یک مدل تصویری
  - نمایش تصمیم روتر در حالت AUTO یا مدل انتخابی در حالت دستی
  - تضمین عدم انتشار هرگونه اطلاعات محرمانه (Zero Leak)
- **نمونه پاسخ موفق (HTTP 200 OK):**
```json
{
  "success": true,
  "cloudflare": "connected",
  "status": 200,
  "image_models": {
    "has_available_image_model": true,
    "total_discovered_models": 2,
    "discovered_models": [
      "@cf/black-forest-labs/flux-1-schnell",
      "@cf/bytedance/stable-diffusion-xl-lightning"
    ],
    "using_fallback": false,
    "routing": {
      "mode": "AUTO",
      "selected_model": "@cf/black-forest-labs/flux-1-schnell",
      "ranking_order": [
        "@cf/black-forest-labs/flux-1-schnell",
        "@cf/bytedance/stable-diffusion-xl-lightning"
      ]
    }
  }
}
```

---

### ۵.۷. سیستم بنچمارک و رتبه‌بندی مدل‌های تصویری (`GET /api/cloudflare/image-models/benchmark`)

سیستم سنجش واقعی عملکرد و رتبه‌بندی مدل‌های Text-to-Image در Cloudflare Workers AI با کش ۲۴ ساعته:

- **URL:** `/api/cloudflare/image-models/benchmark`
- **Query Params:** `?fresh=true` (اختیاری جهت اجبار اجرای مجدد بنچمارک بدون استفاده از کش)
- **Method:** `GET`
- **پرامپت تست استاندارد:** `"A futuristic cyberpunk city at night, cinematic lighting, ultra realistic, detailed architecture, 8k quality"`
- **سیستم امتیازدهی:** `score = success_score + speed_score + quality_score`
- **نمونه پاسخ موفق (HTTP 200 OK):**
```json
{
  "success": true,
  "cloudflare": "connected",
  "status": 200,
  "benchmark": {
    "prompt": "A futuristic cyberpunk city at night, cinematic lighting, ultra realistic, detailed architecture, 8k quality",
    "timestamp": 1758789500000,
    "cached_at": "2026-09-25T08:25:00.000Z",
    "expires_at": "2026-09-26T08:25:00.000Z",
    "cache_ttl_hours": 24,
    "from_cache": false,
    "total_tested": 3,
    "successful_count": 2,
    "failed_count": 1,
    "best_model": "@cf/black-forest-labs/flux-1-schnell",
    "auto_selected_model": "@cf/black-forest-labs/flux-1-schnell",
    "ranking": [
      "@cf/black-forest-labs/flux-1-schnell",
      "@cf/bytedance/stable-diffusion-xl-lightning"
    ],
    "models": [
      {
        "model": "@cf/black-forest-labs/flux-1-schnell",
        "model_id": "@cf/black-forest-labs/flux-1-schnell",
        "success": true,
        "response_time_ms": 1450,
        "output_format": "image/png",
        "image_size_kb": 412.5,
        "score": 173
      },
      {
        "model": "@cf/bytedance/stable-diffusion-xl-lightning",
        "model_id": "@cf/bytedance/stable-diffusion-xl-lightning",
        "success": true,
        "response_time_ms": 2600,
        "output_format": "image/png",
        "image_size_kb": 260.0,
        "score": 167
      },
      {
        "model": "@cf/stabilityai/stable-diffusion-xl-base-1.0",
        "model_id": "@cf/stabilityai/stable-diffusion-xl-base-1.0",
        "success": false,
        "response_time_ms": 1100,
        "output_format": null,
        "image_size_kb": 0,
        "error": "Model capacity temporarily exceeded",
        "score": 0
      }
    ]
  },
  "auto_selected_model": "@cf/black-forest-labs/flux-1-schnell"
}
```

---

### ۵.۸. تست تولید واقعی تصویر توسط روتر هوشمند (`GET /api/cloudflare/image-generate/test`)

اندپوینت تست سبک جهت اعتبارسنجی عملیات تولید تصویر با پرامپت ثابت و گزارش وضعیت:

- **URL:** `/api/cloudflare/image-generate/test`
- **Method:** `GET`
- **پرامپت:** `"A cute futuristic robot mascot for BIGI GPT app"`
- **پاسخ موفق (HTTP 200 OK):**
```json
{
  "success": true,
  "model_used": "@cf/black-forest-labs/flux-1-schnell",
  "response_time": 2350,
  "image_received": true
}
```

---

### ۵.۹. مدیریت خطاها و کدهای وضعیت HTTP

| کد وضعیت | پیام خطا | علت |
| :--- | :--- | :--- |
| `400 Bad Request` | `تصویر جهت تحلیل ارسال نشده است.` یا `فرمت تصویر پشتیبانی نمی‌شود.` | عدم ارسال تصویر یا ارسال فرمت غیرمجاز (فقط JPEG, PNG, WEBP مجاز هستند). |
| `401 Unauthorized` | `توکن احراز هویت ارسال نشده است.` یا `نشست کاربری منقضی شده است.` | توکن منقضی یا نامعتبر است (اپلیکیشن اندروید فوراً به صفحه ورود هدایت می‌کند). |
| `413 Payload Too Large` | `حجم تصویر ارسالی بیش از حد مجاز است. حداکثر ۱۲ مگابایت مجاز می‌باشد.` | حجم Base64 تصویر بیش از حد مجاز سرور است. |
| `429 Too Many Requests` | `تعداد درخواست‌های شما بیش از حد مجاز است. لطفاً کمی صبر کنید.` | محدودیت ارسال درخواست (Rate Limiting) فعال شده است. |
| `500 Internal Server Error` | `GROQ_VISION_MODEL environment variable is not configured...` | متغیر محیطی مدل در Render تنظیم نشده است. |
| `502 / 503 Bad Gateway` | `سرویس هوش مصنوعی در حال حاضر در دسترس نیست.` | قطعی موقت در ارتباط با سرورهای GROQ. |
| `504 Gateway Timeout` | `زمان انتظار برای دریافت پاسخ هوش مصنوعی به پایان رسید (Timeout).` | عدم دریافت پاسخ در مدت ۴۵ ثانیه برای پردازش بینایی. |

---

## ۶. راهنمای گام‌به‌گام دیپلوی روی Render (Render Deployment Guide)

برای استقرار بک‌اند روی سرویس ابری Render دو روش وجود دارد:

### روش ۱: استفاده از Render Blueprint (`render.yaml`) - توصیه شده
1. ریپازیتوری گیت پروژه را روی GitHub قرار دهید.
2. وارد داشبورد Render شوید: [https://dashboard.render.com](https://dashboard.render.com).
3. گزینه **Blueprints** و سپس **New Blueprint Instance** را انتخاب کنید.
4. ریپازیتوری خود را متصل کنید.
5. فایل `render.yaml` موجود در پروژه به‌طور خودکار:
   - یک دیتابیس PostgreSQL رایگان با نام `bigi-gpt-db` می‌سازد.
   - سرویس وب Node.js را می‌سازد.
   - متغیر `DATABASE_URL` را از دیتابیس به وب‌سرویس متصل می‌کند.
   - متغیر `JWT_SECRET` را به‌صورت خودکار و تصادفی تولید می‌کند.
6. تنها کافی است در تنظیمات وب‌سرویس، مقدار `GROQ_API_KEY` را وارد کنید.

### روش ۲: ساخت دستی (Manual Setup)
1. **ساخت دیتابیس:**
   - در Render روی **New +** و سپس **PostgreSQL** کلیک کنید.
   - نام دیتابیس را `bigigpt_db` بگذارید و روی **Create Database** کلیک کنید.
   - پس از ساخت، مقدار **Internal Database URL** (یا External) را کپی کنید.
2. **ساخت وب‌سرویس:**
   - روی **New +** و سپس **Web Service** کلیک کنید.
   - ریپازیتوری را متصل کرده و تنظیمات زیر را وارد کنید:
     - **Root Directory:** `backend`
     - **Build Command:** `npm install`
     - **Start Command:** `npm start`
     - **Health Check Path:** `/api/health`
   - در بخش **Environment Variables**:
     - `DATABASE_URL`: مقدار آدرس دیتابیس کپی‌شده
     - `JWT_SECRET`: یک رشته رمزی قوی
     - `GROQ_API_KEY`: کلید دریافتی از Groq Console
     - `NODE_ENV`: `production`

---

## ۷. تنظیم آدرس سرور در اپلیکیشن اندروید

در اپلیکیشن اندروید BIGI GPT:
1. آدرس پیش‌فرض Production روی **`https://bigi-gpt.onrender.com/`** تنظیم شده است.
2. در بالای صفحه ورود (Login) یا چت اصلی، آیکون تنظیمات سرور وجود دارد.
3. با کلیک روی آن، دیالوگ **تنظیمات سرور Backend** باز می‌شود و کاربر در صورت تمایل می‌تواند آدرس سرور اختصاصی دیگری را وارد کرده یا دکمه **«Production پیش‌فرض»** را لمس کند.
4. دکمه **«تست اتصال به سرور»** اندپوینت `https://bigi-gpt.onrender.com/api/health` را صدا می‌زند تا سلامت اتصال به سرور و دیتابیس Render بررسی شود.
5. با زدن **ذخیره**، کلاینت Retrofit فوراً به سرور متصل می‌شود.
