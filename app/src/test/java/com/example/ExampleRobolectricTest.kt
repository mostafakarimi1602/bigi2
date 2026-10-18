package com.example

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.flow.first
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ExampleRobolectricTest {

  @Test
  fun `read string from context`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val appName = context.getString(R.string.app_name)
    assertEquals("BIGI GPT", appName)
  }

  @Test
  fun `test auth preferences session saving and clearing`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val authPrefs = com.example.data.local.AuthPreferences(context)

    // Initially logged out
    authPrefs.clearSession()
    assertEquals(false, authPrefs.isLoggedIn())

    // Save session
    authPrefs.saveSession(
      token = "sample_jwt_token_12345",
      id = 42,
      name = "Ali Rezaei",
      email = "ali@example.com"
    )

    assertEquals(true, authPrefs.isLoggedIn())
    assertEquals("sample_jwt_token_12345", authPrefs.getToken())
    assertEquals("Ali Rezaei", authPrefs.getUserName())
    assertEquals("ali@example.com", authPrefs.getUserEmail())
    assertEquals(42, authPrefs.getUserId())

    // Clear session
    authPrefs.clearSession()
    assertEquals(false, authPrefs.isLoggedIn())
    assertEquals(null, authPrefs.getToken())
  }

  @Test
  fun `test production default base url and legacy migration`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val authPrefs = com.example.data.local.AuthPreferences(context)

    // Test default production base url
    assertEquals("https://bigi-gpt.onrender.com/", com.example.data.local.AuthPreferences.DEFAULT_BASE_URL)

    // Test legacy migration from old render/localhost url
    authPrefs.saveBaseUrl("https://bigi-gpt-backend.onrender.com")
    assertEquals("https://bigi-gpt.onrender.com/", authPrefs.getBaseUrl())

    authPrefs.saveBaseUrl("http://10.0.2.2:5000/")
    assertEquals("https://bigi-gpt.onrender.com/", authPrefs.getBaseUrl())

    // Test custom valid URL
    authPrefs.saveBaseUrl("https://my-custom-render-app.onrender.com")
    assertEquals("https://my-custom-render-app.onrender.com/", authPrefs.getBaseUrl())

    // Test reset to default
    authPrefs.resetToDefaultBaseUrl()
    assertEquals("https://bigi-gpt.onrender.com/", authPrefs.getBaseUrl())
  }

  @Test
  fun `test chat model serialization and reply mapping`() {
    val json = """
      {
        "success": true,
        "message": {
          "role": "assistant",
          "content": "Hello from Groq Llama 3.3!"
        },
        "reply": "Hello from Groq Llama 3.3!",
        "model": "openai/gpt-oss-120b",
        "conversation_id": 10
      }
    """.trimIndent()

    val moshi = com.squareup.moshi.Moshi.Builder().build()
    val adapter = moshi.adapter(com.example.data.model.ChatResponse::class.java)
    val response = adapter.fromJson(json)

    org.junit.Assert.assertNotNull(response)
    assertEquals(true, response?.success)
    assertEquals("Hello from Groq Llama 3.3!", response?.message?.content)
    assertEquals("Hello from Groq Llama 3.3!", response?.reply)
    assertEquals("openai/gpt-oss-120b", response?.model)
    assertEquals(10, response?.conversationId)
  }

  @Test
  fun `test chat view model prompt selection and new chat reset`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val authPrefs = com.example.data.local.AuthPreferences(context)
    val apiClient = com.example.data.remote.ApiClient(authPrefs)
    val chatRepo = com.example.data.repository.ChatRepository(context, apiClient, authPrefs)
    val viewModel = com.example.ui.viewmodel.ChatViewModel(chatRepo)

    // Initial state: empty messages for clean empty state prompt display
    assertEquals(0, viewModel.uiState.value.messages.size)

    // Select suggestion prompt
    viewModel.onPromptSelected("در برنامه‌نویسی کمکم کن")
    assertEquals("در برنامه‌نویسی کمکم کن", viewModel.uiState.value.inputText)

    // Start new chat
    viewModel.startNewChat()
    assertEquals("", viewModel.uiState.value.inputText)
    assertEquals(0, viewModel.uiState.value.messages.size)
  }

  @Test
  fun `test usage counter decrement and persistence in AuthPreferences`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val authPrefs = com.example.data.local.AuthPreferences(context)

    // Initial state: default 100 chat and 6 image
    authPrefs.saveChatRemaining(100)
    authPrefs.saveImageRemaining(6)
    assertEquals(100, authPrefs.getChatRemaining())
    assertEquals(6, authPrefs.getImageRemaining())

    // Simulating message sent and server returning 99
    authPrefs.saveChatRemaining(99)
    assertEquals(99, authPrefs.getChatRemaining())

    // Simulating new instance of AuthPreferences (e.g. app restart)
    val freshAuthPrefs = com.example.data.local.AuthPreferences(context)
    assertEquals(99, freshAuthPrefs.getChatRemaining())
    assertEquals(6, freshAuthPrefs.getImageRemaining())
  }

  @Test
  fun `test chat model parsing with snake_case and camelCase remaining and id`() {
    val json = """
      {
        "success": true,
        "reply": "پاسخ از سرور",
        "chat_remaining": 99,
        "chatRemaining": 99,
        "image_remaining": 5,
        "imageRemaining": 5,
        "chat_id": 42,
        "conversation_id": 42
      }
    """.trimIndent()

    val moshi = com.squareup.moshi.Moshi.Builder()
        .add(com.squareup.moshi.kotlin.reflect.KotlinJsonAdapterFactory())
        .build()
    val adapter = moshi.adapter(com.example.data.model.ChatResponse::class.java)
    val response = adapter.fromJson(json)

    org.junit.Assert.assertNotNull(response)
    assertEquals(99, response?.effectiveChatRemaining)
    assertEquals(5, response?.effectiveImageRemaining)
    assertEquals(42, response?.effectiveId)
  }

  @Test
  fun `test local Room database persistence for conversations and messages`() = kotlinx.coroutines.runBlocking {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val db = androidx.room.Room.inMemoryDatabaseBuilder(
        context,
        com.example.data.local.AppDatabase::class.java
    ).allowMainThreadQueries().build()

    val dao = db.chatDao()

    // Insert conversation
    val conv = com.example.data.local.LocalConversationEntity(
        id = 101,
        title = "تست گفتگوی ماندگار",
        createdAt = "2026-09-23T10:00:00Z",
        updatedAt = "2026-09-23T10:05:00Z"
    )
    dao.insertConversation(conv)

    // Insert messages
    val msg1 = com.example.data.local.LocalMessageEntity(
        conversationId = 101,
        sender = "user",
        content = "سلام تست",
        createdAt = "2026-09-23T10:00:00Z"
    )
    val msg2 = com.example.data.local.LocalMessageEntity(
        conversationId = 101,
        sender = "assistant",
        content = "سلام! چطور می‌تونم کمکتون کنم؟",
        createdAt = "2026-09-23T10:00:05Z"
    )
    dao.insertMessage(msg1)
    dao.insertMessage(msg2)

    // Query back
    val savedConvs = dao.getAllConversations().first()
    assertEquals(1, savedConvs.size)
    assertEquals(101, savedConvs[0].id)
    assertEquals("تست گفتگوی ماندگار", savedConvs[0].title)

    val savedMessages = dao.getMessagesListForConversation(101)
    assertEquals(2, savedMessages.size)
    assertEquals("user", savedMessages[0].sender)
    assertEquals("سلام تست", savedMessages[0].content)
    assertEquals("assistant", savedMessages[1].sender)
    assertEquals("سلام! چطور می‌تونم کمکتون کنم؟", savedMessages[1].content)

    db.close()
  }
}
