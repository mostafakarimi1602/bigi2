package com.example.data.repository

import com.example.data.local.AuthPreferences
import com.example.data.model.AuthResponse
import com.example.data.model.LoginRequest
import com.example.data.model.RegisterRequest
import com.example.data.remote.ApiClient
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject

class AuthRepository(
    private val apiClient: ApiClient,
    private val authPreferences: AuthPreferences
) {
    fun isLoggedIn(): Boolean = authPreferences.isLoggedIn()

    fun getUserEmail(): String? = authPreferences.getUserEmail()

    fun logout() {
        authPreferences.clearSession()
    }

    suspend fun register(name: String, email: String, pass: String): Result<AuthResponse> = withContext(Dispatchers.IO) {
        try {
            val trimmedName = name.trim()
            val response = apiClient.getApiService().register(
                RegisterRequest(
                    name = trimmedName,
                    username = trimmedName,
                    email = email.trim(),
                    password = pass
                )
            )
            if (response.isSuccessful && response.body() != null) {
                val body = response.body()!!
                if (body.success && !body.token.isNullOrBlank() && body.user != null) {
                    authPreferences.saveAuth(
                        token = body.token,
                        email = body.user.email,
                        userId = body.user.id
                    )
                    authPreferences.saveSession(
                        token = body.token,
                        id = body.user.id,
                        name = body.user.name ?: trimmedName,
                        email = body.user.email
                    )
                    Result.success(body)
                } else {
                    Result.failure(Exception(body.message ?: body.error ?: "خطا در ثبت نام"))
                }
            } else {
                val errorMsg = parseErrorMessage(response.errorBody()?.string())
                Result.failure(Exception(errorMsg ?: "خطای سرور (${response.code()})"))
            }
        } catch (e: Exception) {
            Result.failure(Exception(resolveNetworkError(e)))
        }
    }

    suspend fun login(email: String, pass: String): Result<AuthResponse> = withContext(Dispatchers.IO) {
        try {
            val response = apiClient.getApiService().login(LoginRequest(email = email.trim(), password = pass))
            if (response.isSuccessful && response.body() != null) {
                val body = response.body()!!
                if (body.success && !body.token.isNullOrBlank() && body.user != null) {
                    authPreferences.saveAuth(
                        token = body.token,
                        email = body.user.email,
                        userId = body.user.id
                    )
                    Result.success(body)
                } else {
                    Result.failure(Exception(body.message ?: body.error ?: "نام کاربری یا رمز عبور اشتباه است."))
                }
            } else {
                val errorMsg = parseErrorMessage(response.errorBody()?.string())
                Result.failure(Exception(errorMsg ?: "ورود ناموفق بود (${response.code()})"))
            }
        } catch (e: Exception) {
            Result.failure(Exception(resolveNetworkError(e)))
        }
    }

    private fun parseErrorMessage(errorBody: String?): String? {
        if (errorBody.isNullOrBlank()) return null
        return try {
            val json = JSONObject(errorBody)
            json.optString("message", "").takeIf { it.isNotBlank() }
                ?: json.optString("error", "").takeIf { it.isNotBlank() }
        } catch (_: Exception) {
            null
        }
    }

    private fun resolveNetworkError(e: Exception): String {
        val msg = e.message?.lowercase() ?: ""
        return when {
            msg.contains("timeout") -> "زمان پاسخ‌دهی سرور به پایان رسید. لطفاً مجدداً امتحان کنید."
            msg.contains("failed to connect") || msg.contains("connection refused") ->
                "امکان برقراری ارتباط با سرور Render وجود ندارد. لطفاً اینترنت یا آدرس سرور را بررسی کنید."
            msg.contains("unresolved address") || msg.contains("unknownhost") ->
                "آدرس سرور Render پیدا نشد. آیا به اینترنت متصل هستید؟"
            else -> e.localizedMessage ?: "خطای ارتباط با سرور"
        }
    }
}
