package com.example.billing

import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject

data class SkuDetails(
    val productId: String,
    val title: String,
    val price: String,
    val description: String,
    val type: String
)

data class PurchaseInfo(
    val orderId: String?,
    val packageName: String?,
    val productId: String,
    val purchaseTime: Long,
    val purchaseState: Int,
    val purchaseToken: String,
    val developerPayload: String = "",
    val signature: String? = null
)

sealed class MyketConnectionState {
    object Disconnected : MyketConnectionState()
    object Connecting : MyketConnectionState()
    object Connected : MyketConnectionState()
    object MyketNotInstalled : MyketConnectionState()
    data class Error(val message: String) : MyketConnectionState()
}

sealed class BuyIntentResult {
    data class Success(val pendingIntent: PendingIntent) : BuyIntentResult()
    data class Error(
        val responseCode: Int?,
        val message: String,
        val technicalDetail: String? = null
    ) : BuyIntentResult()
}

sealed class PurchaseResult {
    data class Success(val productId: String, val purchaseToken: String, val orderId: String? = null) : PurchaseResult()
    object Cancelled : PurchaseResult()
    data class Failed(val message: String) : PurchaseResult()
}

/**
 * Common abstraction over both Vending and Myket AIDL interfaces to eliminate Binder descriptor mismatch
 */
interface IBillingServiceBridge {
    val descriptor: String
    fun isBillingSupported(apiVersion: Int, packageName: String, type: String): Int
    fun getSkuDetails(apiVersion: Int, packageName: String, type: String, skusBundle: Bundle): Bundle?
    fun getBuyIntent(apiVersion: Int, packageName: String, sku: String, type: String, developerPayload: String): Bundle?
    fun getPurchases(apiVersion: Int, packageName: String, type: String, continuationToken: String?): Bundle?
    fun consumePurchase(apiVersion: Int, packageName: String, purchaseToken: String): Int
}

class VendingBillingBridge(
    private val service: com.android.vending.billing.IInAppBillingService
) : IBillingServiceBridge {
    override val descriptor: String = "com.android.vending.billing.IInAppBillingService"
    override fun isBillingSupported(apiVersion: Int, packageName: String, type: String): Int =
        service.isBillingSupported(apiVersion, packageName, type)

    override fun getSkuDetails(apiVersion: Int, packageName: String, type: String, skusBundle: Bundle): Bundle? =
        service.getSkuDetails(apiVersion, packageName, type, skusBundle)

    override fun getBuyIntent(apiVersion: Int, packageName: String, sku: String, type: String, developerPayload: String): Bundle? =
        service.getBuyIntent(apiVersion, packageName, sku, type, developerPayload)

    override fun getPurchases(apiVersion: Int, packageName: String, type: String, continuationToken: String?): Bundle? =
        service.getPurchases(apiVersion, packageName, type, continuationToken)

    override fun consumePurchase(apiVersion: Int, packageName: String, purchaseToken: String): Int =
        service.consumePurchase(apiVersion, packageName, purchaseToken)
}

class MyketMarketBillingBridge(
    private val service: ir.mservices.market.IInAppBillingService
) : IBillingServiceBridge {
    override val descriptor: String = "ir.mservices.market.IInAppBillingService"
    override fun isBillingSupported(apiVersion: Int, packageName: String, type: String): Int =
        service.isBillingSupported(apiVersion, packageName, type)

    override fun getSkuDetails(apiVersion: Int, packageName: String, type: String, skusBundle: Bundle): Bundle? =
        service.getSkuDetails(apiVersion, packageName, type, skusBundle)

    override fun getBuyIntent(apiVersion: Int, packageName: String, sku: String, type: String, developerPayload: String): Bundle? =
        service.getBuyIntent(apiVersion, packageName, sku, type, developerPayload)

    override fun getPurchases(apiVersion: Int, packageName: String, type: String, continuationToken: String?): Bundle? =
        service.getPurchases(apiVersion, packageName, type, continuationToken)

    override fun consumePurchase(apiVersion: Int, packageName: String, purchaseToken: String): Int =
        service.consumePurchase(apiVersion, packageName, purchaseToken)
}

