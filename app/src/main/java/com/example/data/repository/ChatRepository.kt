package com.example.data.repository

import android.content.Context
import android.net.Uri
import android.util.Base64
import android.util.Log
import com.example.data.local.AuthPreferences
import com.example.data.local.ChatDao
import com.example.data.local.ChatDatabase
import com.example.data.local.LocalConversationEntity
import com.example.data.local.LocalMessageEntity
import com.example.data.model.AnalyzeImageRequest
import com.example.data.model.AnalyzeImageResponse
import com.example.data.model.CampaignResponse
import com.example.data.model.ChatRequest
import com.example.data.model.ChatResponse
import com.example.data.model.ConversationItem
import com.example.data.model.CreateConversationRequest
import com.example.data.model.GenerateImageRequest
import com.example.data.model.GenerateImageResponse
import com.example.data.model.HealthResponse
import com.example.data.model.HistoryMessageItem
import com.example.data.model.SubscriptionStatusResponse
import com.example.data.model.VerifySubscriptionResponse
import com.example.data.remote.ApiClient
import com.example.util.LocalImageStorage
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class ChatRepository(
    private val context: Context,
    private val apiClient: ApiClient,
    val authPreferences: AuthPreferences,
    private val chatDao: ChatDao = ChatDatabase.getInstance(context).chatDao()
) {
    companion object {
        const val QUOTA_EXHAUSTED_MESSAGE = "سهمیه شما تمام شده است لطفا به Pro ارتقا دهید."
    }

    private data class ApiErrorDetails(
        val message: String?,
        val errorCode: String?,
        val quotaExhausted: Boolean,
        val action: String?
    )

    private val _subscriptionStatusFlow = MutableStateFlow<SubscriptionStatusResponse?>(null)
    val subscriptionStatusFlow: StateFlow<SubscriptionStatusResponse?> = _subscriptionStatusFlow.asStateFlow()

    init {
        _subscriptionStatusFlow.value = SubscriptionStatusResponse(
            plan = authPreferences.getPlan(),
            expireDate = authPreferences.getExpireDate(),
            chatRemaining = authPreferences.getChatRemaining(),
            imageAnalysisRemaining = authPreferences.getImageAnalysisRemaining(),
            imageGenerationRemaining = authPreferences.getImageGenerationRemaining(),
            imageRemaining = authPreferences.getImageAnalysisRemaining()
        )
    }

    fun getAllLocalConversations(): Flow<List<LocalConversationEntity>> =
        chatDao.getAllConversations()

    fun getLocalMessagesForConversation(conversationId: Int): Flow<List<LocalMessageEntity>> =
        chatDao.getMessagesForConversation(conversationId)

    suspend fun getLocalMessagesList(conversationId: Int): List<LocalMessageEntity> = withContext(Dispatchers.IO) {
        val rawMessages = chatDao.getMessagesListForConversation(conversationId)
        rawMessages.map { msg ->
            val stored = msg.imageUrl
            when {
                stored.isNullOrBlank() -> msg
                LocalImageStorage.isLocalRelativePath(stored) -> msg
                LocalImageStorage.isLegacyDataUri(stored) -> {
                    val migratedPath = LocalImageStorage.saveImageFromBase64(context, stored)
                    if (migratedPath != null && LocalImageStorage.resolveLocalFile(context, migratedPath) != null) {
                        val updated = msg.copy(imageUrl = migratedPath)
                        try {
                            chatDao.insertMessage(updated)
                            updated
                        } catch (_: Exception) {
                            LocalImageStorage.deleteLocalFile(context, migratedPath)
                            msg
                        }
                    } else {
                        msg
                    }
                }
                LocalImageStorage.isLegacyContentUri(stored) -> {
                    val copiedPath = try {
                        LocalImageStorage.saveImageFromUri(context, Uri.parse(stored))
                    } catch (_: Exception) {
                        null
                    }
                    if (copiedPath != null && LocalImageStorage.resolveLocalFile(context, copiedPath) != null) {
                        val updated = msg.copy(imageUrl = copiedPath)
                        try {
                            chatDao.insertMessage(updated)
                            updated
                        } catch (_: Exception) {
                            LocalImageStorage.deleteLocalFile(context, copiedPath)
                            msg
                        }
                    } else {
                        msg
                    }
                }
                else -> msg
            }
        }
    }

    fun updateUsageState(
        chatRemaining: Int,
        imageAnalysisRemaining: Int? = null,
        imageGenerationRemaining: Int? = null,
        imageRemaining: Int? = null,
        plan: String = "FREE",
        expireDate: String? = null
    ) {
        val safeChat = chatRemaining.coerceAtLeast(0)
        val current = _subscriptionStatusFlow.value
        val safeAnalysis = (imageAnalysisRemaining ?: imageRemaining ?: current?.effectiveImageAnalysisRemaining ?: authPreferences.getImageAnalysisRemaining()).coerceAtLeast(0)
        val safeGeneration = (imageGenerationRemaining ?: current?.effectiveImageGenerationRemaining ?: authPreferences.getImageGenerationRemaining()).coerceAtLeast(0)

        authPreferences.saveChatRemaining(safeChat)
        authPreferences.saveImageAnalysisRemaining(safeAnalysis)
        authPreferences.saveImageGenerationRemaining(safeGeneration)

        if (plan != "FREE") {
            authPreferences.savePlan(plan)
        }
        if (expireDate != null) {
            authPreferences.saveExpireDate(expireDate)
        }

        val effectivePlan = if (plan != "FREE") plan else (current?.plan ?: authPreferences.getPlan())
        val effectiveExpire = expireDate ?: current?.expireDate ?: authPreferences.getExpireDate()

        _subscriptionStatusFlow.value = SubscriptionStatusResponse(
            plan = effectivePlan,
            expireDate = effectiveExpire,
            chatRemaining = safeChat,
            imageAnalysisRemaining = safeAnalysis,
            imageGenerationRemaining = safeGeneration,
            imageRemaining = safeAnalysis
        )
    }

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

    suspend fun createConversation(title: String): Result<ConversationItem> = withContext(Dispatchers.IO) {
        val cleanTitle = title.trim().take(36).ifBlank { "گفتگوی جدید" }
        try {
            val response = apiClient.getApiService().createConversation(CreateConversationRequest(title = cleanTitle))
            if (response.isSuccessful && response.body() != null) {
                val conv = response.body()!!.effectiveConversation
                if (conv != null) {
                    val nowStr = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date())
                    chatDao.insertConversation(
                        LocalConversationEntity(
                            id = conv.effectiveId,
                            title = conv.effectiveTitle,
                            createdAt = conv.createdAt ?: nowStr,
                            updatedAt = conv.updatedAt ?: nowStr
                        )
                    )
                    return@withContext Result.success(conv)
                }
            }
        } catch (e: Exception) {
            Log.w("BIGI_GPT_REPO", "Failed to create remote conversation: ${e.message}")
        }
        val localId = (System.currentTimeMillis() % 1000000).toInt()
        val nowStr = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date())
        val localConv = LocalConversationEntity(
            id = localId,
            title = cleanTitle,
            createdAt = nowStr,
            updatedAt = nowStr
        )
        chatDao.insertConversation(localConv)
        Result.success(
            ConversationItem(
                id = localId,
                conversationId = localId,
                title = cleanTitle,
                createdAt = nowStr,
                updatedAt = nowStr
            )
        )
    }

    suspend fun fetchConversations(): Result<List<ConversationItem>> = withContext(Dispatchers.IO) {
        try {
            val response = apiClient.getApiService().getConversations()
            if (response.isSuccessful && response.body() != null) {
                val list = response.body()!!.conversations ?: emptyList()
                val nowStr = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date())
                list.forEach { item ->
                    if (item.effectiveId > 0) {
                        chatDao.insertConversation(
                            LocalConversationEntity(
                                id = item.effectiveId,
                                title = item.effectiveTitle,
                                createdAt = item.createdAt ?: nowStr,
                                updatedAt = item.updatedAt ?: nowStr
                            )
                        )
                    }
                }
                Result.success(list)
            } else {
                Result.failure(Exception("خطا در بارگذاری لیست گفتگوها (${response.code()})"))
            }
        } catch (e: Exception) {
            Result.failure(Exception(resolveNetworkError(e)))
        }
    }

    suspend fun deleteConversation(conversationId: Int): Result<Boolean> = withContext(Dispatchers.IO) {
        try {
            val messagesToDelete = chatDao.getMessagesListForConversation(conversationId)
            val localImagePaths = messagesToDelete
                .mapNotNull { it.imageUrl }
                .filter { LocalImageStorage.isLocalRelativePath(it) }
                .distinct()

            chatDao.deleteConversation(conversationId)
            chatDao.deleteMessagesForConversation(conversationId)
            LocalImageStorage.deleteConversationImages(context, localImagePaths)

            try {
                apiClient.getApiService().deleteConversation(conversationId)
            } catch (netErr: Exception) {
                try {
                    apiClient.getApiService().deleteChat(conversationId)
                } catch (_: Exception) {}
            }
            Result.success(true)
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
        var savedUserImagePath: String? = null
        var createdNewUserFile = false
        try {
            var imageBase64: String? = null
            var mimeType: String? = null
            if (imageUri != null) {
                val existingLocal = LocalImageStorage.resolveLocalFile(context, imageUri.toString())
                if (existingLocal != null) {
                    savedUserImagePath = "${LocalImageStorage.LOCAL_PATH_PREFIX}${existingLocal.name}"
                } else {
                    savedUserImagePath = LocalImageStorage.saveImageFromUri(context, imageUri)
                        ?: return@withContext Result.failure(
                            Exception("خطا در ذخیره تصویر در حافظه داخلی دستگاه. لطفاً دوباره تلاش کنید.")
                        )
                    createdNewUserFile = true
                }

                val pair = LocalImageStorage.fileToBase64(context, savedUserImagePath)
                if (pair == null) {
                    if (createdNewUserFile) {
                        LocalImageStorage.deleteLocalFile(context, savedUserImagePath)
                    }
                    return@withContext Result.failure(
                        Exception("خطا در آماده‌سازی تصویر برای ارسال به سرور.")
                    )
                }
                imageBase64 = pair.first
                mimeType = pair.second
            }

            var effConvId = conversationId
            val convTitle = message.trim().take(36).ifBlank { "گفتگوی جدید" }
            if (effConvId == null || effConvId <= 0) {
                val createRes = createConversation(convTitle)
                if (createRes.isSuccess) {
                    effConvId = createRes.getOrNull()?.effectiveId
                }
            }
            if (effConvId == null || effConvId <= 0) {
                effConvId = (System.currentTimeMillis() % 1000000).toInt()
            }

            val request = ChatRequest(
                message = message,
                conversationId = effConvId,
                chatId = effConvId,
                imageBase64 = imageBase64,
                mimeType = mimeType,
                history = history
            )

            val response = apiClient.getApiService().sendChatMessage(request)
            if (response.isSuccessful && response.body() != null) {
                val body = response.body()!!
                val content = body.message?.content ?: body.reply ?: ""
                val hasImage = !body.effectiveImageBase64.isNullOrBlank()
                if (body.success && (content.isNotBlank() || hasImage)) {
                    var savedGeneratedPath: String? = null
                    if (hasImage) {
                        savedGeneratedPath = LocalImageStorage.saveImageFromBase64(
                            context = context,
                            base64Data = body.effectiveImageBase64!!,
                            mimeTypeHint = body.effectiveMimeType
                        )
                        if (savedGeneratedPath == null || LocalImageStorage.resolveLocalFile(context, savedGeneratedPath) == null) {
                            if (createdNewUserFile) {
                                LocalImageStorage.deleteLocalFile(context, savedUserImagePath)
                            }
                            return@withContext Result.failure(
                                Exception("خطا در ذخیره تصویر تولیدشده در حافظه داخلی دستگاه.")
                            )
                        }
                    }

                    val isImage = imageUri != null
                    val serverChat = body.effectiveChatRemaining
                        ?: if (!isImage && !hasImage) (authPreferences.getChatRemaining() - 1).coerceAtLeast(0) else authPreferences.getChatRemaining()
                    val serverAnalysis = body.effectiveImageAnalysisRemaining
                        ?: if (isImage) (authPreferences.getImageAnalysisRemaining() - 1).coerceAtLeast(0) else authPreferences.getImageAnalysisRemaining()
                    val serverGeneration = body.effectiveImageGenerationRemaining
                        ?: if (hasImage) (authPreferences.getImageGenerationRemaining() - 1).coerceAtLeast(0) else authPreferences.getImageGenerationRemaining()

                    updateUsageState(
                        chatRemaining = serverChat,
                        imageAnalysisRemaining = serverAnalysis,
                        imageGenerationRemaining = serverGeneration
                    )

                    val nowStr = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date())
                    val returnedConvId = body.effectiveId ?: effConvId

                    try {
                        chatDao.insertConversation(
                            LocalConversationEntity(
                                id = returnedConvId,
                                title = convTitle,
                                createdAt = nowStr,
                                updatedAt = nowStr
                            )
                        )
                        chatDao.insertMessage(
                            LocalMessageEntity(
                                conversationId = returnedConvId,
                                sender = "user",
                                content = message,
                                imageUrl = savedUserImagePath,
                                createdAt = nowStr
                            )
                        )
                        chatDao.insertMessage(
                            LocalMessageEntity(
                                conversationId = returnedConvId,
                                sender = "assistant",
                                content = if (hasImage) "" else content,
                                imageUrl = savedGeneratedPath,
                                createdAt = nowStr
                            )
                        )
                    } catch (dbErr: Exception) {
                        Log.w("BIGI_GPT_REPO", "Could not cache message to Room: ${dbErr.message}")
                    }

                    Result.success(
                        body.copy(
                            reply = content,
                            conversationId = returnedConvId,
                            chatId = returnedConvId,
                            chatRemaining = serverChat,
                            imageRemaining = serverAnalysis,
                            imageAnalysisRemaining = serverAnalysis,
                            imageGenerationRemaining = serverGeneration,
                            localUserImagePath = savedUserImagePath,
                            localGeneratedImagePath = savedGeneratedPath
                        )
                    )
                } else {
                    if (createdNewUserFile) {
                        LocalImageStorage.deleteLocalFile(context, savedUserImagePath)
                    }
                    Result.failure(Exception(body.error ?: "پاسخی از مدل هوش مصنوعی دریافت نشد."))
                }
            } else {
                if (createdNewUserFile) {
                    LocalImageStorage.deleteLocalFile(context, savedUserImagePath)
                }
                val rawErr = response.errorBody()?.string()
                val errDetails = parseApiError(rawErr)
                val errorMsg = errDetails.message
                val errorCode = errDetails.errorCode
                // Only genuinely expired JWT from auth middleware should clear session
                if ((response.code() == 401 || response.code() == 403) &&
                    (errorMsg?.contains("نشست کاربری شما نامعتبر") == true || errorMsg?.contains("توکن احراز هویت") == true)
                ) {
                    authPreferences.clearSession()
                }

                if (response.code() == 429 && errDetails.quotaExhausted) {
                    val currentStatus = _subscriptionStatusFlow.value
                    val curChat = currentStatus?.effectiveChatRemaining ?: authPreferences.getChatRemaining()
                    val curAnalysis = currentStatus?.effectiveImageAnalysisRemaining ?: authPreferences.getImageAnalysisRemaining()
                    val curGen = currentStatus?.effectiveImageGenerationRemaining ?: authPreferences.getImageGenerationRemaining()

                    when {
                        imageUri != null || errDetails.action == "image_analysis" || errorCode == "IMAGE_LIMIT_REACHED" -> {
                            updateUsageState(
                                chatRemaining = curChat,
                                imageAnalysisRemaining = 0,
                                imageGenerationRemaining = curGen
                            )
                        }
                        errDetails.action == "image_generation" || errorCode == "IMAGE_GENERATION_LIMIT_REACHED" -> {
                            updateUsageState(
                                chatRemaining = curChat,
                                imageAnalysisRemaining = curAnalysis,
                                imageGenerationRemaining = 0
                            )
                        }
                        else -> {
                            updateUsageState(
                                chatRemaining = 0,
                                imageAnalysisRemaining = curAnalysis,
                                imageGenerationRemaining = curGen
                            )
                        }
                    }
                    return@withContext Result.failure(Exception(errorMsg ?: QUOTA_EXHAUSTED_MESSAGE))
                }

                val fallbackMsg = when (response.code()) {
                    400 -> "درخواست نامعتبر است یا متن پیام بیش از حد مجاز می‌باشد."
                    401 -> "نشست کاربری شما منقضی شده است. لطفاً مجدداً وارد حساب خود شوید."
                    403 -> "دسترسی غیرمجاز است."
                    413 -> "حجم تصویر ارسالی بیش از حد مجاز سرور است (حداکثر 12 مگابایت)."
                    429 -> "تعداد درخواست‌های شما بیش از حد مجاز است. لطفاً کمی بعد دوباره تلاش کنید."
                    500 -> "خطای سرور در برقراری ارتباط با مدل هوش مصنوعی."
                    502, 503 -> "سرویس هوش مصنوعی در حال حاضر در دسترس نیست. لطفاً کمی بعد مجدداً تلاش کنید."
                    504 -> "زمان انتظار برای دریافت پاسخ هوش مصنوعی به پایان رسید (Timeout)."
                    else -> "خطای سرور در دریافت پاسخ (${response.code()})"
                }
                Result.failure(Exception(errorMsg ?: fallbackMsg))
            }
        } catch (e: Exception) {
            if (createdNewUserFile) {
                LocalImageStorage.deleteLocalFile(context, savedUserImagePath)
            }
            Result.failure(Exception(resolveNetworkError(e)))
        }
    }

    suspend fun analyzeImage(
        imageUri: Uri,
        prompt: String? = null,
        conversationId: Int? = null
    ): Result<AnalyzeImageResponse> = withContext(Dispatchers.IO) {
        var savedUserImagePath: String? = null
        var createdNewUserFile = false
        try {
            val existingLocal = LocalImageStorage.resolveLocalFile(context, imageUri.toString())
            if (existingLocal != null) {
                savedUserImagePath = "${LocalImageStorage.LOCAL_PATH_PREFIX}${existingLocal.name}"
            } else {
                savedUserImagePath = LocalImageStorage.saveImageFromUri(context, imageUri)
                    ?: return@withContext Result.failure(Exception("قادر به ذخیره تصویر انتخابی در حافظه داخلی نیست."))
                createdNewUserFile = true
            }

            val pair = LocalImageStorage.fileToBase64(context, savedUserImagePath)
            if (pair == null) {
                if (createdNewUserFile) {
                    LocalImageStorage.deleteLocalFile(context, savedUserImagePath)
                }
                return@withContext Result.failure(Exception("قادر به خواندن تصویر انتخابی نیست."))
            }

            val effConvId = conversationId ?: (System.currentTimeMillis() % 1000000).toInt()
            val request = AnalyzeImageRequest(
                imageBase64 = pair.first,
                mimeType = pair.second,
                prompt = prompt,
                conversationId = effConvId,
                chatId = effConvId
            )

            val response = apiClient.getApiService().analyzeImage(request)
            if (response.isSuccessful && response.body() != null) {
                val body = response.body()!!
                val analysisText = body.analysis ?: body.reply ?: ""
                if (body.success && analysisText.isNotBlank()) {
                    val serverChat = body.effectiveChatRemaining ?: authPreferences.getChatRemaining()
                    val serverAnalysis = body.effectiveImageAnalysisRemaining
                        ?: (authPreferences.getImageAnalysisRemaining() - 1).coerceAtLeast(0)
                    val serverGeneration = body.effectiveImageGenerationRemaining ?: authPreferences.getImageGenerationRemaining()

                    updateUsageState(
                        chatRemaining = serverChat,
                        imageAnalysisRemaining = serverAnalysis,
                        imageGenerationRemaining = serverGeneration
                    )

                    val nowStr = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date())
                    val returnedConvId = body.effectiveId ?: effConvId
                    try {
                        chatDao.insertConversation(
                            LocalConversationEntity(
                                id = returnedConvId,
                                title = "تحلیل تصویر",
                                createdAt = nowStr,
                                updatedAt = nowStr
                            )
                        )
                        chatDao.insertMessage(
                            LocalMessageEntity(
                                conversationId = returnedConvId,
                                sender = "user",
                                content = prompt ?: "تحلیل تصویر",
                                imageUrl = savedUserImagePath,
                                createdAt = nowStr
                            )
                        )
                        chatDao.insertMessage(
                            LocalMessageEntity(
                                conversationId = returnedConvId,
                                sender = "assistant",
                                content = analysisText,
                                imageUrl = null,
                                createdAt = nowStr
                            )
                        )
                    } catch (dbErr: Exception) {
                        Log.w("BIGI_GPT_REPO", "Could not cache analysis to Room: ${dbErr.message}")
                    }

                    Result.success(
                        body.copy(
                            analysis = analysisText,
                            reply = analysisText,
                            conversationId = returnedConvId,
                            chatId = returnedConvId,
                            chatRemaining = serverChat,
                            imageRemaining = serverAnalysis,
                            imageAnalysisRemaining = serverAnalysis,
                            imageGenerationRemaining = serverGeneration,
                            localUserImagePath = savedUserImagePath
                        )
                    )
                } else {
                    if (createdNewUserFile) {
                        LocalImageStorage.deleteLocalFile(context, savedUserImagePath)
                    }
                    Result.failure(Exception(body.error ?: "خطا در تحلیل تصویر."))
                }
            } else {
                if (createdNewUserFile) {
                    LocalImageStorage.deleteLocalFile(context, savedUserImagePath)
                }
                val rawErr = response.errorBody()?.string()
                val errDetails = parseApiError(rawErr)
                val errorMsg = errDetails.message
                val errorCode = errDetails.errorCode
                if ((response.code() == 401 || response.code() == 403) &&
                    (errorMsg?.contains("نشست کاربری شما نامعتبر") == true || errorMsg?.contains("توکن احراز هویت") == true)
                ) {
                    authPreferences.clearSession()
                }

                if (response.code() == 429 && errDetails.quotaExhausted) {
                    val currentStatus = _subscriptionStatusFlow.value
                    val curChat = currentStatus?.effectiveChatRemaining ?: authPreferences.getChatRemaining()
                    val curAnalysis = currentStatus?.effectiveImageAnalysisRemaining ?: authPreferences.getImageAnalysisRemaining()
                    val curGen = currentStatus?.effectiveImageGenerationRemaining ?: authPreferences.getImageGenerationRemaining()

                    if (errorCode == "CHAT_LIMIT_REACHED" || errorCode == "DAILY_LIMIT_REACHED") {
                        updateUsageState(
                            chatRemaining = 0,
                            imageAnalysisRemaining = curAnalysis,
                            imageGenerationRemaining = curGen
                        )
                    } else {
                        updateUsageState(
                            chatRemaining = curChat,
                            imageAnalysisRemaining = 0,
                            imageGenerationRemaining = curGen
                        )
                    }
                    return@withContext Result.failure(Exception(errorMsg ?: QUOTA_EXHAUSTED_MESSAGE))
                }

                val fallbackMsg = when (response.code()) {
                    400 -> "تصویر ارسالی نامعتبر است."
                    401 -> "نشست کاربری شما منقضی شده است."
                    413 -> "حجم تصویر ارسالی بیش از حد مجاز است."
                    429 -> "سهمیه تحلیل تصویر روزانه شما به پایان رسیده است."
                    500, 502, 503 -> "سرویس تحلیل تصویر در حال حاضر در دسترس نیست."
                    504 -> "زمان تحلیل تصویر به پایان رسید (Timeout)."
                    else -> "خطا در دریافت پاسخ تحلیل تصویر (${response.code()})"
                }
                Result.failure(Exception(errorMsg ?: fallbackMsg))
            }
        } catch (e: Exception) {
            if (createdNewUserFile) {
                LocalImageStorage.deleteLocalFile(context, savedUserImagePath)
            }
            Result.failure(Exception(resolveNetworkError(e)))
        }
    }

    suspend fun generateImage(
        prompt: String,
        conversationId: Int? = null,
        model: String? = null
    ): Result<GenerateImageResponse> = withContext(Dispatchers.IO) {
        val cleanPrompt = prompt.trim()
        if (cleanPrompt.isEmpty()) {
            return@withContext Result.failure(Exception("متن درخواستی جهت ساخت تصویر خالی می‌باشد."))
        }

        try {
            val effConvId = conversationId ?: (System.currentTimeMillis() % 1000000).toInt()
            val request = GenerateImageRequest(
                prompt = cleanPrompt,
                conversationId = effConvId,
                chatId = effConvId,
                model = model
            )

            val response = apiClient.getApiService().generateImage(request)
            if (response.isSuccessful && response.body() != null) {
                val body = response.body()!!
                if (body.success && !body.imageBase64.isNullOrBlank()) {
                    val savedGeneratedPath = LocalImageStorage.saveImageFromBase64(
                        context = context,
                        base64Data = body.imageBase64,
                        mimeTypeHint = body.mimeType
                    )
                    if (savedGeneratedPath == null || LocalImageStorage.resolveLocalFile(context, savedGeneratedPath) == null) {
                        return@withContext Result.failure(
                            Exception("خطا در ذخیره تصویر تولیدشده در حافظه داخلی دستگاه.")
                        )
                    }

                    val serverChat = body.effectiveChatRemaining ?: authPreferences.getChatRemaining()
                    val serverAnalysis = body.effectiveImageAnalysisRemaining ?: authPreferences.getImageAnalysisRemaining()
                    val serverGeneration = body.effectiveImageGenerationRemaining
                        ?: (authPreferences.getImageGenerationRemaining() - 1).coerceAtLeast(0)

                    updateUsageState(
                        chatRemaining = serverChat,
                        imageAnalysisRemaining = serverAnalysis,
                        imageGenerationRemaining = serverGeneration
                    )

                    val nowStr = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date())
                    val returnedConvId = body.effectiveId ?: effConvId

                    try {
                        chatDao.insertConversation(
                            LocalConversationEntity(
                                id = returnedConvId,
                                title = cleanPrompt.take(36),
                                createdAt = nowStr,
                                updatedAt = nowStr
                            )
                        )
                        chatDao.insertMessage(
                            LocalMessageEntity(
                                conversationId = returnedConvId,
                                sender = "user",
                                content = cleanPrompt,
                                imageUrl = null,
                                createdAt = nowStr
                            )
                        )
                        chatDao.insertMessage(
                            LocalMessageEntity(
                                conversationId = returnedConvId,
                                sender = "assistant",
                                content = "",
                                imageUrl = savedGeneratedPath,
                                createdAt = nowStr
                            )
                        )
                    } catch (dbErr: Exception) {
                        Log.w("BIGI_GPT_REPO", "Could not cache generated image to Room: ${dbErr.message}")
                    }

                    Result.success(
                        body.copy(
                            conversationId = returnedConvId,
                            chatId = returnedConvId,
                            chatRemaining = serverChat,
                            imageAnalysisRemaining = serverAnalysis,
                            imageGenerationRemaining = serverGeneration,
                            imageRemaining = serverGeneration,
                            localGeneratedImagePath = savedGeneratedPath
                        )
                    )
                } else {
                    Result.failure(Exception(body.error ?: "خطا در تولید تصویر."))
                }
            } else {
                val rawErr = response.errorBody()?.string()
                val errDetails = parseApiError(rawErr)
                val errorMsg = errDetails.message
                if ((response.code() == 401 || response.code() == 403) &&
                    (errorMsg?.contains("نشست کاربری شما نامعتبر") == true || errorMsg?.contains("توکن احراز هویت") == true)
                ) {
                    authPreferences.clearSession()
                }

                if ((response.code() == 429 && errDetails.quotaExhausted) ||
                    errDetails.errorCode == "IMAGE_LIMIT_REACHED" ||
                    errDetails.errorCode == "IMAGE_GENERATION_LIMIT_REACHED"
                ) {
                    val currentStatus = _subscriptionStatusFlow.value
                    updateUsageState(
                        chatRemaining = currentStatus?.effectiveChatRemaining ?: authPreferences.getChatRemaining(),
                        imageAnalysisRemaining = currentStatus?.effectiveImageAnalysisRemaining ?: authPreferences.getImageAnalysisRemaining(),
                        imageGenerationRemaining = 0
                    )
                    return@withContext Result.failure(Exception(errorMsg ?: QUOTA_EXHAUSTED_MESSAGE))
                }

                val fallbackMsg = when (response.code()) {
                    400 -> "پرامپت ارسالی برای تولید تصویر نامعتبر است."
                    401 -> "نشست کاربری شما منقضی شده است."
                    429 -> "سهمیه ساخت تصویر روزانه شما به پایان رسیده است."
                    500, 502, 503 -> "سرویس تولید تصویر در حال حاضر در دسترس نیست."
                    504 -> "زمان انتظار برای تولید تصویر به پایان رسید (Timeout)."
                    else -> "خطا در برقراری ارتباط با سرویس تصویر (${response.code()})"
                }
                Result.failure(Exception(errorMsg ?: fallbackMsg))
            }
        } catch (e: Exception) {
            Result.failure(Exception(resolveNetworkError(e)))
        }
    }

    suspend fun getSubscriptionStatus(): Result<SubscriptionStatusResponse> = withContext(Dispatchers.IO) {
        try {
            val response = apiClient.getApiService().getSubscriptionStatus()
            if (response.isSuccessful && response.body() != null) {
                val status = response.body()!!
                updateUsageState(
                    chatRemaining = status.effectiveChatRemaining,
                    imageAnalysisRemaining = status.effectiveImageAnalysisRemaining,
                    imageGenerationRemaining = status.effectiveImageGenerationRemaining,
                    plan = status.plan,
                    expireDate = status.expireDate
                )
                Result.success(status)
            } else {
                val errorMsg = parseErrorMessage(response.errorBody()?.string())
                Result.failure(Exception(errorMsg ?: "خطا در دریافت وضعیت اشتراک"))
            }
        } catch (e: Exception) {
            Result.failure(Exception(resolveNetworkError(e)))
        }
    }

    suspend fun verifySubscription(
        plan: String,
        sku: String,
        purchaseToken: String
    ): Result<com.example.data.model.VerifySubscriptionResponse> = withContext(Dispatchers.IO) {
        try {
            val request = com.example.data.model.VerifySubscriptionRequest(
                productId = sku,
                purchaseToken = purchaseToken,
                plan = plan,
                sku = sku,
                packageName = "com.bigigpt.chr",
                purchaseTokenSnake = purchaseToken
            )
            val response = apiClient.getApiService().verifySubscription(request)
            if (response.isSuccessful && response.body() != null) {
                Result.success(response.body()!!)
            } else {
                val errorMsg = parseErrorMessage(response.errorBody()?.string())
                Result.failure(Exception(errorMsg ?: "خطا در تایید خرید (${response.code()})"))
            }
        } catch (e: Exception) {
            Result.failure(Exception(resolveNetworkError(e)))
        }
    }

    suspend fun verifySubscription(
        plan: String,
        purchaseToken: String
    ): Result<VerifySubscriptionResponse> =
        verifySubscription(plan = plan, sku = plan, purchaseToken = purchaseToken)

    suspend fun getCampaignInfo(): Result<CampaignResponse> = withContext(Dispatchers.IO) {
        try {
            val response = apiClient.getApiService().getCampaignInfo()
            if (response.isSuccessful && response.body() != null) {
                Result.success(response.body()!!)
            } else {
                val errorMsg = parseErrorMessage(response.errorBody()?.string())
                Result.failure(Exception(errorMsg ?: "خطا در دریافت اطلاعات کمپین"))
            }
        } catch (e: Exception) {
            Result.failure(Exception(resolveNetworkError(e)))
        }
    }

    private fun parseErrorMessage(errorBody: String?): String? {
        return parseApiError(errorBody).message
    }

    private fun parseApiError(errorBody: String?): ApiErrorDetails {
        if (errorBody.isNullOrBlank()) {
            return ApiErrorDetails(null, null, false, null)
        }
        return try {
            val json = JSONObject(errorBody)
            val msg = json.optString("message", "").takeIf { it.isNotBlank() }
            val err = json.optString("error", "").takeIf { it.isNotBlank() }
            val code = json.optString("code", "").takeIf { it.isNotBlank() } ?: err
            val action = json.optString("action", "").takeIf { it.isNotBlank() }
            val resolvedMsg = msg ?: err
            val isQuotaExhausted = json.optBoolean("quotaExhausted", false) ||
                resolvedMsg == QUOTA_EXHAUSTED_MESSAGE ||
                err == QUOTA_EXHAUSTED_MESSAGE ||
                code in setOf(
                    "QUOTA_EXHAUSTED",
                    "CHAT_LIMIT_REACHED",
                    "DAILY_LIMIT_REACHED",
                    "IMAGE_LIMIT_REACHED",
                    "IMAGE_GENERATION_LIMIT_REACHED"
                )
            ApiErrorDetails(
                message = resolvedMsg,
                errorCode = code,
                quotaExhausted = isQuotaExhausted,
                action = action
            )
        } catch (_: Exception) {
            ApiErrorDetails(null, null, false, null)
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
