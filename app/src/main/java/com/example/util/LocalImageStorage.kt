package com.example.util

import android.content.Context
import android.net.Uri
import android.util.Base64
import android.util.Base64InputStream
import android.util.Base64OutputStream
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.util.UUID

/**
 * Manages chat images exclusively inside the app's private internal storage (`context.filesDir/chat_images`).
 * - Streams file I/O to avoid loading large bitmaps or byte arrays unnecessarily into RAM.
 * - Enforces canonical path confinement inside `chat_images`.
 * - Stores only relative paths (`chat_images/<filename>`) in Room.
 */
object LocalImageStorage {

    const val CHAT_IMAGES_DIR = "chat_images"
    const val LOCAL_PATH_PREFIX = "$CHAT_IMAGES_DIR/"
    private const val IO_BUFFER_SIZE = 8192

    fun getChatImagesDir(context: Context): File {
        return File(context.filesDir, CHAT_IMAGES_DIR).apply {
            if (!exists()) {
                mkdirs()
            }
        }
    }

    fun isLocalRelativePath(value: String?): Boolean {
        val trimmed = value?.trim() ?: return false
        if (!trimmed.startsWith(LOCAL_PATH_PREFIX)) return false
        val fileName = trimmed.removePrefix(LOCAL_PATH_PREFIX)
        return fileName.isNotBlank() &&
            !fileName.contains("..") &&
            !fileName.contains('/') &&
            !fileName.contains('\\')
    }

    fun isLegacyDataUri(value: String?): Boolean {
        return value?.trim()?.startsWith("data:", ignoreCase = true) == true
    }

    fun isLegacyContentUri(value: String?): Boolean {
        return value?.trim()?.startsWith("content://", ignoreCase = true) == true
    }

    fun mimeTypeForPath(path: String?): String {
        val lower = path?.lowercase().orEmpty()
        return when {
            lower.endsWith(".png") -> "image/png"
            lower.endsWith(".webp") -> "image/webp"
            lower.endsWith(".gif") -> "image/gif"
            else -> "image/jpeg"
        }
    }

    private fun extensionForMimeType(mimeType: String?): String {
        return when (mimeType?.lowercase()?.trim()) {
            "image/png" -> "png"
            "image/webp" -> "webp"
            "image/gif" -> "gif"
            else -> "jpg"
        }
    }

    private fun generateUniqueFileName(extension: String): String {
        val cleanExt = extension.lowercase().replace(Regex("[^a-z0-9]"), "").ifBlank { "jpg" }
        val shortUuid = UUID.randomUUID().toString().replace("-", "").take(12)
        return "img_${System.currentTimeMillis()}_$shortUuid.$cleanExt"
    }

    private fun isInsideChatImagesDir(dir: File, candidate: File): Boolean {
        return try {
            val dirCanonical = dir.canonicalPath.let {
                if (it.endsWith(File.separator)) it else "$it${File.separator}"
            }
            candidate.canonicalPath.startsWith(dirCanonical)
        } catch (_: Exception) {
            false
        }
    }

    /**
     * Resolves a stored relative path (`chat_images/img_...`) or internal `file://` URI
     * to a verified File strictly confined inside `filesDir/chat_images`.
     */
    fun resolveLocalFile(context: Context, storedPath: String?): File? {
        if (storedPath.isNullOrBlank()) return null
        val dir = getChatImagesDir(context)
        val candidate = when {
            isLocalRelativePath(storedPath) -> File(context.filesDir, storedPath.trim())
            storedPath.trim().startsWith("file://", ignoreCase = true) -> {
                val parsedPath = Uri.parse(storedPath.trim()).path ?: return null
                File(parsedPath)
            }
            else -> return null
        }

        if (!isInsideChatImagesDir(dir, candidate)) return null
        return if (candidate.exists() && candidate.isFile && candidate.length() > 0L) candidate else null
    }

