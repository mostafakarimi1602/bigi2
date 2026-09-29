package com.example.data.model

import android.net.Uri
import com.squareup.moshi.Json
import com.squareup.moshi.JsonClass
import java.util.UUID

@JsonClass(generateAdapter = true)
data class HistoryMessageItem(
    @Json(name = "sender") val sender: String,
    @Json(name = "content") val content: String
)

@JsonClass(generateAdapter = true)
data class ChatRequest(
    @Json(name = "message") val message: String,
    @Json(name = "conversation_id") val conversationId: Int? = null,
    @Json(name = "chat_id") val chatId: Int? = null,
    @Json(name = "image_base64") val imageBase64: String? = null,
    @Json(name = "mime_type") val mimeType: String? = null,
    @Json(name = "history") val history: List<HistoryMessageItem>? = null
)

@JsonClass(generateAdapter = true)
data class ChatMessageDto(
    @Json(name = "role") val role: String? = "assistant",
    @Json(name = "sender") val sender: String? = null,
    @Json(name = "content") val content: String? = null
)

@JsonClass(generateAdapter = true)
data class ChatResponse(
    @Json(name = "success") val success: Boolean,
    @Json(name = "message") val message: ChatMessageDto? = null,
    @Json(name = "reply") val reply: String? = null,
    @Json(name = "model") val model: String? = null,
    @Json(name = "id") val id: Int? = null,
    @Json(name = "conversation_id") val conversationId: Int? = null,
    @Json(name = "conversationId") val conversationIdCamel: Int? = null,
    @Json(name = "chat_id") val chatId: Int? = null,
    @Json(name = "chatId") val chatIdCamel: Int? = null,
    @Json(name = "chatRemaining") val chatRemaining: Int? = null,
    @Json(name = "chat_remaining") val chatRemainingSnake: Int? = null,
    @Json(name = "imageAnalysisRemaining") val imageAnalysisRemaining: Int? = null,
    @Json(name = "image_analysis_remaining") val imageAnalysisRemainingSnake: Int? = null,
    @Json(name = "imageGenerationRemaining") val imageGenerationRemaining: Int? = null,
    @Json(name = "image_generation_remaining") val imageGenerationRemainingSnake: Int? = null,
    @Json(name = "imageRemaining") val imageRemaining: Int? = null,
    @Json(name = "image_remaining") val imageRemainingSnake: Int? = null,
    @Json(name = "created_at") val createdAt: String? = null,
    @Json(name = "error") val error: String? = null,
    @Json(name = "action") val action: String? = null,
    @Json(name = "image_base64") val imageBase64: String? = null,
    @Json(name = "imageBase64") val imageBase64Camel: String? = null,
    @Json(name = "mime_type") val mimeType: String? = null,
    @Json(name = "mimeType") val mimeTypeCamel: String? = null
) {
    val effectiveId: Int?
        get() = conversationId ?: conversationIdCamel ?: chatId ?: chatIdCamel ?: id

    val effectiveImageBase64: String?
        get() = imageBase64 ?: imageBase64Camel

    val effectiveMimeType: String
        get() = mimeType ?: mimeTypeCamel ?: "image/jpeg"

    val effectiveChatRemaining: Int?
        get() = chatRemaining ?: chatRemainingSnake

    val effectiveImageAnalysisRemaining: Int?
        get() = imageAnalysisRemaining ?: imageAnalysisRemainingSnake ?: imageRemaining ?: imageRemainingSnake

    val effectiveImageGenerationRemaining: Int?
        get() = imageGenerationRemaining ?: imageGenerationRemainingSnake ?: imageRemaining ?: imageRemainingSnake

    val effectiveImageRemaining: Int?
        get() = imageRemaining ?: imageRemainingSnake
}

@JsonClass(generateAdapter = true)
data class AnalyzeImageRequest(
    @Json(name = "image_base64") val imageBase64: String,
    @Json(name = "mime_type") val mimeType: String = "image/jpeg",
    @Json(name = "prompt") val prompt: String? = null,
    @Json(name = "conversation_id") val conversationId: Int? = null,
    @Json(name = "chat_id") val chatId: Int? = null
)

