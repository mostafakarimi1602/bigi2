package com.example.data.model

import com.squareup.moshi.Json
import com.squareup.moshi.JsonClass

@JsonClass(generateAdapter = true)
data class VerifySubscriptionRequest(
    @Json(name = "productId") val productId: String,
    @Json(name = "purchaseToken") val purchaseToken: String,
    @Json(name = "plan") val plan: String = productId,
    @Json(name = "package_name") val packageName: String = "com.bigigpt.chr",
    @Json(name = "sku") val sku: String = productId,
    @Json(name = "purchase_token") val purchaseTokenSnake: String = purchaseToken
)

@JsonClass(generateAdapter = true)
data class SubscriptionDetailDto(
    @Json(name = "id") val id: Int? = null,
    @Json(name = "plan") val plan: String? = null,
    @Json(name = "status") val status: String? = null,
    @Json(name = "expireDate") val expireDate: String? = null
)

@JsonClass(generateAdapter = true)
data class VerifySubscriptionResponse(
    @Json(name = "success") val success: Boolean,
    @Json(name = "plan") val plan: String? = null,
    @Json(name = "subscription") val subscription: SubscriptionDetailDto? = null,
    @Json(name = "expireDate") val expireDate: String? = null,
    @Json(name = "chatRemaining") val chatRemaining: Int? = null,
    @Json(name = "imageAnalysisRemaining") val imageAnalysisRemaining: Int? = null,
    @Json(name = "imageGenerationRemaining") val imageGenerationRemaining: Int? = null,
    @Json(name = "imageRemaining") val imageRemaining: Int? = null,
    @Json(name = "error") val error: String? = null,
    @Json(name = "message") val message: String? = null
)

typealias VerifyPurchaseResponse = VerifySubscriptionResponse

data class PlanItem(
    val id: String,
    val title: String,
    val subtitle: String,
    val price: String,
    val originalPrice: String? = null,
    val features: List<String>,
    val sku: String,
    val isPopular: Boolean = false
)
