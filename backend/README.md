# BIGI GPT Backend 🚀

Backend سرویس اختصاصی اپلیکیشن هوش مصنوعی **BIGI GPT** که برای دیپلوی آسان و سریع روی پلتفرم **Render** با دیتابیس **Render PostgreSQL** و اتصال به **GROQ API** طراحی شده است.

---

## 🏗 معماری پروژه

```
Android App (com.bigigpt.chr)
       ↓ (HTTPS / REST API + JWT Token)
BIGI GPT Backend (Render Web Service)
       ↓
 ┌─────┴────────────────────────────┐
 ↓                                  ↓
Render PostgreSQL Database       GROQ API (Llama 3.3 / Vision)
```

کلیدهای حساس و ارتباط با هوش مصنوعی (GROQ API Key) منحصراً در سمت سرور مدیریت می‌شوند و هیچ کلید حساسی در اپلیکیشن اندروید قرار نمی‌گیرد.

---

## 🚀 راهنمای راه‌اندازی و دیپلوی روی Render

### روش ۱: استفاده از Render Blueprint (`render.yaml`) - توصیه شده

1. کد پروژه را در ریپازیتوری گیت‌هاب خود Push کنید.
2. وارد داشبورد **[Render.com](https://dashboard.render.com/)** شوید.
3. روی دکمه **New +** کلیک کرده و گزینه **Blueprint** را انتخاب کنید.
4. ریپازیتوری خود را متصل کنید. Render به صورت خودکار فایل `backend/render.yaml` را شناسایی کرده و هر دو سرویس زیر را می‌سازد:
   * دیتابیس **PostgreSQL** با نام `bigi-gpt-db`
   * سرویس وب **Node.js** با نام `bigi-gpt-backend`
5. در بخش تنظیمات متغیرهای محیطی سرویس، مقدار `GROQ_API_KEY` را وارد کنید.
6. روی **Apply** کلیک کنید. ظرف چند دقیقه سرویس شما آماده استفاده است!

---

### روش ۲: ساخت دستی روی Render

#### گام اول: ساخت دیتابیس PostgreSQL
1. در داشبورد Render، گزینه **New +** -> **PostgreSQL** را انتخاب کنید.
2. نام دیتابیس را مثلاً `bigi-gpt-db` بگذارید.
3. پلن رایگان (Free) را انتخاب کنید و **Create Database** را بزنید.
4. پس از ساخته شدن، مقدار **Internal Database URL** یا **External Database URL** را کپی کنید.

#### گام دوم: ساخت سرویس وب Node.js
1. در داشبورد Render، گزینه **New +** -> **Web Service** را انتخاب کنید.
2. ریپازیتوری خود را انتخاب کنید.
3. تنظیمات را به شرح زیر وارد کنید:
   - **Root Directory:** `backend`
   - **Environment:** `Node`
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/api/health`
4. در بخش **Environment Variables** مقادیر زیر را اضافه کنید:
   - `NODE_ENV`: `production`
   - `DATABASE_URL`: آدرس کپی شده از مرحله دیتابیس
   - `JWT_SECRET`: یک رشته امن و طولانی برای امضای توکن‌ها
   - `GROQ_API_KEY`: کلید API دریافت شده از [console.groq.com](https://console.groq.com/keys)
   - `GROQ_MODEL`: `openai/gpt-oss-120b` (الزامی برای انتخاب مدل هوش مصنوعی در Render)
   - `GROQ_VISION_MODEL`: `qwen/qwen3.8-27b` (الزامی برای تحلیل تصویر چندرسانه‌ای در Render)
5. روی **Create Web Service** کلیک کنید.
6. پس از دیپلوی، آدرس سرور شما به صورت زیر خواهد بود:
   `https://your-service-name.onrender.com`

---

## 📱 اتصال اپلیکیشن اندروید به سرور Render

در اپلیکیشن **BIGI GPT** روی گوشی:
1. در صفحه چت یا ورود، روی آیکون **Settings / سرور** در بالا ضربه بزنید.
2. آدرس سرور Render خود را وارد کنید، مثلاً:
   `https://your-service-name.onrender.com/`
3. بر روی **ذخیره** کلیک کنید. تمام درخواست‌های احراز هویت، چت و تحلیل تصویر به سرور Render شما متصل خواهند شد.

---

## 🧪 تست و اجرای لوکال (Development)

برای تست بک‌اند روی کامپیوتر خود:
```bash
cd backend
npm install
cp .env.example .env
# در فایل .env کلید GROQ_API_KEY خود را قرار دهید
npm start
```
سرور روی پورت `http://localhost:5000` اجرا خواهد شد.
برای تست در ایمولاتور اندروید، آدرس `http://10.0.2.2:5000/` معادل localhost کامپیوتر است.

---

## 📡 اندپوینت‌های اصلی API

| متد | آدرس | شرح | احراز هویت |
|---|---|---|---|
| `GET` | `/api/health` | وضعیت سلامت سرور و تنظیمات | خیر |
| `POST` | `/api/auth/register` | ثبت‌نام کاربر جدید با هش رمز عبور | خیر |
| `POST` | `/api/auth/login` | ورود کاربر و صدور JWT Token | خیر |
| `GET` | `/api/auth/me` | دریافت اطلاعات پروفایل کاربر فعلی | بله (Bearer) |
| `POST` | `/api/auth/logout` | خروج کاربر | بله (Bearer) |
| `POST` | `/api/chat` | ارسال پیام متنی یا تصویری به GROQ | بله (Bearer) |
| `POST` | `/api/images/analyze` | تحلیل تصویر توسط مدل ویژن هوش مصنوعی | بله (Bearer) |
| `GET` | `/api/conversations` | دریافت تاریخچه گفتگوهای کاربر | بله (Bearer) |
