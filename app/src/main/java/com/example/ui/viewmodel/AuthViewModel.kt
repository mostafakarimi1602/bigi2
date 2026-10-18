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
    val isLoggedIn: Boolean = false,
    val userEmail: String? = null,
    val loggedInUserName: String? = null,
    val currentBaseUrl: String = ""
)

class AuthViewModel(
    private val authRepository: AuthRepository
) : ViewModel() {

    private val _uiState = MutableStateFlow(
        AuthUiState(
            isLoggedIn = authRepository.isLoggedIn(),
            userEmail = authRepository.getUserEmail(),
            loggedInUserName = authRepository.getUserEmail()?.substringBefore("@")
        )
    )
    val uiState: StateFlow<AuthUiState> = _uiState.asStateFlow()

    fun onNameChange(name: String) {
        _uiState.update { it.copy(nameInput = name, errorMessage = null) }
    }

    fun onConfirmPasswordChange(confirm: String) {
        _uiState.update { it.copy(confirmPasswordInput = confirm, errorMessage = null) }
    }

    fun updateBaseUrl(url: String) {
        _uiState.update { it.copy(currentBaseUrl = url) }
    }

    fun onEmailChange(email: String) {
        _uiState.update { it.copy(emailInput = email, errorMessage = null) }
    }

    fun onPasswordChange(pass: String) {
        _uiState.update { it.copy(passwordInput = pass, errorMessage = null) }
    }

    fun clearError() {
        _uiState.update { it.copy(errorMessage = null) }
    }

    fun login(onSuccess: () -> Unit) {
        val email = _uiState.value.emailInput.trim()
        val password = _uiState.value.passwordInput.trim()

        if (email.isBlank() || password.isBlank()) {
            _uiState.update { it.copy(errorMessage = "لطفاً ایمیل و رمز عبور را وارد کنید.") }
            return
        }

        viewModelScope.launch {
            _uiState.update { it.copy(isLoading = true, errorMessage = null) }
            val result = authRepository.login(email, password)
            result.onSuccess { res ->
                _uiState.update {
                    it.copy(
                        isLoading = false,
                        isLoggedIn = true,
                        userEmail = res.user?.email ?: email,
                        passwordInput = ""
                    )
                }
                onSuccess()
            }.onFailure { err ->
                _uiState.update {
                    it.copy(
                        isLoading = false,
                        errorMessage = err.message ?: "خطا در ورود به حساب کاربری."
                    )
                }
            }
        }
    }

    fun register(onSuccess: () -> Unit) {
        val name = _uiState.value.nameInput.trim()
        val email = _uiState.value.emailInput.trim()
        val password = _uiState.value.passwordInput.trim()
        val confirmPassword = _uiState.value.confirmPasswordInput.trim()

        if (name.isBlank()) {
            _uiState.update { it.copy(errorMessage = "لطفاً نام و نام خانوادگی را وارد کنید.") }
            return
        }

        if (name.length < 2) {
            _uiState.update { it.copy(errorMessage = "نام کاربر باید حداقل ۲ حرف باشد.") }
            return
        }

        if (email.isBlank()) {
            _uiState.update { it.copy(errorMessage = "لطفاً ایمیل را وارد کنید.") }
            return
        }

        if (!android.util.Patterns.EMAIL_ADDRESS.matcher(email).matches()) {
            _uiState.update { it.copy(errorMessage = "لطفاً یک ایمیل معتبر وارد کنید.") }
            return
        }

        if (password.isBlank()) {
            _uiState.update { it.copy(errorMessage = "لطفاً رمز عبور را وارد کنید.") }
            return
        }

        if (password.length < 6) {
            _uiState.update { it.copy(errorMessage = "رمز عبور باید حداقل ۶ کاراکتر باشد.") }
            return
        }

        if (confirmPassword.isNotBlank() && password != confirmPassword) {
            _uiState.update { it.copy(errorMessage = "رمز عبور و تکرار آن یکسان نیستند.") }
            return
        }

        viewModelScope.launch {
            _uiState.update { it.copy(isLoading = true, errorMessage = null) }
            val result = authRepository.register(name, email, password)
            result.onSuccess { res ->
                _uiState.update {
                    it.copy(
                        isLoading = false,
                        isLoggedIn = true,
                        userEmail = res.user?.email ?: email,
                        loggedInUserName = res.user?.name ?: name,
                        passwordInput = "",
                        confirmPasswordInput = ""
                    )
                }
                onSuccess()
            }.onFailure { err ->
                _uiState.update {
                    it.copy(
                        isLoading = false,
                        errorMessage = err.message ?: "خطا در ایجاد حساب کاربری."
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
                userEmail = null,
                passwordInput = "",
                errorMessage = null
            )
        }
    }
}
