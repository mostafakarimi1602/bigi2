package com.example.ui.viewmodel

import android.app.Application
import android.app.PendingIntent
import android.content.Intent
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.example.billing.BuyIntentResult
import com.example.billing.MyketBillingManager
import com.example.billing.MyketConnectionState
import com.example.billing.PurchaseResult
import com.example.billing.SkuDetails
import com.example.data.model.CampaignData
import com.example.data.repository.ChatRepository
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone

sealed class SubscriptionUiStatus {
    object Idle : SubscriptionUiStatus()
    object Loading : SubscriptionUiStatus()
    object PurchasePending : SubscriptionUiStatus()
    data class PurchaseSuccess(val message: String) : SubscriptionUiStatus()
    data class PurchaseCancelled(val message: String = "خرید توسط کاربر لغو شد.") : SubscriptionUiStatus()
    data class PurchaseFailed(val message: String) : SubscriptionUiStatus()
    data class NetworkError(val message: String) : SubscriptionUiStatus()
    data class VerificationFailed(val message: String) : SubscriptionUiStatus()
}

data class BillingDiagnostics(
    val myketInstalled: Boolean = false,
    val myketVersionName: String? = null,
    val myketVersionCode: Long? = null,
    val billingServiceConnected: Boolean = false,
    val binderInterfacePass: Boolean = false,
    val binderClass: String? = null,
    val expectedDescriptor: String = "com.android.vending.billing.IInAppBillingService",
    val actualDescriptor: String? = null,
    val monthProductFound: Boolean = false,
    val yearProductFound: Boolean = false,
    val monthPriceLoaded: Boolean = false,
    val yearPriceLoaded: Boolean = false,
    val purchaseIntentAvailable: Boolean = false,
    val isRunningTest: Boolean = false,
    val lastTestResult: String? = null
)

data class SubscriptionUiState(
    val currentPlan: String = "FREE",
    val expireDate: String? = null,
    val chatRemaining: Int = 100,
    val imageAnalysisRemaining: Int = 8,
    val imageGenerationRemaining: Int = 8,
    val imageRemaining: Int = 8,
    val isPremium: Boolean = false,
    val isExpired: Boolean = false,
    val uiStatus: SubscriptionUiStatus = SubscriptionUiStatus.Idle,
    val monthSku: SkuDetails? = null,
    val yearSku: SkuDetails? = null,
    val campaign: CampaignData? = null,
    val countdownText: String? = null,
    val isMyketInstalled: Boolean = true,
    val feedbackMessage: String? = null,
    // Double click protection and loading progress
    val isPurchaseInProgress: Boolean = false,
    val purchaseLoadingPlanId: String? = null,
    val purchaseStepText: String? = null,
    // Redeem Code state
    val giftCodeInput: String = "",
    val isRedeemingCode: Boolean = false,
    val redeemSuccessMessage: String? = null,
    val redeemErrorMessage: String? = null,
    // Debug diagnostics (only visible when BuildConfig.DEBUG is true)
    val diagnostics: BillingDiagnostics = BillingDiagnostics()
)