@JsonClass(generateAdapter = true)
data class AnalyzeImageResponse(
    @Json(name = "success") val success: Boolean,
    @Json(name = "action") val action: String? = null,
    @Json(name = "analysis") val analysis: String? = null,
    @Json(name = "reply") val reply: String? = null,
    @Json(name = "model") val model: String? = null,
    @Json(name = "id") val id: Int? = null,
    @Json(name = "conversation_id") val conversationId: Int? = null,
    @Json(name = "conversationId") val conversationIdCamel: Int? = null,
    @Json(name = "chat_id") val chatId: Int? = null,
    @Json(name = "chatId") val chatIdCamel: Int? = null,
    @Json(name = "chatRemaining") val chatRemaining: Int? = null,
    @Json(name = "chat_remaining") val chatRemainingSnake: Int? = null,
    @Json(name = "imageAnalysisRemaining") val imageAnalysisRemaining: Int? = null,
    @Json(name = "image_analysis_remaining") val imageAnalysisRemainingSnake: Int? = null,
    @Json(name = "imageGenerationRemaining") val imageGenerationRemaining: Int? = null,
    @Json(name = "image_generation_remaining") val imageGenerationRemainingSnake: Int? = null,
    @Json(name = "imageRemaining") val imageRemaining: Int? = null,
    @Json(name = "image_remaining") val imageRemainingSnake: Int? = null,
    @Json(name = "error") val error: String? = null
) {
    val effectiveId: Int?
        get() = conversationId ?: conversationIdCamel ?: chatId ?: chatIdCamel ?: id

    val effectiveChatRemaining: Int?
        get() = chatRemaining ?: chatRemainingSnake

    val effectiveImageAnalysisRemaining: Int?
        get() = imageAnalysisRemaining ?: imageAnalysisRemainingSnake ?: imageRemaining ?: imageRemainingSnake

    val effectiveImageGenerationRemaining: Int?
        get() = imageGenerationRemaining ?: imageGenerationRemainingSnake ?: imageRemaining ?: imageRemainingSnake

    val effectiveImageRemaining: Int?
        get() = imageRemaining ?: imageRemainingSnake
}

@JsonClass(generateAdapter = true)
data class GenerateImageRequest(
    @Json(name = "prompt") val prompt: String,
    @Json(name = "conversation_id") val conversationId: Int? = null,
    @Json(name = "chat_id") val chatId: Int? = null
)

@JsonClass(generateAdapter = true)
data class GenerateImageResponse(
    @Json(name = "success") val success: Boolean,
    @Json(name = "image_base64") val imageBase64: String? = null,
    @Json(name = "mime_type") val mimeType: String? = "image/jpeg",
    @Json(name = "model_used") val modelUsed: String? = null,
    @Json(name = "prompt") val prompt: String? = null,
    @Json(name = "revised_prompt") val revisedPrompt: String? = null,
    @Json(name = "image_saved") val imageSaved: Boolean? = null,
    @Json(name = "conversation_id") val conversationId: Int? = null,
    @Json(name = "chat_id") val chatId: Int? = null,
    @Json(name = "chatRemaining") val chatRemaining: Int? = null,
    @Json(name = "chat_remaining") val chatRemainingSnake: Int? = null,
    @Json(name = "imageAnalysisRemaining") val imageAnalysisRemaining: Int? = null,
    @Json(name = "image_analysis_remaining") val imageAnalysisRemainingSnake: Int? = null,
    @Json(name = "imageGenerationRemaining") val imageGenerationRemaining: Int? = null,
    @Json(name = "image_generation_remaining") val imageGenerationRemainingSnake: Int? = null,
    @Json(name = "imageRemaining") val imageRemaining: Int? = null,
    @Json(name = "image_remaining") val imageRemainingSnake: Int? = null,
    @Json(name = "error") val error: String? = null
) {
    val effectiveId: Int?
        get() = conversationId ?: chatId

    val effectiveChatRemaining: Int?
        get() = chatRemaining ?: chatRemainingSnake

    val effectiveImageAnalysisRemaining: Int?
        get() = imageAnalysisRemaining ?: imageAnalysisRemainingSnake ?: imageRemaining ?: imageRemainingSnake

    val effectiveImageGenerationRemaining: Int?
        get() = imageGenerationRemaining ?: imageGenerationRemainingSnake ?: imageRemaining ?: imageRemainingSnake

    val effectiveImageRemaining: Int?
        get() = imageRemaining ?: imageRemainingSnake
}

