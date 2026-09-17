package com.example.data.repository

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.util.Base64
import com.example.data.local.AuthPreferences
import com.example.data.model.AnalyzeImageRequest
import com.example.data.model.AnalyzeImageResponse
import com.example.data.model.ChatRequest
import com.example.data.model.ChatResponse
import com.example.data.model.HealthResponse
import com.example.data.model.HistoryMessageItem
import com.example.data.remote.ApiClient
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.InputStream

class ChatRepository(
    private val context: Context,
    private val apiClient: ApiClient,
    private val authPreferences: AuthPreferences
) {

    fun getBaseUrl(): String = authPreferences.getBaseUrl()

    fun saveBaseUrl(url: String) {
        authPreferences.saveBaseUrl(url)
        apiClient.resetClient()
    }

    fun clearSession() {
        authPreferences.clearSession()
    }

    fun isLoggedIn(): Boolean = authPreferences.isLoggedIn()

    suspend fun checkHealth(): Result<HealthResponse> = withContext(Dispatchers.IO) {
        try {
            val response = apiClient.getApiService().checkHealth()
            if (response.isSuccessful && response.body() != null) {
                Result.success(response.body()!!)
            } else {
                Result.failure(Exception("سرور پاسخ درستی بازنگرداند (Status: ${response.code()})"))
            }
        } catch (e: Exception) {
            Result.failure(Exception(resolveNetworkError(e)))
        }
    }

    suspend fun sendChatMessage(
        message: String,
        conversationId: Int? = null,
        imageUri: Uri? = null,
        history: List<HistoryMessageItem>? = null
    ): Result<ChatResponse> = withContext(Dispatchers.IO) {
        try {
            var imageBase64: String? = null
            var mimeType: String? = null

            if (imageUri != null) {
                val encoded = encodeUriToBase64(imageUri)
                imageBase64 = encoded.first
                mimeType = encoded.second
            }

            val request = ChatRequest(
                message = message,
                conversationId = conversationId,
                imageBase64 = imageBase64,
                mimeType = mimeType,
                history = history
            )

            val response = apiClient.getApiService().sendChatMessage(request)
            if (response.isSuccessful && response.body() != null) {
                val body = response.body()!!
                val content = body.message?.content ?: body.reply
                if (body.success && !content.isNullOrBlank()) {
                    Result.success(body.copy(reply = content))
                } else {
                    Result.failure(Exception(body.error ?: "پاسخی از مدل هوش مصنوعی دریافت نشد."))
                }
            } else {
                if (response.code() == 401 || response.code() == 403) {
                    authPreferences.clearSession()
                }
                val errorMsg = parseErrorMessage(response.errorBody()?.string())
                val fallbackMsg = when (response.code()) {
                    400 -> "درخواست نامعتبر است یا متن پیام بیش از حد مجاز می‌باشد."
                    401 -> "نشست کاربری شما منقضی شده است. لطفاً مجدداً وارد حساب خود شوید."
                    403 -> "دسترسی غیرمجاز است."
                    429 -> "تعداد درخواست‌های شما بیش از حد مجاز است. لطفاً کمی بعد دوباره تلاش کنید."
                    500 -> "خطای سرور در برقراری ارتباط با مدل هوش مصنوعی."
                    502, 503 -> "سرویس هوش مصنوعی در حال حاضر در دسترس نیست. لطفاً کمی بعد مجدداً تلاش کنید."
                    504 -> "زمان انتظار برای دریافت پاسخ هوش مصنوعی به پایان رسید (Timeout)."
                    else -> "خطای سرور در دریافت پاسخ (${response.code()})"
                }
                Result.failure(Exception(errorMsg ?: fallbackMsg))
            }
        } catch (e: Exception) {
            Result.failure(Exception(resolveNetworkError(e)))
        }
    }

    suspend fun analyzeImage(
        imageUri: Uri,
        prompt: String? = null
    ): Result<AnalyzeImageResponse> = withContext(Dispatchers.IO) {
        try {
            val (base64, mime) = encodeUriToBase64(imageUri)
            val request = AnalyzeImageRequest(
                imageBase64 = base64,
                mimeType = mime,
                prompt = prompt
            )

            val response = apiClient.getApiService().analyzeImage(request)
            if (response.isSuccessful && response.body() != null) {
                val body = response.body()!!
                if (body.success && body.analysis != null) {
                    Result.success(body)
                } else {
                    Result.failure(Exception(body.error ?: "خطا در تحلیل تصویر."))
                }
            } else {
                val errorMsg = parseErrorMessage(response.errorBody()?.string())
                Result.failure(Exception(errorMsg ?: "خطا در تحلیل تصویر."))
            }
        } catch (e: Exception) {
            Result.failure(Exception(resolveNetworkError(e)))
        }
    }

    private fun encodeUriToBase64(uri: Uri): Pair<String, String> {
        var inputStream: InputStream? = null
        try {
            inputStream = context.contentResolver.openInputStream(uri)
            val mimeType = context.contentResolver.getType(uri) ?: "image/jpeg"
            val bitmap = BitmapFactory.decodeStream(inputStream)
                ?: throw IllegalArgumentException("قالب تصویر معتبر نیست.")

            // Scale down if too large to prevent network bottlenecks
            val maxDimension = 1200
            val scaledBitmap = if (bitmap.width > maxDimension || bitmap.height > maxDimension) {
                val ratio = bitmap.width.toFloat() / bitmap.height.toFloat()
                val targetWidth: Int
                val targetHeight: Int
                if (ratio > 1) {
                    targetWidth = maxDimension
                    targetHeight = (maxDimension / ratio).toInt()
                } else {
                    targetHeight = maxDimension
                    targetWidth = (maxDimension * ratio).toInt()
                }
                Bitmap.createScaledBitmap(bitmap, targetWidth, targetHeight, true)
            } else {
                bitmap
            }

            val outputStream = ByteArrayOutputStream()
            scaledBitmap.compress(Bitmap.CompressFormat.JPEG, 85, outputStream)
            val byteArray = outputStream.toByteArray()
            val base64 = Base64.encodeToString(byteArray, Base64.NO_WRAP)
            return Pair(base64, mimeType)
        } finally {
            inputStream?.close()
        }
    }

    private fun parseErrorMessage(errorBody: String?): String? {
        if (errorBody.isNullOrBlank()) return null
        return try {
            val json = JSONObject(errorBody)
            json.optString("error", null) ?: json.optString("message", null)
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
