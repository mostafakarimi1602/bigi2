package com.example

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.ui.Modifier
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import com.example.data.local.AuthPreferences
import com.example.data.remote.ApiClient
import com.example.data.repository.AuthRepository
import com.example.data.repository.ChatRepository
import com.example.ui.navigation.AppNavigation
import com.example.ui.theme.DeepSpaceNavy
import com.example.ui.theme.MyApplicationTheme
import com.example.ui.viewmodel.AuthViewModel
import com.example.ui.viewmodel.ChatViewModel
import com.example.ui.viewmodel.SubscriptionViewModel

class MainActivity : ComponentActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()

        val authPreferences = AuthPreferences(applicationContext)
        val apiClient = ApiClient(authPreferences)
        val authRepository = AuthRepository(apiClient, authPreferences)
        val chatRepository = ChatRepository(applicationContext, apiClient, authPreferences)

        val authViewModel by viewModels<AuthViewModel>(
            factoryProducer = {
                object : ViewModelProvider.Factory {
                    @Suppress("UNCHECKED_CAST")
                    override fun <T : ViewModel> create(modelClass: Class<T>): T {
                        return AuthViewModel(authRepository) as T
                    }
                }
            }
        )

        val chatViewModel by viewModels<ChatViewModel>(
            factoryProducer = {
                object : ViewModelProvider.Factory {
                    @Suppress("UNCHECKED_CAST")
                    override fun <T : ViewModel> create(modelClass: Class<T>): T {
                        return ChatViewModel(chatRepository) as T
                    }
                }
            }
        )

        val subscriptionViewModel by viewModels<SubscriptionViewModel>(
            factoryProducer = {
                object : ViewModelProvider.Factory {
                    @Suppress("UNCHECKED_CAST")
                    override fun <T : ViewModel> create(modelClass: Class<T>): T {
                        return SubscriptionViewModel(application, chatRepository) as T
                    }
                }
            }
        )

        setContent {
            MyApplicationTheme(darkTheme = true) {
                Surface(
                    modifier = Modifier.fillMaxSize(),
                    color = DeepSpaceNavy
                ) {
                    AppNavigation(
                        authViewModel = authViewModel,
                        chatViewModel = chatViewModel,
                        subscriptionViewModel = subscriptionViewModel
                    )
                }
            }
        }
    }
}
