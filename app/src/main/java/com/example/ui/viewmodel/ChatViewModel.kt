package com.example.ui.viewmodel

import android.net.Uri
import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.example.BuildConfig
import com.example.data.model.ConversationItem
import com.example.data.model.HistoryMessageItem
import com.example.data.model.MessageSender
import com.example.data.model.SubscriptionStatusResponse
import com.example.data.model.UiChatMessage
import com.example.data.repository.ChatRepository
import com.example.util.LocalImageStorage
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
    val isGeneratingImage: Boolean = false,
    val errorMessage: String? = null,
    val currentBaseUrl: String = "",
    val activeConversationId: Int? = null,
    val activeConversationTitle: String? = null,
    val isCheckingHealth: Boolean = false,
    val healthCheckMessage: String? = null,
    val isSessionExpired: Boolean = false,
    val subscriptionStatus: SubscriptionStatusResponse? = null,
    val conversations: List<ConversationItem> = emptyList(),
    val isLoadingConversations: Boolean = false
)

class ChatViewModel(
    private val chatRepository: ChatRepository
) : ViewModel() {

    private val _uiState = MutableStateFlow(
        ChatUiState(
            currentBaseUrl = chatRepository.getBaseUrl(),
            messages = emptyList()
        )
    )
    val uiState: StateFlow<ChatUiState> = _uiState.asStateFlow()

    init {
        viewModelScope.launch {
            chatRepository.subscriptionStatusFlow.collect { status ->
                if (status != null) {
                    _uiState.update { it.copy(subscriptionStatus = status) }
                }
            }
        }
        if (chatRepository.isLoggedIn()) {
            loadConversations()
            refreshSubscription()
        }
    }

    fun onInputTextChange(text: String) {
        _uiState.update { it.copy(inputText = text, errorMessage = null) }
    }

    fun onImageAttached(uri: Uri?) {
        _uiState.update { it.copy(attachedImageUri = uri, errorMessage = null) }
    }

    fun clearAttachedImage() {
        _uiState.update { it.copy(attachedImageUri = null) }
    }

    fun dismissError() {
        _uiState.update { it.copy(errorMessage = null) }
    }

    fun resetSessionExpired() {
        _uiState.update { it.copy(isSessionExpired = false) }
    }

    fun refreshSubscription() {
        viewModelScope.launch {
            chatRepository.getSubscriptionStatus()
        }
    }

    fun loadConversations() {
        viewModelScope.launch {
            _uiState.update { it.copy(isLoadingConversations = true) }
            val result = chatRepository.fetchConversations()
            result.onSuccess { list ->
                _uiState.update { it.copy(conversations = list, isLoadingConversations = false) }
            }.onFailure {
                _uiState.update { it.copy(isLoadingConversations = false) }
            }
        }
    }

    fun selectConversation(conversationId: Int, title: String? = null) {
        viewModelScope.launch {
            _uiState.update {
                it.copy(
                    activeConversationId = conversationId,
                    activeConversationTitle = title ?: it.activeConversationTitle,
                    messages = emptyList(),
                    errorMessage = null
                )
            }
            val localMsgs = chatRepository.getLocalMessagesList(conversationId)
            val uiMsgs = localMsgs.map { m ->
                val sender = if (m.sender == "user") MessageSender.USER else MessageSender.AI
                val storedImg = m.imageUrl
                val isLocalFile = LocalImageStorage.isLocalRelativePath(storedImg)
                UiChatMessage(
                    sender = sender,
                    text = m.content,
                    localImagePath = if (isLocalFile) storedImg else null,
                    imageUrl = storedImg
                )
            }
            _uiState.update { it.copy(messages = uiMsgs) }
        }
    }

    fun startNewConversation() {
        _uiState.update {
            it.copy(
                activeConversationId = null,
                activeConversationTitle = null,
                messages = emptyList(),
                inputText = "",
                attachedImageUri = null,
                errorMessage = null
            )
        }
    }

    fun onPromptSelected(prompt: String) = onInputTextChange(prompt)
    fun onImageSelected(uri: Uri?) = onImageAttached(uri)
    fun onRemoveImage() = clearAttachedImage()
    fun startNewChat() = startNewConversation()
    fun clearError() = dismissError()
    fun refreshSubscriptionStatus() = refreshSubscription()
    fun selectConversation(item: ConversationItem) = selectConversation(item.effectiveId, item.effectiveTitle)

    fun deleteConversation(id: Int) {
        viewModelScope.launch {
            val result = chatRepository.deleteConversation(id)
            if (result.isSuccess) {
                _uiState.update { current ->
                    val filtered = current.conversations.filter { it.effectiveId != id }
                    val isCurrent = current.activeConversationId == id
                    current.copy(
                        conversations = filtered,
                        activeConversationId = if (isCurrent) null else current.activeConversationId,
                        activeConversationTitle = if (isCurrent) null else current.activeConversationTitle,
                        messages = if (isCurrent) emptyList() else current.messages
                    )
                }
            }
        }
    }

    fun generateImage(customPrompt: String? = null) {
        val promptText = (customPrompt ?: _uiState.value.inputText).trim()
        if (promptText.isEmpty()) return
        if (_uiState.value.isSending) return

        val currentStatus = _uiState.value.subscriptionStatus
        val isPaid = (currentStatus?.plan != null && !currentStatus.plan.equals("FREE", ignoreCase = true)) || (currentStatus?.isPremium == true)
        val genRem = currentStatus?.effectiveImageGenerationRemaining ?: 8

        if (!isPaid && genRem <= 0) {
            _uiState.update { it.copy(errorMessage = ChatRepository.QUOTA_EXHAUSTED_MESSAGE) }
            return
        }

        val convIdToSend = _uiState.value.activeConversationId
        val userMessage = UiChatMessage(
            sender = MessageSender.USER,
            text = promptText,
            isSending = false
        )

        _uiState.update {
            it.copy(
                messages = it.messages + userMessage,
                inputText = "",
                attachedImageUri = null,
                isSending = true,
                isGeneratingImage = true,
                errorMessage = null
            )
        }

        viewModelScope.launch {
            val result = chatRepository.generateImage(
                prompt = promptText,
                conversationId = convIdToSend
            )

            result.onSuccess { response ->
                val localPath = response.localGeneratedImagePath
                val aiMessage = UiChatMessage(
                    sender = MessageSender.AI,
                    text = "",
                    localImagePath = localPath,
                    generatedImageBase64 = if (localPath == null) response.imageBase64 else null,
                    imageUrl = localPath ?: response.imageBase64?.let {
                        "data:${response.mimeType ?: "image/jpeg"};base64,$it"
                    },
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
                    ) ?: SubscriptionStatusResponse(
                        plan = "FREE",
                        chatRemaining = cRem,
                        imageAnalysisRemaining = aRem,
                        imageGenerationRemaining = gRem,
                        imageRemaining = aRem
                    )
                    current.copy(
                        messages = current.messages + aiMessage,
                        isSending = false,
                        isGeneratingImage = false,
                        activeConversationId = effectiveId ?: current.activeConversationId,
                        subscriptionStatus = updatedSub
                    )
                }
                loadConversations()
            }.onFailure { error ->
                _uiState.update { current ->
                    current.copy(
                        isSending = false,
                        isGeneratingImage = false,
                        errorMessage = error.message ?: "خطا در تولید تصویر.",
                        inputText = if (current.inputText.isBlank()) promptText else current.inputText,
                        isSessionExpired = false,
                        messages = current.messages.map { msg ->
                            if (msg.id == userMessage.id) msg.copy(isError = true) else msg
                        }
                    )
                }
            }
        }
    }

    fun sendMessage() {
        val text = _uiState.value.inputText.trim()
        val imageUri = _uiState.value.attachedImageUri

        if (text.isEmpty() && imageUri == null) return
        if (_uiState.value.isSending) return // Prevent concurrent/duplicate sending

        val originalText = text
        val originalImageUri = imageUri

        val currentStatus = _uiState.value.subscriptionStatus
        val isPaid = (currentStatus?.plan != null && !currentStatus.plan.equals("FREE", ignoreCase = true)) || (currentStatus?.isPremium == true)
        val chatRem = currentStatus?.effectiveChatRemaining ?: 100
        val analysisRem = currentStatus?.effectiveImageAnalysisRemaining ?: 8

        if (!isPaid) {
            if (imageUri != null && analysisRem <= 0) {
                _uiState.update { it.copy(errorMessage = ChatRepository.QUOTA_EXHAUSTED_MESSAGE) }
                return
            }
            if (imageUri == null && chatRem <= 0) {
                _uiState.update { it.copy(errorMessage = ChatRepository.QUOTA_EXHAUSTED_MESSAGE) }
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

        _uiState.update {
            it.copy(
                messages = it.messages + userMessage,
                inputText = "",
                attachedImageUri = null,
                isSending = true,
                errorMessage = null
            )
        }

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
                val hasGeneratedImage = !response.effectiveImageBase64.isNullOrBlank()
                val localGenPath = response.localGeneratedImagePath
                val localUserPath = response.localUserImagePath
                val aiText = if (hasGeneratedImage) "" else (response.reply ?: response.message?.content ?: "پاسخی دریافت نشد.")
                val aiMessage = UiChatMessage(
                    sender = MessageSender.AI,
                    text = aiText,
                    localImagePath = localGenPath,
                    generatedImageBase64 = if (hasGeneratedImage && localGenPath == null) response.effectiveImageBase64 else null,
                    imageUrl = localGenPath ?: if (hasGeneratedImage) "data:${response.effectiveMimeType};base64,${response.effectiveImageBase64}" else null,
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
                    ) ?: SubscriptionStatusResponse(
                        plan = "FREE",
                        chatRemaining = cRem,
                        imageAnalysisRemaining = aRem,
                        imageGenerationRemaining = gRem,
                        imageRemaining = aRem
                    )
                    val updatedMessages = if (localUserPath != null) {
                        current.messages.map { msg ->
                            if (msg.id == userMessage.id) {
                                msg.copy(localImagePath = localUserPath, imageUrl = localUserPath)
                            } else msg
                        }
                    } else {
                        current.messages
                    }
                    current.copy(
                        messages = updatedMessages + aiMessage,
                        isSending = false,
                        activeConversationId = effectiveId ?: current.activeConversationId,
                        subscriptionStatus = updatedSub
                    )
                }
                loadConversations()
            }.onFailure { error ->
                _uiState.update { current ->
                    current.copy(
                        isSending = false,
                        errorMessage = error.message ?: "خطا در برقراری ارتباط با سرور.",
                        inputText = if (current.inputText.isBlank()) originalText else current.inputText,
                        attachedImageUri = current.attachedImageUri ?: originalImageUri,
                        isSessionExpired = false,
                        messages = current.messages.map { msg ->
                            if (msg.id == userMessage.id) msg.copy(isError = true) else msg
                        }
                    )
                }
            }
        }
    }

    fun updateBaseUrl(newUrl: String) {
        chatRepository.saveBaseUrl(newUrl)
        _uiState.update { it.copy(currentBaseUrl = chatRepository.getBaseUrl()) }
    }

    fun resetBaseUrlToDefault() {
        chatRepository.authPreferences.resetBaseUrlToProduction()
        chatRepository.saveBaseUrl(chatRepository.authPreferences.getBaseUrl())
        _uiState.update { it.copy(currentBaseUrl = chatRepository.getBaseUrl()) }
    }

    fun testServerHealth() {
        viewModelScope.launch {
            _uiState.update { it.copy(isCheckingHealth = true, healthCheckMessage = null) }
            val result = chatRepository.checkHealth()
            result.onSuccess { health ->
                val groqStatus = if (health.groqConfigured == true) "GROQ فعال" else "GROQ تنظیم نشده"
                val dbStatus = if (health.dbConfigured == true) "دیتابیس متصل" else "دیتابیس محلی"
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
