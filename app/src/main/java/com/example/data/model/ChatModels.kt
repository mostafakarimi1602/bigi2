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
    @Json(name = "image_base64") val imageBase64: String? = null,
    @Json(name = "mime_type") val mimeType: String? = null,
    @Json(name = "history") val history: List<HistoryMessageItem>? = null
)

@JsonClass(generateAdapter = true)
data class ChatMessageDto(
    @Json(name = "role") val role: String? = "assistant",
    @Json(name = "content") val content: String? = null
)

@JsonClass(generateAdapter = true)
data class ChatResponse(
    @Json(name = "success") val success: Boolean,
    @Json(name = "message") val message: ChatMessageDto? = null,
    @Json(name = "reply") val reply: String? = null,
    @Json(name = "model") val model: String? = null,
    @Json(name = "conversation_id") val conversationId: Int? = null,
    @Json(name = "created_at") val createdAt: String? = null,
    @Json(name = "error") val error: String? = null
)

@JsonClass(generateAdapter = true)
data class AnalyzeImageRequest(
    @Json(name = "image_base64") val imageBase64: String,
    @Json(name = "mime_type") val mimeType: String = "image/jpeg",
    @Json(name = "prompt") val prompt: String? = null
)

@JsonClass(generateAdapter = true)
data class AnalyzeImageResponse(
    @Json(name = "success") val success: Boolean,
    @Json(name = "action") val action: String? = null,
    @Json(name = "analysis") val analysis: String? = null,
    @Json(name = "model") val model: String? = null,
    @Json(name = "error") val error: String? = null
)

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
    val timestamp: Long = System.currentTimeMillis(),
    val isSending: Boolean = false,
    val isError: Boolean = false,
    val modelBadge: String? = null
)
