const { Pool } = require('pg');
require('dotenv').config();

let pool = null;
let isPostgresReady = false;

// In-memory fallback store if database is not yet provisioned
const memoryStore = {
  users: [],
  conversations: [],
  messages: [],
  images: [],
  imageRequests: [],
  userUsage: [],
  subscriptions: [],
  usageEvents: [],
  giftCodes: [
    { id: 1, code: 'BIGI2026', plan_id: 'BUY_YEARS', duration_days: 365, max_uses: 1000, used_count: 0, is_active: true },
    { id: 2, code: 'GIFT30', plan_id: 'BUY_MONTH', duration_days: 30, max_uses: 1000, used_count: 0, is_active: true },
    { id: 3, code: 'PROFREE', plan_id: 'BUY_MONTH', duration_days: 30, max_uses: 1000, used_count: 0, is_active: true },
    { id: 4, code: 'WELCOME', plan_id: 'BUY_MONTH', duration_days: 30, max_uses: 1000, used_count: 0, is_active: true }
  ],
  giftCodeRedemptions: [],
  nextUserId: 1,
  nextConvId: 1,
  nextMsgId: 1,
  nextImageId: 1,
  nextUsageId: 1,
  nextSubId: 1,
  nextEventId: 1,
  nextGiftId: 5,
  nextRedemptionId: 1
};

if (process.env.DATABASE_URL) {
  const isRemote = !process.env.DATABASE_URL.includes('localhost') && !process.env.DATABASE_URL.includes('127.0.0.1');
  pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: isRemote ? { rejectUnauthorized: false } : false
  });

  pool.on('error', (err) => {
    console.error('Unexpected error on idle PostgreSQL client:', err.message);
  });
}

