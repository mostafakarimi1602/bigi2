package com.example.data.local

import android.content.Context
import android.content.SharedPreferences

class AuthPreferences(context: Context) {
    private val prefs: SharedPreferences =
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    companion object {
        private const val PREFS_NAME = "bigi_gpt_auth_prefs"
        private const val KEY_TOKEN = "jwt_token"
        private const val KEY_USER_ID = "user_id"
        private const val KEY_USER_NAME = "user_name"
        private const val KEY_USER_EMAIL = "user_email"
        private const val KEY_BASE_URL = "backend_base_url"
        private const val KEY_CHAT_REMAINING = "chat_remaining_count"
        private const val KEY_IMAGE_REMAINING = "image_remaining_count"
        private const val KEY_USAGE_RESET_DATE = "usage_reset_date"
        private const val KEY_PLAN = "user_plan"
        private const val KEY_EXPIRE_DATE = "user_expire_date"

        // Production Backend URL on Render
        const val DEFAULT_BASE_URL = "https://bigi-gpt.onrender.com/"
        const val DEFAULT_CHAT_LIMIT = 100
        const val DEFAULT_IMAGE_ANALYSIS_LIMIT = 8
        const val DEFAULT_IMAGE_GENERATION_LIMIT = 8
        const val DEFAULT_IMAGE_LIMIT = 8
        private const val KEY_IMAGE_ANALYSIS_REMAINING = "image_analysis_remaining_count"
        private const val KEY_IMAGE_GENERATION_REMAINING = "image_generation_remaining_count"
        private const val KEY_DELETED_CONVERSATIONS = "deleted_conversation_ids"
    }

    fun saveSession(token: String, id: Int?, name: String, email: String) {
        prefs.edit()
            .putString(KEY_TOKEN, token)
            .putInt(KEY_USER_ID, id ?: 0)
            .putString(KEY_USER_NAME, name)
            .putString(KEY_USER_EMAIL, email)
            .apply()
    }

    fun getToken(): String? {
        return prefs.getString(KEY_TOKEN, null)
    }

    fun isLoggedIn(): Boolean {
        val token = getToken()
        return !token.isNullOrBlank()
    }

    fun getUserName(): String {
        return prefs.getString(KEY_USER_NAME, "User") ?: "User"
    }

    fun getUserEmail(): String {
        return prefs.getString(KEY_USER_EMAIL, "") ?: ""
    }

    fun getUserId(): Int {
        return prefs.getInt(KEY_USER_ID, 0)
    }

    fun clearSession() {
        prefs.edit()
            .remove(KEY_TOKEN)
            .remove(KEY_USER_ID)
            .remove(KEY_USER_NAME)
            .remove(KEY_USER_EMAIL)
            .apply()
    }

    fun getBaseUrl(): String {
        val stored = prefs.getString(KEY_BASE_URL, DEFAULT_BASE_URL) ?: DEFAULT_BASE_URL
        if (stored.contains("bigi-gpt-backend.onrender.com") || stored.contains("10.0.2.2") || stored.isBlank()) {
            return DEFAULT_BASE_URL
        }
        return if (stored.endsWith("/")) stored else "$stored/"
    }

    fun resetToDefaultBaseUrl() {
        prefs.edit().putString(KEY_BASE_URL, DEFAULT_BASE_URL).apply()
    }

    fun saveBaseUrl(url: String) {
        var cleanUrl = url.trim()
        if (cleanUrl.contains("bigi-gpt-backend.onrender.com") || cleanUrl.contains("10.0.2.2") || cleanUrl.isBlank()) {
            cleanUrl = DEFAULT_BASE_URL
        } else if (!cleanUrl.endsWith("/")) {
            cleanUrl += "/"
        }
        prefs.edit().putString(KEY_BASE_URL, cleanUrl).apply()
    }

