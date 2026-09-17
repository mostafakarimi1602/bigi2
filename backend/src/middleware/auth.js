const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET || 'bigi_gpt_default_jwt_secret_change_in_production';

function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1]; // Bearer <TOKEN>

  if (!token) {
    return res.status(401).json({
      success: false,
      error: 'توکن احراز هویت ارسال نشده است. لطفاً ابتدا وارد حساب کاربری خود شوید.'
    });
  }

  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) {
      return res.status(403).json({
        success: false,
        error: 'نشست کاربری شما نامعتبر یا منقضی شده است. لطفاً دوباره وارد شوید.'
      });
    }
    req.user = user;
    next();
  });
}

function generateToken(payload) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: '30d' });
}

module.exports = {
  authenticateToken,
  generateToken,
  JWT_SECRET
};
