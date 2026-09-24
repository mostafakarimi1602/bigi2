-- Migration 004: Add last_accessed_at to conversations, create images table, and add chats view

-- 1. Ensure conversations table has last_accessed_at and last_activity_at
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS last_accessed_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS last_activity_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP;

CREATE INDEX IF NOT EXISTS idx_conversations_last_accessed_at ON conversations(last_accessed_at);
CREATE INDEX IF NOT EXISTS idx_conversations_last_activity_at ON conversations(last_activity_at);

-- 2. Create images table for 24-hour auto-purge tracking
CREATE TABLE IF NOT EXISTS images (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    chat_id INTEGER REFERENCES conversations(id) ON DELETE CASCADE,
    image_data TEXT,
    mime_type VARCHAR(50) DEFAULT 'image/jpeg',
    storage_type VARCHAR(20) DEFAULT 'base64',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMP WITH TIME ZONE DEFAULT (CURRENT_TIMESTAMP + INTERVAL '24 hours')
);

CREATE INDEX IF NOT EXISTS idx_images_user_id ON images(user_id);
CREATE INDEX IF NOT EXISTS idx_images_chat_id ON images(chat_id);
CREATE INDEX IF NOT EXISTS idx_images_created_at ON images(created_at);
CREATE INDEX IF NOT EXISTS idx_images_expires_at ON images(expires_at);

-- 3. Compatibility view: chats alias for conversations
CREATE OR REPLACE VIEW chats AS SELECT * FROM conversations;