    fun checkAndResetDailyUsageIfNeeded() {
        val today = java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).format(java.util.Date())
        val savedDate = prefs.getString(KEY_USAGE_RESET_DATE, null)
        if (savedDate == null || savedDate != today) {
            prefs.edit()
                .putInt(KEY_CHAT_REMAINING, DEFAULT_CHAT_LIMIT)
                .putInt(KEY_IMAGE_ANALYSIS_REMAINING, DEFAULT_IMAGE_ANALYSIS_LIMIT)
                .putInt(KEY_IMAGE_GENERATION_REMAINING, DEFAULT_IMAGE_GENERATION_LIMIT)
                .putInt(KEY_IMAGE_REMAINING, DEFAULT_IMAGE_LIMIT)
                .putString(KEY_USAGE_RESET_DATE, today)
                .apply()
        }
    }

    fun getChatRemaining(): Int {
        checkAndResetDailyUsageIfNeeded()
        return prefs.getInt(KEY_CHAT_REMAINING, DEFAULT_CHAT_LIMIT)
    }

    fun saveChatRemaining(count: Int) {
        val safeCount = count.coerceAtLeast(0)
        val today = java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).format(java.util.Date())
        prefs.edit()
            .putInt(KEY_CHAT_REMAINING, safeCount)
            .putString(KEY_USAGE_RESET_DATE, today)
            .apply()
    }

    fun getImageAnalysisRemaining(): Int {
        checkAndResetDailyUsageIfNeeded()
        return prefs.getInt(KEY_IMAGE_ANALYSIS_REMAINING, DEFAULT_IMAGE_ANALYSIS_LIMIT)
    }

    fun saveImageAnalysisRemaining(count: Int) {
        val safeCount = count.coerceAtLeast(0)
        val today = java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).format(java.util.Date())
        prefs.edit()
            .putInt(KEY_IMAGE_ANALYSIS_REMAINING, safeCount)
            .putInt(KEY_IMAGE_REMAINING, safeCount)
            .putString(KEY_USAGE_RESET_DATE, today)
            .apply()
    }

    fun getImageGenerationRemaining(): Int {
        checkAndResetDailyUsageIfNeeded()
        return prefs.getInt(KEY_IMAGE_GENERATION_REMAINING, DEFAULT_IMAGE_GENERATION_LIMIT)
    }

    fun saveImageGenerationRemaining(count: Int) {
        val safeCount = count.coerceAtLeast(0)
        val today = java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).format(java.util.Date())
        prefs.edit()
            .putInt(KEY_IMAGE_GENERATION_REMAINING, safeCount)
            .putString(KEY_USAGE_RESET_DATE, today)
            .apply()
    }

    fun getImageRemaining(): Int {
        checkAndResetDailyUsageIfNeeded()
        return prefs.getInt(KEY_IMAGE_REMAINING, DEFAULT_IMAGE_LIMIT)
    }

    fun saveImageRemaining(count: Int) {
        val safeCount = count.coerceAtLeast(0)
        val today = java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).format(java.util.Date())
        prefs.edit()
            .putInt(KEY_IMAGE_REMAINING, safeCount)
            .putString(KEY_USAGE_RESET_DATE, today)
            .apply()
    }

    fun getPlan(): String {
        return prefs.getString(KEY_PLAN, "FREE") ?: "FREE"
    }

    fun savePlan(plan: String) {
        prefs.edit().putString(KEY_PLAN, plan).apply()
    }

    fun getExpireDate(): String? {
        return prefs.getString(KEY_EXPIRE_DATE, null)
    }

    fun saveExpireDate(date: String?) {
        prefs.edit().putString(KEY_EXPIRE_DATE, date).apply()
    }

    fun addDeletedConversationId(id: Int) {
        val currentSet = prefs.getStringSet(KEY_DELETED_CONVERSATIONS, emptySet())?.toMutableSet() ?: mutableSetOf()
        currentSet.add(id.toString())
        prefs.edit().putStringSet(KEY_DELETED_CONVERSATIONS, currentSet).apply()
    }

    fun getDeletedConversationIds(): Set<Int> {
        val raw = prefs.getStringSet(KEY_DELETED_CONVERSATIONS, emptySet()) ?: emptySet()
        return raw.mapNotNull { it.toIntOrNull() }.toSet()
    }

    fun isConversationDeleted(id: Int): Boolean {
        val raw = prefs.getStringSet(KEY_DELETED_CONVERSATIONS, emptySet()) ?: emptySet()
        return raw.contains(id.toString())
    }
}