data class BinderDiagnosticInfo(
    val binderClass: String? = null,
    val actualDescriptor: String? = null,
    val expectedDescriptor: String = "com.android.vending.billing.IInAppBillingService",
    val isInterfaceValid: Boolean = false,
    val myketVersionName: String? = null,
    val myketVersionCode: Long? = null
)

class MyketBillingManager(private val context: Context) {

    private var rawBinder: IBinder? = null
    private var billingBridge: IBillingServiceBridge? = null
    private var isBound = false

    private val _connectionState = MutableStateFlow<MyketConnectionState>(MyketConnectionState.Disconnected)
    val connectionState: StateFlow<MyketConnectionState> = _connectionState.asStateFlow()

    private val _skuDetailsMap = MutableStateFlow<Map<String, SkuDetails>>(emptyMap())
    val skuDetailsMap: StateFlow<Map<String, SkuDetails>> = _skuDetailsMap.asStateFlow()

    private val _binderDiagnostics = MutableStateFlow(BinderDiagnosticInfo())
    val binderDiagnostics: StateFlow<BinderDiagnosticInfo> = _binderDiagnostics.asStateFlow()

    private val serviceConnection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
            rawBinder = service
            isBound = true

            val myketPkg = getMyketPackageInfo()
            val actualDesc = try {
                service?.interfaceDescriptor
            } catch (_: Exception) {
                null
            }
            val bClass = service?.javaClass?.name ?: "Unknown"

            // Resolve proper bridge according to actual descriptor
            billingBridge = createBridge(service, actualDesc)

            // Test interface validity by calling isBillingSupported
            var valid = false
            try {
                val res = billingBridge?.isBillingSupported(3, context.packageName, "inapp")
                if (res != null) {
                    valid = true
                }
            } catch (e: SecurityException) {
                // If descriptor mismatch occurred, swap to the alternate bridge immediately
                val alternateBridge = createAlternateBridge(service, billingBridge?.descriptor)
                if (alternateBridge != null) {
                    billingBridge = alternateBridge
                    try {
                        val res = billingBridge?.isBillingSupported(3, context.packageName, "inapp")
                        if (res != null) valid = true
                    } catch (_: Exception) {}
                }
            } catch (_: Exception) {
                valid = true // Non-fatal if product query succeeds later
            }

            _binderDiagnostics.value = BinderDiagnosticInfo(
                binderClass = bClass,
                actualDescriptor = actualDesc ?: billingBridge?.descriptor,
                expectedDescriptor = "com.android.vending.billing.IInAppBillingService",
                isInterfaceValid = valid,
                myketVersionName = myketPkg?.first,
                myketVersionCode = myketPkg?.second
            )