enum class MessageSender {
    USER,
    AI,
    SYSTEM
}

data class UiChatMessage(
    val id: String = UUID.randomUUID().toString(),
    val sender: MessageSender,
    val text: String,
    val localImageUri: Uri? = null,
    val generatedImageBase64: String? = null,
    val imageUrl: String? = null,
    val timestamp: Long = System.currentTimeMillis(),
    val isSending: Boolean = false,
    val isError: Boolean = false,
    val modelBadge: String? = null
)

@JsonClass(generateAdapter = true)
data class SubscriptionStatusResponse(
    @Json(name = "plan") val plan: String = "FREE",
    @Json(name = "expireDate") val expireDate: String? = null,
    @Json(name = "chatRemaining") val chatRemaining: Int? = null,
    @Json(name = "chat_remaining") val chatRemainingSnake: Int? = null,
    @Json(name = "imageAnalysisRemaining") val imageAnalysisRemaining: Int? = null,
    @Json(name = "image_analysis_remaining") val imageAnalysisRemainingSnake: Int? = null,
    @Json(name = "imageGenerationRemaining") val imageGenerationRemaining: Int? = null,
    @Json(name = "image_generation_remaining") val imageGenerationRemainingSnake: Int? = null,
    @Json(name = "imageRemaining") val imageRemaining: Int? = null,
    @Json(name = "image_remaining") val imageRemainingSnake: Int? = null,
    @Json(name = "chatLimit") val chatLimit: Int = 100,
    @Json(name = "imageAnalysisLimit") val imageAnalysisLimit: Int = 8,
    @Json(name = "imageGenerationLimit") val imageGenerationLimit: Int = 8,
    @Json(name = "imageLimit") val imageLimit: Int = 8,
    @Json(name = "nextChatAvailableAt") val nextChatAvailableAt: String? = null,
    @Json(name = "nextImageAvailableAt") val nextImageAvailableAt: String? = null
) {
    val effectiveChatRemaining: Int
        get() = chatRemaining ?: chatRemainingSnake ?: 100

    val effectiveImageAnalysisRemaining: Int
        get() = imageAnalysisRemaining ?: imageAnalysisRemainingSnake ?: imageRemaining ?: imageRemainingSnake ?: 8

    val effectiveImageGenerationRemaining: Int
        get() = imageGenerationRemaining ?: imageGenerationRemainingSnake ?: imageRemaining ?: imageRemainingSnake ?: 8

    val effectiveImageRemaining: Int
        get() = imageRemaining ?: imageRemainingSnake ?: 8

    val isPremium: Boolean
        get() = !plan.equals("FREE", ignoreCase = true)
}

@JsonClass(generateAdapter = true)
data class RedeemCodeRequest(
    @Json(name = "code") val code: String
)

@JsonClass(generateAdapter = true)
data class RedeemCodeResponse(
    @Json(name = "success") val success: Boolean,
    @Json(name = "message") val message: String? = null,
    @Json(name = "plan") val plan: String? = null,
    @Json(name = "durationDays") val durationDays: Int? = null,
    @Json(name = "expireDate") val expireDate: String? = null,
    @Json(name = "error") val error: String? = null
)

@JsonClass(generateAdapter = true)
data class VerifyPurchaseRequest(
    @Json(name = "productId") val productId: String,
    @Json(name = "purchaseToken") val purchaseToken: String
)

@JsonClass(generateAdapter = true)
data class VerifyPurchaseSubscriptionData(
    @Json(name = "id") val id: Int? = null,
    @Json(name = "plan") val plan: String? = null,
    @Json(name = "status") val status: String? = null,
    @Json(name = "expireDate") val expireDate: String? = null
)

