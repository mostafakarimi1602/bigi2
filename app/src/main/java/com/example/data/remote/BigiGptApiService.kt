package com.example.data.remote

import com.example.data.model.AnalyzeImageRequest
import com.example.data.model.AnalyzeImageResponse
import com.example.data.model.AuthResponse
import com.example.data.model.ChatRequest
import com.example.data.model.ChatResponse
import com.example.data.model.HealthResponse
import com.example.data.model.LoginRequest
import com.example.data.model.RegisterRequest
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.POST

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

    @GET("api/health")
    suspend fun checkHealth(): Response<HealthResponse>
}
