package com.example

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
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
  fun `test custom base url normalization`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val authPrefs = com.example.data.local.AuthPreferences(context)

    authPrefs.saveBaseUrl("https://my-custom-render-app.onrender.com")
    assertEquals("https://my-custom-render-app.onrender.com/", authPrefs.getBaseUrl())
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
        "model": "llama-3.3-70b-versatile",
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
    assertEquals("llama-3.3-70b-versatile", response?.model)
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
}