@JsonClass(generateAdapter = true)
data class VerifyPurchaseResponse(
    @Json(name = "success") val success: Boolean,
    @Json(name = "message") val message: String? = null,
    @Json(name = "subscription") val subscription: VerifyPurchaseSubscriptionData? = null,
    @Json(name = "code") val code: String? = null,
    @Json(name = "error") val error: String? = null
)

@JsonClass(generateAdapter = true)
data class CampaignData(
    @Json(name = "active") val active: Boolean,
    @Json(name = "title") val title: String,
    @Json(name = "badgeText") val badgeText: String,
    @Json(name = "description") val description: String,
    @Json(name = "discountPercent") val discountPercent: Int,
    @Json(name = "endsAt") val endsAt: String? = null
)

@JsonClass(generateAdapter = true)
data class CampaignResponse(
    @Json(name = "success") val success: Boolean,
    @Json(name = "campaign") val campaign: CampaignData? = null,
    @Json(name = "error") val error: String? = null
)

@JsonClass(generateAdapter = true)
data class ConversationItem(
    @Json(name = "id") val id: Int? = null,
    @Json(name = "chat_id") val chatId: Int? = null,
    @Json(name = "conversation_id") val conversationId: Int? = null,
    @Json(name = "title") val title: String? = null,
    @Json(name = "last_activity_at") val lastActivityAt: String? = null,
    @Json(name = "updated_at") val updatedAt: String? = null,
    @Json(name = "created_at") val createdAt: String? = null
) {
    val effectiveId: Int
        get() = id ?: chatId ?: conversationId ?: 0
    val effectiveTitle: String
        get() = title?.ifBlank { "گفتگوی جدید" } ?: "گفتگوی جدید"
}

@JsonClass(generateAdapter = true)
data class ConversationsListResponse(
    @Json(name = "success") val success: Boolean,
    @Json(name = "conversations") val conversations: List<ConversationItem>? = null,
    @Json(name = "chats") val chats: List<ConversationItem>? = null,
    @Json(name = "error") val error: String? = null
) {
    val allConversations: List<ConversationItem>
        get() = conversations ?: chats ?: emptyList()
}

@JsonClass(generateAdapter = true)
data class ConversationDetailMessage(
    @Json(name = "id") val id: Int? = null,
    @Json(name = "conversation_id") val conversationId: Int? = null,
    @Json(name = "chat_id") val chatId: Int? = null,
    @Json(name = "user_id") val userId: Int? = null,
    @Json(name = "sender") val sender: String? = null,
    @Json(name = "role") val role: String? = null,
    @Json(name = "content") val content: String? = null,
    @Json(name = "image_url") val imageUrl: String? = null,
    @Json(name = "created_at") val createdAt: String? = null
) {
    val effectiveSender: String
        get() = sender ?: role ?: "user"
    val effectiveContent: String
        get() = content ?: ""
}

@JsonClass(generateAdapter = true)
data class ConversationDetailResponse(
    @Json(name = "success") val success: Boolean,
    @Json(name = "conversation") val conversation: ConversationItem? = null,
    @Json(name = "chat") val chat: ConversationItem? = null,
    @Json(name = "messages") val messages: List<ConversationDetailMessage>? = null,
    @Json(name = "error") val error: String? = null
)

@JsonClass(generateAdapter = true)
data class CreateConversationRequest(
    @Json(name = "title") val title: String
)

@JsonClass(generateAdapter = true)
data class CreateConversationResponse(
    @Json(name = "success") val success: Boolean,
    @Json(name = "conversation") val conversation: ConversationItem? = null,
    @Json(name = "chat") val chat: ConversationItem? = null,
    @Json(name = "error") val error: String? = null
) {
    val effectiveConversation: ConversationItem?
        get() = conversation ?: chat
}

@JsonClass(generateAdapter = true)
data class GenericResponse(
    @Json(name = "success") val success: Boolean,
    @Json(name = "message") val message: String? = null,
    @Json(name = "error") val error: String? = null
)