class SubscriptionViewModel(
    application: Application,
    private val chatRepository: ChatRepository
) : AndroidViewModel(application) {

    val billingManager = MyketBillingManager(application)

    private val _uiState = MutableStateFlow(SubscriptionUiState())
    val uiState: StateFlow<SubscriptionUiState> = _uiState.asStateFlow()

    private val _launchPurchaseIntent = MutableSharedFlow<PendingIntent>(extraBufferCapacity = 1)
    val launchPurchaseIntent: SharedFlow<PendingIntent> = _launchPurchaseIntent.asSharedFlow()

    private var countdownJob: Job? = null

    init {
        _uiState.update { it.copy(isMyketInstalled = billingManager.isMyketInstalled()) }
        billingManager.startConnection()
        viewModelScope.launch {
            chatRepository.subscriptionStatusFlow.collect { status ->
                if (status != null) {
                    val isPremiumPlan = status.plan == "BUY_MONTH" || status.plan == "BUY_YEARS"
                    val chatCount = status.effectiveChatRemaining
                    val analysisCount = status.effectiveImageAnalysisRemaining
                    val generationCount = status.effectiveImageGenerationRemaining
                    _uiState.update { current ->
                        current.copy(
                            currentPlan = status.plan,
                            expireDate = status.expireDate,
                            chatRemaining = chatCount,
                            imageAnalysisRemaining = analysisCount,
                            imageGenerationRemaining = generationCount,
                            imageRemaining = analysisCount,
                            isPremium = isPremiumPlan,
                            isExpired = !isPremiumPlan && (status.expireDate != null || current.expireDate != null)
                        )
                    }
                    if (com.example.BuildConfig.DEBUG) {
                        android.util.Log.d("BIGI_GPT_DIAG", "UI_CHAT_REMAINING=$chatCount")
                    }
                }
            }
        }
        refreshAll()
        observeBillingConnection()
    }

    override fun onCleared() {
        super.onCleared()
        countdownJob?.cancel()
        billingManager.endConnection()
    }

    private fun observeBillingConnection() {
        viewModelScope.launch {
            billingManager.connectionState.collect { state ->
                val binderDiag = billingManager.binderDiagnostics.value
                when (state) {
                    is MyketConnectionState.Connected -> {
                        _uiState.update {
                            it.copy(
                                isMyketInstalled = true,
                                diagnostics = it.diagnostics.copy(
                                    myketInstalled = true,
                                    billingServiceConnected = true,
                                    binderInterfacePass = binderDiag.isInterfaceValid,
                                    binderClass = binderDiag.binderClass,
                                    actualDescriptor = binderDiag.actualDescriptor,
                                    expectedDescriptor = binderDiag.expectedDescriptor,
                                    myketVersionName = binderDiag.myketVersionName,
                                    myketVersionCode = binderDiag.myketVersionCode
                                )
                            )
                        }
                        loadSkuDetails()
                    }
                    is MyketConnectionState.MyketNotInstalled -> {
                        _uiState.update {
                            it.copy(
                                isMyketInstalled = false,
                                diagnostics = it.diagnostics.copy(
                                    myketInstalled = false,
                                    billingServiceConnected = false,
                                    binderInterfacePass = false
                                )
                            )
                        }
                    }
                    is MyketConnectionState.Error -> {
                        _uiState.update {
                            it.copy(
                                diagnostics = it.diagnostics.copy(
                                    billingServiceConnected = false,
                                    binderInterfacePass = false,
                                    lastTestResult = state.message
                                )
                            )
                        }
                    }
                    else -> {}
                }
            }
        }
    }

    fun refreshAll() {
        fetchSubscriptionStatus()
        fetchCampaign()
        loadSkuDetails()
    }

    fun fetchSubscriptionStatus() {
        viewModelScope.launch {
            chatRepository.getSubscriptionStatus().fold(
                onSuccess = { status ->
                    val isPremiumPlan = status.plan == "BUY_MONTH" || status.plan == "BUY_YEARS"
                    _uiState.update { current ->
                        current.copy(
                            currentPlan = status.plan,
                            expireDate = status.expireDate,
                            chatRemaining = status.effectiveChatRemaining,
                            imageRemaining = status.effectiveImageRemaining,
                            isPremium = isPremiumPlan,
                            isExpired = !isPremiumPlan && current.expireDate != null
                        )
                    }
                },
                onFailure = {
                    // Keep existing state if offline
                }
            )
        }
    }

    fun fetchCampaign() {
        viewModelScope.launch {
            chatRepository.getCampaignInfo().fold(
                onSuccess = { response ->
                    val campaign = response.campaign
                    _uiState.update { it.copy(campaign = campaign) }
                    if (campaign != null && campaign.active && campaign.endsAt != null) {
                        startCountdown(campaign.endsAt)
                    }
                },
                onFailure = {
                    // Campaign is optional
                }
            )
        }
    }

    private fun loadSkuDetails() {
        viewModelScope.launch {
            val skus = listOf("BUY_MONTH", "BUY_YEARS")
            val details = billingManager.querySkuDetails(skus)
            val month = details["BUY_MONTH"]
            val year = details["BUY_YEARS"]
            _uiState.update { current ->
                current.copy(
                    monthSku = month,
                    yearSku = year,
                    diagnostics = current.diagnostics.copy(
                        monthProductFound = month != null,
                        yearProductFound = year != null,
                        monthPriceLoaded = !month?.price.isNullOrBlank(),
                        yearPriceLoaded = !year?.price.isNullOrBlank()
                    )
                )
            }
        }
    }

    private fun startCountdown(endsAtIso: String) {
        countdownJob?.cancel()
        countdownJob = viewModelScope.launch {
            val targetTime = parseIsoToMillis(endsAtIso) ?: return@launch
            while (true) {
                val now = System.currentTimeMillis()
                val diff = targetTime - now
                if (diff <= 0) {
                    _uiState.update { it.copy(countdownText = "پایان مهلت تخفیف") }
                    break
                }
                val hours = diff / (1000 * 60 * 60)
                val minutes = (diff / (1000 * 60)) % 60
                val seconds = (diff / 1000) % 60
                val formatted = String.format(Locale.getDefault(), "%02d:%02d:%02d", hours, minutes, seconds)
                _uiState.update { it.copy(countdownText = formatted) }
                delay(1000)
            }
        }
    }

    private fun parseIsoToMillis(isoString: String): Long? {
        return try {
            val sdf = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
                timeZone = TimeZone.getTimeZone("UTC")
            }
            sdf.parse(isoString)?.time
        } catch (_: Exception) {
            try {
                val sdf2 = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US).apply {
                    timeZone = TimeZone.getTimeZone("UTC")
                }
                sdf2.parse(isoString)?.time
            } catch (_: Exception) {
                null
            }
        }
    }

    /**
     * Initiates official purchase flow for BUY_MONTH or BUY_YEARS
     * Includes double-click protection and clear multi-step feedback
     */
    fun startPurchase(productId: String) {
        // Prevent concurrent or duplicate purchase requests
        if (_uiState.value.isPurchaseInProgress) {
            return
        }

        if (!billingManager.isMyketInstalled()) {
            _uiState.update {
                it.copy(
                    uiStatus = SubscriptionUiStatus.PurchaseFailed("برای خرید اشتراک، لطفاً ابتدا برنامه مایکت را نصب نمایید."),
                    feedbackMessage = "برنامه مایکت روی دستگاه شما نصب نیست."
                )
            }
            return
        }

        viewModelScope.launch {
            _uiState.update {
                it.copy(
                    isPurchaseInProgress = true,
                    purchaseLoadingPlanId = productId,
                    purchaseStepText = "در حال اتصال به مایکت...",
                    uiStatus = SubscriptionUiStatus.PurchasePending,
                    feedbackMessage = null
                )
            }

            // Small progressive UX delay
            delay(150)
            _uiState.update { it.copy(purchaseStepText = "در حال دریافت اطلاعات پرداخت از مایکت...") }

            val result = billingManager.getBuyIntent(productId = productId)
            when (result) {
                is BuyIntentResult.Success -> {
                    _uiState.update { it.copy(purchaseStepText = "در حال باز کردن صفحه پرداخت...") }
                    _launchPurchaseIntent.emit(result.pendingIntent)
                }
                is BuyIntentResult.Error -> {
                    _uiState.update {
                        it.copy(
                            isPurchaseInProgress = false,
                            purchaseLoadingPlanId = null,
                            purchaseStepText = null,
                            uiStatus = SubscriptionUiStatus.PurchaseFailed(result.message),
                            feedbackMessage = result.message
                        )
                    }
                }
            }
        }
    }

    /**
     * Called if launching the IntentSender in Activity encounters an exception
     */
    fun onPurchaseLaunchFailed(errorReason: String) {
        _uiState.update {
            it.copy(
                isPurchaseInProgress = false,
                purchaseLoadingPlanId = null,
                purchaseStepText = null,
                uiStatus = SubscriptionUiStatus.PurchaseFailed("خطا در باز کردن صفحه پرداخت مایکت: $errorReason"),
                feedbackMessage = "امکان باز کردن صفحه پرداخت وجود ندارد."
            )
        }
    }

    /**
     * Handles Activity result from Myket billing flow
     */
    fun handlePurchaseResult(resultCode: Int, data: Intent?) {
        _uiState.update {
            it.copy(
                isPurchaseInProgress = false,
                purchaseLoadingPlanId = null,
                purchaseStepText = null
            )
        }

        val result = billingManager.parsePurchaseResult(resultCode, data)
        when (result) {
            is PurchaseResult.Success -> {
                // Verified and safe: Send to Backend strictly without logging token
                verifyWithBackend(result.productId, result.purchaseToken)
            }
            is PurchaseResult.Cancelled -> {
                _uiState.update {
                    it.copy(
                        uiStatus = SubscriptionUiStatus.PurchaseCancelled(),
                        feedbackMessage = "فرآیند خرید لغو شد."
                    )
                }
            }
            is PurchaseResult.Failed -> {
                _uiState.update {
                    it.copy(
                        uiStatus = SubscriptionUiStatus.PurchaseFailed(result.message),
                        feedbackMessage = result.message
                    )
                }
            }
        }
    }

    /**
     * Sends purchase token strictly to backend for verification and activation
     */
    private fun verifyWithBackend(productId: String, purchaseToken: String) {
        viewModelScope.launch {
            _uiState.update {
                it.copy(
                    uiStatus = SubscriptionUiStatus.Loading,
                    feedbackMessage = "در حال تایید امن خرید با سرور..."
                )
            }
            chatRepository.verifySubscription(productId, purchaseToken).fold(
                onSuccess = { response ->
                    if (response.success) {
                        _uiState.update {
                            it.copy(
                                uiStatus = SubscriptionUiStatus.PurchaseSuccess(response.message ?: "اشتراک با موفقیت فعال شد."),
                                feedbackMessage = "اشتراک شما با موفقیت فعال شد!",
                                currentPlan = productId,
                                isPremium = true
                            )
                        }
                        fetchSubscriptionStatus()
                    } else {
                        _uiState.update {
                            it.copy(
                                uiStatus = SubscriptionUiStatus.VerificationFailed(response.error ?: "تایید خرید توسط سرور انجام نشد."),
                                feedbackMessage = response.error ?: "تایید خرید توسط سرور انجام نشد."
                            )
                        }
                    }
                },
                onFailure = { error ->
                    _uiState.update {
                        it.copy(
                            uiStatus = SubscriptionUiStatus.NetworkError(error.message ?: "خطا در تایید خرید با سرور."),
                            feedbackMessage = error.message
                        )
                    }
                }
            )
        }
    }

    /**
     * Restore Purchases functionality ("بازیابی خریدها")
     */
    fun restorePurchases() {
        if (!billingManager.isMyketInstalled()) {
            _uiState.update {
                it.copy(
                    uiStatus = SubscriptionUiStatus.PurchaseFailed("برای بازیابی خرید، ابتدا برنامه مایکت را نصب نمایید."),
                    feedbackMessage = "برنامه مایکت نصب نیست."
                )
            }
            return
        }

        viewModelScope.launch {
            _uiState.update {
                it.copy(
                    uiStatus = SubscriptionUiStatus.Loading,
                    feedbackMessage = "در حال استعلام خریدهای قبلی از مایکت..."
                )
            }
            val purchases = billingManager.queryPurchases()
            val validPurchase = purchases.firstOrNull { it.productId == "BUY_MONTH" || it.productId == "BUY_YEARS" }

            if (validPurchase != null) {
                verifyWithBackend(validPurchase.productId, validPurchase.purchaseToken)
            } else {
                _uiState.update {
                    it.copy(
                        uiStatus = SubscriptionUiStatus.Idle,
                        feedbackMessage = "هیچ خرید فعال یا اشتراکی در حساب مایکت شما یافت نشد."
                    )
                }
            }
        }
    }

    /**
     * Runs debug diagnostics for verifying Myket components in Debug builds
     */
    fun runBillingDiagnostics() {
        viewModelScope.launch {
            _uiState.update {
                it.copy(
                    diagnostics = it.diagnostics.copy(isRunningTest = true, lastTestResult = null)
                )
            }

            val isInstalled = billingManager.isMyketInstalled()
            val isConnected = if (isInstalled) billingManager.ensureConnected(timeoutMs = 4000) else false
            val skuDetails = if (isConnected) billingManager.querySkuDetails(listOf("BUY_MONTH", "BUY_YEARS")) else emptyMap()
            val month = skuDetails["BUY_MONTH"]
            val year = skuDetails["BUY_YEARS"]

            var intentAvailable = false
            var testStatusMsg: String? = null

            if (isConnected) {
                val testIntentResult = billingManager.getBuyIntent("BUY_MONTH")
                when (testIntentResult) {
                    is BuyIntentResult.Success -> {
                        intentAvailable = true
                        testStatusMsg = "ارتباط و Purchase Intent با موفقیت تایید شد."
                    }
                    is BuyIntentResult.Error -> {
                        intentAvailable = false
                        testStatusMsg = "پاسخ مایکت: ${testIntentResult.message}"
                    }
                }
            } else {
                testStatusMsg = if (!isInstalled) "مایکت نصب نیست." else "سرویس مایکت متصل نشد."
            }

            val binderDiag = billingManager.binderDiagnostics.value
            _uiState.update {
                it.copy(
                    diagnostics = BillingDiagnostics(
                        myketInstalled = isInstalled,
                        myketVersionName = binderDiag.myketVersionName,
                        myketVersionCode = binderDiag.myketVersionCode,
                        billingServiceConnected = isConnected,
                        binderInterfacePass = binderDiag.isInterfaceValid,
                        binderClass = binderDiag.binderClass,
                        expectedDescriptor = binderDiag.expectedDescriptor,
                        actualDescriptor = binderDiag.actualDescriptor,
                        monthProductFound = month != null,
                        yearProductFound = year != null,
                        monthPriceLoaded = !month?.price.isNullOrBlank(),
                        yearPriceLoaded = !year?.price.isNullOrBlank(),
                        purchaseIntentAvailable = intentAvailable,
                        isRunningTest = false,
                        lastTestResult = testStatusMsg
                    )
                )
            }
        }
    }

    fun clearFeedbackMessage() {
        _uiState.update { it.copy(feedbackMessage = null, uiStatus = SubscriptionUiStatus.Idle) }
    }

    fun onGiftCodeChange(code: String) {
        _uiState.update { it.copy(giftCodeInput = code, redeemErrorMessage = null, redeemSuccessMessage = null) }
    }

    fun clearRedeemMessages() {
        _uiState.update { it.copy(redeemErrorMessage = null, redeemSuccessMessage = null) }
    }

    fun redeemGiftCode() {
        val code = _uiState.value.giftCodeInput.trim()
        if (code.isBlank()) {
            _uiState.update { it.copy(redeemErrorMessage = "لطفاً کد هدیه را وارد کنید.") }
            return
        }
        if (_uiState.value.isRedeemingCode) return

        viewModelScope.launch {
            _uiState.update { it.copy(isRedeemingCode = true, redeemErrorMessage = null, redeemSuccessMessage = null) }
            val result = chatRepository.redeemCode(code)
            result.onSuccess { response ->
                _uiState.update {
                    it.copy(
                        isRedeemingCode = false,
                        giftCodeInput = "",
                        redeemSuccessMessage = response.message ?: "کد هدیه با موفقیت فعال شد!",
                        redeemErrorMessage = null
                    )
                }
                refreshAll()
            }.onFailure { error ->
                _uiState.update {
                    it.copy(
                        isRedeemingCode = false,
                        redeemErrorMessage = error.message ?: "کد هدیه نامعتبر است.",
                        redeemSuccessMessage = null
                    )
                }
            }
        }
    }
}
