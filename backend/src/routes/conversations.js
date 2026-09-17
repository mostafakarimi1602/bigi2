const express = require('express');
const { pool, db } = require('../config/db');
const { authenticateToken } = require('../middleware/auth');

const router = express.Router();

// GET /api/conversations
router.get('/', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    if (db.isReady() && pool) {
      const result = await pool.query(
        'SELECT * FROM conversations WHERE user_id = $1 ORDER BY updated_at DESC',
        [userId]
      );
      return res.json({ success: true, conversations: result.rows });
    }
    return res.json({ success: true, conversations: [] });
  } catch (error) {
    return res.status(500).json({ success: false, error: 'خطا در دریافت لیست گفتگوها.' });
  }
});

// POST /api/conversations
router.post('/', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const title = req.body.title || 'گفتگوی جدید';

    if (db.isReady() && pool) {
      const result = await pool.query(
        'INSERT INTO conversations (user_id, title) VALUES ($1, $2) RETURNING *',
        [userId, title]
      );
      return res.status(201).json({ success: true, conversation: result.rows[0] });
    }

    return res.status(201).json({
      success: true,
      conversation: { id: Date.now(), user_id: userId, title, created_at: new Date().toISOString() }
    });
  } catch (error) {
    return res.status(500).json({ success: false, error: 'خطا در ایجاد گفتگوی جدید.' });
  }
});

// GET /api/conversations/:id
router.get('/:id', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const convId = req.params.id;

    const messages = await db.getMessagesByConversation(convId, userId);
    return res.json({ success: true, messages });
  } catch (error) {
    return res.status(500).json({ success: false, error: 'خطا در دریافت پیام‌ها.' });
  }
});

module.exports = router;
