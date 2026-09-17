const { Pool } = require('pg');
require('dotenv').config();

let pool = null;
let isPostgresReady = false;

// In-memory fallback store if database is not yet provisioned
const memoryStore = {
  users: [],
  conversations: [],
  messages: [],
  imageRequests: [],
  nextUserId: 1,
  nextConvId: 1,
  nextMsgId: 1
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

  async saveMessage({ conversation_id, user_id, sender, content, image_url }) {
    if (isPostgresReady && pool) {
      const res = await pool.query(
        'INSERT INTO messages (conversation_id, user_id, sender, content, image_url) VALUES ($1, $2, $3, $4, $5) RETURNING *',
        [conversation_id || null, user_id, sender, content, image_url || null]
      );
      return res.rows[0];
    }
    const msg = {
      id: memoryStore.nextMsgId++,
      conversation_id: conversation_id || null,
      user_id,
      sender,
      content,
      image_url: image_url || null,
      created_at: new Date().toISOString()
    };
    memoryStore.messages.push(msg);
    return msg;
  },

  async getMessagesByConversation(convId, userId) {
    if (isPostgresReady && pool) {
      const res = await pool.query(
        'SELECT * FROM messages WHERE conversation_id = $1 AND user_id = $2 ORDER BY created_at ASC',
        [convId, userId]
      );
      return res.rows;
    }
    return memoryStore.messages.filter((m) => m.conversation_id === Number(convId) && m.user_id === Number(userId));
  }
};

module.exports = {
  pool,
  initDatabase,
  db
};
