package com.example.util

import android.content.ContentValues
import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.io.OutputStream

object ImageSaver {

    private fun openGalleryOutputStream(
        context: Context,
        filename: String,
        mimeType: String
    ): OutputStream? {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val contentValues = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, filename)
                put(MediaStore.MediaColumns.MIME_TYPE, mimeType)
                put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/BIGI GPT")
            }
            val imageUri = context.contentResolver.insert(
                MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
                contentValues
            )
            imageUri?.let { context.contentResolver.openOutputStream(it) }
        } else {
            val imagesDir = Environment.getExternalStoragePublicDirectory(
                Environment.DIRECTORY_PICTURES
            ).toString() + "/BIGI GPT"
            val dir = File(imagesDir)
            if (!dir.exists()) dir.mkdirs()
            val imageFile = File(imagesDir, filename)
            FileOutputStream(imageFile)
        }
    }

    private fun extensionForMimeType(mimeType: String): String {
        return when (mimeType.lowercase()) {
            "image/png" -> "png"
            "image/webp" -> "webp"
            else -> "jpg"
        }
    }

    fun saveBitmapToGallery(context: Context, bitmap: Bitmap, title: String = "BIGI_GPT_IMG"): Boolean {
        val filename = "${title}_${System.currentTimeMillis()}.jpg"
        var fos: OutputStream? = null
        var success = false

        try {
            fos = openGalleryOutputStream(context, filename, "image/jpeg")
            if (fos != null) {
                bitmap.compress(Bitmap.CompressFormat.JPEG, 95, fos)
                fos.flush()
                success = true
            }
        } catch (_: Exception) {
            success = false
        } finally {
            try {
                fos?.close()
            } catch (_: Exception) {}
        }

        return success
    }

    fun saveImageFromFile(context: Context, file: File, title: String = "BIGI_GPT_IMG"): Boolean {
        if (!file.exists() || !file.isFile || file.length() <= 0L) return false
        val mimeType = LocalImageStorage.mimeTypeForPath(file.name)
        val ext = extensionForMimeType(mimeType)
        val filename = "${title}_${System.currentTimeMillis()}.$ext"
        var fos: OutputStream? = null

        return try {
            fos = openGalleryOutputStream(context, filename, mimeType) ?: return false
            FileInputStream(file).use { input ->
                val buffer = ByteArray(8192)
                while (true) {
                    val read = input.read(buffer)
                    if (read == -1) break
                    if (read > 0) fos.write(buffer, 0, read)
                }
                fos.flush()
            }
            true
        } catch (_: Exception) {
            false
        } finally {
            try {
                fos?.close()
            } catch (_: Exception) {}
        }
    }

    fun saveImageFromUri(context: Context, uri: Uri, title: String = "BIGI_GPT_IMG"): Boolean {
        val mimeType = try {
            context.contentResolver.getType(uri) ?: "image/jpeg"
        } catch (_: Exception) {
            "image/jpeg"
        }
        val ext = extensionForMimeType(mimeType)
        val filename = "${title}_${System.currentTimeMillis()}.$ext"
        var fos: OutputStream? = null

        return try {
            val inputStream: InputStream = context.contentResolver.openInputStream(uri) ?: return false
            fos = openGalleryOutputStream(context, filename, mimeType) ?: run {
                inputStream.close()
                return false
            }
            inputStream.use { input ->
                val buffer = ByteArray(8192)
                while (true) {
                    val read = input.read(buffer)
                    if (read == -1) break
                    if (read > 0) fos.write(buffer, 0, read)
                }
                fos.flush()
            }
            true
        } catch (_: Exception) {
            false
        } finally {
            try {
                fos?.close()
            } catch (_: Exception) {}
        }
    }

    fun saveImage(
        context: Context,
        bitmap: Bitmap?,
        base64Data: String?,
        localFile: File? = null,
        imageUri: Uri? = null
    ): Boolean {
        if (localFile != null && localFile.exists() && localFile.length() > 0L) {
            return saveImageFromFile(context, localFile)
        }
        if (imageUri != null) {
            val savedFromUri = saveImageFromUri(context, imageUri)
            if (savedFromUri) return true
        }
        if (bitmap != null) {
            return saveBitmapToGallery(context, bitmap)
        }
        if (!base64Data.isNullOrBlank()) {
            val trimmed = base64Data.trim()
            if (LocalImageStorage.isLocalRelativePath(trimmed)) {
                val resolved = LocalImageStorage.resolveLocalFile(context, trimmed)
                if (resolved != null) return saveImageFromFile(context, resolved)
            }
            if (trimmed.startsWith("content://", ignoreCase = true)) {
                return saveImageFromUri(context, Uri.parse(trimmed))
            }
            if (!trimmed.startsWith("http://", ignoreCase = true) &&
                !trimmed.startsWith("https://", ignoreCase = true)
            ) {
                return try {
                    val cleanBase64 = if (trimmed.contains(",")) trimmed.substringAfter(",") else trimmed
                    val decoded = android.util.Base64.decode(cleanBase64, android.util.Base64.DEFAULT)
                    val bmp = android.graphics.BitmapFactory.decodeByteArray(decoded, 0, decoded.size)
                    if (bmp != null) saveBitmapToGallery(context, bmp) else false
                } catch (_: Exception) {
                    false
                }
            }
        }
        return false
    }
}
