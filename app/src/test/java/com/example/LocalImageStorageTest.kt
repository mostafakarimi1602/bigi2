package com.example

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.util.Base64
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.example.data.local.AuthPreferences
import com.example.data.local.ChatDatabase
import com.example.data.local.LocalConversationEntity
import com.example.data.local.LocalMessageEntity
import com.example.data.remote.ApiClient
import com.example.data.repository.ChatRepository
import com.example.ui.viewmodel.ChatViewModel
import com.example.util.ImageSaver
import com.example.util.LocalImageStorage
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.InetSocketAddress

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class LocalImageStorageTest {

    private lateinit var context: Context
    private lateinit var authPrefs: AuthPreferences
    private lateinit var db: ChatDatabase

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        authPrefs = AuthPreferences(context)
        authPrefs.clearSession()
        authPrefs.saveSession("test_jwt_token", 1, "Test User", "test@bigigpt.ir")
        LocalImageStorage.getChatImagesDir(context).listFiles()?.forEach { it.delete() }
        db = Room.inMemoryDatabaseBuilder(context, ChatDatabase::class.java)
            .allowMainThreadQueries()
            .build()
    }

    @After
    fun tearDown() {
        db.close()
        LocalImageStorage.getChatImagesDir(context).listFiles()?.forEach { it.delete() }
    }

    private fun createSampleJpegBytes(): ByteArray {
        val bmp = Bitmap.createBitmap(4, 4, Bitmap.Config.ARGB_8888)
        bmp.eraseColor(Color.CYAN)
        val baos = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.JPEG, 90, baos)
        bmp.recycle()
        return baos.toByteArray()
    }

    private fun createTempSourceUri(name: String = "picked.jpg", bytes: ByteArray = createSampleJpegBytes()): Pair<File, Uri> {
        val tempFile = File(context.cacheDir, name)
        tempFile.writeBytes(bytes)
        return Pair(tempFile, Uri.fromFile(tempFile))
    }

    @Test
    fun `1 and 2 and 3 - sending user image copies to private storage, sends base64, and survives app restart and source deletion`() = runBlocking {
        val sampleBytes = createSampleJpegBytes()
        val (tempSourceFile, pickedUri) = createTempSourceUri("user_picked_photo.jpg", sampleBytes)
        var receivedImageBase64: String? = null

        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/conversations") { exchange ->
            val resp = """{"success":true,"conversation":{"id":501,"title":"تحلیل عکس"}}""".toByteArray()
            exchange.sendResponseHeaders(200, resp.size.toLong())
            exchange.responseBody.use { it.write(resp) }
        }
        server.createContext("/api/chat") { exchange ->
            val reqBody = exchange.requestBody.bufferedReader().readText()
            val match = Regex(""""image_base64"\s*:\s*"([^"]+)"""").find(reqBody)
            receivedImageBase64 = match?.groupValues?.get(1)
            val resp = """
                {
                  "success": true,
                  "reply": "این یک تصویر نمونه است.",
                  "conversation_id": 501,
                  "chat_remaining": 99,
                  "image_analysis_remaining": 7
                }
            """.trimIndent().toByteArray()
            exchange.sendResponseHeaders(200, resp.size.toLong())
            exchange.responseBody.use { it.write(resp) }
        }
        server.start()

        try {
            authPrefs.saveBaseUrl("http://127.0.0.1:${server.address.port}/")
            val apiClient = ApiClient(authPrefs)
            val repo = ChatRepository(context, apiClient, authPrefs, db.chatDao())

            val result = repo.sendChatMessage(
                message = "این عکس چیست؟",
                conversationId = 501,
                imageUri = pickedUri
            )

            assertTrue("sendChatMessage should succeed: ${result.exceptionOrNull()?.message}", result.isSuccess)
            val chatResp = result.getOrNull()!!
            val savedPath = chatResp.localUserImagePath
            assertNotNull(savedPath)
            assertTrue(LocalImageStorage.isLocalRelativePath(savedPath))

            // Verify API received Base64 matching the original image bytes
            assertNotNull(receivedImageBase64)
            assertEquals(Base64.encodeToString(sampleBytes, Base64.NO_WRAP), receivedImageBase64)

            // Verify Room stores ONLY relative path (not content:// or Base64)
            val storedMessages = db.chatDao().getMessagesListForConversation(501)
            assertEquals(2, storedMessages.size)
            assertEquals(savedPath, storedMessages[0].imageUrl)
            assertFalse(storedMessages[0].imageUrl!!.startsWith("content://"))
            assertFalse(storedMessages[0].imageUrl!!.startsWith("data:"))

            // Delete original source URI file to simulate expired temporary picker URI after app restart
            assertTrue(tempSourceFile.delete())

            // Simulate full app restart with new Repository & ViewModel reading from Room + filesDir
            val restartedRepo = ChatRepository(context, apiClient, authPrefs, db.chatDao())
            val restartedViewModel = ChatViewModel(restartedRepo)
            restartedViewModel.selectConversation(501, "تحلیل عکس")

            // Wait briefly for coroutine on viewModelScope + IO dispatcher
            var attempts = 0
            while (restartedViewModel.uiState.value.messages.isEmpty() && attempts < 100) {
                org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle()
                Thread.sleep(20)
                attempts++
            }
            org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle()

            val uiMsgs = restartedViewModel.uiState.value.messages
            assertEquals(2, uiMsgs.size)
            assertEquals(savedPath, uiMsgs[0].localImagePath)
            val resolvedFile = LocalImageStorage.resolveLocalFile(context, uiMsgs[0].localImagePath)
            assertNotNull(resolvedFile)
            assertTrue(resolvedFile!!.exists())
            assertTrue(resolvedFile.length() == sampleBytes.size.toLong())
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun `4 - generated AI image is saved as real file in private storage and not as Base64 in Room`() = runBlocking {
        val sampleBytes = createSampleJpegBytes()
        val serverBase64 = Base64.encodeToString(sampleBytes, Base64.NO_WRAP)

        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/images/generate") { exchange ->
            val resp = """
                {
                  "success": true,
                  "action": "generate",
                  "image_base64": "$serverBase64",
                  "mime_type": "image/jpeg",
                  "conversation_id": 601,
                  "image_generation_remaining": 7
                }
            """.trimIndent().toByteArray()
            exchange.sendResponseHeaders(200, resp.size.toLong())
            exchange.responseBody.use { it.write(resp) }
        }
        server.start()

        try {
            authPrefs.saveBaseUrl("http://127.0.0.1:${server.address.port}/")
            val apiClient = ApiClient(authPrefs)
            val repo = ChatRepository(context, apiClient, authPrefs, db.chatDao())

            val result = repo.generateImage(prompt = "یک گربه فضانورد", conversationId = 601)
            assertTrue("generateImage should succeed: ${result.exceptionOrNull()?.message}", result.isSuccess)

            val genResp = result.getOrNull()!!
            val savedPath = genResp.localGeneratedImagePath
            assertNotNull(savedPath)
            assertTrue(LocalImageStorage.isLocalRelativePath(savedPath))

            // Verify Room stores relative path, NOT Base64
            val dbMsgs = db.chatDao().getMessagesListForConversation(601)
            assertEquals(2, dbMsgs.size)
            assertEquals(savedPath, dbMsgs[1].imageUrl)
            assertFalse(dbMsgs[1].imageUrl!!.contains("base64"))

            val resolvedFile = LocalImageStorage.resolveLocalFile(context, savedPath)
            assertNotNull(resolvedFile)
            assertTrue(resolvedFile!!.readBytes().contentEquals(sampleBytes))
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun `5 - ImageSaver downloads local private image file cleanly`() {
        val sampleBytes = createSampleJpegBytes()
        val sampleB64 = Base64.encodeToString(sampleBytes, Base64.NO_WRAP)
        val relPath = LocalImageStorage.saveImageFromBase64(context, sampleB64, "image/jpeg")
        assertNotNull(relPath)

        val file = LocalImageStorage.resolveLocalFile(context, relPath)
        assertNotNull(file)

        val saved = ImageSaver.saveImage(
            context = context,
            bitmap = null,
            base64Data = relPath,
            localFile = file,
            imageUri = null
        )
        assertTrue(saved)
    }

    @Test
    fun `6 and 7 - deleting a conversation deletes ONLY its own images and keeps other conversations intact`() = runBlocking {
        val bytes1 = createSampleJpegBytes()
        val bytes2 = createSampleJpegBytes()
        val b64One = Base64.encodeToString(bytes1, Base64.NO_WRAP)
        val b64Two = Base64.encodeToString(bytes2, Base64.NO_WRAP)

        val pathConv1 = LocalImageStorage.saveImageFromBase64(context, b64One, "image/jpeg")!!
        val pathConv2 = LocalImageStorage.saveImageFromBase64(context, b64Two, "image/jpeg")!!
        assertNotEquals(pathConv1, pathConv2)

        db.chatDao().insertConversation(LocalConversationEntity(101, "گفتگو ۱", "2026-01-01", "2026-01-01"))
        db.chatDao().insertMessage(LocalMessageEntity(conversationId = 101, sender = "assistant", content = "", imageUrl = pathConv1, createdAt = "2026-01-01"))

        db.chatDao().insertConversation(LocalConversationEntity(202, "گفتگو ۲", "2026-01-01", "2026-01-01"))
        db.chatDao().insertMessage(LocalMessageEntity(conversationId = 202, sender = "assistant", content = "", imageUrl = pathConv2, createdAt = "2026-01-01"))

        val repo = ChatRepository(context, ApiClient(authPrefs), authPrefs, db.chatDao())
        val deleteRes = repo.deleteConversation(101)
        assertTrue(deleteRes.isSuccess)

        // Conv 101 file and messages deleted
        assertNull(LocalImageStorage.resolveLocalFile(context, pathConv1))
        assertTrue(db.chatDao().getMessagesListForConversation(101).isEmpty())

        // Conv 202 file and messages completely intact
        val conv2File = LocalImageStorage.resolveLocalFile(context, pathConv2)
        assertNotNull(conv2File)
        assertTrue(conv2File!!.exists())
        val conv2Msgs = repo.getLocalMessagesList(202)
        assertEquals(1, conv2Msgs.size)
        assertEquals(pathConv2, conv2Msgs[0].imageUrl)
    }

    @Test
    fun `8 - legacy Base64 migrates safely to file and corrupt or missing legacy records are preserved untouched`() = runBlocking {
        val sampleBytes = createSampleJpegBytes()
        val validLegacyDataUri = "data:image/jpeg;base64,${Base64.encodeToString(sampleBytes, Base64.NO_WRAP)}"
        val invalidLegacyDataUri = "data:image/jpeg;base64,!!!INVALID_CORRUPT_DATA!!!"
        val missingLegacyContentUri = "content://media/external/images/media/99999999"

        db.chatDao().insertConversation(LocalConversationEntity(303, "قدیمی", "2026-01-01", "2026-01-01"))
        db.chatDao().insertMessage(LocalMessageEntity(id = 1, conversationId = 303, sender = "assistant", content = "", imageUrl = validLegacyDataUri, createdAt = "2026-01-01"))
        db.chatDao().insertMessage(LocalMessageEntity(id = 2, conversationId = 303, sender = "assistant", content = "", imageUrl = invalidLegacyDataUri, createdAt = "2026-01-01"))
        db.chatDao().insertMessage(LocalMessageEntity(id = 3, conversationId = 303, sender = "user", content = "عکس قدیمی", imageUrl = missingLegacyContentUri, createdAt = "2026-01-01"))

        val repo = ChatRepository(context, ApiClient(authPrefs), authPrefs, db.chatDao())
        val loaded = repo.getLocalMessagesList(303)
        assertEquals(3, loaded.size)

        // 1. Valid legacy Base64 migrated to chat_images/ file and updated in Room
        val migratedPath = loaded[0].imageUrl
        assertTrue(LocalImageStorage.isLocalRelativePath(migratedPath))
        val migratedFile = LocalImageStorage.resolveLocalFile(context, migratedPath)
        assertNotNull(migratedFile)
        assertTrue(migratedFile!!.readBytes().contentEquals(sampleBytes))

        // Verify Room persisted the migrated path
        val persistedInDb = db.chatDao().getMessagesListForConversation(303)
        assertEquals(migratedPath, persistedInDb[0].imageUrl)

        // 2 & 3. Failed migrations NEVER erase old data
        assertEquals(invalidLegacyDataUri, persistedInDb[1].imageUrl)
        assertEquals(missingLegacyContentUri, persistedInDb[2].imageUrl)
    }

    @Test
    fun `9 - path traversal is rejected and failed file save leaves no orphan files or incomplete DB rows`() = runBlocking {
        // Security confinement test
        assertFalse(LocalImageStorage.isLocalRelativePath("../secret.txt"))
        assertFalse(LocalImageStorage.isLocalRelativePath("chat_images/../secret.txt"))
        assertFalse(LocalImageStorage.isLocalRelativePath("chat_images/sub/img.jpg"))
        assertNull(LocalImageStorage.resolveLocalFile(context, "../secret.txt"))

        // Missing source URI fails safely without inserting incomplete message
        val repo = ChatRepository(context, ApiClient(authPrefs), authPrefs, db.chatDao())
        val badUri = Uri.parse("file:///non_existent_path/missing_image_999.jpg")
        val failRes = repo.sendChatMessage(
            message = "تست خطا",
            conversationId = 707,
            imageUri = badUri
        )
        assertTrue(failRes.isFailure)
        assertTrue(db.chatDao().getMessagesListForConversation(707).isEmpty())
        assertEquals(0, LocalImageStorage.getChatImagesDir(context).listFiles()?.size ?: 0)
    }
}
