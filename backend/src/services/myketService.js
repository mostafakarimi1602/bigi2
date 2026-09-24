const https = require('https');
const { db } = require('../config/db');

const ALLOWED_PRODUCTS = ['BUY_MONTH', 'BUY_YEARS'];

/**
 * Helper to perform HTTPS GET requests returning JSON
 */
function fetchMyketApi(url, accessToken) {
  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(url);
    const options = {
      hostname: parsedUrl.hostname,
      path: parsedUrl.pathname + parsedUrl.search,
      method: 'GET',
      headers: {
        'X-Access-Token': accessToken,
        'Accept': 'application/json',
        'User-Agent': 'BIGI-GPT-Backend/1.0'
      },
      timeout: 15000
    };

    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => {
        let parsed = null;
        try {
          parsed = data ? JSON.parse(data) : {};
        } catch (e) {
          parsed = { raw: data };
        }
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          data: parsed
        });
      });
    });

    req.on('timeout', () => {
      req.destroy();
      reject(new Error('زمان انتظار برای تایید از سرور مایکت به پایان رسید (Myket Timeout).'));
    });

    req.on('error', (err) => {
      reject(err);
    });

    req.end();
  });
}

/**
 * Verifies purchase with official Myket Developer Verification API.
 *
 * Endpoint:
 * GET https://developer.myket.ir/api/applications/{package_name}/purchases/products/{sku_id}/tokens/{token}
 * or
 * GET https://developer.myket.ir/api/applications/{package_name}/purchases/subscriptions/{sku_id}/tokens/{token}
 *
 * Header:
 * X-Access-Token: <MYKET_ACCESS_TOKEN>
 *
 * @param {string} productId - BUY_MONTH | BUY_YEARS
 * @param {string} purchaseToken - Token returned by Myket in-app billing
 * @returns {Promise<{ valid: boolean, error?: string, code?: string, myketData?: any }>}
 */
async function verifyPurchaseWithMyket(productId, purchaseToken) {
  // 1. Validate Product ID
  if (!productId || typeof productId !== 'string' || !ALLOWED_PRODUCTS.includes(productId.trim())) {
    return {
      valid: false,
      code: 'INVALID_PRODUCT_ID',
      error: 'شناسه محصول نامعتبر است. تنها خریدهای BUY_MONTH و BUY_YEARS مجاز می‌باشند.'
    };
  }

  // 2. Validate Purchase Token format
  if (!purchaseToken || typeof purchaseToken !== 'string' || purchaseToken.trim().length < 5) {
    return {
      valid: false,
      code: 'INVALID_TOKEN',
      error: 'توکن خرید نامعتبر است.'
    };
  }

  const cleanProductId = productId.trim();
  const cleanToken = purchaseToken.trim();

  // 3. Prevent duplicate token replay attacks
  const existingSub = await db.getSubscriptionByToken(cleanToken);
  if (existingSub) {
    return {
      valid: false,
      code: 'TOKEN_ALREADY_USED',
      error: 'این شناسه خرید مایکت قبلاً استفاده شده و فعال‌سازی مجدد آن امکان‌پذیر نیست.'
    };
  }

  // 4. Retrieve Myket credentials from environment
  const accessToken = process.env.MYKET_ACCESS_TOKEN;
  const packageName = process.env.MYKET_PACKAGE_NAME || 'com.bigigpt.chr';

  if (!accessToken || accessToken.trim().length === 0 || accessToken.includes('your_myket_access_token_here')) {
    // Critical: Do NOT guess credentials or approve without verification
    return {
      valid: false,
      code: 'MYKET_CREDENTIALS_MISSING',
      error: 'کلید دسترسی مایکت (MYKET_ACCESS_TOKEN) در متغیرهای محیطی سرور تنظیم نشده است. تأیید خرید امکان‌پذیر نیست.'
    };
  }

  // 5. Query Myket Developer API
  try {
    // Try products endpoint first
    let myketUrl = `https://developer.myket.ir/api/applications/${encodeURIComponent(packageName)}/purchases/products/${encodeURIComponent(cleanProductId)}/tokens/${encodeURIComponent(cleanToken)}`;
    let response = await fetchMyketApi(myketUrl, accessToken.trim());

    // If 404, check subscriptions endpoint as well
    if (response.statusCode === 404) {
      myketUrl = `https://developer.myket.ir/api/applications/${encodeURIComponent(packageName)}/purchases/subscriptions/${encodeURIComponent(cleanProductId)}/tokens/${encodeURIComponent(cleanToken)}`;
      response = await fetchMyketApi(myketUrl, accessToken.trim());
    }

    if (response.statusCode === 200 && response.data) {
      const myketData = response.data;
      // purchaseState: 0 = purchased / active
      if (myketData.purchaseState === 0) {
        return {
          valid: true,
          myketData
        };
      } else {
        return {
          valid: false,
          code: 'PURCHASE_NOT_CONFIRMED',
          error: `وضعیت خرید در مایکت معتبر نیست (کد وضعیت: ${myketData.purchaseState}).`
        };
      }
    }

    if (response.statusCode === 404) {
      return {
        valid: false,
        code: 'PURCHASE_NOT_FOUND',
        error: 'اطلاعات خرید در سرورهای مایکت یافت نشد یا توکن منقضی شده است.'
      };
    }

    return {
      valid: false,
      code: 'VERIFICATION_FAILED',
      error: `سرور مایکت خرید را تأیید نکرد (کد خطا: ${response.statusCode}).`
    };
  } catch (error) {
    console.error('Myket verification request error:', error.message);
    return {
      valid: false,
      code: 'MYKET_NETWORK_ERROR',
      error: error.message || 'خطا در برقراری ارتباط با سرور تأیید خرید مایکت.'
    };
  }
}

module.exports = {
  ALLOWED_PRODUCTS,
  verifyPurchaseWithMyket
};
