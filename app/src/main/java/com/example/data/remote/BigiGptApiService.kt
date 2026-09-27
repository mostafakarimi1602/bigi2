package com.example.data.remote

import com.example.data.model.*
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.DELETE
import retrofit2.http.GET
import retrofit2.http.POST
import retrofit2.http.Path

interface BigiGptApiService {

    @POST("api/auth/register")
    suspend fun register(@Body request: RegisterRequest): Response<AuthResponse>

    @POST("api/auth/login")
    suspend fun login(@Body request: LoginRequest): Response<AuthResponse>

    @GET("api/auth/me")
    suspend fun getMe(): Response<AuthResponse>

    @POST("api/auth/logout")
    suspend fun logout(): Response<AuthResponse>

    @POST("api/chat")
    suspend fun sendChatMessage(@Body request: ChatRequest): Response<ChatResponse>

    @POST("api/images/analyze")
    suspend fun analyzeImage(@Body request: AnalyzeImageRequest): Response<AnalyzeImageResponse>

    @POST("api/images/generate")
    suspend fun generateImage(@Body request: GenerateImageRequest): Response<GenerateImageResponse>

    @POST("api/chat/analyze-image")
    suspend fun analyzeImageChat(@Body request: AnalyzeImageRequest): Response<AnalyzeImageResponse>

    @GET("api/conversations")
    suspend fun getConversations(): Response<ConversationsListResponse>

    @POST("api/conversations")
    suspend fun createConversation(@Body request: CreateConversationRequest): Response<CreateConversationResponse>

    @GET("api/conversations/{id}")
    suspend fun getConversationMessages(@Path("id") id: Int): Response<ConversationDetailResponse>

    @DELETE("api/conversations/{id}")
    suspend fun deleteConversation(@Path("id") id: Int): Response<GenericResponse>

    @DELETE("api/chat/{id}")
    suspend fun deleteChat(@Path("id") id: Int): Response<GenericResponse>

    @POST("api/conversations/{id}/delete")
    suspend fun postDeleteConversation(@Path("id") id: Int): Response<GenericResponse>

    @GET("api/subscription/status")
    suspend fun getSubscriptionStatus(): Response<SubscriptionStatusResponse>

    @POST("api/subscription/verify")
    suspend fun verifySubscription(@Body request: VerifyPurchaseRequest): Response<VerifyPurchaseResponse>

    @GET("api/subscription/campaign")
    suspend fun getCampaignInfo(): Response<CampaignResponse>

    @POST("api/subscription/redeem")
    suspend fun redeemCode(@Body request: RedeemCodeRequest): Response<RedeemCodeResponse>

    @GET("api/health")
    suspend fun checkHealth(): Response<HealthResponse>
}