async function initDatabase() {
  if (!pool) {
    console.warn('⚠️ DATABASE_URL not detected. Running in in-memory simulation mode.');
    return;
  }

  try {
    const client = await pool.connect();
    console.log('✅ Connected to PostgreSQL on Render successfully.');

    // Initialize core schema tables if they don't exist
    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        name VARCHAR(120) NOT NULL,
        email VARCHAR(255) UNIQUE NOT NULL,
        password_hash VARCHAR(255) NOT NULL,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS conversations (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title VARCHAR(255) DEFAULT 'New Conversation',
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS messages (
        id SERIAL PRIMARY KEY,
        conversation_id INTEGER REFERENCES conversations(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        sender VARCHAR(20) NOT NULL,
        content TEXT NOT NULL,
        image_url TEXT,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS image_requests (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        action_type VARCHAR(30) NOT NULL,
        prompt TEXT,
        input_image_url TEXT,
        result_image_url TEXT,
        result_text TEXT,
        status VARCHAR(30) DEFAULT 'completed',
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS user_usage (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
        chat_count INTEGER DEFAULT 0,
        image_analysis_count INTEGER DEFAULT 0,
        image_generation_count INTEGER DEFAULT 0,
        last_reset_date DATE DEFAULT CURRENT_DATE,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );

      CREATE INDEX IF NOT EXISTS idx_user_usage_user_id ON user_usage(user_id);

      CREATE TABLE IF NOT EXISTS subscriptions (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        plan_id VARCHAR(50) NOT NULL,
        status VARCHAR(50) NOT NULL DEFAULT 'ACTIVE',
        purchase_token TEXT,
        start_date TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        expire_date TIMESTAMP WITH TIME ZONE,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );

      CREATE INDEX IF NOT EXISTS idx_subscriptions_user_id ON subscriptions(user_id);
      CREATE INDEX IF NOT EXISTS idx_subscriptions_token ON subscriptions(purchase_token);

      CREATE TABLE IF NOT EXISTS usage_events (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        event_type VARCHAR(30) NOT NULL,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );

      CREATE INDEX IF NOT EXISTS idx_usage_events_user_type_time ON usage_events(user_id, event_type, created_at DESC);

      CREATE TABLE IF NOT EXISTS gift_codes (
        id SERIAL PRIMARY KEY,
        code VARCHAR(50) UNIQUE NOT NULL,
        plan_id VARCHAR(50) NOT NULL DEFAULT 'BUY_MONTH',
        duration_days INTEGER NOT NULL DEFAULT 30,
        max_uses INTEGER NOT NULL DEFAULT 100,
        used_count INTEGER NOT NULL DEFAULT 0,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        expires_at TIMESTAMP WITH TIME ZONE,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );

      CREATE INDEX IF NOT EXISTS idx_gift_codes_code ON gift_codes(code);

      CREATE TABLE IF NOT EXISTS gift_code_redemptions (
        id SERIAL PRIMARY KEY,
        code_id INTEGER NOT NULL REFERENCES gift_codes(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        redeemed_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(code_id, user_id)
      );

      CREATE INDEX IF NOT EXISTS idx_gift_redemptions_user_code ON gift_code_redemptions(user_id, code_id);

      -- Images Table for 24-Hour Auto-Purge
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

      -- Safe Migrations for Chat History, Auto-Deletion & Expiry
      ALTER TABLE conversations ADD COLUMN IF NOT EXISTS last_accessed_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP;
      ALTER TABLE conversations ADD COLUMN IF NOT EXISTS last_activity_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP;
      CREATE INDEX IF NOT EXISTS idx_conversations_last_accessed_at ON conversations(last_accessed_at);
      CREATE INDEX IF NOT EXISTS idx_conversations_last_activity_at ON conversations(last_activity_at);

      ALTER TABLE image_requests ADD COLUMN IF NOT EXISTS expires_at TIMESTAMP WITH TIME ZONE DEFAULT (CURRENT_TIMESTAMP + INTERVAL '24 hours');
      ALTER TABLE messages ADD COLUMN IF NOT EXISTS expires_at TIMESTAMP WITH TIME ZONE;
      ALTER TABLE messages ADD COLUMN IF NOT EXISTS chat_id INTEGER;
      ALTER TABLE messages ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP WITH TIME ZONE;
      ALTER TABLE conversations ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP WITH TIME ZONE;
      CREATE INDEX IF NOT EXISTS idx_conversations_deleted_at ON conversations(deleted_at);
      CREATE INDEX IF NOT EXISTS idx_messages_chat_id ON messages(chat_id);

      -- Safe migration for 3 independent usage counters and gift codes
      ALTER TABLE user_usage ADD COLUMN IF NOT EXISTS image_generation_count INTEGER DEFAULT 0;

      -- Seed initial gift codes if they don't exist
      INSERT INTO gift_codes (code, plan_id, duration_days, max_uses)
      VALUES 
        ('BIGI2026', 'BUY_YEARS', 365, 1000),
        ('GIFT30', 'BUY_MONTH', 30, 1000),
        ('PROFREE', 'BUY_MONTH', 30, 1000),
        ('WELCOME', 'BUY_MONTH', 30, 1000)
      ON CONFLICT (code) DO NOTHING;

      -- Compatibility view: chats alias for active conversations
      CREATE OR REPLACE VIEW chats AS SELECT * FROM conversations WHERE deleted_at IS NULL;
    `);

    client.release();
    isPostgresReady = true;
    console.log('✅ PostgreSQL tables verified and ready.');
  } catch (err) {
    console.error('⚠️ Could not connect to PostgreSQL:', err.message);
    console.warn('Falling back to in-memory store.');
    isPostgresReady = false;
  }
}

// Unified Database Helpers
const db = {
  isReady: () => isPostgresReady,

  async findUserByEmail(email) {
    const cleanEmail = email.toLowerCase().trim();
    if (isPostgresReady && pool) {
      const res = await pool.query('SELECT * FROM users WHERE email = $1 LIMIT 1', [cleanEmail]);
      return res.rows[0] || null;
    }
    return memoryStore.users.find((u) => u.email === cleanEmail) || null;
  },

  async findUserById(id) {
    if (isPostgresReady && pool) {
      const res = await pool.query('SELECT id, name, email, created_at FROM users WHERE id = $1 LIMIT 1', [id]);
      return res.rows[0] || null;
    }
    const user = memoryStore.users.find((u) => u.id === Number(id));
    if (!user) return null;
    return { id: user.id, name: user.name, email: user.email, created_at: user.created_at };
  },

  async createUser({ name, email, password_hash }) {
    const cleanEmail = email.toLowerCase().trim();
    if (isPostgresReady && pool) {
      const res = await pool.query(
        'INSERT INTO users (name, email, password_hash) VALUES ($1, $2, $3) RETURNING id, name, email, created_at',
        [name.trim(), cleanEmail, password_hash]
      );
      return res.rows[0];
    }
    const newUser = {
      id: memoryStore.nextUserId++,
      name: name.trim(),
      email: cleanEmail,
      password_hash,
      created_at: new Date().toISOString()
    };
    memoryStore.users.push(newUser);
    return { id: newUser.id, name: newUser.name, email: newUser.email, created_at: newUser.created_at };
  },

  async saveMessage({ conversation_id, chat_id, user_id, sender, role, content, image_url }) {
    const finalConvId = conversation_id || chat_id || null;
    const finalSender = sender || role || 'user';
    if (isPostgresReady && pool) {
      const res = await pool.query(
        'INSERT INTO messages (conversation_id, chat_id, user_id, sender, content, image_url) VALUES ($1, $1, $2, $3, $4, $5) RETURNING *',
        [finalConvId, user_id, finalSender, content, image_url || null]
      );
      const row = res.rows[0];
      return row ? { ...row, role: row.sender, chat_id: row.conversation_id } : row;
    }
    const msg = {
      id: memoryStore.nextMsgId++,
      conversation_id: finalConvId,
      chat_id: finalConvId,
      user_id,
      sender: finalSender,
      role: finalSender,
      content,
      image_url: image_url || null,
      created_at: new Date().toISOString()
    };
    memoryStore.messages.push(msg);
    return msg;
  },

  async createConversation(userId, title = 'گفتگوی جدید') {
    const uid = Number(userId);
    if (isPostgresReady && pool) {
      const res = await pool.query(
        'INSERT INTO conversations (user_id, title, last_accessed_at, last_activity_at) VALUES ($1, $2, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP) RETURNING *',
        [uid, title]
      );
      return res.rows[0];
    }
    const conv = {
      id: memoryStore.nextConvId++,
      user_id: uid,
      title,
      last_accessed_at: new Date().toISOString(),
      last_activity_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };
    memoryStore.conversations.push(conv);
    return conv;
  },

  async getConversations(userId) {
    const uid = Number(userId);
    await this.cleanupExpiredConversations(48);
    if (isPostgresReady && pool) {
      // Touch user conversations access time when history is viewed
      await pool.query(
        'UPDATE conversations SET last_accessed_at = CURRENT_TIMESTAMP WHERE user_id = $1 AND (deleted_at IS NULL)',
        [uid]
      );
      const res = await pool.query(
        `SELECT id, user_id, title, 
                COALESCE(last_accessed_at, last_activity_at, updated_at, created_at) AS last_accessed_at,
                COALESCE(last_activity_at, updated_at, created_at) AS last_activity_at, 
                created_at, updated_at 
         FROM conversations 
         WHERE user_id = $1 AND (deleted_at IS NULL)
         ORDER BY COALESCE(last_activity_at, updated_at, created_at) DESC`,
        [uid]
      );
      return res.rows;
    }
    const cutoff = Date.now() - (48 * 60 * 60 * 1000);
    const userConvs = memoryStore.conversations.filter(c => c.user_id === uid && !c.deleted_at && new Date(c.last_accessed_at || c.last_activity_at || c.updated_at || c.created_at).getTime() >= cutoff);
    userConvs.forEach(c => { c.last_accessed_at = new Date().toISOString(); });
    return userConvs.sort((a, b) => new Date(b.last_activity_at || b.updated_at || b.created_at).getTime() - new Date(a.last_activity_at || a.updated_at || a.created_at).getTime());
  },

  async getConversationById(convId, userId) {
    const cid = Number(convId);
    const uid = Number(userId);
    if (isPostgresReady && pool) {
      const res = await pool.query(
        `SELECT * FROM conversations 
         WHERE id = $1 AND user_id = $2 AND (deleted_at IS NULL)
           AND COALESCE(last_accessed_at, last_activity_at, updated_at, created_at) >= (CURRENT_TIMESTAMP - INTERVAL '48 hours')
         LIMIT 1`,
        [cid, uid]
      );
      if (res.rows.length === 0) return null;
      await pool.query(
        'UPDATE conversations SET last_accessed_at = CURRENT_TIMESTAMP, last_activity_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = $1',
        [cid]
      );
      return res.rows[0];
    }
    const cutoff = Date.now() - (48 * 60 * 60 * 1000);
    const conv = memoryStore.conversations.find(c => c.id === cid && c.user_id === uid && !c.deleted_at && new Date(c.last_accessed_at || c.last_activity_at || c.updated_at || c.created_at).getTime() >= cutoff);
    if (conv) {
      conv.last_accessed_at = new Date().toISOString();
      conv.last_activity_at = new Date().toISOString();
      conv.updated_at = new Date().toISOString();
    }
    return conv || null;
  },

  async touchConversation(convId) {
    const cid = Number(convId);
    if (!cid) return;
    if (isPostgresReady && pool) {
      await pool.query(
        'UPDATE conversations SET last_accessed_at = CURRENT_TIMESTAMP, last_activity_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND (deleted_at IS NULL)',
        [cid]
      );
      return;
    }
    const conv = memoryStore.conversations.find(c => c.id === cid && !c.deleted_at);
    if (conv) {
      conv.last_accessed_at = new Date().toISOString();
      conv.last_activity_at = new Date().toISOString();
      conv.updated_at = new Date().toISOString();
    }
  },

  async deleteConversation(convId, userId) {
    const cid = Number(convId);
    const uid = Number(userId);
    if (isPostgresReady && pool) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        // Delete related images safely
        try {
          await client.query('DELETE FROM images WHERE chat_id = $1', [cid]);
        } catch (_) {}
        // Delete related messages (both conversation_id and chat_id)
        await client.query('DELETE FROM messages WHERE conversation_id = $1 OR chat_id = $1', [cid]);
        // Soft delete mark for views / queries checking deleted_at
        try {
          await client.query('UPDATE conversations SET deleted_at = CURRENT_TIMESTAMP WHERE id = $1 AND user_id = $2', [cid, uid]);
        } catch (_) {}
        try {
          await client.query('UPDATE chats SET deleted_at = CURRENT_TIMESTAMP WHERE id = $1 AND user_id = $2', [cid, uid]);
        } catch (_) {}
        // Hard delete conversation record from PostgreSQL (conversations and chats)
        let rowCount = 0;
        try {
          const res = await client.query('DELETE FROM conversations WHERE id = $1 AND user_id = $2 RETURNING id', [cid, uid]);
          rowCount += res.rowCount || 0;
        } catch (_) {}
        try {
          const resChats = await client.query('DELETE FROM chats WHERE id = $1 AND user_id = $2 RETURNING id', [cid, uid]);
          rowCount += resChats.rowCount || 0;
        } catch (_) {}
        await client.query('COMMIT');
        return rowCount > 0;
      } catch (err) {
        await client.query('ROLLBACK');
        console.error('Error in deleteConversation transaction:', err);
        throw err;
      } finally {
        client.release();
      }
    }
    const idx = memoryStore.conversations.findIndex(c => c.id === cid && c.user_id === uid);
    if (idx !== -1) {
      memoryStore.conversations.splice(idx, 1);
      memoryStore.messages = (memoryStore.messages || []).filter(m => m.conversation_id !== cid && m.chat_id !== cid);
      memoryStore.images = (memoryStore.images || []).filter(img => img.chat_id !== cid);
      return true;
    }
    return false;
  },

  async cleanupExpiredConversations(hours = 48) {
    if (isPostgresReady && pool) {
      // 1. Delete associated images and messages before deleting conversations to avoid orphan records
      await pool.query(
        `DELETE FROM images 
         WHERE chat_id IN (
           SELECT id FROM conversations 
           WHERE COALESCE(last_accessed_at, last_activity_at, updated_at, created_at) < (CURRENT_TIMESTAMP - ($1 || ' hours')::interval)
         )`,
        [hours]
      );
      await pool.query(
        `DELETE FROM messages 
         WHERE conversation_id IN (
           SELECT id FROM conversations 
           WHERE COALESCE(last_accessed_at, last_activity_at, updated_at, created_at) < (CURRENT_TIMESTAMP - ($1 || ' hours')::interval)
         )`,
        [hours]
      );
      // 2. Delete conversations (never touches users or subscriptions!)
      const res = await pool.query(
        `DELETE FROM conversations 
         WHERE COALESCE(last_accessed_at, last_activity_at, updated_at, created_at) < (CURRENT_TIMESTAMP - ($1 || ' hours')::interval)
         RETURNING id`,
        [hours]
      );
      return res.rowCount || 0;
    }
    const cutoff = Date.now() - (hours * 60 * 60 * 1000);
    const expiredIds = new Set();
    memoryStore.conversations = memoryStore.conversations.filter(c => {
      const time = new Date(c.last_accessed_at || c.last_activity_at || c.updated_at || c.created_at).getTime();
      if (time < cutoff) {
        expiredIds.add(c.id);
        return false;
      }
      return true;
    });
    memoryStore.messages = memoryStore.messages.filter(m => !expiredIds.has(m.conversation_id));
    memoryStore.images = memoryStore.images.filter(img => !expiredIds.has(img.chat_id));
    return expiredIds.size;
  },

  async cleanupExpiredImages(hours = 24) {
    if (isPostgresReady && pool) {
      // Delete expired images table records (Storage/Base64)
      const imgRes = await pool.query(
        `DELETE FROM images 
         WHERE created_at < (CURRENT_TIMESTAMP - ($1 || ' hours')::interval)
            OR (expires_at IS NOT NULL AND expires_at < CURRENT_TIMESTAMP)
         RETURNING id`,
        [hours]
      );
      // Delete expired legacy image_requests records
      await pool.query(
        `DELETE FROM image_requests 
         WHERE created_at < (CURRENT_TIMESTAMP - ($1 || ' hours')::interval)`,
        [hours]
      );
      // Clear image_url from messages older than 24 hours
      await pool.query(
        `UPDATE messages 
         SET image_url = NULL 
         WHERE image_url IS NOT NULL 
           AND created_at < (CURRENT_TIMESTAMP - ($1 || ' hours')::interval)`,
        [hours]
      );
      return imgRes.rowCount || 0;
    }
    const cutoff = Date.now() - (hours * 60 * 60 * 1000);
    const beforeCount = memoryStore.images.length;
    memoryStore.images = memoryStore.images.filter(img => {
      const isExpired = img.expires_at ? new Date(img.expires_at).getTime() < Date.now() : false;
      return new Date(img.created_at).getTime() >= cutoff && !isExpired;
    });
    memoryStore.imageRequests = memoryStore.imageRequests.filter(r => new Date(r.created_at).getTime() >= cutoff);
    memoryStore.messages.forEach(m => {
      if (m.image_url && new Date(m.created_at).getTime() < cutoff) {
        m.image_url = null;
      }
    });
    return beforeCount - memoryStore.images.length;
  },

  async saveImageRecord({ user_id, chat_id = null, image_data, mime_type = 'image/jpeg', storage_type = 'base64' }) {
    const uid = Number(user_id);
    const cid = chat_id ? Number(chat_id) : null;
    if (isPostgresReady && pool) {
      const res = await pool.query(
        `INSERT INTO images (user_id, chat_id, image_data, mime_type, storage_type, created_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP, (CURRENT_TIMESTAMP + INTERVAL '24 hours'))
         RETURNING id, user_id, chat_id, mime_type, storage_type, created_at, expires_at`,
        [uid, cid, image_data, mime_type, storage_type]
      );
      return res.rows[0];
    }
    const record = {
      id: memoryStore.nextImageId++,
      user_id: uid,
      chat_id: cid,
      image_data,
      mime_type,
      storage_type,
      created_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
    };
    memoryStore.images.push(record);
    return record;
  },

  async getMessagesByConversation(convId, userId) {
    const cid = Number(convId);
    const uid = Number(userId);
    // Cleanup expired before fetching messages
    await this.cleanupExpiredImages(24);
    if (isPostgresReady && pool) {
      const res = await pool.query(
        `SELECT m.id, m.conversation_id, COALESCE(m.chat_id, m.conversation_id) AS chat_id, m.user_id,
                m.sender, m.sender AS role, m.content, m.image_url, m.created_at
         FROM messages m
         JOIN conversations c ON (m.conversation_id = c.id OR m.chat_id = c.id)
         WHERE (m.conversation_id = $1 OR m.chat_id = $1) AND c.user_id = $2
           AND (c.deleted_at IS NULL)
           AND COALESCE(c.last_accessed_at, c.last_activity_at, c.updated_at, c.created_at) >= (CURRENT_TIMESTAMP - INTERVAL '48 hours')
         ORDER BY m.created_at ASC`,
        [cid, uid]
      );
      return res.rows;
    }
    const cutoff = Date.now() - (48 * 60 * 60 * 1000);
    const conv = memoryStore.conversations.find(c => c.id === cid && c.user_id === uid && !c.deleted_at);
    if (!conv || new Date(conv.last_accessed_at || conv.last_activity_at || conv.updated_at || conv.created_at).getTime() < cutoff) {
      return [];
    }
    return memoryStore.messages
      .filter((m) => (m.conversation_id === cid || m.chat_id === cid))
      .map(m => ({ ...m, role: m.role || m.sender, chat_id: m.conversation_id || m.chat_id }));
  },

  // --- Phase 5: Usage & Subscription Helpers ---
  async getOrResetDailyUsage(userId) {
    const uid = Number(userId);
    const today = new Date().toISOString().split('T')[0];
    if (isPostgresReady && pool) {
      const res = await pool.query(
        `INSERT INTO user_usage (user_id, chat_count, image_analysis_count, image_generation_count, last_reset_date, created_at, updated_at)
         VALUES ($1, 0, 0, 0, CURRENT_DATE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
         ON CONFLICT (user_id) DO UPDATE
           SET chat_count = CASE WHEN user_usage.last_reset_date < CURRENT_DATE THEN 0 ELSE user_usage.chat_count END,
               image_analysis_count = CASE WHEN user_usage.last_reset_date < CURRENT_DATE THEN 0 ELSE user_usage.image_analysis_count END,
               image_generation_count = CASE WHEN user_usage.last_reset_date < CURRENT_DATE THEN 0 ELSE COALESCE(user_usage.image_generation_count, 0) END,
               last_reset_date = CASE WHEN user_usage.last_reset_date < CURRENT_DATE THEN CURRENT_DATE ELSE user_usage.last_reset_date END,
               updated_at = CURRENT_TIMESTAMP
         RETURNING id, user_id, chat_count, image_analysis_count, COALESCE(image_generation_count, 0) AS image_generation_count, last_reset_date`,
        [uid]
      );
      return res.rows[0];
    }
    let usage = memoryStore.userUsage.find(u => u.user_id === uid);
    if (!usage) {
      usage = {
        id: memoryStore.nextUsageId++,
        user_id: uid,
        chat_count: 0,
        image_analysis_count: 0,
        image_generation_count: 0,
        last_reset_date: today,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      };
      memoryStore.userUsage.push(usage);
      return { ...usage };
    }
    if (usage.last_reset_date !== today) {
      usage.chat_count = 0;
      usage.image_analysis_count = 0;
      usage.image_generation_count = 0;
      usage.last_reset_date = today;
      usage.updated_at = new Date().toISOString();
    }
    if (usage.image_generation_count === undefined) {
      usage.image_generation_count = 0;
    }
    return { ...usage };
  },

  async incrementDailyUsage(userId, eventType = 'chat') {
    const uid = Number(userId);
    const today = new Date().toISOString().split('T')[0];
    await this.getOrResetDailyUsage(uid);

    let column = 'chat_count';
    let normalizedEvent = eventType;
    if (eventType === 'image_generation') {
      column = 'image_generation_count';
      normalizedEvent = 'image_generation';
    } else if (eventType === 'image_analysis' || eventType === 'image') {
      column = 'image_analysis_count';
      normalizedEvent = 'image_analysis';
    } else {
      column = 'chat_count';
      normalizedEvent = 'chat';
    }

    if (isPostgresReady && pool) {
      const res = await pool.query(
        `UPDATE user_usage
         SET ${column} = COALESCE(${column}, 0) + 1,
             updated_at = CURRENT_TIMESTAMP
         WHERE user_id = $1
         RETURNING id, user_id, chat_count, image_analysis_count, COALESCE(image_generation_count, 0) AS image_generation_count, last_reset_date`,
        [uid]
      );
      await pool.query(
        `INSERT INTO usage_events (user_id, event_type, created_at) VALUES ($1, $2, CURRENT_TIMESTAMP)`,
        [uid, normalizedEvent]
      );
      return res.rows[0];
    }

    const usage = memoryStore.userUsage.find(u => u.user_id === uid);
    if (usage) {
      if (normalizedEvent === 'image_generation') {
        usage.image_generation_count = (usage.image_generation_count || 0) + 1;
      } else if (normalizedEvent === 'image_analysis') {
        usage.image_analysis_count = (usage.image_analysis_count || 0) + 1;
      } else {
        usage.chat_count = (usage.chat_count || 0) + 1;
      }
      usage.updated_at = new Date().toISOString();
    }
    memoryStore.usageEvents.push({
      id: memoryStore.nextEventId++,
      user_id: uid,
      event_type: normalizedEvent,
      created_at: new Date().toISOString()
    });
    return usage ? { ...usage } : null;
  },

  async getUserUsage(userId) {
    const uid = Number(userId);
    if (isPostgresReady && pool) {
      const res = await pool.query(
        'SELECT id, user_id, chat_count, image_analysis_count, COALESCE(image_generation_count, 0) AS image_generation_count, last_reset_date, created_at, updated_at FROM user_usage WHERE user_id = $1 LIMIT 1',
        [uid]
      );
      return res.rows[0] || null;
    }
    const usage = memoryStore.userUsage.find((u) => u.user_id === uid);
    return usage ? { ...usage } : null;
  },

  async createUserUsage(userId, { chat_count = 0, image_analysis_count = 0, last_reset_date = new Date().toISOString().split('T')[0] } = {}) {
    const uid = Number(userId);
    if (isPostgresReady && pool) {
      const res = await pool.query(
        `INSERT INTO user_usage (user_id, chat_count, image_analysis_count, last_reset_date, created_at, updated_at)
         VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
         ON CONFLICT (user_id) DO UPDATE SET updated_at = CURRENT_TIMESTAMP
         RETURNING id, user_id, chat_count, image_analysis_count, last_reset_date, created_at, updated_at`,
        [uid, chat_count, image_analysis_count, last_reset_date]
      );
      return res.rows[0];
    }
    let existing = memoryStore.userUsage.find((u) => u.user_id === uid);
    if (existing) {
      existing.updated_at = new Date().toISOString();
      return { ...existing };
    }
    const newUsage = {
      id: memoryStore.nextUsageId++,
      user_id: uid,
      chat_count,
      image_analysis_count,
      last_reset_date,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };
    memoryStore.userUsage.push(newUsage);
    return { ...newUsage };
  },

  async resetUserUsage(userId, resetDate = new Date().toISOString().split('T')[0]) {
    const uid = Number(userId);
    if (isPostgresReady && pool) {
      const res = await pool.query(
        `UPDATE user_usage 
         SET chat_count = 0, image_analysis_count = 0, last_reset_date = $2, updated_at = CURRENT_TIMESTAMP
         WHERE user_id = $1
         RETURNING id, user_id, chat_count, image_analysis_count, last_reset_date, created_at, updated_at`,
        [uid, resetDate]
      );
      return res.rows[0] || null;
    }
    const existing = memoryStore.userUsage.find((u) => u.user_id === uid);
    if (existing) {
      existing.chat_count = 0;
      existing.image_analysis_count = 0;
      existing.last_reset_date = resetDate;
      existing.updated_at = new Date().toISOString();
      return { ...existing };
    }
    return this.createUserUsage(uid, { chat_count: 0, image_analysis_count: 0, last_reset_date: resetDate });
  },

  async incrementChatCount(userId) {
    const uid = Number(userId);
    if (isPostgresReady && pool) {
      const res = await pool.query(
        `UPDATE user_usage 
         SET chat_count = chat_count + 1, updated_at = CURRENT_TIMESTAMP
         WHERE user_id = $1
         RETURNING id, user_id, chat_count, image_analysis_count, last_reset_date, created_at, updated_at`,
        [uid]
      );
      return res.rows[0] || null;
    }
    const existing = memoryStore.userUsage.find((u) => u.user_id === uid);
    if (existing) {
      existing.chat_count = (existing.chat_count || 0) + 1;
      existing.updated_at = new Date().toISOString();
      return { ...existing };
    }
    return this.createUserUsage(uid, { chat_count: 1 });
  },

  async incrementImageCount(userId) {
    const uid = Number(userId);
    if (isPostgresReady && pool) {
      const res = await pool.query(
        `UPDATE user_usage 
         SET image_analysis_count = image_analysis_count + 1, updated_at = CURRENT_TIMESTAMP
         WHERE user_id = $1
         RETURNING id, user_id, chat_count, image_analysis_count, last_reset_date, created_at, updated_at`,
        [uid]
      );
      return res.rows[0] || null;
    }
    const existing = memoryStore.userUsage.find((u) => u.user_id === uid);
    if (existing) {
      existing.image_analysis_count = (existing.image_analysis_count || 0) + 1;
      existing.updated_at = new Date().toISOString();
      return { ...existing };
    }
    return this.createUserUsage(uid, { image_analysis_count: 1 });
  },

  async getUserSubscription(userId) {
    const uid = Number(userId);
    if (isPostgresReady && pool) {
      const res = await pool.query(
        `SELECT id, user_id, plan_id, status, purchase_token, start_date, expire_date, created_at, updated_at
         FROM subscriptions 
         WHERE user_id = $1 AND status = 'ACTIVE'
         ORDER BY id DESC LIMIT 1`,
        [uid]
      );
      return res.rows[0] || null;
    }
    const activeSub = memoryStore.subscriptions
      .slice()
      .reverse()
      .find((s) => s.user_id === uid && s.status === 'ACTIVE');
    return activeSub ? { ...activeSub } : null;
  },

  async createSubscription({ user_id, plan_id, status = 'ACTIVE', purchase_token = null, start_date = new Date().toISOString(), expire_date = null }) {
    const uid = Number(user_id);
    if (isPostgresReady && pool) {
      const res = await pool.query(
        `INSERT INTO subscriptions (user_id, plan_id, status, purchase_token, start_date, expire_date, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
         RETURNING id, user_id, plan_id, status, purchase_token, start_date, expire_date, created_at, updated_at`,
        [uid, plan_id, status, purchase_token, start_date, expire_date]
      );
      return res.rows[0];
    }
    const newSub = {
      id: memoryStore.nextSubId++,
      user_id: uid,
      plan_id,
      status,
      purchase_token,
      start_date,
      expire_date,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };
    memoryStore.subscriptions.push(newSub);
    return { ...newSub };
  },

  async updateSubscriptionStatus(subscriptionId, status) {
    const sid = Number(subscriptionId);
    if (isPostgresReady && pool) {
      const res = await pool.query(
        `UPDATE subscriptions 
         SET status = $2, updated_at = CURRENT_TIMESTAMP
         WHERE id = $1
         RETURNING *`,
        [sid, status]
      );
      return res.rows[0] || null;
    }
    const sub = memoryStore.subscriptions.find((s) => s.id === sid);
    if (sub) {
      sub.status = status;
      sub.updated_at = new Date().toISOString();
      return { ...sub };
    }
    return null;
  },

  async getSubscriptionByToken(purchaseToken) {
    if (!purchaseToken) return null;
    if (isPostgresReady && pool) {
      const res = await pool.query(
        `SELECT id, user_id, plan_id, status, purchase_token, start_date, expire_date, created_at, updated_at
         FROM subscriptions 
         WHERE purchase_token = $1
         LIMIT 1`,
        [purchaseToken]
      );
      return res.rows[0] || null;
    }
    const found = memoryStore.subscriptions.find((s) => s.purchase_token === purchaseToken);
    return found ? { ...found } : null;
  },

  // --- Phase 7: Rolling 24-Hour Usage Events Methods ---
  async recordUsageEvent(userId, eventType) {
    const uid = Number(userId);
    if (isPostgresReady && pool) {
      const res = await pool.query(
        `INSERT INTO usage_events (user_id, event_type, created_at)
         VALUES ($1, $2, CURRENT_TIMESTAMP)
         RETURNING id, user_id, event_type, created_at`,
        [uid, eventType]
      );
      return res.rows[0];
    }
    const event = {
      id: memoryStore.nextEventId++,
      user_id: uid,
      event_type: eventType,
      created_at: new Date().toISOString()
    };
    memoryStore.usageEvents.push(event);
    return event;
  },

  async getRollingUsageCount(userId, eventType, windowHours = 24) {
    const uid = Number(userId);
    const eventTypes = (eventType === 'image_analysis' || eventType === 'image')
      ? ['image_analysis', 'image']
      : [eventType];

    if (isPostgresReady && pool) {
      const res = await pool.query(
        `SELECT COUNT(*)::int AS count 
         FROM usage_events 
         WHERE user_id = $1 
           AND event_type = ANY($2::varchar[])
           AND created_at >= (CURRENT_TIMESTAMP - ($3 || ' hours')::interval)`,
        [uid, eventTypes, windowHours]
      );
      return (res.rows[0] && res.rows[0].count) || 0;
    }

    const cutoff = Date.now() - (windowHours * 60 * 60 * 1000);
    const count = memoryStore.usageEvents.filter((ev) => {
      if (ev.user_id !== uid || !eventTypes.includes(ev.event_type)) return false;
      const evTime = new Date(ev.created_at).getTime();
      return evTime >= cutoff;
    }).length;
    return count;
  },

  /**
   * Atomic check and reserve for rolling 24h limit.
   * Ensures concurrent requests cannot bypass the limit.
   */
  async checkAndReserveUsage(userId, eventType, limit, windowHours = 24) {
    const uid = Number(userId);
    const normalizedEvent = (eventType === 'image') ? 'image_analysis' : eventType;
    const eventTypes = (normalizedEvent === 'image_analysis') ? ['image_analysis', 'image'] : [normalizedEvent];
    const typeInt = normalizedEvent === 'chat' ? 1 : (normalizedEvent === 'image_analysis' ? 2 : 3);

    if (isPostgresReady && pool) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        // Advisory lock on (user_id, event_type) to serialize check-and-insert per user & type
        const lockId = ((uid & 0xFFFF) << 16) | typeInt;
        await client.query('SELECT pg_advisory_xact_lock($1)', [lockId]);

        const res = await client.query(
          `SELECT COUNT(*)::int AS count 
           FROM usage_events 
           WHERE user_id = $1 
             AND event_type = ANY($2::varchar[])
             AND created_at >= (CURRENT_TIMESTAMP - ($3 || ' hours')::interval)`,
          [uid, eventTypes, windowHours]
        );
        const currentCount = (res.rows[0] && res.rows[0].count) || 0;

        if (currentCount >= limit) {
          await client.query('ROLLBACK');
          return { allowed: false, currentCount, remaining: 0 };
        }

        await client.query(
          `INSERT INTO usage_events (user_id, event_type, created_at)
           VALUES ($1, $2, CURRENT_TIMESTAMP)`,
          [uid, normalizedEvent]
        );

        await client.query('COMMIT');
        return { allowed: true, currentCount: currentCount + 1, remaining: Math.max(0, limit - (currentCount + 1)) };
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    }

    // In-Memory atomic check and insert (synchronous block in single-threaded event loop)
    const cutoff = Date.now() - (windowHours * 60 * 60 * 1000);
    const currentCount = memoryStore.usageEvents.filter((ev) => {
      if (ev.user_id !== uid || !eventTypes.includes(ev.event_type)) return false;
      const evTime = new Date(ev.created_at).getTime();
      return evTime >= cutoff;
    }).length;

    if (currentCount >= limit) {
      return { allowed: false, currentCount, remaining: 0 };
    }

    memoryStore.usageEvents.push({
      id: memoryStore.nextEventId++,
      user_id: uid,
      event_type: normalizedEvent,
      created_at: new Date().toISOString()
    });

    return { allowed: true, currentCount: currentCount + 1, remaining: Math.max(0, limit - (currentCount + 1)) };
  },

  async getOldestUsageEventInWindow(userId, eventType, windowHours = 24) {
    const uid = Number(userId);
    const eventTypes = (eventType === 'image_analysis' || eventType === 'image')
      ? ['image_analysis', 'image']
      : [eventType];

    if (isPostgresReady && pool) {
      const res = await pool.query(
        `SELECT created_at 
         FROM usage_events 
         WHERE user_id = $1 
           AND event_type = ANY($2::varchar[])
           AND created_at >= (CURRENT_TIMESTAMP - ($3 || ' hours')::interval)
         ORDER BY created_at ASC 
         LIMIT 1`,
        [uid, eventTypes, windowHours]
      );
      return (res.rows[0] && res.rows[0].created_at) || null;
    }

    const cutoff = Date.now() - (windowHours * 60 * 60 * 1000);
    const events = memoryStore.usageEvents
      .filter((ev) => ev.user_id === uid && eventTypes.includes(ev.event_type) && new Date(ev.created_at).getTime() >= cutoff)
      .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());

    return events.length > 0 ? events[0].created_at : null;
  },

  // --- Phase 9: Redeem Code Helpers ---
  async findGiftCode(rawCode) {
    if (!rawCode || typeof rawCode !== 'string') return null;
    const cleanCode = rawCode.trim().toUpperCase();
    if (isPostgresReady && pool) {
      const res = await pool.query(
        'SELECT * FROM gift_codes WHERE UPPER(code) = $1 LIMIT 1',
        [cleanCode]
      );
      return res.rows[0] || null;
    }
    const found = memoryStore.giftCodes.find((c) => c.code.toUpperCase() === cleanCode);
    return found ? { ...found } : null;
  },

  async redeemGiftCode(rawCode, userId) {
    const uid = Number(userId);
    if (!rawCode || typeof rawCode !== 'string') {
      return { success: false, error: 'کد هدیه ارسال نشده است.' };
    }
    const code = rawCode.trim().toUpperCase();

    if (isPostgresReady && pool) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const codeRes = await client.query(
          'SELECT * FROM gift_codes WHERE UPPER(code) = $1 FOR UPDATE',
          [code]
        );
        const gift = codeRes.rows[0];
        if (!gift || !gift.is_active) {
          await client.query('ROLLBACK');
          return { success: false, error: 'کد هدیه نامعتبر است یا غیرفعال شده است.' };
        }
        if (gift.expires_at && new Date(gift.expires_at).getTime() < Date.now()) {
          await client.query('ROLLBACK');
          return { success: false, error: 'مهلت استفاده از این کد هدیه به پایان رسیده است.' };
        }
        if (gift.used_count >= gift.max_uses) {
          await client.query('ROLLBACK');
          return { success: false, error: 'ظرفیت استفاده از این کد هدیه تکمیل شده است.' };
        }

        const redRes = await client.query(
          'SELECT id FROM gift_code_redemptions WHERE code_id = $1 AND user_id = $2 LIMIT 1',
          [gift.id, uid]
        );
        if (redRes.rows.length > 0) {
          await client.query('ROLLBACK');
          return { success: false, error: 'شما قبلاً از این کد هدیه استفاده کرده‌اید.' };
        }

        await client.query(
          'UPDATE gift_codes SET used_count = used_count + 1 WHERE id = $1',
          [gift.id]
        );
        await client.query(
          'INSERT INTO gift_code_redemptions (code_id, user_id, redeemed_at) VALUES ($1, $2, CURRENT_TIMESTAMP)',
          [gift.id, uid]
        );

        const durationDays = gift.duration_days || 30;
        const expireDate = new Date(Date.now() + durationDays * 24 * 60 * 60 * 1000).toISOString();
        const subRes = await client.query(
          `INSERT INTO subscriptions (user_id, plan_id, status, purchase_token, start_date, expire_date, created_at, updated_at)
           VALUES ($1, $2, 'ACTIVE', $3, CURRENT_TIMESTAMP, $4, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
           RETURNING *`,
          [uid, gift.plan_id, `GIFT_${code}_${uid}`, expireDate]
        );

        await client.query('COMMIT');
        return {
          success: true,
          plan: gift.plan_id,
          durationDays,
          expireDate,
          subscription: subRes.rows[0]
        };
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    }

    // In-memory fallback
    const gift = memoryStore.giftCodes.find((c) => c.code.toUpperCase() === code);
    if (!gift || !gift.is_active) {
      return { success: false, error: 'کد هدیه نامعتبر است یا غیرفعال شده است.' };
    }
    if (gift.expires_at && new Date(gift.expires_at).getTime() < Date.now()) {
      return { success: false, error: 'مهلت استفاده از این کد هدیه به پایان رسیده است.' };
    }
    if (gift.used_count >= gift.max_uses) {
      return { success: false, error: 'ظرفیت استفاده از این کد هدیه تکمیل شده است.' };
    }
    const already = memoryStore.giftCodeRedemptions.find((r) => r.code_id === gift.id && r.user_id === uid);
    if (already) {
      return { success: false, error: 'شما قبلاً از این کد هدیه استفاده کرده‌اید.' };
    }
    gift.used_count = (gift.used_count || 0) + 1;
    memoryStore.giftCodeRedemptions.push({
      id: memoryStore.nextRedemptionId++,
      code_id: gift.id,
      user_id: uid,
      redeemed_at: new Date().toISOString()
    });
    const durationDays = gift.duration_days || 30;
    const expireDate = new Date(Date.now() + durationDays * 24 * 60 * 60 * 1000).toISOString();
    const sub = {
      id: memoryStore.nextSubId++,
      user_id: uid,
      plan_id: gift.plan_id,
      status: 'ACTIVE',
      purchase_token: `GIFT_${code}_${uid}`,
      start_date: new Date().toISOString(),
      expire_date: expireDate,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };
    memoryStore.subscriptions.push(sub);
    return {
      success: true,
      plan: gift.plan_id,
      durationDays,
      expireDate,
      subscription: sub
    };
  }
};

module.exports = {
  pool,
  initDatabase,
  db
};
