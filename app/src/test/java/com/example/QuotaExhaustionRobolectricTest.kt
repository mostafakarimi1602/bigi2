package com.example

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.example.data.local.AuthPreferences
import com.example.data.local.ChatDatabase
import com.example.data.remote.ApiClient
import com.example.data.repository.ChatRepository
import com.example.ui.viewmodel.ChatViewModel
import com.sun.net.httpserver.HttpServer
import androidx.room.Room
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows
import org.robolectric.annotation.Config
import java.net.InetSocketAddress

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class QuotaExhaustionRobolectricTest {

    private lateinit var context: Context
    private lateinit var authPrefs: AuthPreferences
    private lateinit var db: ChatDatabase

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        authPrefs = AuthPreferences(context)
        authPrefs.clearSession()
        authPrefs.saveSession("test_jwt_token", 1, "کاربر تست", "quota@bigigpt.ir")
        authPrefs.savePlan("FREE")
        authPrefs.saveChatRemaining(1)
        authPrefs.saveImageAnalysisRemaining(8)
        authPrefs.saveImageGenerationRemaining(8)
        db = Room.inMemoryDatabaseBuilder(context, ChatDatabase::class.java)
            .allowMainThreadQueries()
            .build()
    }

    @After
    fun tearDown() {
        db.close()
    }

    @Test
    fun `backend 429 quotaExhausted on chat updates chatRemaining to 0 without altering image counters and surfaces exact Persian message`() = runBlocking {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/conversations") { exchange ->
            val resp = """{"success":true,"conversation":{"id":10,"title":"گفتگو"}}""".toByteArray()
            exchange.sendResponseHeaders(200, resp.size.toLong())
            exchange.responseBody.use { it.write(resp) }
        }
        server.createContext("/api/chat") { exchange ->
            val resp = """
                {
                  "success": false,
                  "error": "${ChatRepository.QUOTA_EXHAUSTED_MESSAGE}",
                  "quotaExhausted": true,
                  "code": "QUOTA_EXHAUSTED",
                  "action": "chat"
                }
            """.trimIndent().toByteArray()
            exchange.sendResponseHeaders(429, resp.size.toLong())
            exchange.responseBody.use { it.write(resp) }
        }
        server.start()

        try {
            authPrefs.saveBaseUrl("http://127.0.0.1:${server.address.port}/")
            val apiClient = ApiClient(authPrefs)
            val repo = ChatRepository(context, apiClient, authPrefs, db.chatDao())

            val res = repo.sendChatMessage(message = "سلام", conversationId = 10)
            assertTrue(res.isFailure)
            assertEquals(ChatRepository.QUOTA_EXHAUSTED_MESSAGE, res.exceptionOrNull()?.message)

            val subStatus = repo.subscriptionStatusFlow.value!!
            assertEquals(0, subStatus.effectiveChatRemaining)
            assertEquals(8, subStatus.effectiveImageAnalysisRemaining)
            assertEquals(8, subStatus.effectiveImageGenerationRemaining)
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun `backend 429 quotaExhausted on generateImage sets imageGenerationRemaining to 0 and ViewModel propagates exact message`() = runBlocking {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/images/generate") { exchange ->
            val resp = """
                {
                  "success": false,
                  "error": "${ChatRepository.QUOTA_EXHAUSTED_MESSAGE}",
                  "quotaExhausted": true,
                  "code": "QUOTA_EXHAUSTED",
                  "action": "image_generation"
                }
            """.trimIndent().toByteArray()
            exchange.sendResponseHeaders(429, resp.size.toLong())
            exchange.responseBody.use { it.write(resp) }
        }
        server.createContext("/api/conversations") { exchange ->
            val resp = """{"success":true,"conversations":[]}""".toByteArray()
            exchange.sendResponseHeaders(200, resp.size.toLong())
            exchange.responseBody.use { it.write(resp) }
        }
        server.createContext("/api/subscription/status") { exchange ->
            val resp = """{"plan":"FREE","chatRemaining":100,"imageAnalysisRemaining":8,"imageGenerationRemaining":1}""".toByteArray()
            exchange.sendResponseHeaders(200, resp.size.toLong())
            exchange.responseBody.use { it.write(resp) }
        }
        server.start()

        try {
            authPrefs.saveBaseUrl("http://127.0.0.1:${server.address.port}/")
            val apiClient = ApiClient(authPrefs)
            val repo = ChatRepository(context, apiClient, authPrefs, db.chatDao())
            val viewModel = ChatViewModel(repo)

            var attempts = 0
            while (viewModel.uiState.value.subscriptionStatus?.effectiveImageGenerationRemaining != 1 && attempts < 50) {
                Shadows.shadowOf(android.os.Looper.getMainLooper()).idle()
                Thread.sleep(15)
                attempts++
            }
            assertEquals(1, viewModel.uiState.value.subscriptionStatus?.effectiveImageGenerationRemaining)

            viewModel.generateImage("یک کوه زیبا")
            attempts = 0
            while (viewModel.uiState.value.errorMessage == null && attempts < 100) {
                Shadows.shadowOf(android.os.Looper.getMainLooper()).idle()
                Thread.sleep(20)
                attempts++
            }

            assertEquals(ChatRepository.QUOTA_EXHAUSTED_MESSAGE, viewModel.uiState.value.errorMessage)
            assertEquals(0, repo.subscriptionStatusFlow.value!!.effectiveImageGenerationRemaining)
            assertEquals(100, repo.subscriptionStatusFlow.value!!.effectiveChatRemaining)
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun `transient 429 rate limit without quotaExhausted does NOT zero out user quota`() = runBlocking {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/chat") { exchange ->
            val resp = """{"success":false,"error":"تعداد درخواست‌های شما بیش از حد مجاز است. لطفاً کمی صبر کنید."}""".toByteArray()
            exchange.sendResponseHeaders(429, resp.size.toLong())
            exchange.responseBody.use { it.write(resp) }
        }
        server.start()

        try {
            authPrefs.saveChatRemaining(55)
            authPrefs.saveBaseUrl("http://127.0.0.1:${server.address.port}/")
            val apiClient = ApiClient(authPrefs)
            val repo = ChatRepository(context, apiClient, authPrefs, db.chatDao())

            val res = repo.sendChatMessage(message = "سلام", conversationId = 10)
            assertTrue(res.isFailure)
            assertEquals(55, repo.subscriptionStatusFlow.value!!.effectiveChatRemaining)
        } finally {
            server.stop(0)
        }
    }
}
