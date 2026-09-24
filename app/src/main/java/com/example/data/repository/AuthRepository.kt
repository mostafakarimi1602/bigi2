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

    fun getUserName(): String = authPreferences.getUserName()

    fun getUserEmail(): String = authPreferences.getUserEmail()

    fun getBaseUrl(): String = authPreferences.getBaseUrl()

    fun saveBaseUrl(url: String) {
        authPreferences.saveBaseUrl(url)
        apiClient.resetClient()
    }

    fun logout() {
        authPreferences.clearSession()
    }

    suspend fun login(email: String, password: String): Result<AuthResponse> = withContext(Dispatchers.IO) {
        try {
            val response = apiClient.getApiService().login(LoginRequest(email.trim(), password))
            if (response.isSuccessful && response.body() != null) {
                val body = response.body()!!
                if (body.success && !body.token.isNullOrBlank()) {
                    val user = body.user
                    authPreferences.saveSession(
                        token = body.token,
                        id = user?.id,
                        name = user?.name ?: "User",
                        email = user?.email ?: email
                    )
                    Result.success(body)
                } else {
                    Result.failure(Exception(body.error ?: "خطا در ورود به سیستم"))
                }
            } else {
                val errorMsg = parseErrorMessage(response.errorBody()?.string())
                val fallbackMsg = when (response.code()) {
                    400 -> "اطلاعات وارد شده نامعتبر است."
                    401 -> "ایمیل یا رمز عبور اشتباه است."
                    403 -> "نشست کاربری منقضی شده یا دسترسی غیرمجاز است."
                    404 -> "کاربر مورد نظر یافت نشد."
                    409 -> "این حساب کاربری قبلاً ایجاد شده است."
                    422 -> "داده‌های ارسالی نامعتبر و غیرقابل پردازش هستند."
                    500 -> "خطای داخلی سرور در Render. لطفاً دقایقی دیگر تلاش کنید."
                    else -> "ورود ناموفق بود (کد خطا: ${response.code()})"
                }
                Result.failure(Exception(errorMsg ?: fallbackMsg))
            }
        } catch (e: Exception) {
            Result.failure(Exception(resolveNetworkError(e)))
        }
    }

    suspend fun register(name: String, email: String, password: String): Result<AuthResponse> = withContext(Dispatchers.IO) {
        try {
            val response = apiClient.getApiService().register(RegisterRequest(name.trim(), email.trim(), password))
            if (response.isSuccessful && response.body() != null) {
                val body = response.body()!!
                if (body.success && !body.token.isNullOrBlank()) {
                    val user = body.user
                    authPreferences.saveSession(
                        token = body.token,
                        id = user?.id,
                        name = user?.name ?: name,
                        email = user?.email ?: email
                    )
                    Result.success(body)
                } else {
                    Result.failure(Exception(body.error ?: "خطا در ثبت نام"))
                }
            } else {
                val errorMsg = parseErrorMessage(response.errorBody()?.string())
                val fallbackMsg = when (response.code()) {
                    400 -> "اطلاعات وارد شده نامعتبر است. لطفاً فیلدها را بررسی کنید."
                    409 -> "کاربری با این ایمیل قبلاً در دیتابیس ثبت‌نام کرده است."
                    422 -> "داده‌های ارسالی برای ثبت‌نام معتبر نیستند."
                    500 -> "خطای سرور هنگام ثبت‌نام. لطفاً وضعیت دیتابیس Render را بررسی کنید."
                    else -> "ثبت‌نام انجام نشد (کد خطا: ${response.code()})"
                }
                Result.failure(Exception(errorMsg ?: fallbackMsg))
            }
        } catch (e: Exception) {
            Result.failure(Exception(resolveNetworkError(e)))
        }
    }

    suspend fun checkSession(): Result<com.example.data.model.UserDto> = withContext(Dispatchers.IO) {
        try {
            val response = apiClient.getApiService().getMe()
            if (response.isSuccessful && response.body()?.success == true) {
                val user = response.body()?.user
                if (user != null) {
                    authPreferences.saveSession(
                        token = authPreferences.getToken() ?: "",
                        id = user.id,
                        name = user.name,
                        email = user.email
                    )
                    Result.success(user)
                } else {
                    Result.failure(Exception("اطلاعات کاربر یافت نشد."))
                }
            } else {
                if (response.code() == 401 || response.code() == 403) {
                    authPreferences.clearSession()
                }
                val errorMsg = parseErrorMessage(response.errorBody()?.string())
                Result.failure(Exception(errorMsg ?: "نشست منقضی شده است."))
            }
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    private fun parseErrorMessage(errorBody: String?): String? {
        if (errorBody.isNullOrBlank()) return null
        return try {
            val json = JSONObject(errorBody)
            val err = json.optString("error", "")
            if (err.isNotBlank()) err else {
                val msg = json.optString("message", "")
                if (msg.isNotBlank()) msg else null
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun resolveNetworkError(e: Exception): String {
        val msg = e.message?.lowercase() ?: ""
        return when {
            msg.contains("timeout") -> "زمان ارتباط با سرور به پایان رسید (Timeout)."
            msg.contains("failed to connect") || msg.contains("connection refused") ->
                "ارتباط با سرور برقرار نشد. لطفاً وضعیت اینترنت یا آدرس سرور را بررسی کنید."
            msg.contains("unresolved address") || msg.contains("unknownhost") ->
                "آدرس سرور Render قابل شناسایی نیست یا اینترنت متصل نمی‌باشد."
            else -> "خطا در ارتباط با سرور: ${e.localizedMessage ?: "نامشخص"}"
        }
    }
}