    /**
     * Copies a user-picked image from a temporary `Uri` into `filesDir/chat_images` using streaming I/O.
     * Returns the relative path (`chat_images/<filename>`) or `null` on failure (leaving no partial files).
     */
    fun saveImageFromUri(context: Context, uri: Uri): String? {
        val dir = getChatImagesDir(context)

        // If URI already points to a valid file inside chat_images, return its relative path
        if ("file".equals(uri.scheme, ignoreCase = true)) {
            val existingPath = uri.path
            if (!existingPath.isNullOrBlank()) {
                val existingFile = File(existingPath)
                if (isInsideChatImagesDir(dir, existingFile) &&
                    existingFile.exists() &&
                    existingFile.isFile &&
                    existingFile.length() > 0L
                ) {
                    return "$LOCAL_PATH_PREFIX${existingFile.name}"
                }
            }
        }

        val mimeType = try {
            context.contentResolver.getType(uri)
        } catch (_: Exception) {
            null
        }
        val ext = extensionForMimeType(mimeType)
        var tempFile: File? = null

        return try {
            val inputStream = context.contentResolver.openInputStream(uri) ?: return null
            tempFile = File.createTempFile("tmp_uri_", ".$ext", dir)
            var totalBytes = 0L

            inputStream.use { input ->
                FileOutputStream(tempFile).use { output ->
                    val buffer = ByteArray(IO_BUFFER_SIZE)
                    while (true) {
                        val read = input.read(buffer)
                        if (read == -1) break
                        if (read > 0) {
                            output.write(buffer, 0, read)
                            totalBytes += read
                        }
                    }
                    output.flush()
                }
            }

            if (totalBytes <= 0L || !tempFile.exists() || tempFile.length() <= 0L) {
                tempFile.delete()
                return null
            }

            val targetName = generateUniqueFileName(ext)
            val targetFile = File(dir, targetName)
            if (!isInsideChatImagesDir(dir, targetFile)) {
                tempFile.delete()
                return null
            }

            if (!tempFile.renameTo(targetFile)) {
                tempFile.copyTo(targetFile, overwrite = true)
                tempFile.delete()
            }

            if (targetFile.exists() && targetFile.isFile && targetFile.length() > 0L) {
                "$LOCAL_PATH_PREFIX${targetFile.name}"
            } else {
                targetFile.delete()
                null
            }
        } catch (_: Exception) {
            tempFile?.delete()
            null
        }
    }

    /**
     * Decodes a Base64 string (raw or `data:image/...;base64,...` URI) via streaming I/O
     * into a real image file inside `filesDir/chat_images`.
     * Returns the relative path (`chat_images/<filename>`) or `null` on failure.
     */
    fun saveImageFromBase64(
        context: Context,
        base64Data: String,
        mimeTypeHint: String? = null
    ): String? {
        if (base64Data.isBlank()) return null

        val trimmed = base64Data.trim()
        var detectedMime = mimeTypeHint
        val rawBase64 = if (trimmed.startsWith("data:", ignoreCase = true) && trimmed.contains(",")) {
            val header = trimmed.substringBefore(",")
            if (detectedMime.isNullOrBlank()) {
                val afterColon = header.substringAfter("data:", "")
                val extractedMime = afterColon.substringBefore(";").trim()
                if (extractedMime.startsWith("image/", ignoreCase = true)) {
                    detectedMime = extractedMime
                }
            }
            trimmed.substringAfter(",")
        } else {
            trimmed
        }.trim()

        if (rawBase64.isEmpty()) return null

        // Reject clearly corrupted strings containing non-Base64 characters
        for (ch in rawBase64) {
            val isBase64Char = (ch in 'A'..'Z') || (ch in 'a'..'z') || (ch in '0'..'9') ||
                ch == '+' || ch == '/' || ch == '=' || ch == '-' || ch == '_' || ch.isWhitespace()
            if (!isBase64Char) return null
        }

        val ext = extensionForMimeType(detectedMime)
        val dir = getChatImagesDir(context)
        var tempFile: File? = null

        return try {
            tempFile = File.createTempFile("tmp_b64_", ".$ext", dir)
            var totalBytes = 0L

            Base64InputStream(
                ByteArrayInputStream(rawBase64.toByteArray(Charsets.UTF_8)),
                Base64.DEFAULT
            ).use { b64Input ->
                FileOutputStream(tempFile).use { output ->
                    val buffer = ByteArray(IO_BUFFER_SIZE)
                    while (true) {
                        val read = b64Input.read(buffer)
                        if (read == -1) break
                        if (read > 0) {
                            output.write(buffer, 0, read)
                            totalBytes += read
                        }
                    }
                    output.flush()
                }
            }

            if (totalBytes <= 0L || !tempFile.exists() || tempFile.length() <= 0L || !hasValidImageHeader(tempFile)) {
                tempFile.delete()
                return null
            }

            val targetName = generateUniqueFileName(ext)
            val targetFile = File(dir, targetName)
            if (!isInsideChatImagesDir(dir, targetFile)) {
                tempFile.delete()
                return null
            }

            if (!tempFile.renameTo(targetFile)) {
                tempFile.copyTo(targetFile, overwrite = true)
                tempFile.delete()
            }

            if (targetFile.exists() && targetFile.isFile && targetFile.length() > 0L) {
                "$LOCAL_PATH_PREFIX${targetFile.name}"
            } else {
                targetFile.delete()
                null
            }
        } catch (_: Throwable) {
            tempFile?.delete()
            null
        }
    }

