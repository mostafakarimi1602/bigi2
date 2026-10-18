package com.example.data.local

import android.content.Context
import android.content.SharedPreferences

class AuthPreferences(context: Context) {
    private val prefs: SharedPreferences =
        context.getSharedPreferences("bigi_gpt_auth_prefs", Context.MODE_PRIVATE)

    companion object {
        private const val KEY_TOKEN = "jwt_token"
        private const val KEY_USER_EMAIL = "user_email"
        private const val KEY_USER_ID = "user_id"
        private const val KEY_PLAN = "user_plan"
        private const val KEY_EXPIRE_DATE = "user_expire_date"
        private const val KEY_CHAT_REMAINING = "chat_remaining"
        private const val KEY_IMAGE_ANALYSIS_REMAINING = "image_analysis_remaining"
        private const val KEY_IMAGE_GENERATION_REMAINING = "image_generation_remaining"
        private const val KEY_BASE_URL = "backend_base_url"

        const val DEFAULT_BASE_URL = "https://bigi-gpt.onrender.com/"
    }

    fun saveAuth(token: String, email: String, userId: Int) {
        prefs.edit()
            .putString(KEY_TOKEN, token)
            .putString(KEY_USER_EMAIL, email)
            .putInt(KEY_USER_ID, userId)
            .apply()
    }

    fun saveSession(token: String, id: Int, name: String? = null, email: String) {
        val editor = prefs.edit()
            .putString(KEY_TOKEN, token)
            .putString(KEY_USER_EMAIL, email)
            .putInt(KEY_USER_ID, id)
        if (name != null) {
            editor.putString("user_name", name)
        }
        editor.apply()
    }

    fun getUserName(): String? = prefs.getString("user_name", null) ?: getUserEmail()?.substringBefore("@")

    fun resetToDefaultBaseUrl() = resetBaseUrlToProduction()

    fun getToken(): String? = prefs.getString(KEY_TOKEN, null)

    fun getUserEmail(): String? = prefs.getString(KEY_USER_EMAIL, null)

    fun getUserId(): Int = prefs.getInt(KEY_USER_ID, 0)

    fun isLoggedIn(): Boolean = !getToken().isNullOrBlank()

    fun savePlan(plan: String) {
        prefs.edit().putString(KEY_PLAN, plan).apply()
    }

    fun getPlan(): String = prefs.getString(KEY_PLAN, "FREE") ?: "FREE"

    fun saveExpireDate(date: String?) {
        prefs.edit().putString(KEY_EXPIRE_DATE, date).apply()
    }

    fun getExpireDate(): String? = prefs.getString(KEY_EXPIRE_DATE, null)

    fun saveChatRemaining(count: Int) {
        prefs.edit().putInt(KEY_CHAT_REMAINING, count.coerceAtLeast(0)).apply()
    }

    fun getChatRemaining(): Int = prefs.getInt(KEY_CHAT_REMAINING, 100)

    fun saveImageAnalysisRemaining(count: Int) {
        prefs.edit().putInt(KEY_IMAGE_ANALYSIS_REMAINING, count.coerceAtLeast(0)).apply()
    }

    fun getImageAnalysisRemaining(): Int = prefs.getInt(KEY_IMAGE_ANALYSIS_REMAINING, 8)

    fun saveImageGenerationRemaining(count: Int) {
        prefs.edit().putInt(KEY_IMAGE_GENERATION_REMAINING, count.coerceAtLeast(0)).apply()
    }

    fun getImageGenerationRemaining(): Int = prefs.getInt(KEY_IMAGE_GENERATION_REMAINING, 8)

    fun getImageRemaining(): Int = getImageAnalysisRemaining()

    fun saveImageRemaining(count: Int) {
        saveImageAnalysisRemaining(count)
        saveImageGenerationRemaining(count)
    }

    fun clearSession() {
        prefs.edit()
            .remove(KEY_TOKEN)
            .remove(KEY_USER_EMAIL)
            .remove(KEY_USER_ID)
            .remove(KEY_PLAN)
            .remove(KEY_EXPIRE_DATE)
            .apply()
    }

    fun getBaseUrl(): String {
        val stored = prefs.getString(KEY_BASE_URL, DEFAULT_BASE_URL) ?: DEFAULT_BASE_URL
        if (stored.isBlank() || stored == "https://your-app.onrender.com/") {
            return DEFAULT_BASE_URL
        }
        return if (stored.endsWith("/")) stored else "$stored/"
    }

    fun resetBaseUrlToProduction() {
        prefs.edit().putString(KEY_BASE_URL, DEFAULT_BASE_URL).apply()
    }

    fun saveBaseUrl(url: String) {
        var cleanUrl = url.trim()
        if (cleanUrl.isBlank() ||
            cleanUrl == "https://your-app.onrender.com/" ||
            cleanUrl == "https://bigi-gpt-backend.onrender.com" ||
            cleanUrl == "https://bigi-gpt-backend.onrender.com/" ||
            cleanUrl == "http://10.0.2.2:5000" ||
            cleanUrl == "http://10.0.2.2:5000/"
        ) {
            cleanUrl = DEFAULT_BASE_URL
        }
        if (!cleanUrl.endsWith("/")) {
            cleanUrl += "/"
        }
        prefs.edit().putString(KEY_BASE_URL, cleanUrl).apply()
    }
}
