const express = require('express');
const { db } = require('../config/db');
const { authenticateToken } = require('../middleware/auth');

const router = express.Router();

/**
 * GET /api/conversations
 * Returns active conversations for the authenticated user (< 48 hours inactive).
 */
router.get('/', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const rawConversations = await db.getConversations(userId);
    const mapped = (rawConversations || []).map(c => ({
      id: c.id,
      chat_id: c.id,
      conversation_id: c.id,
      title: c.title,
      last_activity_at: c.last_activity_at,
      created_at: c.created_at,
      updated_at: c.updated_at
    }));
    return res.json({
      success: true,
      conversations: mapped,
      chats: mapped
    });
  } catch (error) {
    console.error('Error fetching conversations:', error);
    return res.status(500).json({
      success: false,
      error: 'خطا در دریافت لیست گفتگوها.'
    });
  }
});

/**
 * POST /api/conversations
 * Creates a new conversation for the authenticated user.
 */
router.post('/', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const title = (req.body.title && req.body.title.trim()) || 'گفتگوی جدید';

    const conv = await db.createConversation(userId, title);
    const convData = conv ? {
      ...conv,
      chat_id: conv.id,
      conversation_id: conv.id
    } : conv;
    return res.status(201).json({
      success: true,
      conversation: convData,
      chat: convData
    });
  } catch (error) {
    console.error('Error creating conversation:', error);
    return res.status(500).json({
      success: false,
      error: 'خطا در ایجاد گفتگوی جدید.'
    });
  }
});

/**
 * GET /api/conversations/:id
 * Fetches messages of a specific conversation owned by the authenticated user.
 * Updates last_activity_at.
 */
router.get('/:id', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const convId = Number(req.params.id);

    if (!convId || isNaN(convId)) {
      return res.status(400).json({
        success: false,
        error: 'شناسه گفتگوی نامعتبر است.'
      });
    }

    const conversation = await db.getConversationById(convId, userId);
    if (!conversation) {
      return res.status(404).json({
        success: false,
        error: 'گفتگوی مورد نظر یافت نشد یا به دلیل عدم فعالیت بیش از 2 روز حذف شده است.'
      });
    }

    const messages = await db.getMessagesByConversation(convId, userId);
    const mappedMessages = (messages || []).map(m => ({
      id: m.id,
      conversation_id: m.conversation_id,
      chat_id: m.conversation_id,
      sender: m.sender || m.role || 'user',
      role: m.role || m.sender || 'user',
      content: m.content || '',
      image_url: m.image_url || null,
      created_at: m.created_at
    }));

    const convData = {
      ...conversation,
      chat_id: conversation.id,
      conversation_id: conversation.id
    };

    return res.json({
      success: true,
      conversation: convData,
      chat: convData,
      messages: mappedMessages
    });
  } catch (error) {
    console.error('Error fetching conversation messages:', error);
    return res.status(500).json({
      success: false,
      error: 'خطا در دریافت پیام‌های گفتگو.'
    });
  }
});

/**
 * DELETE /api/conversations/:id
 * Deletes a conversation and all its messages for the authenticated user.
 */
router.delete('/:id', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const convId = Number(req.params.id);

    console.log(`DELETE_CONVERSATION_REQUEST_RECEIVED=${convId}`);
    console.log(`USER_ID=${userId}`);
    console.log(`CONVERSATION_ID=${convId}`);

    console.log(`BIGI_DELETE_DEBUG DELETE_CLICKED_ID=${convId}`);
    console.log(`BIGI_DELETE_DEBUG DELETE_CHAT_ID=${convId}`);
    console.log(`BIGI_DELETE_DEBUG DELETE_CONVERSATION_ID=${convId}`);
    console.log(`BIGI_DELETE_DEBUG DELETE_REQUEST_ID=${convId}`);

    if (!convId || isNaN(convId)) {
      console.log(`BIGI_DELETE_DEBUG DELETE_HTTP_STATUS=400`);
      console.log(`BIGI_DELETE_DEBUG DELETE_SERVER_RESULT=false`);
      return res.status(400).json({
        success: false,
        deleted: false,
        error: 'شناسه گفتگوی نامعتبر است.'
      });
    }

    const deleted = await db.deleteConversation(convId, userId);
    console.log(`BIGI_DELETE_DEBUG DELETE_DATABASE_RESULT=${deleted}`);
    console.log(`BIGI_DELETE_DEBUG DELETE_HTTP_STATUS=${deleted ? 200 : 404}`);
    console.log(`BIGI_DELETE_DEBUG DELETE_SERVER_RESULT=${Boolean(deleted)}`);

    if (!deleted) {
      return res.status(404).json({
        success: false,
        deleted: false,
        error: 'گفتگو یافت نشد یا متعلق به کاربر دیگری است.'
      });
    }

    return res.status(200).json({
      success: true,
      deleted: true,
      message: 'گفتگو با موفقیت حذف گردید.'
    });
  } catch (error) {
    console.error('Error deleting conversation:', error);
    return res.status(500).json({
      success: false,
      deleted: false,
      error: 'خطا در حذف گفتگو.'
    });
  }
});

/**
 * POST /api/conversations/:id/delete
 * Fallback route for deletion
 */
router.post('/:id/delete', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const convId = Number(req.params.id);

    console.log(`DELETE_CONVERSATION_REQUEST_RECEIVED=${convId}`);
    console.log(`USER_ID=${userId}`);
    console.log(`CONVERSATION_ID=${convId}`);

    const deleted = await db.deleteConversation(convId, userId);
    return res.status(200).json({
      success: true,
      deleted: Boolean(deleted),
      message: 'گفتگو با موفقیت حذف گردید.'
    });
  } catch (error) {
    return res.status(500).json({ success: false, error: 'خطا در حذف گفتگو.' });
  }
});

module.exports = router;
