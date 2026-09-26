package com.example

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.example.data.local.AppDatabase
import com.example.data.local.AuthPreferences
import com.example.data.local.LocalConversationEntity
import com.example.data.local.LocalMessageEntity
import com.example.data.model.*
import com.squareup.moshi.Moshi
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class UsageAndHistoryEndToEndTest {

    private val moshi = Moshi.Builder().build()

    @Test
    fun `test ChatResponse deserialization with both camelCase and snake_case remaining fields`() {
        val jsonSnake = """
            {
                "success": true,
                "reply": "سلام! من چطور می‌توانم به شما کمک کنم؟",
                "conversation_id": 42,
                "chat_remaining": 99,
                "image_remaining": 5
            }
        """.trimIndent()
        val adapter = moshi.adapter(ChatResponse::class.java)
        val responseSnake = adapter.fromJson(jsonSnake)
        assertNotNull(responseSnake)
        assertEquals(true, responseSnake!!.success)
        assertEquals(42, responseSnake.effectiveId)
        assertEquals(99, responseSnake.effectiveChatRemaining)
        assertEquals(5, responseSnake.effectiveImageRemaining)

        val jsonCamel = """
            {
                "success": true,
                "reply": "پاسخ مدل هوش مصنوعی",
                "chatId": 108,
                "chatRemaining": 88,
                "imageRemaining": 4
            }
        """.trimIndent()
        val responseCamel = adapter.fromJson(jsonCamel)
        assertNotNull(responseCamel)
        assertEquals(108, responseCamel!!.effectiveId)
        assertEquals(88, responseCamel.effectiveChatRemaining)
        assertEquals(4, responseCamel.effectiveImageRemaining)
    }

    @Test
    fun `test ConversationDetailResponse and ConversationDetailMessage deserialization`() {
        val json = """
            {
                "success": true,
                "conversation": {
                    "id": 12,
                    "title": "سوال درباره هوش مصنوعی",
                    "created_at": "2026-03-24T10:00:00Z"
                },
                "messages": [
                    {
                        "id": 101,
                        "conversation_id": 12,
                        "sender": "user",
                        "content": "هوش مصنوعی چیست؟",
                        "created_at": "2026-03-24T10:00:01Z"
                    },
                    {
                        "id": 102,
                        "conversation_id": 12,
                        "sender": "assistant",
                        "content": "هوش مصنوعی شبیه‌سازی هوش انسان در ماشین‌ها است.",
                        "created_at": "2026-03-24T10:00:03Z"
                    }
                ]
            }
        """.trimIndent()
        val adapter = moshi.adapter(ConversationDetailResponse::class.java)
        val detailResponse = adapter.fromJson(json)
        assertNotNull(detailResponse)
        assertEquals(true, detailResponse!!.success)
        assertEquals(12, detailResponse.conversation?.effectiveId)
        assertEquals(2, detailResponse.messages?.size)
        assertEquals("user", detailResponse.messages!![0].effectiveSender)
        assertEquals("هوش مصنوعی چیست؟", detailResponse.messages!![0].effectiveContent)
        assertEquals("assistant", detailResponse.messages!![1].effectiveSender)
    }

    @Test
    fun `test CreateConversationResponse deserialization`() {
        val json = """
            {
                "success": true,
                "conversation": {
                    "id": 55,
                    "title": "گفتگوی تست",
                    "created_at": "2026-03-24T12:00:00Z"
                }
            }
        """.trimIndent()
        val adapter = moshi.adapter(CreateConversationResponse::class.java)
        val response = adapter.fromJson(json)
        assertNotNull(response)
        assertEquals(true, response!!.success)
        assertEquals(55, response.effectiveConversation?.effectiveId)
        assertEquals("گفتگوی تست", response.effectiveConversation?.effectiveTitle)
    }

    @Test
    fun `test AuthPreferences daily usage decrement 100 to 99 and 6 to 5`() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val prefs = AuthPreferences(context)

        // Initial default
        val initialChat = prefs.getChatRemaining()
        val initialImage = prefs.getImageRemaining()
        assertEquals(100, initialChat)
        assertEquals(6, initialImage)

        // Decrement after chat message
        prefs.saveChatRemaining(99)
        assertEquals(99, prefs.getChatRemaining())

        // Decrement after image message
        prefs.saveImageRemaining(5)
        assertEquals(5, prefs.getImageRemaining())
    }

    @Test
    fun `test Room persistence for conversation and messages persistence`() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val db = AppDatabase.getInstance(context)
        val chatDao = db.chatDao()

        val convId = 777
        val convEntity = LocalConversationEntity(
            id = convId,
            title = "مکالمه ذخیره شده",
            createdAt = "2026-03-24 12:00:00",
            updatedAt = "2026-03-24 12:00:00"
        )
        chatDao.insertConversation(convEntity)

        val userMsg = LocalMessageEntity(
            conversationId = convId,
            sender = "user",
            content = "پیام کاربر در تاریخچه",
            createdAt = "2026-03-24 12:00:01"
        )
        val aiMsg = LocalMessageEntity(
            conversationId = convId,
            sender = "assistant",
            content = "پاسخ مدل در تاریخچه",
            createdAt = "2026-03-24 12:00:03"
        )
        chatDao.insertMessage(userMsg)
        chatDao.insertMessage(aiMsg)

        val retrievedConvs = chatDao.getAllConversations()
        assertTrue(retrievedConvs.any { it.id == convId && it.title == "مکالمه ذخیره شده" })

        val retrievedMessages = chatDao.getMessagesForConversation(convId)
        assertEquals(2, retrievedMessages.size)
        assertEquals("user", retrievedMessages[0].sender)
        assertEquals("پیام کاربر در تاریخچه", retrievedMessages[0].content)
        assertEquals("assistant", retrievedMessages[1].sender)
        assertEquals("پاسخ مدل در تاریخچه", retrievedMessages[1].content)
    }

    @Test
    fun `test GenerateImageResponse deserialization and image message persistence`() = runBlocking {
        val json = """
            {
                "success": true,
                "image_base64": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
                "mime_type": "image/png",
                "model_used": "@cf/black-forest-labs/flux-1-schnell",
                "prompt": "A futuristic robot mascot for BIGI GPT",
                "image_saved": true,
                "conversation_id": 999,
                "image_remaining": 5
            }
        """.trimIndent()

        val adapter = moshi.adapter(GenerateImageResponse::class.java)
        val response = adapter.fromJson(json)

        assertNotNull(response)
        assertEquals(true, response!!.success)
        assertEquals("@cf/black-forest-labs/flux-1-schnell", response.modelUsed)
        assertEquals(999, response.effectiveId)
        assertEquals(5, response.effectiveImageRemaining)
        assertEquals(true, response.imageSaved)

        val context = ApplicationProvider.getApplicationContext<Context>()
        val db = AppDatabase.getInstance(context)
        val chatDao = db.chatDao()

        val convId = 999
        val convEntity = LocalConversationEntity(
            id = convId,
            title = "تولید تصویر ربات",
            createdAt = "2026-03-25 12:00:00",
            updatedAt = "2026-03-25 12:00:00"
        )
        chatDao.insertConversation(convEntity)

        val imageAiMsg = LocalMessageEntity(
            conversationId = convId,
            sender = "assistant",
            content = "تصویر با موفقیت تولید شد",
            imageUrl = "data:${response.mimeType};base64,${response.imageBase64}",
            createdAt = "2026-03-25 12:00:05"
        )
        chatDao.insertMessage(imageAiMsg)

        val retrieved = chatDao.getMessagesForConversation(convId)
        assertEquals(1, retrieved.size)
        assertNotNull(retrieved[0].imageUrl)
        assertTrue(retrieved[0].imageUrl!!.startsWith("data:image/png;base64,"))
    }
}

