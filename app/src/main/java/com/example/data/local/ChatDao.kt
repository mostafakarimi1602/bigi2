package com.example.data.local

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import kotlinx.coroutines.flow.Flow

@Dao
interface ChatDao {
    @Query("SELECT * FROM local_conversations ORDER BY updatedAt DESC, createdAt DESC")
    fun getAllConversationsFlow(): Flow<List<LocalConversationEntity>>

    @Query("SELECT * FROM local_conversations ORDER BY updatedAt DESC, createdAt DESC")
    suspend fun getAllConversations(): List<LocalConversationEntity>

    @Query("SELECT COUNT(*) FROM local_conversations")
    suspend fun getConversationsCount(): Int

    @Query("SELECT * FROM local_conversations WHERE id = :id LIMIT 1")
    suspend fun getConversationById(id: Int): LocalConversationEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertConversation(conversation: LocalConversationEntity)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertConversations(conversations: List<LocalConversationEntity>)

    @Query("DELETE FROM local_conversations WHERE id = :id")
    suspend fun deleteConversation(id: Int)

    @Query("SELECT * FROM local_messages WHERE conversationId = :convId ORDER BY localId ASC")
    fun getMessagesForConversationFlow(convId: Int): Flow<List<LocalMessageEntity>>

    @Query("SELECT * FROM local_messages WHERE conversationId = :convId ORDER BY localId ASC")
    suspend fun getMessagesForConversation(convId: Int): List<LocalMessageEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertMessage(message: LocalMessageEntity)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertMessages(messages: List<LocalMessageEntity>)

    @Query("DELETE FROM local_messages WHERE conversationId = :convId")
    suspend fun deleteMessagesForConversation(convId: Int)

    @Query("DELETE FROM local_conversations")
    suspend fun clearAllConversations()

    @Query("DELETE FROM local_messages")
    suspend fun clearAllMessages()

    @Query("SELECT id FROM deleted_conversations")
    suspend fun getAllDeletedConversationIds(): List<Int>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertDeletedConversation(deleted: DeletedConversationEntity)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertDeletedConversations(deleted: List<DeletedConversationEntity>)

    @Query("DELETE FROM deleted_conversations WHERE id = :id")
    suspend fun removeDeletedConversationId(id: Int)

    @Query("DELETE FROM deleted_conversations")
    suspend fun clearAllDeletedConversations()
}
