package com.example.ui.navigation

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import com.example.ui.screens.LoginScreen
import com.example.ui.screens.MainChatScreen
import com.example.ui.screens.RegisterScreen
import com.example.ui.screens.SplashScreen
import com.example.ui.screens.SubscriptionScreen
import com.example.ui.viewmodel.AuthViewModel
import com.example.ui.viewmodel.ChatViewModel
import com.example.ui.viewmodel.SubscriptionViewModel

enum class AppScreen {
    SPLASH,
    LOGIN,
    REGISTER,
    MAIN_CHAT,
    SUBSCRIPTION
}

@Composable
fun AppNavigation(
    authViewModel: AuthViewModel,
    chatViewModel: ChatViewModel,
    subscriptionViewModel: SubscriptionViewModel
) {
    var currentScreen by remember { mutableStateOf(AppScreen.SPLASH) }
    val authState by authViewModel.uiState.collectAsState()
    val chatState by chatViewModel.uiState.collectAsState()
    val subState by subscriptionViewModel.uiState.collectAsState()

    // Handle token/session expiration gracefully
    androidx.compose.runtime.LaunchedEffect(chatState.isSessionExpired) {
        if (chatState.isSessionExpired) {
            authViewModel.logout()
            chatViewModel.resetSessionExpired()
            currentScreen = AppScreen.LOGIN
        }
    }

    Box(modifier = Modifier.fillMaxSize()) {
        AnimatedContent(
            targetState = currentScreen,
            transitionSpec = { fadeIn() togetherWith fadeOut() },
            label = "screen_transition"
        ) { screen ->
            when (screen) {
                AppScreen.SPLASH -> {
                    SplashScreen(
                        isLoggedIn = authState.isLoggedIn,
                        onNavigateToLogin = { currentScreen = AppScreen.LOGIN },
                        onNavigateToChat = { currentScreen = AppScreen.MAIN_CHAT }
                    )
                }

                AppScreen.LOGIN -> {
                    LoginScreen(
                        emailInput = authState.emailInput,
                        passwordInput = authState.passwordInput,
                        isLoading = authState.isLoading,
                        errorMessage = authState.errorMessage,
                        onEmailChange = { authViewModel.onEmailChange(it) },
                        onPasswordChange = { authViewModel.onPasswordChange(it) },
                        onLoginClick = {
                            authViewModel.login(onSuccess = {
                                currentScreen = AppScreen.MAIN_CHAT
                            })
                        },
                        onNavigateToRegister = {
                            authViewModel.clearError()
                            currentScreen = AppScreen.REGISTER
                        }
                    )
                }

                AppScreen.REGISTER -> {
                    RegisterScreen(
                        nameInput = authState.nameInput,
                        emailInput = authState.emailInput,
                        passwordInput = authState.passwordInput,
                        confirmPasswordInput = authState.confirmPasswordInput,
                        isLoading = authState.isLoading,
                        errorMessage = authState.errorMessage,
                        onNameChange = { authViewModel.onNameChange(it) },
                        onEmailChange = { authViewModel.onEmailChange(it) },
                        onPasswordChange = { authViewModel.onPasswordChange(it) },
                        onConfirmPasswordChange = { authViewModel.onConfirmPasswordChange(it) },
                        onRegisterClick = {
                            authViewModel.register(onSuccess = {
                                currentScreen = AppScreen.MAIN_CHAT
                            })
                        },
                        onNavigateToLogin = {
                            authViewModel.clearError()
                            currentScreen = AppScreen.LOGIN
                        }
                    )
                }

                AppScreen.MAIN_CHAT -> {
                    val currentStatus = chatState.subscriptionStatus
                    val planName = currentStatus?.plan ?: subState.currentPlan
                    val isSubscribed = (currentStatus != null && currentStatus.plan != "FREE") || subState.isPremium

                    MainChatScreen(
                        userName = authState.loggedInUserName ?: authState.userEmail?.substringBefore("@") ?: "کاربر",
                        messages = chatState.messages,
                        inputText = chatState.inputText,
                        attachedImageUri = chatState.attachedImageUri,
                        isSending = chatState.isSending,
                        isGeneratingImage = chatState.isGeneratingImage,
                        errorMessage = chatState.errorMessage,
                        onInputTextChange = { chatViewModel.onInputTextChange(it) },
                        onPromptSelected = { chatViewModel.onPromptSelected(it) },
                        onImageSelected = { chatViewModel.onImageSelected(it) },
                        onRemoveImage = { chatViewModel.onRemoveImage() },
                        onSendMessage = { chatViewModel.sendMessage() },
                        onGenerateImage = { chatViewModel.generateImage() },
                        onNewChat = { chatViewModel.startNewChat() },
                        onOpenSubscription = {
                            if (currentScreen != AppScreen.SUBSCRIPTION) {
                                chatViewModel.clearError()
                                subscriptionViewModel.refreshAll()
                                currentScreen = AppScreen.SUBSCRIPTION
                            }
                        },
                        onLogout = {
                            authViewModel.logout()
                            chatViewModel.startNewChat()
                            currentScreen = AppScreen.LOGIN
                        },
                        onDismissError = { chatViewModel.clearError() },
                        conversations = chatState.conversations,
                        isLoadingConversations = chatState.isLoadingConversations,
                        activeConversationId = chatState.activeConversationId,
                        onSelectConversation = { chatViewModel.selectConversation(it) },
                        onDeleteConversation = { chatViewModel.deleteConversation(it) },
                        onRefreshConversations = { chatViewModel.loadConversations() },
                        chatRemaining = currentStatus?.effectiveChatRemaining ?: subState.chatRemaining,
                        imageAnalysisRemaining = currentStatus?.effectiveImageAnalysisRemaining ?: subState.imageAnalysisRemaining,
                        imageGenerationRemaining = currentStatus?.effectiveImageGenerationRemaining ?: subState.imageGenerationRemaining,
                        imageRemaining = currentStatus?.effectiveImageRemaining ?: subState.imageRemaining,
                        planName = planName,
                        isSubscribed = isSubscribed,
                        currentBaseUrl = authState.currentBaseUrl,
                        onSaveBaseUrl = { authViewModel.updateBaseUrl(it) }
                    )
                }

                AppScreen.SUBSCRIPTION -> {
                    SubscriptionScreen(
                        viewModel = subscriptionViewModel,
                        onNavigateBack = {
                            chatViewModel.refreshSubscriptionStatus()
                            currentScreen = AppScreen.MAIN_CHAT
                        }
                    )
                }
            }
        }
    }
}