            _connectionState.value = MyketConnectionState.Connected
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            rawBinder = null
            billingBridge = null
            isBound = false
            _connectionState.value = MyketConnectionState.Disconnected
            _binderDiagnostics.value = _binderDiagnostics.value.copy(isInterfaceValid = false)
        }

        override fun onBindingDied(name: ComponentName?) {
            rawBinder = null
            billingBridge = null
            isBound = false
            _connectionState.value = MyketConnectionState.Disconnected
            _binderDiagnostics.value = _binderDiagnostics.value.copy(isInterfaceValid = false)
        }

        override fun onNullBinding(name: ComponentName?) {
            rawBinder = null
            billingBridge = null
            isBound = false
            _connectionState.value = MyketConnectionState.Error("سرویس پرداخت مایکت روی این دستگاه در دسترس نیست (Null Binding).")
            _binderDiagnostics.value = _binderDiagnostics.value.copy(isInterfaceValid = false)
        }
    }

    private fun createBridge(service: IBinder?, actualDescriptor: String?): IBillingServiceBridge? {
        if (service == null) return null
        return if (actualDescriptor == "ir.mservices.market.IInAppBillingService") {
            MyketMarketBillingBridge(ir.mservices.market.IInAppBillingService.Stub.asInterface(service))
        } else {
            // Default to official standard com.android.vending.billing.IInAppBillingService used by Myket
            VendingBillingBridge(com.android.vending.billing.IInAppBillingService.Stub.asInterface(service))
        }
    }

    private fun createAlternateBridge(service: IBinder?, currentDescriptor: String?): IBillingServiceBridge? {
        if (service == null) return null
        return if (currentDescriptor == "com.android.vending.billing.IInAppBillingService") {
            MyketMarketBillingBridge(ir.mservices.market.IInAppBillingService.Stub.asInterface(service))
        } else {
            VendingBillingBridge(com.android.vending.billing.IInAppBillingService.Stub.asInterface(service))
        }
    }

    /**
     * Retrieves version name and version code of installed Myket app
     */
    fun getMyketPackageInfo(): Pair<String, Long>? {
        return try {
            val pm = context.packageManager
            val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageInfo("ir.mservices.market", PackageManager.PackageInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageInfo("ir.mservices.market", 0)
            }
            val versionCode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                info.longVersionCode
            } else {
                @Suppress("DEPRECATION")
                info.versionCode.toLong()
            }
            val versionName = info.versionName ?: "unknown"
            Pair(versionName, versionCode)
        } catch (_: Exception) {
            null
        }
    }

    /**
     * Checks if Myket market application is installed on device
     */
    fun isMyketInstalled(): Boolean {
        return try {
            val pm = context.packageManager
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageInfo("ir.mservices.market", PackageManager.PackageInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageInfo("ir.mservices.market", 0)
            }
            true
        } catch (_: Exception) {
            try {
                val intent = Intent("ir.mservices.market.InAppBillingService.BIND").apply {
                    setPackage("ir.mservices.market")
                }
                context.packageManager.queryIntentServices(intent, 0).isNotEmpty()
            } catch (_: Exception) {
                false
            }
        }
    }

    /**
     * Connects to Myket InAppBillingService trying official intent actions with ComponentName resolution
     */
    fun startConnection() {
        if (!isMyketInstalled()) {
            _connectionState.value = MyketConnectionState.MyketNotInstalled
            return
        }

        if (isBound && billingBridge != null) {
            _connectionState.value = MyketConnectionState.Connected
            return
        }

        _connectionState.value = MyketConnectionState.Connecting

        val pm = context.packageManager
        val myketAction = "ir.mservices.market.InAppBillingService.BIND"
        val vendingAction = "com.android.vending.billing.InAppBillingService.BIND"
        val targetPackage = "ir.mservices.market"

        // Step 1: Query PM for explicit service ComponentName to maximize IPC binding success
        var primaryIntent: Intent? = null
        try {
            val qIntent = Intent(myketAction).apply { setPackage(targetPackage) }
            val resolved = pm.queryIntentServices(qIntent, 0)
            if (resolved.isNotEmpty()) {
                val sInfo = resolved[0].serviceInfo
                primaryIntent = Intent(myketAction).apply {
                    component = ComponentName(sInfo.packageName, sInfo.name)
                }
            }
        } catch (_: Exception) {}

        if (primaryIntent == null) {
            primaryIntent = Intent(myketAction).apply { setPackage(targetPackage) }
        }

        try {
            val bound = context.bindService(primaryIntent, serviceConnection, Context.BIND_AUTO_CREATE)
            if (!bound) {
                // Step 2: Try fallback standard vending action with component resolution
                var fallbackIntent: Intent? = null
                try {
                    val qVending = Intent(vendingAction).apply { setPackage(targetPackage) }
                    val resolvedVending = pm.queryIntentServices(qVending, 0)
                    if (resolvedVending.isNotEmpty()) {
                        val sInfo = resolvedVending[0].serviceInfo
                        fallbackIntent = Intent(vendingAction).apply {
                            component = ComponentName(sInfo.packageName, sInfo.name)
                        }
                    }
                } catch (_: Exception) {}

                if (fallbackIntent == null) {
                    fallbackIntent = Intent(vendingAction).apply { setPackage(targetPackage) }
                }

                val boundFallback = context.bindService(fallbackIntent, serviceConnection, Context.BIND_AUTO_CREATE)
                if (!boundFallback) {
                    _connectionState.value = MyketConnectionState.Error("عدم امکان اتصال به سرویس پرداخت مایکت (bindService returned false).")
                }
            }
        } catch (e: Exception) {
            _connectionState.value = MyketConnectionState.Error(e.message ?: "خطا در اتصال به مایکت")
        }
    }

    /**
     * Ensures connection is active, waiting if currently connecting or disconnected.
     */
    suspend fun ensureConnected(timeoutMs: Long = 7000): Boolean = withContext(Dispatchers.IO) {
        if (!isMyketInstalled()) {
            _connectionState.value = MyketConnectionState.MyketNotInstalled
            return@withContext false
        }

        if (billingBridge != null && isBound) {
            return@withContext true
        }

        startConnection()

        return@withContext try {
            withTimeoutOrNull(timeoutMs) {
                connectionState.first { state ->
                    state is MyketConnectionState.Connected ||
                    state is MyketConnectionState.Error ||
                    state is MyketConnectionState.MyketNotInstalled
                } == MyketConnectionState.Connected
            } ?: false
        } catch (_: Exception) {
            false
        }
    }

    /**
     * Unbinds from Myket service cleanly
     */
    fun endConnection() {
        if (isBound) {
            try {
                context.unbindService(serviceConnection)
            } catch (_: Exception) {}
            isBound = false
            rawBinder = null
            billingBridge = null
            _connectionState.value = MyketConnectionState.Disconnected
        }
    }

    /**
     * Queries Myket for real SKU details (price, title, description) for both "subs" and "inapp"
     */
    suspend fun querySkuDetails(productIds: List<String>): Map<String, SkuDetails> = withContext(Dispatchers.IO) {
        ensureConnected()
        var currentBridge: IBillingServiceBridge = billingBridge ?: return@withContext emptyMap()
        val resultMap = mutableMapOf<String, SkuDetails>()
        val pkgName = context.packageName

        for (itemType in listOf("subs", "inapp")) {
            try {
                val queryBundle = Bundle().apply {
                    putStringArrayList("ITEM_ID_LIST", ArrayList(productIds))
                }
                var skuDetailsBundle: Bundle? = null
                try {
                    skuDetailsBundle = currentBridge.getSkuDetails(3, pkgName, itemType, queryBundle)
                } catch (e: SecurityException) {
                    val alt = createAlternateBridge(rawBinder, currentBridge.descriptor)
                    if (alt != null) {
                        currentBridge = alt
                        billingBridge = alt
                        skuDetailsBundle = currentBridge.getSkuDetails(3, pkgName, itemType, queryBundle)
                    }
                }
                val responseCode = skuDetailsBundle?.getInt("RESPONSE_CODE", -1) ?: -1

                if (responseCode == 0 && skuDetailsBundle != null) {
                    skuDetailsBundle.classLoader = context.classLoader
                    val responseList = skuDetailsBundle.getStringArrayList("DETAILS_LIST")
                    responseList?.forEach { jsonStr ->
                        try {
                            val json = JSONObject(jsonStr)
                            val sku = json.optString("productId")
                            if (sku.isNotBlank()) {
                                resultMap[sku] = SkuDetails(
                                    productId = sku,
                                    title = json.optString("title"),
                                    price = json.optString("price"),
                                    description = json.optString("description"),
                                    type = json.optString("type", itemType)
                                )
                            }
                        } catch (_: Exception) {}
                    }
                }
            } catch (_: Exception) {}
        }

        _skuDetailsMap.value = resultMap
        resultMap
    }

    /**
     * Retrieves Buy Intent PendingIntent from Myket for launching billing flow.
     */
    suspend fun getBuyIntent(productId: String, developerPayload: String = ""): BuyIntentResult = withContext(Dispatchers.IO) {
        if (!isMyketInstalled()) {
            return@withContext BuyIntentResult.Error(
                responseCode = null,
                message = "برنامه مایکت بر روی دستگاه شما نصب نیست. لطفاً ابتدا مایکت را نصب کنید."
            )
        }

        val connected = ensureConnected()
        val initialBridge = billingBridge
        if (!connected || initialBridge == null) {
            val errState = _connectionState.value
            val msg = if (errState is MyketConnectionState.Error) {
                "عدم امکان اتصال به مایکت: ${errState.message}"
            } else {
                "عدم برقراری ارتباط با سرویس پرداخت مایکت. لطفاً برنامه مایکت را باز و بررسی نمایید."
            }
            return@withContext BuyIntentResult.Error(
                responseCode = null,
                message = msg
            )
        }

        var currentBridge: IBillingServiceBridge = initialBridge
        val discoveredType = _skuDetailsMap.value[productId]?.type ?: "subs"
        val typesToTry = if (discoveredType == "inapp") listOf("inapp", "subs") else listOf("subs", "inapp")
        val pkgName = context.packageName

        var successfulBundle: Bundle? = null
        var lastResponseCode = -1

        for (type in typesToTry) {
            try {
                var bundle: Bundle? = null
                try {
                    bundle = currentBridge.getBuyIntent(3, pkgName, productId, type, developerPayload)
                } catch (e: SecurityException) {
                    val alt = createAlternateBridge(rawBinder, currentBridge.descriptor)
                    if (alt != null) {
                        currentBridge = alt
                        billingBridge = alt
                        bundle = currentBridge.getBuyIntent(3, pkgName, productId, type, developerPayload)
                    }
                }
                val code = bundle?.getInt("RESPONSE_CODE", -1) ?: -1
                lastResponseCode = code

                if (code == 0 && bundle != null) {
                    successfulBundle = bundle
                    break
                }
            } catch (e: Exception) {
                return@withContext BuyIntentResult.Error(
                    responseCode = -1,
                    message = "خطا در ارتباط با مایکت: ${e.message ?: "عدم پاسخگویی سرویس"}",
                    technicalDetail = e.javaClass.simpleName
                )
            }
        }

        if (successfulBundle == null) {
            val friendlyMsg = when (lastResponseCode) {
                1 -> "فرآیند خرید توسط کاربر لغو شد."
                2 -> "سرویس پرداخت مایکت موقتاً در دسترس نیست. لطفاً دقایقی بعد تلاش کنید."
                3 -> "امکان خرید با نسخه فعلی مایکت وجود ندارد. لطفاً مایکت را به‌روزرسانی کنید."
                4 -> "محصول $productId در پنل مایکت یافت نشد یا هنوز فعال نشده است."
                5 -> "خطای تنظیمات پکیج در درخواست به مایکت (${context.packageName})."
                6 -> "خطای نامشخص از طرف سرویس مایکت رخ داد."
                7 -> "این اشتراک قبلاً خریداری شده است. لطفاً از دکمه «بازیابی خریدها» استفاده کنید."
                8 -> "کالای درخواستی در مالکیت حساب کاربری شما نیست."
                else -> "خطای پاسخ مایکت با کد: $lastResponseCode"
            }
            return@withContext BuyIntentResult.Error(
                responseCode = lastResponseCode,
                message = friendlyMsg
            )
        }

        successfulBundle.classLoader = PendingIntent::class.java.classLoader

        val pendingIntent: PendingIntent? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            try {
                successfulBundle.getParcelable("BUY_INTENT", PendingIntent::class.java)
            } catch (_: Throwable) {
                @Suppress("DEPRECATION")
                successfulBundle.getParcelable("BUY_INTENT")
            }
        } else {
            @Suppress("DEPRECATION")
            successfulBundle.getParcelable("BUY_INTENT")
        }

        val resolvedIntent: PendingIntent? = pendingIntent ?: run {
            val raw = successfulBundle.get("BUY_INTENT")
            when (raw) {
                is PendingIntent -> raw
                is Intent -> PendingIntent.getActivity(
                    context,
                    1001,
                    raw,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
                else -> null
            }
        }

        if (resolvedIntent != null) {
            return@withContext BuyIntentResult.Success(resolvedIntent)
        } else {
            return@withContext BuyIntentResult.Error(
                responseCode = 0,
                message = "اطلاعات پرداخت از مایکت دریافت نشد (PendingIntent نامعتبر است)."
            )
        }
    }

    /**
     * Queries past purchases for "Restore Purchase" functionality
     */
    suspend fun queryPurchases(): List<PurchaseInfo> = withContext(Dispatchers.IO) {
        ensureConnected()
        var currentBridge: IBillingServiceBridge = billingBridge ?: return@withContext emptyList()
        val purchases = mutableListOf<PurchaseInfo>()
        val pkgName = context.packageName

        for (itemType in listOf("subs", "inapp")) {
            try {
                var continuationToken: String? = null
                do {
                    var bundle: Bundle? = null
                    try {
                        bundle = currentBridge.getPurchases(3, pkgName, itemType, continuationToken)
                    } catch (e: SecurityException) {
                        val alt = createAlternateBridge(rawBinder, currentBridge.descriptor)
                        if (alt != null) {
                            currentBridge = alt
                            billingBridge = alt
                            bundle = currentBridge.getPurchases(3, pkgName, itemType, continuationToken)
                        }
                    }
                    val responseCode = bundle?.getInt("RESPONSE_CODE", -1) ?: -1
                    if (responseCode == 0 && bundle != null) {
                        bundle.classLoader = context.classLoader
                        val dataList = bundle.getStringArrayList("INAPP_PURCHASE_DATA_LIST") ?: arrayListOf()
                        val signatureList = bundle.getStringArrayList("INAPP_DATA_SIGNATURE_LIST") ?: arrayListOf()

                        for (i in dataList.indices) {
                            val dataJson = dataList[i]
                            val signature = signatureList.getOrNull(i)

                            val isValid = MyketSecurity.verifyPurchase(
                                base64PublicKey = MyketSecurity.MYKET_PUBLIC_KEY,
                                signedData = dataJson,
                                signature = signature
                            )
                            if (!isValid) {
                                continue
                            }

                            try {
                                val json = JSONObject(dataJson)
                                val sku = json.optString("productId")
                                val token = json.optString("purchaseToken")
                                if (sku.isNotBlank() && token.isNotBlank()) {
                                    purchases.add(
                                        PurchaseInfo(
                                            orderId = json.optString("orderId", null),
                                            packageName = json.optString("packageName", null),
                                            productId = sku,
                                            purchaseTime = json.optLong("purchaseTime", 0),
                                            purchaseState = json.optInt("purchaseState", 0),
                                            purchaseToken = token,
                                            developerPayload = json.optString("developerPayload", ""),
                                            signature = signature
                                        )
                                    )
                                }
                            } catch (_: Exception) {}
                        }
                        continuationToken = bundle.getString("INAPP_CONTINUATION_TOKEN")
                    } else {
                        break
                    }
                } while (!continuationToken.isNullOrBlank())
            } catch (_: Exception) {}
        }

        purchases
    }

    /**
     * Parses purchase result from onActivityResult and validates signature with RSA Public Key
     */
    fun parsePurchaseResult(resultCode: Int, data: Intent?): PurchaseResult {
        if (data == null) {
            return PurchaseResult.Cancelled
        }

        val responseCode = data.getIntExtra("RESPONSE_CODE", 0)
        if (responseCode == 1) {
            return PurchaseResult.Cancelled
        }

        val purchaseData = data.getStringExtra("INAPP_PURCHASE_DATA")
        val dataSignature = data.getStringExtra("INAPP_DATA_SIGNATURE")

        if (purchaseData.isNullOrBlank() || responseCode != 0) {
            val errorMsg = when (responseCode) {
                1 -> "فرآیند خرید توسط کاربر لغو شد."
                2 -> "سرویس مایکت در دسترس نیست."
                3 -> "سرویس خرید در دسترس نیست."
                4 -> "محصول مورد نظر برای خرید معتبر نیست."
                5 -> "خطای تنظیمات پکیج در مایکت."
                6 -> "خطای ناشناخته در فرآیند پرداخت مایکت."
                7 -> "این محصول قبلاً خریداری شده است."
                else -> "خطا در فرآیند پرداخت مایکت (کد: $responseCode)"
            }
            return PurchaseResult.Failed(errorMsg)
        }

        val isVerified = MyketSecurity.verifyPurchase(
            base64PublicKey = MyketSecurity.MYKET_PUBLIC_KEY,
            signedData = purchaseData,
            signature = dataSignature
        )
        if (!isVerified) {
            return PurchaseResult.Failed("خطای امنیتی: اعتبارسنجی امضای دیجیتال پرداخت ناموفق بود.")
        }

        return try {
            val json = JSONObject(purchaseData)
            val productId = json.optString("productId")
            val token = json.optString("purchaseToken")
            val purchaseState = json.optInt("purchaseState", 0)
            val orderId = json.optString("orderId", null)

            if (productId.isNotBlank() && token.isNotBlank() && purchaseState == 0) {
                PurchaseResult.Success(productId = productId, purchaseToken = token, orderId = orderId)
            } else {
                PurchaseResult.Failed("اطلاعات خرید دریافت شده از مایکت نامعتبر است.")
            }
        } catch (_: Exception) {
            PurchaseResult.Failed("خطا در پردازش اطلاعات پرداخت.")
        }
    }
}
