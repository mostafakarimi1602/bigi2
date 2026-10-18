const express = require('express');
const bcrypt = require('bcryptjs');
const { db } = require('../config/db');
const { generateToken, authenticateToken } = require('../middleware/auth');

const router = express.Router();

// Email validation regex
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// POST /api/auth/register
router.post('/register', async (req, res) => {
  try {
    const rawName = req.body.name || req.body.username || '';
    const name = typeof rawName === 'string' ? rawName.trim() : '';
    const { email, password } = req.body;

    if (!name || name.length < 2) {
      return res.status(400).json({
        success: false,
        error: 'نام کاربر باید حداقل 2 حرف باشد.'
      });
    }

    if (!email || !EMAIL_REGEX.test(email.trim())) {
      return res.status(400).json({
        success: false,
        error: 'لطفاً یک ایمیل معتبر وارد کنید.'
      });
    }

    if (!password || password.length < 6) {
      return res.status(400).json({
        success: false,
        error: 'رمز عبور باید حداقل 6 کاراکتر باشد.'
      });
    }

    const existingUser = await db.findUserByEmail(email);
    if (existingUser) {
      return res.status(409).json({
        success: false,
        error: 'کاربری با این ایمیل قبلاً ثبت‌نام کرده است.'
      });
    }

    // Hash password with salt rounds = 10
    const salt = await bcrypt.genSalt(10);
    const password_hash = await bcrypt.hash(password, salt);

    const newUser = await db.createUser({
      name: name.trim(),
      email: email.trim(),
      password_hash
    });

    const token = generateToken({
      id: newUser.id,
      email: newUser.email,
      name: newUser.name
    });

    return res.status(201).json({
      success: true,
      message: 'ثبت‌نام با موفقیت انجام شد.',
      token,
      user: {
        id: newUser.id,
        name: newUser.name,
        email: newUser.email,
        created_at: newUser.created_at
      }
    });
  } catch (error) {
    console.error('Registration error:', error);
    return res.status(500).json({
      success: false,
      error: 'خطای غیرمنتظره در ثبت‌نام. لطفاً دوباره تلاش کنید.'
    });
  }
});

// POST /api/auth/login
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({
        success: false,
        error: 'لطفاً ایمیل و رمز عبور را وارد نمایید.'
      });
    }

    const user = await db.findUserByEmail(email);
    if (!user) {
      return res.status(401).json({
        success: false,
        error: 'ایمیل یا رمز عبور اشتباه است.'
      });
    }

    const isMatch = await bcrypt.compare(password, user.password_hash);
    if (!isMatch) {
      return res.status(401).json({
        success: false,
        error: 'ایمیل یا رمز عبور اشتباه است.'
      });
    }

    const token = generateToken({
      id: user.id,
      email: user.email,
      name: user.name
    });

    return res.json({
      success: true,
      message: 'ورود موفقیت‌آمیز بود.',
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        created_at: user.created_at
      }
    });
  } catch (error) {
    console.error('Login error:', error);
    return res.status(500).json({
      success: false,
      error: 'خطای سرور هنگام ورود. لطفاً دوباره تلاش کنید.'
    });
  }
});

// GET /api/auth/me
router.get('/me', authenticateToken, async (req, res) => {
  try {
    const user = await db.findUserById(req.user.id);
    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'کاربر یافت نشد.'
      });
    }

    return res.json({
      success: true,
      user
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: 'خطای دریافت اطلاعات کاربر.'
    });
  }
});

// POST /api/auth/logout
router.post('/logout', authenticateToken, (req, res) => {
  return res.json({
    success: true,
    message: 'خروج با موفقیت انجام شد.'
  });
});

module.exports = router;