    private fun hasValidImageHeader(file: File): Boolean {
        return try {
            val header = ByteArray(12)
            val bytesRead = FileInputStream(file).use { it.read(header) }
            if (bytesRead < 3) return false
            val isJpeg = header[0] == 0xFF.toByte() && header[1] == 0xD8.toByte() && header[2] == 0xFF.toByte()
            val isPng = bytesRead >= 8 &&
                header[0] == 0x89.toByte() && header[1] == 0x50.toByte() &&
                header[2] == 0x4E.toByte() && header[3] == 0x47.toByte()
            val isGif = bytesRead >= 4 &&
                header[0] == 'G'.code.toByte() && header[1] == 'I'.code.toByte() && header[2] == 'F'.code.toByte()
            val isWebp = bytesRead >= 12 &&
                header[0] == 'R'.code.toByte() && header[1] == 'I'.code.toByte() &&
                header[2] == 'F'.code.toByte() && header[3] == 'F'.code.toByte() &&
                header[8] == 'W'.code.toByte() && header[9] == 'E'.code.toByte() &&
                header[10] == 'B'.code.toByte() && header[11] == 'P'.code.toByte()
            isJpeg || isPng || isGif || isWebp
        } catch (_: Exception) {
            false
        }
    }

    /**
     * Streams a locally stored file to Base64 (`Pair<base64, mimeType>`) for sending to the AI vision API.
     */
    fun fileToBase64(context: Context, storedPath: String?): Pair<String, String>? {
        val file = resolveLocalFile(context, storedPath) ?: return null
        val mimeType = mimeTypeForPath(storedPath)
        return try {
            val baos = ByteArrayOutputStream()
            FileInputStream(file).use { input ->
                Base64OutputStream(baos, Base64.NO_WRAP).use { b64Out ->
                    val buffer = ByteArray(IO_BUFFER_SIZE)
                    while (true) {
                        val read = input.read(buffer)
                        if (read == -1) break
                        if (read > 0) {
                            b64Out.write(buffer, 0, read)
                        }
                    }
                }
            }
            val encoded = baos.toString(Charsets.US_ASCII.name())
            if (encoded.isNotEmpty()) Pair(encoded, mimeType) else null
        } catch (_: Exception) {
            null
        }
    }

    /**
     * Deletes a single image file strictly confined to `filesDir/chat_images`.
     */
    fun deleteLocalFile(context: Context, storedPath: String?): Boolean {
        if (!isLocalRelativePath(storedPath)) return false
        val dir = getChatImagesDir(context)
        val file = File(context.filesDir, storedPath!!.trim())
        if (!isInsideChatImagesDir(dir, file)) return false
        return try {
            if (file.exists() && file.isFile) file.delete() else false
        } catch (_: Exception) {
            false
        }
    }

    /**
     * Deletes all valid local image files belonging to a specific list of stored paths.
     */
    fun deleteConversationImages(context: Context, paths: Collection<String?>): Int {
        var deletedCount = 0
        paths.filterNotNull().distinct().forEach { path ->
            if (deleteLocalFile(context, path)) {
                deletedCount++
            }
        }
        return deletedCount
    }
}
