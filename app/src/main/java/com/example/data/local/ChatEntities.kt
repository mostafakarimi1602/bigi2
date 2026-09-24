package com.example.data.local

import androidx.room.Entity
import androidx.room.PrimaryKey

@Entity(tableName = "local_conversations")
data class LocalConversationEntity(
    @PrimaryKey val id: Int,
    val title: String,
    val createdAt: String,
    val updatedAt: String
)

@Entity(tableName = "local_messages")
data class LocalMessageEntity(
    @PrimaryKey(autoGenerate = true) val localId: Long = 0,
    val remoteId: Int? = null,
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

