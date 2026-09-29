package com.example.data.repository

import com.example.data.model.CampaignResponse
import com.example.data.model.PlanItem
import com.example.data.model.SubscriptionStatusResponse
import com.example.data.model.VerifySubscriptionResponse
import kotlinx.coroutines.flow.StateFlow

class SubscriptionRepository(
    private val chatRepository: ChatRepository
) {
    val subscriptionStatusFlow: StateFlow<SubscriptionStatusResponse?> =
        chatRepository.subscriptionStatusFlow

    suspend fun getSubscriptionStatus(): Result<SubscriptionStatusResponse> =
        chatRepository.getSubscriptionStatus()

    suspend fun verifySubscription(
        plan: String,
        sku: String,
        purchaseToken: String
    ): Result<VerifySubscriptionResponse> =
        chatRepository.verifySubscription(plan, sku, purchaseToken)

    suspend fun getCampaignInfo(): Result<CampaignResponse> =
        chatRepository.getCampaignInfo()

    fun getAvailablePlans(isFridayDiscount: Boolean = false): List<PlanItem> {
        val discount = if (isFridayDiscount) 0.50 else 1.0
        val proMonthly = (149000 * discount).toInt()
        val proAnnual = (1190000 * discount).toInt()

        return listOf(
            PlanItem(
                id = "pro_monthly",
                title = "اشتراک ۱ ماهه Pro",
                subtitle = "دسترسی نامحدود به تمامی قابلیت‌ها",
                price = "%,d تومان".format(proMonthly),
                originalPrice = if (isFridayDiscount) "۱۴۹,۰۰۰ تومان" else null,
                features = listOf(
                    "پیام‌های متنی نامحدود با مدل پیشرفته",
                    "تولید تصویر با کیفیت فوق‌العاده FLUX",
                    "تحلیل هوشمند تصاویر بدون محدودیت",
                    "سرعت پاسخ‌دهی اولویت‌دار و بدون صف"
                ),
                sku = "sku_pro_monthly",
                isPopular = false
            ),
            PlanItem(
                id = "pro_annual",
                title = "اشتراک ۱ ساله Pro VIP",
                subtitle = "بیشترین صرفه اقتصادی (۳ ماه رایگان)",
                price = "%,d تومان".format(proAnnual),
                originalPrice = if (isFridayDiscount) "۱,۱۹۰,۰۰۰ تومان" else null,
                features = listOf(
                    "تمامی امکانات اشتراک ماهیانه",
                    "تولید نامحدود تصویر در طول سال",
                    "دسترسی زودهنگام به قابلیت‌های جدید",
                    "پشتیبانی اختصاصی VIP"
                ),
                sku = "sku_pro_annual",
                isPopular = true
            )
        )
    }
}
