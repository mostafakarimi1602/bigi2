package com.example.ui.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.example.data.repository.AuthRepository
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class AuthUiState(
    val nameInput: String = "",
    val emailInput: String = "",
    val passwordInput: String = "",
    val confirmPasswordInput: String = "",
    val isLoading: Boolean = false,
    val errorMessage: String? = null,
    val successMessage: String? = null,
    val isLoggedIn: Boolean = false,
    val loggedInUserName: String = "",
    val currentBaseUrl: String = ""
)

class AuthViewModel(
    private val authRepository: AuthRepository
) : ViewModel() {

    private val _uiState = MutableStateFlow(
        AuthUiState(
            isLoggedIn = authRepository.isLoggedIn(),
            loggedInUserName = authRepository.getUserName(),
            currentBaseUrl = authRepository.getBaseUrl()
        )
    )
    val uiState: StateFlow<AuthUiState> = _uiState.asStateFlow()

    fun onNameChange(name: String) {
        _uiState.update { it.copy(nameInput = name, errorMessage = null) }
    }

    fun onEmailChange(email: String) {
        _uiState.update { it.copy(emailInput = email, errorMessage = null) }
    }

    fun onPasswordChange(password: String) {
        _uiState.update { it.copy(passwordInput = password, errorMessage = null) }
    }

    fun onConfirmPasswordChange(confirm: String) {
        _uiState.update { it.copy(confirmPasswordInput = confirm, errorMessage = null) }
    }

    fun clearError() {
        _uiState.update { it.copy(errorMessage = null) }
    }

    fun login(onSuccess: () -> Unit) {
        val email = _uiState.value.emailInput.trim()
        val password = _uiState.value.passwordInput

        if (email.isEmpty()) {
            _uiState.update { it.copy(errorMessage = "لطفاً ایمیل خود را وارد کنید.") }
            return
        }
        if (password.isEmpty()) {
            _uiState.update { it.copy(errorMessage = "لطفاً رمز عبور را وارد کنید.") }
            return
        }

        viewModelScope.launch {
            _uiState.update { it.copy(isLoading = true, errorMessage = null) }
            val result = authRepository.login(email, password)
            result.onSuccess {
                _uiState.update {
                    it.copy(
                        isLoading = false,
                        isLoggedIn = true,
                        loggedInUserName = authRepository.getUserName(),
                        passwordInput = ""
                    )
                }
                onSuccess()
            }.onFailure { err ->
                _uiState.update {
                    it.copy(
                        isLoading = false,
                        errorMessage = err.message ?: "ورود ناموفق بود."
                    )
                }
            }
        }
    }

    fun register(onSuccess: () -> Unit) {
        val name = _uiState.value.nameInput.trim()
        val email = _uiState.value.emailInput.trim()
        val password = _uiState.value.passwordInput
        val confirmPassword = _uiState.value.confirmPasswordInput

        if (name.length < 2) {
            _uiState.update { it.copy(errorMessage = "نام باید حداقل 2 حرف باشد.") }
            return
        }
        if (!email.contains("@") || !email.contains(".")) {
            _uiState.update { it.copy(errorMessage = "ایمیل وارد شده معتبر نیست.") }
            return
        }
        if (password.length < 6) {
            _uiState.update { it.copy(errorMessage = "رمز عبور باید حداقل 6 رقم باشد.") }
            return
        }
        if (password != confirmPassword) {
            _uiState.update { it.copy(errorMessage = "تکرار رمز عبور با رمز یکسان نیست.") }
            return
        }

        viewModelScope.launch {
            _uiState.update { it.copy(isLoading = true, errorMessage = null) }
            val result = authRepository.register(name, email, password)
            result.onSuccess {
                _uiState.update {
                    it.copy(
                        isLoading = false,
                        isLoggedIn = true,
                        loggedInUserName = name,
                        passwordInput = "",
                        confirmPasswordInput = ""
                    )
                }
                onSuccess()
            }.onFailure { err ->
                _uiState.update {
                    it.copy(
                        isLoading = false,
                        errorMessage = err.message ?: "خطا در ثبت نام."
                    )
                }
            }
        }
    }

    fun logout() {
        authRepository.logout()
        _uiState.update {
            it.copy(
                isLoggedIn = false,
                loggedInUserName = "",
                emailInput = "",
                passwordInput = "",
                confirmPasswordInput = "",
                errorMessage = null
            )
        }
    }

    fun updateBaseUrl(url: String) {
        authRepository.saveBaseUrl(url)
        _uiState.update { it.copy(currentBaseUrl = authRepository.getBaseUrl()) }
    }
}
