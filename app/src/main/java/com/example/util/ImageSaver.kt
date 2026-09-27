package com.example.util

import android.content.ContentValues
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.widget.Toast
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.io.FileOutputStream
import java.io.OutputStream
import java.util.UUID

object ImageSaver {

    suspend fun saveImage(
        context: Context,
        bitmap: Bitmap? = null,
        base64Data: String? = null,
        fileNamePrefix: String = "BIGI_GPT"
    ): Result<Uri> = withContext(Dispatchers.IO) {
        try {
            val resolvedBitmap = when {
                bitmap != null -> bitmap
                !base64Data.isNullOrBlank() -> {
                    val cleanBase64 = base64Data
                        .replace("data:image/jpeg;base64,", "")
                        .replace("data:image/png;base64,", "")
                        .replace("data:image/webp;base64,", "")
                        .trim()
                    val decodedBytes = Base64.decode(cleanBase64, Base64.DEFAULT)
                    BitmapFactory.decodeByteArray(decodedBytes, 0, decodedBytes.size)
                        ?: return@withContext Result.failure(Exception("قالب تصویر نامعتبر است."))
                }
                else -> return@withContext Result.failure(Exception("داده‌ای برای ذخیره تصویر وجود ندارد."))
            }

            val filename = "${fileNamePrefix}_${System.currentTimeMillis()}_${UUID.randomUUID().toString().take(6)}.jpg"
            val resolver = context.contentResolver

            val imageUri: Uri?
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val contentValues = ContentValues().apply {
                    put(MediaStore.Images.Media.DISPLAY_NAME, filename)
                    put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
                    put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + File.separator + "BIGI_GPT")
                    put(MediaStore.Images.Media.IS_PENDING, 1)
                }

                imageUri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, contentValues)
                if (imageUri != null) {
                    val outputStream: OutputStream? = resolver.openOutputStream(imageUri)
                    outputStream?.use { out ->
                        resolvedBitmap.compress(Bitmap.CompressFormat.JPEG, 100, out)
                    }
                    contentValues.clear()
                    contentValues.put(MediaStore.Images.Media.IS_PENDING, 0)
                    resolver.update(imageUri, contentValues, null, null)
                }
            } else {
                val imagesDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES)
                val bigiDir = File(imagesDir, "BIGI_GPT")
                if (!bigiDir.exists()) {
                    bigiDir.mkdirs()
                }
                val imageFile = File(bigiDir, filename)
                FileOutputStream(imageFile).use { out ->
                    resolvedBitmap.compress(Bitmap.CompressFormat.JPEG, 100, out)
                }

                val contentValues = ContentValues().apply {
                    put(MediaStore.Images.Media.DATA, imageFile.absolutePath)
                    put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
                }
                imageUri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, contentValues)
            }

            if (imageUri != null) {
                withContext(Dispatchers.Main) {
                    Toast.makeText(context, "تصویر با کیفیت اصلی در گالری ذخیره شد ✅", Toast.LENGTH_SHORT).show()
                }
                Result.success(imageUri)
            } else {
                val err = Exception("امکان ذخیره فایل در حافظه وجود نداشت.")
                withContext(Dispatchers.Main) {
                    Toast.makeText(context, "خطا در ذخیره تصویر: ${err.message}", Toast.LENGTH_LONG).show()
                }
                Result.failure(err)
            }
        } catch (e: Exception) {
            withContext(Dispatchers.Main) {
                Toast.makeText(context, "خطا در ذخیره تصویر: ${e.message}", Toast.LENGTH_LONG).show()
            }
            Result.failure(e)
        }
    }
}
