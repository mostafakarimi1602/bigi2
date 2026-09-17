package com.example.ui.viewmodel

import android.net.Uri
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.example.data.model.HistoryMessageItem
import com.example.data.model.MessageSender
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
    val isCheckingHealth: Boolean = false,
    val healthCheckMessage: String? = null,
    val isSessionExpired: Boolean = false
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

    fun sendMessage() {
        val text = _uiState.value.inputText.trim()
        val imageUri = _uiState.value.attachedImageUri

        if (text.isEmpty() && imageUri == null) return
        if (_uiState.value.isSending) return // Prevent concurrent/duplicate sending

        val userMessage = UiChatMessage(
            sender = MessageSender.USER,
            text = text.ifEmpty { "تحلیل این تصویر" },
            localImageUri = imageUri,
            isSending = false
        )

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
        val historyList = _uiState.value.messages.takeLast(6).mapNotNull { msg ->
            when (msg.sender) {
                MessageSender.USER -> HistoryMessageItem(sender = "user", content = msg.text)
                MessageSender.AI -> HistoryMessageItem(sender = "assistant", content = msg.text)
                else -> null
            }
        }

        viewModelScope.launch {
            val result = chatRepository.sendChatMessage(
                message = userMessage.text,
                conversationId = _uiState.value.activeConversationId,
                imageUri = userMessage.localImageUri,
                history = historyList
            )

            result.onSuccess { response ->
                val aiMessage = UiChatMessage(
                    sender = MessageSender.AI,
                    text = response.reply ?: "پاسخی دریافت نشد.",
                    modelBadge = response.model ?: "Groq AI"
                )
                _uiState.update {
                    it.copy(
                        messages = it.messages + aiMessage,
                        isSending = false,
                        activeConversationId = response.conversationId ?: it.activeConversationId
                    )
                }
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
