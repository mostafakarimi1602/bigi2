package com.example.data.remote

import com.example.data.local.AuthPreferences
import com.squareup.moshi.Moshi
import com.squareup.moshi.kotlin.reflect.KotlinJsonAdapterFactory
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Response
import okhttp3.logging.HttpLoggingInterceptor
import retrofit2.Retrofit
import retrofit2.converter.moshi.MoshiConverterFactory
import java.util.concurrent.TimeUnit

class ApiClient(private val authPreferences: AuthPreferences) {

    private val moshi: Moshi = Moshi.Builder()
        .addLast(KotlinJsonAdapterFactory())
        .build()

    // Dynamic BaseUrl and Token Interceptor
    private val authAndHostInterceptor = Interceptor { chain ->
        val originalRequest = chain.request()
        val currentBaseUrl = authPreferences.getBaseUrl()
        val newHttpUrl = currentBaseUrl.toHttpUrlOrNull()

        val requestBuilder = originalRequest.newBuilder()

        // Rewrite base URL dynamically if user changed server settings
        if (newHttpUrl != null) {
            val updatedUrl = originalRequest.url.newBuilder()
                .scheme(newHttpUrl.scheme)
                .host(newHttpUrl.host)
                .port(newHttpUrl.port)
                .build()
            requestBuilder.url(updatedUrl)
        }

        // Attach Bearer token if present
        val token = authPreferences.getToken()
        if (!token.isNullOrBlank()) {
            requestBuilder.header("Authorization", "Bearer $token")
        }

        requestBuilder.header("Accept", "application/json")
        requestBuilder.header("User-Agent", "BIGI-GPT-Android/1.0")

        chain.proceed(requestBuilder.build())
    }

    private val loggingInterceptor = HttpLoggingInterceptor().apply {
        level = HttpLoggingInterceptor.Level.BODY
    }

    private val okHttpClient: OkHttpClient = OkHttpClient.Builder()
        .addInterceptor(authAndHostInterceptor)
        .addInterceptor(loggingInterceptor)
        .connectTimeout(30, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .build()

    private var retrofit: Retrofit = buildRetrofit()
    private var cachedService: BigiGptApiService? = null

    private fun buildRetrofit(): Retrofit {
        val base = authPreferences.getBaseUrl()
        val validBase = if (base.endsWith("/")) base else "$base/"
        return Retrofit.Builder()
            .baseUrl(validBase)
            .client(okHttpClient)
            .addConverterFactory(MoshiConverterFactory.create(moshi))
            .build()
    }

    fun getApiService(): BigiGptApiService {
        if (cachedService == null) {
            cachedService = retrofit.create(BigiGptApiService::class.java)
        }
        return cachedService!!
    }

    fun resetClient() {
        retrofit = buildRetrofit()
        cachedService = retrofit.create(BigiGptApiService::class.java)
    }
}
