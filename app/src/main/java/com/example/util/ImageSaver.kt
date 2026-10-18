package com.example.util

import android.content.ContentValues
import android.content.Context
import android.graphics.Bitmap
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import java.io.OutputStream

object ImageSaver {
    fun saveBitmapToGallery(context: Context, bitmap: Bitmap, title: String = "BIGI_GPT_IMG"): Boolean {
        val filename = "${title}_${System.currentTimeMillis()}.jpg"
        var fos: OutputStream? = null
        var success = false

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val contentValues = ContentValues().apply {
                    put(MediaStore.MediaColumns.DISPLAY_NAME, filename)
                    put(MediaStore.MediaColumns.MIME_TYPE, "image/jpeg")
                    put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/BIGI GPT")
                }
                val imageUri = context.contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, contentValues)
                if (imageUri != null) {
                    fos = context.contentResolver.openOutputStream(imageUri)
                }
            } else {
                val imagesDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES).toString() + "/BIGI GPT"
                val file = java.io.File(imagesDir)
                if (!file.exists()) file.mkdirs()
                val imageFile = java.io.File(imagesDir, filename)
                fos = java.io.FileOutputStream(imageFile)
            }

            if (fos != null) {
                bitmap.compress(Bitmap.CompressFormat.JPEG, 95, fos)
                fos.flush()
                success = true
            }
        } catch (_: Exception) {
            success = false
        } finally {
            fos?.close()
        }

        return success
    }

    fun saveImage(context: Context, bitmap: Bitmap?, base64Data: String?): Boolean {
        if (bitmap != null) {
            return saveBitmapToGallery(context, bitmap)
        }
        if (!base64Data.isNullOrBlank()) {
            return try {
                val cleanBase64 = if (base64Data.contains(",")) base64Data.substringAfter(",") else base64Data
                val decoded = android.util.Base64.decode(cleanBase64, android.util.Base64.DEFAULT)
                val bmp = android.graphics.BitmapFactory.decodeByteArray(decoded, 0, decoded.size)
                if (bmp != null) saveBitmapToGallery(context, bmp) else false
            } catch (_: Exception) {
                false
            }
        }
        return false
    }
}
