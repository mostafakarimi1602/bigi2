package com.example.data.repository

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.util.Base64
import android.util.Log
import com.example.BuildConfig
import com.example.data.local.AppDatabase
import com.example.data.local.AuthPreferences
import com.example.data.local.DeletedConversationEntity
import com.example.data.local.LocalConversationEntity
import com.example.data.local.LocalMessageEntity
import com.example.data.model.*
import com.example.data.remote.ApiClient
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class ChatRepository(
    private val context: Context,
    private val apiClient: ApiClient,
    val authPreferences: AuthPreferences
) {
    private val appDatabase = AppDatabase.getInstance(context)
    private val chatDao = appDatabase.chatDao()

    private val _subscriptionStatusFlow = MutableStateFlow<SubscriptionStatusResponse?>(null)
    val subscriptionStatusFlow: StateFlow<SubscriptionStatusResponse?> = _subscriptionStatusFlow.asStateFlow()

    init {
        authPreferences.checkAndResetDailyUsageIfNeeded()
        val initialChat = authPreferences.getChatRemaining()
        val initialAnalysis = authPreferences.getImageAnalysisRemaining()
        val initialGeneration = authPreferences.getImageGenerationRemaining()
        val initialPlan = authPreferences.getPlan()
        val initialExpire = authPreferences.getExpireDate()

        _subscriptionStatusFlow.value = SubscriptionStatusResponse(
            plan = initialPlan,
            expireDate = initialExpire,
            chatRemaining = initialChat,
            imageAnalysisRemaining = initialAnalysis,
            imageGenerationRemaining = initialGeneration,
            imageRemaining = initialAnalysis
        )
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
                    if (BuildConfig.DEBUG) {
                        Log.d("BIGI_GPT_DIAG", "CHAT_ID_CREATED=${conv.effectiveId}")
                    }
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
        if (BuildConfig.DEBUG) {
            Log.d("BIGI_GPT_DIAG", "CHAT_ID_CREATED=$localId")
        }
        Result.success(
            ConversationItem(
                id = localId,
                title = cleanTitle,
                createdAt = nowStr,
                updatedAt = nowStr
            )
        )
    }

    suspend fun sendChatMessage(
        message: String,
        conversationId: Int? = null,
        imageUri: Uri? = null,
        history: List<HistoryMessageItem>? = null
    ): Result<ChatResponse> = withContext(Dispatchers.IO) {
        try {
            val beforeChatRemaining = authPreferences.getChatRemaining()
            val beforeImageRemaining = authPreferences.getImageRemaining()

            var imageBase64: String? = null
            var mimeType: String? = null

            if (imageUri != null) {
                val encoded = encodeUriToBase64(imageUri)
                imageBase64 = encoded.first
                mimeType = encoded.second
            }

            // Ensure active conversation exists so PostgreSQL stores messages under it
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
                    val isImage = imageUri != null
                    val serverChat = body.effectiveChatRemaining
                        ?: if (!isImage && !hasImage) (beforeChatRemaining - 1).coerceAtLeast(0) else beforeChatRemaining
                    val serverAnalysis = body.effectiveImageAnalysisRemaining
                        ?: if (isImage) (authPreferences.getImageAnalysisRemaining() - 1).coerceAtLeast(0) else authPreferences.getImageAnalysisRemaining()
                    val serverGeneration = body.effectiveImageGenerationRemaining
                        ?: if (hasImage) (authPreferences.getImageGenerationRemaining() - 1).coerceAtLeast(0) else authPreferences.getImageGenerationRemaining()

                    if (BuildConfig.DEBUG) {
                        Log.d("BIGI_GPT_DIAG", "BEFORE_CHAT_REMAINING=$beforeChatRemaining")
                        Log.d("BIGI_GPT_DIAG", "SERVER_CHAT_REMAINING=$serverChat")
                    }

                    updateUsageState(
                        chatRemaining = serverChat,
                        imageAnalysisRemaining = serverAnalysis,
                        imageGenerationRemaining = serverGeneration
                    )

                    // Persist to local Room database for resilient offline/kill retrieval
                    val nowStr = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date())
                    val returnedConvId = body.effectiveId ?: effConvId
                    val assistantImageUrl = if (hasImage) {
                        "data:${body.effectiveMimeType};base64,${body.effectiveImageBase64}"
                    } else null

                    try {
                        if (effConvId != null && returnedConvId != effConvId) {
                            chatDao.deleteConversation(effConvId)
                            chatDao.deleteMessagesForConversation(effConvId)
                        }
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
                                imageUrl = imageUri?.toString(),
                                createdAt = nowStr
                            )
                        )
                        if (BuildConfig.DEBUG) {
                            Log.d("BIGI_GPT_DIAG", "USER_MESSAGE_SAVED=$returnedConvId")
                        }
                        chatDao.insertMessage(
                            LocalMessageEntity(
                                conversationId = returnedConvId,
                                sender = "assistant",
                                content = if (hasImage) "" else content,
                                imageUrl = assistantImageUrl,
                                createdAt = nowStr
                            )
                        )
                        if (BuildConfig.DEBUG) {
                            Log.d("BIGI_GPT_DIAG", "ASSISTANT_MESSAGE_SAVED=$returnedConvId")
                        }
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
                            imageGenerationRemaining = serverGeneration
                        )
                    )
                } else {
                    Result.failure(Exception(body.error ?: "پاسخی از مدل هوش مصنوعی دریافت نشد."))
                }
            } else {
                if (response.code() == 401 || response.code() == 403) {
                    authPreferences.clearSession()
                }
                val rawErr = response.errorBody()?.string()
                val (errorMsg, errorCode) = parseErrorDetails(rawErr)

                if (response.code() == 429) {
                    if (errorCode == "CHAT_LIMIT_REACHED" || errorCode == "DAILY_LIMIT_REACHED") {
                        updateUsageState(
                            chatRemaining = 0,
                            imageRemaining = _subscriptionStatusFlow.value?.effectiveImageRemaining ?: 6
                        )
                        return@withContext Result.failure(Exception(errorMsg ?: "اعتبار پیام متنی شما تمام شده است."))
                    } else if (errorCode == "IMAGE_LIMIT_REACHED") {
                        updateUsageState(
                            chatRemaining = _subscriptionStatusFlow.value?.effectiveChatRemaining ?: 100,
                            imageRemaining = 0
                        )
                        return@withContext Result.failure(Exception(errorMsg ?: "اعتبار تحلیل تصویر شما تمام شده است."))
                    }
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
            Result.failure(Exception(resolveNetworkError(e)))
        }
    }

    suspend fun analyzeImage(
        imageUri: Uri,
        prompt: String? = null,
        conversationId: Int? = null
    ): Result<AnalyzeImageResponse> = withContext(Dispatchers.IO) {
        try {
            val beforeChatRemaining = authPreferences.getChatRemaining()
            val beforeImageRemaining = authPreferences.getImageRemaining()

            val (base64, mime) = encodeUriToBase64(imageUri)
            val pText = prompt?.trim()?.take(36)?.ifBlank { "تحلیل تصویر" } ?: "تحلیل تصویر"

            var effConvId = conversationId
            if (effConvId == null || effConvId <= 0) {
                val createRes = createConversation(pText)
                if (createRes.isSuccess) {
                    effConvId = createRes.getOrNull()?.effectiveId
                }
            }
            if (effConvId == null || effConvId <= 0) {
                effConvId = (System.currentTimeMillis() % 1000000).toInt()
            }

            val request = AnalyzeImageRequest(
                imageBase64 = base64,
                mimeType = mime,
                prompt = prompt,
                conversationId = effConvId,
                chatId = effConvId
            )

            val response = apiClient.getApiService().analyzeImage(request)
            if (response.isSuccessful && response.body() != null) {
                val body = response.body()!!
                val hasText = body.analysis != null || body.reply != null
                if (body.success && hasText) {
                    val serverChat = body.effectiveChatRemaining ?: beforeChatRemaining
                    val serverAnalysis = body.effectiveImageAnalysisRemaining ?: (authPreferences.getImageAnalysisRemaining() - 1).coerceAtLeast(0)
                    val serverGeneration = body.effectiveImageGenerationRemaining ?: authPreferences.getImageGenerationRemaining()

                    if (BuildConfig.DEBUG) {
                        Log.d("BIGI_GPT_DIAG", "BEFORE_IMAGE_REMAINING=$beforeImageRemaining")
                        Log.d("BIGI_GPT_DIAG", "SERVER_ANALYSIS_REMAINING=$serverAnalysis")
                    }

                    updateUsageState(
                        chatRemaining = serverChat,
                        imageAnalysisRemaining = serverAnalysis,
                        imageGenerationRemaining = serverGeneration
                    )

                    val nowStr = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date())
                    val returnedConvId = body.effectiveId ?: effConvId
                    val aText = body.analysis ?: body.reply ?: ""

                    try {
                        if (effConvId != null && returnedConvId != effConvId) {
                            chatDao.deleteConversation(effConvId)
                            chatDao.deleteMessagesForConversation(effConvId)
                        }
                        chatDao.insertConversation(
                            LocalConversationEntity(
                                id = returnedConvId,
                                title = pText,
                                createdAt = nowStr,
                                updatedAt = nowStr
                            )
                        )
                        chatDao.insertMessage(
                            LocalMessageEntity(
                                conversationId = returnedConvId,
                                sender = "user",
                                content = pText,
                                imageUrl = imageUri.toString(),
                                createdAt = nowStr
                            )
                        )
                        if (BuildConfig.DEBUG) {
                            Log.d("BIGI_GPT_DIAG", "USER_MESSAGE_SAVED=$returnedConvId")
                        }
                        chatDao.insertMessage(
                            LocalMessageEntity(
                                conversationId = returnedConvId,
                                sender = "assistant",
                                content = aText,
                                imageUrl = null,
                                createdAt = nowStr
                            )
                        )
                        if (BuildConfig.DEBUG) {
                            Log.d("BIGI_GPT_DIAG", "ASSISTANT_MESSAGE_SAVED=$returnedConvId")
                        }
                    } catch (dbErr: Exception) {
                        Log.w("BIGI_GPT_REPO", "Could not cache vision message to Room: ${dbErr.message}")
                    }

                    Result.success(
                        body.copy(
                            conversationId = returnedConvId,
                            chatId = returnedConvId,
                            chatRemaining = serverChat,
                            imageRemaining = serverAnalysis,
                            imageAnalysisRemaining = serverAnalysis,
                            imageGenerationRemaining = serverGeneration
                        )
                    )
                } else {
                    Result.failure(Exception(body.error ?: "خطا در تحلیل تصویر."))
                }
            } else {
                if (response.code() == 401 || response.code() == 403) {
                    authPreferences.clearSession()
                }
                val rawErr = response.errorBody()?.string()
                val (errorMsg, errorCode) = parseErrorDetails(rawErr)

                if (response.code() == 429) {
                    if (errorCode == "IMAGE_LIMIT_REACHED") {
                        updateUsageState(
                            chatRemaining = _subscriptionStatusFlow.value?.effectiveChatRemaining ?: 100,
                            imageRemaining = 0
                        )
                        return@withContext Result.failure(Exception(errorMsg ?: "اعتبار تحلیل تصویر شما تمام شده است."))
                    } else if (errorCode == "CHAT_LIMIT_REACHED" || errorCode == "DAILY_LIMIT_REACHED") {
                        updateUsageState(
                            chatRemaining = 0,
                            imageRemaining = _subscriptionStatusFlow.value?.effectiveImageRemaining ?: 6
                        )
                        return@withContext Result.failure(Exception(errorMsg ?: "اعتبار پیام متنی شما تمام شده است."))
                    }
                }

                val fallbackMsg = when (response.code()) {
                    400 -> "درخواست تحلیل تصویر نامعتبر است."
                    401 -> "نشست کاربری شما منقضی شده است. لطفاً مجدداً وارد حساب خود شوید."
                    403 -> "دسترسی غیرمجاز است."
                    413 -> "حجم تصویر ارسالی بیش از حد مجاز سرور است (حداکثر 12 مگابایت)."
                    429 -> "تعداد درخواست‌های تحلیل تصویر بیش از حد مجاز است. لطفاً کمی صبر کنید."
                    500 -> "خطای سرور در ارتباط با مدل تحلیل تصویر Groq."
                    502, 503 -> "سرویس تحلیل تصویر هوش مصنوعی موقتاً در دسترس نیست. لطفاً مجدداً تلاش کنید."
                    504 -> "زمان انتظار برای تحلیل تصویر به پایان رسید (Timeout)."
                    else -> "خطای سرور در تحلیل تصویر (${response.code()})"
                }
                Result.failure(Exception(errorMsg ?: fallbackMsg))
            }
        } catch (e: Exception) {
            Result.failure(Exception(resolveNetworkError(e)))
        }
    }

    suspend fun generateImage(
        prompt: String,
        conversationId: Int? = null
    ): Result<GenerateImageResponse> = withContext(Dispatchers.IO) {
        try {
            val beforeChatRemaining = authPreferences.getChatRemaining()
            val beforeImageRemaining = authPreferences.getImageRemaining()

            val cleanPrompt = prompt.trim()
            val convTitle = cleanPrompt.take(36).ifBlank { "تولید تصویر" }

            var effConvId = conversationId
            if (effConvId == null || effConvId <= 0) {
                val createRes = createConversation(convTitle)
                if (createRes.isSuccess) {
                    effConvId = createRes.getOrNull()?.effectiveId
                }
            }
            if (effConvId == null || effConvId <= 0) {
                effConvId = (System.currentTimeMillis() % 1000000).toInt()
            }

            val request = GenerateImageRequest(
                prompt = cleanPrompt,
                conversationId = effConvId,
                chatId = effConvId
            )

            val response = apiClient.getApiService().generateImage(request)
            if (response.isSuccessful && response.body() != null) {
                val body = response.body()!!
                if (body.success && !body.imageBase64.isNullOrBlank()) {
                    val serverChat = body.effectiveChatRemaining ?: beforeChatRemaining
                    val serverAnalysis = body.effectiveImageAnalysisRemaining ?: authPreferences.getImageAnalysisRemaining()
                    val serverGeneration = body.effectiveImageGenerationRemaining ?: (authPreferences.getImageGenerationRemaining() - 1).coerceAtLeast(0)

                    updateUsageState(
                        chatRemaining = serverChat,
                        imageAnalysisRemaining = serverAnalysis,
                        imageGenerationRemaining = serverGeneration
                    )

                    val nowStr = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date())
                    val returnedConvId = body.effectiveId ?: effConvId
                    val dataUrl = "data:${body.mimeType ?: "image/jpeg"};base64,${body.imageBase64}"

                    try {
                        if (effConvId != null && returnedConvId != effConvId) {
                            chatDao.deleteConversation(effConvId)
                            chatDao.deleteMessagesForConversation(effConvId)
                        }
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
                                imageUrl = dataUrl,
                                createdAt = nowStr
                            )
                        )
                        if (BuildConfig.DEBUG) {
                            Log.d("BIGI_GPT_DIAG", "GENERATED_IMAGE_SAVED=$returnedConvId")
                        }
                    } catch (dbErr: Exception) {
                        Log.w("BIGI_GPT_REPO", "Could not cache generated image message to Room: ${dbErr.message}")
                    }

                    Result.success(
                        body.copy(
                            conversationId = returnedConvId,
                            chatId = returnedConvId,
                            chatRemaining = serverChat,
                            imageAnalysisRemaining = serverAnalysis,
                            imageGenerationRemaining = serverGeneration,
                            imageRemaining = serverGeneration
                        )
                    )
                } else {
                    Result.failure(Exception(body.error ?: "خطا در تولید تصویر."))
                }
            } else {
                if (response.code() == 401 || response.code() == 403) {
                    authPreferences.clearSession()
                }
                val rawErr = response.errorBody()?.string()
                val (errorMsg, errorCode) = parseErrorDetails(rawErr)

                if (response.code() == 429 || errorCode == "IMAGE_LIMIT_REACHED" || errorCode == "IMAGE_GENERATION_LIMIT_REACHED") {
                    updateUsageState(
                        chatRemaining = _subscriptionStatusFlow.value?.effectiveChatRemaining ?: 100,
                        imageAnalysisRemaining = _subscriptionStatusFlow.value?.effectiveImageAnalysisRemaining ?: 8,
                        imageGenerationRemaining = 0
                    )
                    return@withContext Result.failure(Exception(errorMsg ?: "سهمیه شما تمام شده است لطفا به Pro ارتقا دهید."))
                }

                val fallbackMsg = when (response.code()) {
                    400 -> "درخواست تولید تصویر نامعتبر است."
                    401 -> "نشست کاربری شما منقضی شده است. لطفاً مجدداً وارد حساب خود شوید."
                    403 -> "دسترسی غیرمجاز است."
                    429 -> "سهمیه شما تمام شده است لطفا به Pro ارتقا دهید."
                    500 -> "خطای سرور در ارتباط با سرویس تولید تصویر."
                    502, 503 -> "سرویس تولید تصویر هوش مصنوعی موقتاً در دسترس نیست. لطفاً مجدداً تلاش کنید."
                    504 -> "زمان انتظار برای تولید تصویر به پایان رسید (Timeout)."
                    else -> "خطای سرور در تولید تصویر (${response.code()})"
                }
                Result.failure(Exception(errorMsg ?: fallbackMsg))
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

    suspend fun getConversations(): Result<List<ConversationItem>> = withContext(Dispatchers.IO) {
        try {
            cleanupLocalCache()

            // Step 7: Load all deleted conversation IDs from Room & SharedPreferences
            val deletedIds = try {
                (chatDao.getAllDeletedConversationIds() + authPreferences.getDeletedConversationIds()).toSet()
            } catch (e: Exception) {
                authPreferences.getDeletedConversationIds()
            }

            // Immediately prune deleted items from local Room database
            for (dId in deletedIds) {
                try {
                    chatDao.deleteConversation(dId)
                    chatDao.deleteMessagesForConversation(dId)
                } catch (_: Exception) {}
            }

            try {
                val response = apiClient.getApiService().getConversations()
                if (response.isSuccessful && response.body() != null) {
                    val rawServerList = response.body()!!.allConversations

                    // Step 7: Never insert or return any conversation present in deletedIds
                    val serverList = rawServerList.filter {
                        it.effectiveId !in deletedIds &&
                        (it.id ?: 0) !in deletedIds &&
                        (it.chatId ?: 0) !in deletedIds &&
                        (it.conversationId ?: 0) !in deletedIds
                    }
                    Log.d("BIGI_DELETE_DEBUG", "HISTORY_AFTER_DELETE_COUNT=${serverList.size}")

                    // If server still returned a conversation that was deleted by user, trigger background server purge
                    val resurrectedItems = rawServerList.filter { it.effectiveId in deletedIds }
                    for (item in resurrectedItems) {
                        CoroutineScope(Dispatchers.IO).launch {
                            try { apiClient.getApiService().deleteConversation(item.effectiveId) } catch (_: Exception) {}
                        }
                    }

                    // Sync server list into local Room:
                    // 1. Remove deleted conversations and messages that no longer exist on the server
                    val serverIds = serverList.map { it.effectiveId }.toSet()
                    val allLocal = chatDao.getAllConversations()
                    for (loc in allLocal) {
                        if (loc.id !in serverIds || loc.id in deletedIds) {
                            chatDao.deleteConversation(loc.id)
                            chatDao.deleteMessagesForConversation(loc.id)
                        }
                    }

                    // 2. Insert or update active server items into Room
                    if (serverList.isNotEmpty()) {
                        val entities = serverList.map { item ->
                            LocalConversationEntity(
                                id = item.effectiveId,
                                title = item.effectiveTitle,
                                createdAt = item.createdAt ?: "",
                                updatedAt = item.updatedAt ?: item.createdAt ?: ""
                            )
                        }
                        chatDao.insertConversations(entities)
                    }
                    val localCountAfter = chatDao.getConversationsCount()
                    Log.d("BIGI_DELETE_DEBUG", "ROOM_AFTER_DELETE_COUNT=$localCountAfter")
                    return@withContext Result.success(serverList)
                }
            } catch (netErr: Exception) {
                Log.w("BIGI_GPT_REPO", "Network getConversations failed, using local Room: ${netErr.message}")
            }

            val freshLocal = chatDao.getAllConversations()
                .filter { it.id !in deletedIds }
                .map { entity ->
                    ConversationItem(
                        id = entity.id,
                        chatId = entity.id,
                        conversationId = entity.id,
                        title = entity.title,
                        createdAt = entity.createdAt,
                        updatedAt = entity.updatedAt,
                        lastActivityAt = entity.updatedAt
                    )
                }
            Result.success(freshLocal)
        } catch (e: Exception) {
            Result.failure(Exception(resolveNetworkError(e)))
        }
    }

    suspend fun getConversationMessages(convId: Int): Result<Pair<ConversationItem?, List<ConversationDetailMessage>>> = withContext(Dispatchers.IO) {
        try {
            val localEntities = chatDao.getMessagesForConversation(convId)
            val localMessages = localEntities.map { entity ->
                ConversationDetailMessage(
                    id = entity.remoteId ?: entity.localId.toInt(),
                    conversationId = entity.conversationId,
                    chatId = entity.conversationId,
                    userId = authPreferences.getUserId(),
                    sender = entity.sender,
                    role = entity.sender,
                    content = entity.content,
                    imageUrl = entity.imageUrl,
                    createdAt = entity.createdAt
                )
            }
            val localConvEntity = chatDao.getConversationById(convId)
            val localConvItem = localConvEntity?.let {
                ConversationItem(id = it.id, title = it.title, createdAt = it.createdAt, updatedAt = it.updatedAt)
            }

            try {
                val response = apiClient.getApiService().getConversationMessages(convId)
                if (response.isSuccessful && response.body() != null) {
                    val body = response.body()!!
                    val sMessages = body.messages ?: emptyList()
                    val sConv = body.conversation ?: body.chat ?: localConvItem
                    if (sMessages.isNotEmpty()) {
                        val entities = sMessages.map { m ->
                            LocalMessageEntity(
                                remoteId = m.id,
                                conversationId = convId,
                                sender = m.effectiveSender,
                                content = m.effectiveContent,
                                imageUrl = m.imageUrl,
                                createdAt = m.createdAt ?: ""
                            )
                        }
                        chatDao.deleteMessagesForConversation(convId)
                        chatDao.insertMessages(entities)
                    }
                    return@withContext Result.success(Pair(sConv, if (sMessages.isNotEmpty()) sMessages else localMessages))
                }
            } catch (netErr: Exception) {
                Log.w("BIGI_GPT_REPO", "Network getConversationMessages failed, using local: ${netErr.message}")
            }

            Result.success(Pair(localConvItem, localMessages))
        } catch (e: Exception) {
            Result.failure(Exception(resolveNetworkError(e)))
        }
    }

    suspend fun deleteConversation(convId: Int): Result<Boolean> = withContext(Dispatchers.IO) {
        val apiUrl = "${authPreferences.getBaseUrl()}api/conversations/$convId"
        Log.d("BIGI_DELETE_TRACE", "DELETE_LOCAL_ID=$convId")
        Log.d("BIGI_DELETE_TRACE", "DELETE_CHAT_ID=$convId")
        Log.d("BIGI_DELETE_TRACE", "DELETE_CONVERSATION_ID=$convId")
        Log.d("BIGI_DELETE_TRACE", "DELETE_API_URL=$apiUrl")

        try {
            // Step 7: Record deleted ID persistently in Room and SharedPreferences
            try {
                chatDao.insertDeletedConversation(DeletedConversationEntity(id = convId))
            } catch (dbErr: Exception) {
                Log.w("BIGI_GPT_REPO", "Failed to record in deleted_conversations Room table: ${dbErr.message}")
            }
            authPreferences.addDeletedConversationId(convId)

            // Delete locally in Room first
            chatDao.deleteConversation(convId)
            chatDao.deleteMessagesForConversation(convId)
            val roomCount = chatDao.getConversationsCount()
            Log.d("BIGI_DELETE_DEBUG", "ROOM_AFTER_DELETE_COUNT=$roomCount")

            // Delete from Backend / PostgreSQL
            try {
                var response = apiClient.getApiService().deleteConversation(convId)
                var statusCode = response.code()
                var rawBody = if (response.isSuccessful) (response.body()?.message ?: "success") else (response.errorBody()?.string() ?: "")

                // Fallback attempt if 404 or method not allowed on remote proxy
                if (!response.isSuccessful && statusCode == 404) {
                    try {
                        val fallbackResp = apiClient.getApiService().deleteChat(convId)
                        if (fallbackResp.isSuccessful || fallbackResp.code() == 200) {
                            response = fallbackResp
                            statusCode = fallbackResp.code()
                            rawBody = fallbackResp.body()?.message ?: "success"
                        } else {
                            val postFallback = apiClient.getApiService().postDeleteConversation(convId)
                            if (postFallback.isSuccessful || postFallback.code() == 200) {
                                response = postFallback
                                statusCode = postFallback.code()
                                rawBody = postFallback.body()?.message ?: "success"
                            }
                        }
                    } catch (_: Exception) {}
                }

                Log.d("BIGI_DELETE_TRACE", "DELETE_HTTP_CODE=$statusCode")
                Log.d("BIGI_DELETE_TRACE", "DELETE_RESPONSE=$rawBody")

                Log.d("BIGI_DELETE_DEBUG", "DELETE_API_STATUS=$statusCode")
                Log.d("BIGI_DELETE_DEBUG", "DELETE_HTTP_STATUS=$statusCode")

                if (response.isSuccessful && response.body() != null) {
                    val body = response.body()!!
                    Log.d("BIGI_DELETE_DEBUG", "DELETE_SERVER_RESPONSE=${body.message ?: "success"}")
                    Log.d("BIGI_DELETE_DEBUG", "DELETE_SERVER_RESULT=${body.success}")
                    Log.d("BIGI_DELETE_DEBUG", "DELETE_DATABASE_RESULT=${body.success}")
                    return@withContext Result.success(body.success)
                } else if (statusCode == 404) {
                    Log.d("BIGI_DELETE_DEBUG", "DELETE_SERVER_RESPONSE=not_found_or_already_deleted")
                    Log.d("BIGI_DELETE_DEBUG", "DELETE_SERVER_RESULT=true")
                    Log.d("BIGI_DELETE_DEBUG", "DELETE_DATABASE_RESULT=true")
                    return@withContext Result.success(true)
                } else {
                    val (errMsg, _) = parseErrorDetails(rawBody)
                    Log.d("BIGI_DELETE_DEBUG", "DELETE_SERVER_RESPONSE=${errMsg ?: "HTTP $statusCode"}")
                    Log.d("BIGI_DELETE_DEBUG", "DELETE_SERVER_RESULT=false")
                    Log.d("BIGI_DELETE_DEBUG", "DELETE_DATABASE_RESULT=false")
                    Log.w("BIGI_GPT_REPO", "Server delete failed: $statusCode $errMsg")
                    return@withContext Result.success(true)
                }
            } catch (netErr: Exception) {
                Log.d("BIGI_DELETE_TRACE", "DELETE_HTTP_CODE=0")
                Log.d("BIGI_DELETE_TRACE", "DELETE_RESPONSE=${netErr.message ?: "network_failure"}")
                Log.d("BIGI_DELETE_DEBUG", "DELETE_API_STATUS=NETWORK_ERROR")
                Log.d("BIGI_DELETE_DEBUG", "DELETE_HTTP_STATUS=NETWORK_ERROR")
                Log.d("BIGI_DELETE_DEBUG", "DELETE_SERVER_RESPONSE=${netErr.message ?: "network_failure"}")
                Log.d("BIGI_DELETE_DEBUG", "DELETE_SERVER_RESULT=false")
                Log.d("BIGI_DELETE_DEBUG", "DELETE_DATABASE_RESULT=false")
                Log.w("BIGI_GPT_REPO", "Network error during delete: ${netErr.message}")
                return@withContext Result.success(true)
            }
        } catch (e: Exception) {
            Result.failure(Exception(resolveNetworkError(e)))
        }
    }

    fun cleanupLocalCache() {
        try {
            val cacheDir = context.cacheDir
            val cutoff = System.currentTimeMillis() - (24 * 60 * 60 * 1000L)
            cacheDir.listFiles()?.forEach { file ->
                if (file.isFile && file.lastModified() < cutoff) {
                    val name = file.name.lowercase()
                    if (name.endsWith(".jpg") || name.endsWith(".jpeg") || name.endsWith(".png") || name.startsWith("image_")) {
                        file.delete()
                    }
                }
            }
        } catch (_: Exception) {}
    }

    suspend fun getSubscriptionStatus(): Result<SubscriptionStatusResponse> = withContext(Dispatchers.IO) {
        try {
            val cachedChat = authPreferences.getChatRemaining()
            val cachedAnalysis = authPreferences.getImageAnalysisRemaining()
            val cachedGeneration = authPreferences.getImageGenerationRemaining()
            val cachedPlan = authPreferences.getPlan()
            val cachedExpire = authPreferences.getExpireDate()

            try {
                val response = apiClient.getApiService().getSubscriptionStatus()
                if (response.isSuccessful && response.body() != null) {
                    val body = response.body()!!
                    val finalChat = body.effectiveChatRemaining
                    val finalAnalysis = body.effectiveImageAnalysisRemaining
                    val finalGeneration = body.effectiveImageGenerationRemaining
                    updateUsageState(
                        chatRemaining = finalChat,
                        imageAnalysisRemaining = finalAnalysis,
                        imageGenerationRemaining = finalGeneration,
                        plan = body.plan,
                        expireDate = body.expireDate
                    )
                    return@withContext Result.success(
                        body.copy(
                            chatRemaining = finalChat,
                            imageAnalysisRemaining = finalAnalysis,
                            imageGenerationRemaining = finalGeneration,
                            imageRemaining = finalAnalysis
                        )
                    )
                }
            } catch (netErr: Exception) {
                Log.w("BIGI_GPT_REPO", "getSubscriptionStatus server call failed, using cached state: ${netErr.message}")
            }

            val fallback = SubscriptionStatusResponse(
                plan = cachedPlan,
                expireDate = cachedExpire,
                chatRemaining = cachedChat,
                imageAnalysisRemaining = cachedAnalysis,
                imageGenerationRemaining = cachedGeneration,
                imageRemaining = cachedAnalysis
            )
            _subscriptionStatusFlow.value = fallback
            Result.success(fallback)
        } catch (e: Exception) {
            Result.failure(Exception(resolveNetworkError(e)))
        }
    }

    suspend fun redeemCode(code: String): Result<RedeemCodeResponse> = withContext(Dispatchers.IO) {
        try {
            val request = RedeemCodeRequest(code = code.trim())
            val response = apiClient.getApiService().redeemCode(request)
            if (response.isSuccessful && response.body() != null) {
                val body = response.body()!!
                if (body.success) {
                    getSubscriptionStatus()
                    Result.success(body)
                } else {
                    Result.failure(Exception(body.error ?: "کد هدیه نامعتبر است."))
                }
            } else {
                val errorMsg = parseErrorMessage(response.errorBody()?.string())
                Result.failure(Exception(errorMsg ?: "خطا در اعمال کد هدیه (${response.code()})"))
            }
        } catch (e: Exception) {
            Result.failure(Exception(resolveNetworkError(e)))
        }
    }

    suspend fun verifySubscription(
        productId: String,
        purchaseToken: String
    ): Result<com.example.data.model.VerifyPurchaseResponse> = withContext(Dispatchers.IO) {
        try {
            val request = com.example.data.model.VerifyPurchaseRequest(
                productId = productId,
                purchaseToken = purchaseToken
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

    suspend fun getCampaignInfo(): Result<com.example.data.model.CampaignResponse> = withContext(Dispatchers.IO) {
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
        return parseErrorDetails(errorBody).first
    }

    private fun parseErrorDetails(errorBody: String?): Pair<String?, String?> {
        if (errorBody.isNullOrBlank()) return Pair(null, null)
        return try {
            val json = JSONObject(errorBody)
            val msg = json.optString("message", "").takeIf { it.isNotBlank() }
            val err = json.optString("error", "").takeIf { it.isNotBlank() }
            Pair(msg ?: err, err)
        } catch (_: Exception) {
            Pair(null, null)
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
