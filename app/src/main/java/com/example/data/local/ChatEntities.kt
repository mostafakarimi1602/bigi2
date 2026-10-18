package com.example.data.local

import androidx.room.Entity
import androidx.room.PrimaryKey

@Entity(tableName = "conversations")
data class LocalConversationEntity(
    @PrimaryKey val id: Int,
    val title: String,
    val createdAt: String,
    val updatedAt: String
)

@Entity(tableName = "messages")
data class LocalMessageEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val conversationId: Int,
    val sender: String,
    val content: String,
    val imageUrl: String? = null,
    val createdAt: String
)

@Entity(tableName = "deleted_conversations")
data class DeletedConversationEntity(
    @PrimaryKey val id: Int,
    val deletedAt: Long = System.currentTimeMillis()
)
