package com.example

import android.content.Context
import android.content.Intent
import androidx.test.core.app.ApplicationProvider
import com.example.billing.BuyIntentResult
import com.example.billing.MyketBillingManager
import com.example.billing.MyketSecurity
import com.example.billing.PurchaseResult
import com.example.data.model.CampaignData
import com.example.data.model.SubscriptionStatusResponse
import com.example.data.model.VerifyPurchaseResponse
import com.example.ui.viewmodel.BillingDiagnostics
import com.example.ui.viewmodel.SubscriptionUiState
import com.squareup.moshi.Moshi
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SubscriptionAndBillingRobolectricTest {

    @Test
    fun `test parsePurchaseResult with valid success data`() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val billingManager = MyketBillingManager(context)

        val purchaseJson = JSONObject().apply {
            put("orderId", "myket_order_12345")
            put("packageName", "com.bigigpt.chr")
            put("productId", "BUY_MONTH")
            put("purchaseTime", System.currentTimeMillis())
            put("purchaseState", 0)
            put("purchaseToken", "valid_test_token_abc123")
        }.toString()

        val intent = Intent().apply {
            putExtra("RESPONSE_CODE", 0)
            putExtra("INAPP_PURCHASE_DATA", purchaseJson)
        }

        val result = billingManager.parsePurchaseResult(-1, intent)
        assertTrue("Result must be Success", result is PurchaseResult.Success)
        val success = result as PurchaseResult.Success
        assertEquals("BUY_MONTH", success.productId)
        assertEquals("valid_test_token_abc123", success.purchaseToken)
    }

    @Test
    fun `test parsePurchaseResult with user cancellation`() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val billingManager = MyketBillingManager(context)

        val intent = Intent().apply {
            putExtra("RESPONSE_CODE", 1) // RESULT_USER_CANCELED
        }

        val result = billingManager.parsePurchaseResult(0, intent)
        assertTrue("Result must be Cancelled", result is PurchaseResult.Cancelled)
    }

    @Test
    fun `test parsePurchaseResult with error code`() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val billingManager = MyketBillingManager(context)

        val intent = Intent().apply {
            putExtra("RESPONSE_CODE", 4) // ITEM_UNAVAILABLE
        }

        val result = billingManager.parsePurchaseResult(0, intent)
        assertTrue("Result must be Failed", result is PurchaseResult.Failed)
        val failed = result as PurchaseResult.Failed
        assertEquals("محصول مورد نظر برای خرید معتبر نیست.", failed.message)
    }

    @Test
    fun `test MyketSecurity with valid key and blank data handling`() {
        // Verification with blank signed data returns false
        assertFalse(MyketSecurity.verifyPurchase(MyketSecurity.MYKET_PUBLIC_KEY, "", "someSignature"))

        // Verification with blank public key returns true (skips check)
        assertTrue(MyketSecurity.verifyPurchase("", "{\"orderId\":\"123\"}", "signature"))

        // Invalid signature with valid public key fails gracefully
        assertFalse(MyketSecurity.verifyPurchase(MyketSecurity.MYKET_PUBLIC_KEY, "test_data", "invalid_base64_sig!@#"))
    }

    @Test
    fun `test subscription status response deserialization`() {
        val json = """
            {
                "plan": "BUY_MONTH",
                "expireDate": "2026-10-18T12:00:00.000Z",
                "chatRemaining": 999999,
                "imageRemaining": 999999
            }
        """.trimIndent()

        val moshi = Moshi.Builder().build()
        val adapter = moshi.adapter(SubscriptionStatusResponse::class.java)
        val response = adapter.fromJson(json)

        assertNotNull(response)
        assertEquals("BUY_MONTH", response?.plan)
        assertEquals("2026-10-18T12:00:00.000Z", response?.expireDate)
        assertEquals(999999, response?.chatRemaining)
        assertEquals(999999, response?.imageRemaining)
    }

    @Test
    fun `test verify subscription response deserialization`() {
        val json = """
            {
                "success": true,
                "message": "اشتراک شما با موفقیت در مایکت تأیید و فعال شد.",
                "subscription": {
                    "id": 1,
                    "plan": "BUY_YEARS",
                    "status": "ACTIVE",
                    "expireDate": "2027-09-18T04:00:00.000Z"
                }
            }
        """.trimIndent()

        val moshi = Moshi.Builder().build()
        val adapter = moshi.adapter(VerifyPurchaseResponse::class.java)
        val response = adapter.fromJson(json)

        assertNotNull(response)
        assertEquals(true, response?.success)
        assertEquals("اشتراک شما با موفقیت در مایکت تأیید و فعال شد.", response?.message)
        assertEquals("BUY_YEARS", response?.subscription?.plan)
        assertEquals("ACTIVE", response?.subscription?.status)
    }

    @Test
    fun `test campaign data deserialization`() {
        val json = """
            {
                "active": true,
                "title": "🔥 پیشنهاد ویژه جمعه",
                "badgeText": "تخفیف ویژه",
                "description": "تا ۴۰٪ تخفیف شگفت‌انگیز",
                "discountPercent": 40,
                "minDiscount": 20,
                "maxDiscount": 70,
                "endsAt": "2026-09-18T20:30:00.000Z"
            }
        """.trimIndent()

        val moshi = Moshi.Builder().build()
        val adapter = moshi.adapter(CampaignData::class.java)
        val campaign = adapter.fromJson(json)

        assertNotNull(campaign)
        assertEquals(true, campaign?.active)
        assertEquals(40, campaign?.discountPercent)
        assertEquals("🔥 پیشنهاد ویژه جمعه", campaign?.title)
    }

    @Test
    fun `test subscription UI state and billing diagnostics`() {
        val initialState = SubscriptionUiState()
        assertEquals("FREE", initialState.currentPlan)
        assertEquals(100, initialState.chatRemaining)
        assertEquals(8, initialState.imageRemaining)
        assertEquals(false, initialState.isPremium)
        assertEquals(false, initialState.isExpired)
        assertEquals(false, initialState.isPurchaseInProgress)

        val diagnostics = BillingDiagnostics(
            myketInstalled = true,
            myketVersionName = "9.5.0",
            myketVersionCode = 95000L,
            billingServiceConnected = true,
            binderInterfacePass = true,
            binderClass = "ir.mservices.market.InAppBillingService\$Stub\$Proxy",
            expectedDescriptor = "com.android.vending.billing.IInAppBillingService",
            actualDescriptor = "com.android.vending.billing.IInAppBillingService",
            monthProductFound = true,
            yearProductFound = true,
            monthPriceLoaded = true,
            yearPriceLoaded = true,
            purchaseIntentAvailable = true
        )
        val updatedState = initialState.copy(diagnostics = diagnostics)
        assertTrue(updatedState.diagnostics.myketInstalled)
        assertEquals("9.5.0", updatedState.diagnostics.myketVersionName)
        assertEquals(95000L, updatedState.diagnostics.myketVersionCode)
        assertTrue(updatedState.diagnostics.billingServiceConnected)
        assertTrue(updatedState.diagnostics.binderInterfacePass)
        assertEquals("com.android.vending.billing.IInAppBillingService", updatedState.diagnostics.expectedDescriptor)
        assertEquals("com.android.vending.billing.IInAppBillingService", updatedState.diagnostics.actualDescriptor)
        assertTrue(updatedState.diagnostics.monthProductFound)
        assertTrue(updatedState.diagnostics.yearProductFound)
        assertTrue(updatedState.diagnostics.purchaseIntentAvailable)
    }

    @Test
    fun `test application package name is com_bigigpt_chr`() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        assertEquals("com.bigigpt.chr", context.packageName)
    }

    @Test
    fun `test VerifySubscriptionRequest JSON serialization matches backend requirements`() {
        val moshi = Moshi.Builder().build()
        val adapter = moshi.adapter(com.example.data.model.VerifySubscriptionRequest::class.java)
        val request = com.example.data.model.VerifySubscriptionRequest(
            productId = "BUY_MONTH",
            purchaseToken = "token_xyz_789",
            plan = "BUY_MONTH",
            sku = "BUY_MONTH"
        )
        val json = adapter.toJson(request)
        assertTrue(json.contains("\"productId\":\"BUY_MONTH\""))
        assertTrue(json.contains("\"purchaseToken\":\"token_xyz_789\""))
        assertTrue(json.contains("\"package_name\":\"com.bigigpt.chr\""))
        assertTrue(json.contains("\"sku\":\"BUY_MONTH\""))
        assertTrue(json.contains("\"plan\":\"BUY_MONTH\""))
    }

    @Test
    fun `test getBuyIntent returns error when Myket is not installed`() = kotlinx.coroutines.runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val billingManager = MyketBillingManager(context)
        val result = billingManager.getBuyIntent("BUY_MONTH")
        assertTrue(result is BuyIntentResult.Error)
        val error = result as BuyIntentResult.Error
        assertTrue(error.message.contains("مایکت"))
    }
}
