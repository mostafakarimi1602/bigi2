require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const { initDatabase } = require('./config/db');
const { startCleanupCron } = require('./services/cleanupService');

const authRoutes = require('./routes/auth');
const chatRoutes = require('./routes/chat');
const imagesRoutes = require('./routes/images');
const conversationsRoutes = require('./routes/conversations');
const subscriptionRoutes = require('./routes/subscription');
const cloudflareRoutes = require('./routes/cloudflare');

const app = express();
const PORT = process.env.PORT || 5000;

// Security & Utility Middlewares
app.use(helmet());
app.use(cors({ origin: '*' })); // Permissive CORS for Android HTTP client
app.use(morgan('combined'));
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true, limit: '25mb' }));

// Health Check
const healthHandler = (req, res) => {
  const { db } = require('./config/db');
  res.json({
    status: 'ok',
    app: 'BIGI GPT Backend',
    version: '1.0.0',
    timestamp: new Date().toISOString(),
    database: {
      connected: db.isReady(),
      type: db.isReady() ? 'PostgreSQL (Render)' : 'In-Memory (Fallback)'
    },
    groqConfigured: Boolean(process.env.GROQ_API_KEY && !process.env.GROQ_API_KEY.includes('your_groq_api_key_here')),
    dbConfigured: Boolean(process.env.DATABASE_URL)
  });
};

app.get('/health', healthHandler);
app.get('/api/health', healthHandler);

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/images', imagesRoutes);
app.use('/api/conversations', conversationsRoutes);
app.use('/api/chats', conversationsRoutes);
app.use('/api/subscription', subscriptionRoutes);
app.use('/api/cloudflare', cloudflareRoutes);

// 404 Fallback
app.use((req, res) => {
  res.status(404).json({
    success: false,
    error: `مسیر درخواستی ${req.originalUrl} در سرور BIGI GPT یافت نشد.`
  });
});

// Centralized Error Handler
app.use((err, req, res, next) => {
  console.error('Unhandled server error:', err);
  const statusCode = err.status || 500;
  res.status(statusCode).json({
    success: false,
    error: process.env.NODE_ENV === 'production'
      ? 'یک خطای داخلی در سرور رخ داده است.'
      : err.message || 'Server error'
  });
});

// Start Server
async function start() {
  await initDatabase();
  startCleanupCron();
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 BIGI GPT Backend is running on port ${PORT}`);
    console.log(`📡 Healthcheck: http://localhost:${PORT}/api/health`);
  });
}

start();

module.exports = app;
