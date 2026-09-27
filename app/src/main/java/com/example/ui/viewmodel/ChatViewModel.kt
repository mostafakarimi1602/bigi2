package com.example.ui.viewmodel

import android.net.Uri
import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.example.BuildConfig
import com.example.data.model.HistoryMessageItem
import com.example.data.model.MessageSender
import com.example.data.model.SubscriptionStatusResponse
import com.example.data.model.UiChatMessage
import com.example.data.repository.ChatRepository
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class ChatUiState(
    val messages: List<UiChatMessage> = emptyList(),
    val inputText: String = "",
    val attachedImageUri: Uri? = null,
    val isSending: Boolean = false,
    val errorMessage: String? = null,
    val currentBaseUrl: String = "",
    val activeConversationId: Int? = null,
    val activeConversationTitle: String? = null,
    val isCheckingHealth: Boolean = false,
    val healthCheckMessage: String? = null,
    val isSessionExpired: Boolean = false,
    val subscriptionStatus: SubscriptionStatusResponse? = null,
    val conversations: List<com.example.data.model.ConversationItem> = emptyList(),
    val isLoadingConversations: Boolean = false
)

class ChatViewModel(
    private val chatRepository: ChatRepository
) : ViewModel() {

    private val _uiState = MutableStateFlow(
        ChatUiState(
            currentBaseUrl = chatRepository.getBaseUrl(),
            messages = emptyList() // Clean initial empty state with suggestion prompts
        )
    )
    val uiState: StateFlow<ChatUiState> = _uiState.asStateFlow()

    init {
        viewModelScope.launch {
            chatRepository.subscriptionStatusFlow.collect { status ->
                if (status != null) {
                    _uiState.update { it.copy(subscriptionStatus = status) }
                    if (com.example.BuildConfig.DEBUG) {
                        android.util.Log.d("BIGI_GPT_DIAG", "VIEWMODEL_CHAT_REMAINING=${status.effectiveChatRemaining}")
                    }
                }
            }
        }
        if (chatRepository.isLoggedIn()) {
            refreshSubscriptionStatus()
            loadConversations()
        }
    }

    fun loadConversations() {
        viewModelScope.launch {
            _uiState.update { it.copy(isLoadingConversations = true) }
            chatRepository.getConversations().onSuccess { list ->
                _uiState.update { it.copy(conversations = list, isLoadingConversations = false) }
                if (BuildConfig.DEBUG) {
                    Log.d("BIGI_GPT_DIAG", "HISTORY_UI_COUNT=${list.size}")
                }
            }.onFailure {
                _uiState.update { it.copy(isLoadingConversations = false) }
            }
        }
    }

    fun selectConversation(conversation: com.example.data.model.ConversationItem) {
        val targetId = conversation.effectiveId
        if (targetId <= 0) return
        viewModelScope.launch {
            _uiState.update {
                it.copy(
                    isSending = true,
                    activeConversationId = targetId,
                    activeConversationTitle = conversation.effectiveTitle,
                    errorMessage = null
                )
            }
            chatRepository.getConversationMessages(targetId).onSuccess { pair ->
                val fetchedMessages = pair.second.map { m ->
                    val isUser = m.effectiveSender.lowercase() == "user"
                    val imgUrl = m.imageUrl
                    val base64 = if (imgUrl != null && imgUrl.startsWith("data:")) imgUrl.substringAfter("base64,") else null
                    val uri = if (imgUrl != null && !imgUrl.startsWith("data:")) try { Uri.parse(imgUrl) } catch (_: Exception) { null } else null
                    UiChatMessage(
                        id = (m.id ?: java.util.UUID.randomUUID().hashCode()).toString(),
                        sender = if (isUser) MessageSender.USER else MessageSender.AI,
                        text = m.effectiveContent,
                        localImageUri = uri,
                        generatedImageBase64 = base64,
                        imageUrl = imgUrl,
                        modelBadge = null
                    )
                }
                _uiState.update {
                    it.copy(
                        isSending = false,
                        messages = fetchedMessages,
                        activeConversationTitle = pair.first?.effectiveTitle ?: it.activeConversationTitle
                    )
                }
            }.onFailure { err ->
                _uiState.update {
                    it.copy(
                        isSending = false,
                        errorMessage = err.message ?: "خطا در بارگذاری پیام‌های گفتگو"
                    )
                }
            }
        }
    }

    fun deleteConversation(conversationId: Int) {
        val conv = _uiState.value.conversations.find { it.effectiveId == conversationId }
        val chatId = conv?.chatId ?: conversationId
        val convId = conv?.conversationId ?: conv?.id ?: conversationId
        val requestId = conv?.effectiveId ?: conversationId

        Log.d("BIGI_DELETE_TRACE", "DELETE_CLICK_EVENT=$conversationId")
        Log.d("BIGI_DELETE_TRACE", "DELETE_LOCAL_ID=$conversationId")
        Log.d("BIGI_DELETE_TRACE", "DELETE_CHAT_ID=$chatId")
        Log.d("BIGI_DELETE_TRACE", "DELETE_CONVERSATION_ID=$convId")

        Log.d("BIGI_DELETE_DEBUG", "DELETE_CLICKED_ID=$conversationId")
        Log.d("BIGI_DELETE_DEBUG", "DELETE_CHAT_ID=$chatId")
        Log.d("BIGI_DELETE_DEBUG", "DELETE_CONVERSATION_ID=$convId")
        Log.d("BIGI_DELETE_DEBUG", "DELETE_REQUEST_ID=$requestId")

        viewModelScope.launch {
            _uiState.update { current ->
                val updatedList = current.conversations.filter {
                    it.effectiveId != conversationId && it.id != conversationId && it.chatId != conversationId && it.conversationId != conversationId
                }
                if (current.activeConversationId == conversationId) {
                    current.copy(
                        conversations = updatedList,
                        activeConversationId = null,
                        activeConversationTitle = null,
                        messages = emptyList()
                    )
                } else {
                    current.copy(conversations = updatedList)
                }
            }
            Log.d("BIGI_DELETE_DEBUG", "HISTORY_AFTER_DELETE_COUNT=${_uiState.value.conversations.size}")
            chatRepository.deleteConversation(conversationId).onFailure { err ->
                loadConversations()
                _uiState.update { it.copy(errorMessage = err.message ?: "خطا در حذف گفتگو از سرور.") }
            }
        }
    }

    fun refreshSubscriptionStatus() {
        viewModelScope.launch {
            chatRepository.getSubscriptionStatus().onSuccess { status ->
                _uiState.update { it.copy(subscriptionStatus = status) }
            }
        }
    }

    fun onInputTextChange(text: String) {
        _uiState.update { it.copy(inputText = text, errorMessage = null) }
    }

    fun onPromptSelected(promptText: String) {
        _uiState.update { it.copy(inputText = promptText, errorMessage = null) }
    }

    fun onImageSelected(uri: Uri?) {
        _uiState.update { it.copy(attachedImageUri = uri, errorMessage = null) }
    }

    fun onRemoveImage() {
        _uiState.update { it.copy(attachedImageUri = null) }
    }

    fun clearError() {
        _uiState.update { it.copy(errorMessage = null) }
    }

    fun resetSessionExpired() {
        _uiState.update { it.copy(isSessionExpired = false) }
    }

    fun startNewChat() {
        _uiState.update {
            it.copy(
                activeConversationId = null,
                attachedImageUri = null,
                inputText = "",
                errorMessage = null,
                isSending = false,
                messages = emptyList()
            )
        }
    }

    fun generateImage(customPrompt: String? = null) {
        val promptText = (customPrompt ?: _uiState.value.inputText).trim()
        if (promptText.isEmpty()) return
        if (_uiState.value.isSending) return

        // Pre-check quota on client side
        val currentStatus = _uiState.value.subscriptionStatus
        val isPaid = (currentStatus?.plan != null && !currentStatus.plan.equals("FREE", ignoreCase = true)) || (currentStatus?.isPremium == true)
        val genRem = currentStatus?.effectiveImageGenerationRemaining ?: 8

        if (!isPaid && genRem <= 0) {
            _uiState.update { it.copy(errorMessage = "سهمیه شما تمام شده است لطفا به Pro ارتقا دهید.") }
            return
        }

        val convIdToSend = _uiState.value.activeConversationId
        val userMessage = UiChatMessage(
            sender = MessageSender.USER,
            text = "🎨 ساخت تصویر: $promptText",
            isSending = false
        )

        _uiState.update {
            it.copy(
                messages = it.messages + userMessage,
                inputText = "",
                attachedImageUri = null,
                isSending = true,
                errorMessage = null
            )
        }

        viewModelScope.launch {
            val result = chatRepository.generateImage(
                prompt = promptText,
                conversationId = convIdToSend
            )

            result.onSuccess { response ->
                val aiMessage = UiChatMessage(
                    sender = MessageSender.AI,
                    text = "تصویر با موفقیت تولید شد ✨",
                    generatedImageBase64 = response.imageBase64,
                    imageUrl = "data:${response.mimeType ?: "image/jpeg"};base64,${response.imageBase64}",
                    modelBadge = null
                )

                val effectiveId = response.effectiveId ?: convIdToSend
                val cRem = response.effectiveChatRemaining ?: chatRepository.authPreferences.getChatRemaining()
                val aRem = response.effectiveImageAnalysisRemaining ?: chatRepository.authPreferences.getImageAnalysisRemaining()
                val gRem = response.effectiveImageGenerationRemaining ?: chatRepository.authPreferences.getImageGenerationRemaining()

                _uiState.update { current ->
                    val updatedSub = current.subscriptionStatus?.copy(
                        chatRemaining = cRem,
                        imageAnalysisRemaining = aRem,
                        imageGenerationRemaining = gRem,
                        imageRemaining = aRem
                    ) ?: com.example.data.model.SubscriptionStatusResponse(
                        plan = "FREE",
                        chatRemaining = cRem,
                        imageAnalysisRemaining = aRem,
                        imageGenerationRemaining = gRem,
                        imageRemaining = aRem
                    )
                    current.copy(
                        messages = current.messages + aiMessage,
                        isSending = false,
                        activeConversationId = effectiveId ?: current.activeConversationId,
                        subscriptionStatus = updatedSub
                    )
                }
                loadConversations()
            }.onFailure { error ->
                val isExpired = !chatRepository.isLoggedIn() ||
                        error.message?.contains("نشست") == true ||
                        error.message?.contains("منقضی") == true

                _uiState.update {
                    it.copy(
                        isSending = false,
                        errorMessage = error.message ?: "خطا در تولید تصویر.",
                        isSessionExpired = isExpired
                    )
                }
            }
        }
    }

    private fun isExplicitImagePrompt(text: String): Boolean {
        val t = text.trim()
        val lower = t.lowercase()
        return t.endsWith("بساز") || t.endsWith("بکش") || t.endsWith("طراحی کن") ||
               t.startsWith("تصویر ") || t.startsWith("عکس ") || t.startsWith("نقاشی ") ||
               lower.startsWith("draw ") || lower.startsWith("generate image") || lower.startsWith("paint ") ||
               t.contains("تصویر بساز") || t.contains("عکس بساز")
    }

    fun sendMessage() {
        val text = _uiState.value.inputText.trim()
        val imageUri = _uiState.value.attachedImageUri

        if (text.isEmpty() && imageUri == null) return
        if (_uiState.value.isSending) return // Prevent concurrent/duplicate sending

        // If user typed an explicit image generation command with no attached image, route to generateImage
        if (imageUri == null && isExplicitImagePrompt(text)) {
            generateImage(text)
            return
        }

        // Pre-check quota on client side
        val currentStatus = _uiState.value.subscriptionStatus
        val isPaid = (currentStatus?.plan != null && !currentStatus.plan.equals("FREE", ignoreCase = true)) || (currentStatus?.isPremium == true)
        val chatRem = currentStatus?.effectiveChatRemaining ?: 100
        val analysisRem = currentStatus?.effectiveImageAnalysisRemaining ?: 8

        if (!isPaid) {
            if (imageUri != null && analysisRem <= 0) {
                _uiState.update { it.copy(errorMessage = "سهمیه شما تمام شده است لطفا به Pro ارتقا دهید.") }
                return
            }
            if (imageUri == null && chatRem <= 0) {
                _uiState.update { it.copy(errorMessage = "سهمیه شما تمام شده است لطفا به Pro ارتقا دهید.") }
                return
            }
        }

        val userMessage = UiChatMessage(
            sender = MessageSender.USER,
            text = text.ifEmpty { "تحلیل این تصویر" },
            localImageUri = imageUri,
            isSending = false
        )

        val previousMessages = _uiState.value.messages
        val convIdToSend = _uiState.value.activeConversationId

        // Add user message to UI immediately
        _uiState.update {
            it.copy(
                messages = it.messages + userMessage,
                inputText = "",
                attachedImageUri = null,
                isSending = true,
                errorMessage = null
            )
        }

        // Build history for context
        val historyList = previousMessages.takeLast(6).mapNotNull { msg ->
            when (msg.sender) {
                MessageSender.USER -> HistoryMessageItem(sender = "user", content = msg.text)
                MessageSender.AI -> HistoryMessageItem(sender = "assistant", content = msg.text)
                else -> null
            }
        }

        viewModelScope.launch {
            val result = chatRepository.sendChatMessage(
                message = userMessage.text,
                conversationId = convIdToSend,
                imageUri = userMessage.localImageUri,
                history = historyList
            )

            result.onSuccess { response ->
                val aiText = response.reply ?: response.message?.content ?: "پاسخی دریافت نشد."
                val aiMessage = UiChatMessage(
                    sender = MessageSender.AI,
                    text = aiText,
                    modelBadge = null
                )
                val effectiveId = response.effectiveId ?: convIdToSend
                val cRem = response.effectiveChatRemaining ?: chatRepository.authPreferences.getChatRemaining()
                val aRem = response.effectiveImageAnalysisRemaining ?: chatRepository.authPreferences.getImageAnalysisRemaining()
                val gRem = response.effectiveImageGenerationRemaining ?: chatRepository.authPreferences.getImageGenerationRemaining()

                if (BuildConfig.DEBUG) {
                    Log.d("BIGI_GPT_DIAG", "VIEWMODEL_CHAT_REMAINING=$cRem")
                    Log.d("BIGI_GPT_DIAG", "UI_CHAT_REMAINING=$cRem")
                }

                _uiState.update { current ->
                    val updatedSub = current.subscriptionStatus?.copy(
                        chatRemaining = cRem,
                        imageAnalysisRemaining = aRem,
                        imageGenerationRemaining = gRem,
                        imageRemaining = aRem
                    ) ?: com.example.data.model.SubscriptionStatusResponse(
                        plan = "FREE",
                        chatRemaining = cRem,
                        imageAnalysisRemaining = aRem,
                        imageGenerationRemaining = gRem,
                        imageRemaining = aRem
                    )
                    current.copy(
                        messages = current.messages + aiMessage,
                        isSending = false,
                        activeConversationId = effectiveId ?: current.activeConversationId,
                        subscriptionStatus = updatedSub
                    )
                }
                loadConversations()
            }.onFailure { error ->
                val isExpired = !chatRepository.isLoggedIn() ||
                        error.message?.contains("نشست") == true ||
                        error.message?.contains("منقضی") == true

                _uiState.update {
                    it.copy(
                        isSending = false,
                        errorMessage = error.message ?: "خطا در برقراری ارتباط با سرور.",
                        isSessionExpired = isExpired
                    )
                }
            }
        }
    }

    fun updateBaseUrl(newUrl: String) {
        chatRepository.saveBaseUrl(newUrl)
        _uiState.update { it.copy(currentBaseUrl = chatRepository.getBaseUrl()) }
    }

    fun testServerHealth() {
        viewModelScope.launch {
            _uiState.update { it.copy(isCheckingHealth = true, healthCheckMessage = null) }
            val result = chatRepository.checkHealth()
            result.onSuccess { health ->
                val groqStatus = if (health.groqConfigured == true) "GROQ فعال" else "GROQ تنظیم نشده"
                val dbStatus = if (health.dbConfigured == true) "دیتابیس متصل" else "دیتابیس محلی/تنظیم نشده"
                _uiState.update {
                    it.copy(
                        isCheckingHealth = false,
                        healthCheckMessage = "✅ سرور فعال است ($groqStatus - $dbStatus)"
                    )
                }
            }.onFailure { err ->
                _uiState.update {
                    it.copy(
                        isCheckingHealth = false,
                        healthCheckMessage = "❌ خطا در اتصال: ${err.message}"
                    )
                }
            }
        }
    }
}
