package com.example.data.remote

import com.example.data.model.AnalyzeImageRequest
import com.example.data.model.AnalyzeImageResponse
import com.example.data.model.AuthResponse
import com.example.data.model.CampaignResponse
import com.example.data.model.ChatRequest
import com.example.data.model.ChatResponse
import com.example.data.model.ConversationsResponse
import com.example.data.model.CreateConversationRequest
import com.example.data.model.CreateConversationResponse
import com.example.data.model.GenerateImageRequest
import com.example.data.model.GenerateImageResponse
import com.example.data.model.HealthResponse
import com.example.data.model.LoginRequest
import com.example.data.model.RegisterRequest
import com.example.data.model.SubscriptionStatusResponse
import com.example.data.model.VerifySubscriptionRequest
import com.example.data.model.VerifySubscriptionResponse
import okhttp3.ResponseBody
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.DELETE
import retrofit2.http.GET
import retrofit2.http.POST
import retrofit2.http.Path

interface ApiService {

    @POST("api/auth/register")
    suspend fun register(@Body request: RegisterRequest): Response<AuthResponse>

    @POST("api/auth/login")
    suspend fun login(@Body request: LoginRequest): Response<AuthResponse>

    @POST("api/chat")
    suspend fun sendChatMessage(@Body request: ChatRequest): Response<ChatResponse>

    @POST("api/images/analyze")
    suspend fun analyzeImage(@Body request: AnalyzeImageRequest): Response<AnalyzeImageResponse>

    @POST("api/images/generate")
    suspend fun generateImage(@Body request: GenerateImageRequest): Response<GenerateImageResponse>

    @GET("api/conversations")
    suspend fun getConversations(): Response<ConversationsResponse>

    @POST("api/conversations")
    suspend fun createConversation(@Body request: CreateConversationRequest): Response<CreateConversationResponse>

    @DELETE("api/conversations/{id}")
    suspend fun deleteConversation(@Path("id") id: Int): Response<ResponseBody>

    @DELETE("api/chat/{id}")
    suspend fun deleteChat(@Path("id") id: Int): Response<ResponseBody>

    @GET("api/subscription/status")
    suspend fun getSubscriptionStatus(): Response<SubscriptionStatusResponse>

    @POST("api/subscription/verify")
    suspend fun verifySubscription(@Body request: VerifySubscriptionRequest): Response<VerifySubscriptionResponse>

    @GET("api/health")
    suspend fun checkHealth(): Response<HealthResponse>

    @GET("api/campaign")
    suspend fun getCampaignInfo(): Response<CampaignResponse>
}
