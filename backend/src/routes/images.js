const express = require('express');
const { authenticateToken } = require('../middleware/auth');
const { analyzeImageWithGroq } = require('../services/groqService');

const router = express.Router();

/**
 * POST /api/images/analyze
 * Analyzes an uploaded or base64 image
 */
router.post('/analyze', authenticateToken, async (req, res) => {
  try {
    const { image_base64, mime_type, prompt } = req.body;

    if (!image_base64) {
      return res.status(400).json({
        success: false,
        error: 'تصویر جهت تحلیل ارسال نشده است.'
      });
    }

    const result = await analyzeImageWithGroq({
      imageBase64: image_base64,
      mimeType: mime_type || 'image/jpeg',
      prompt: prompt || 'این تصویر را به دقت تحلیل و توصیف کن.'
    });

    return res.json({
      success: true,
      action: 'analyze',
      analysis: result.text,
      model: result.model
    });
  } catch (error) {
    console.error('Image analysis error:', error);
    return res.status(500).json({
      success: false,
      error: error.message || 'خطا در تحلیل تصویر.'
    });
  }
});

/**
 * POST /api/images/generate
 * Architecture ready for future Image Generation (e.g., Stable Diffusion, FLUX, or DALL-E)
 */
router.post('/generate', authenticateToken, async (req, res) => {
  try {
    const { prompt, size } = req.body;

    if (!prompt || prompt.trim() === '') {
      return res.status(400).json({
        success: false,
        error: 'لطفاً پرامپت تولید تصویر را وارد کنید.'
      });
    }

    // Architecture prepared for external provider integration
    return res.json({
      success: true,
      action: 'generate',
      prompt,
      message: 'سرویس تولید تصویر در فاز بعدی پس از اتصال کلید Image Provider فعال خواهد شد.',
      status: 'queued_or_ready'
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: 'خطا در درخواست تولید تصویر.'
    });
  }
});

/**
 * POST /api/images/edit
 * Architecture ready for future Image Editing
 */
router.post('/edit', authenticateToken, async (req, res) => {
  try {
    const { prompt, image_base64 } = req.body;

    if (!prompt || !image_base64) {
      return res.status(400).json({
        success: false,
        error: 'لطفاً تصویر و دستور ویرایش را ارسال نمایید.'
      });
    }

    return res.json({
      success: true,
      action: 'edit',
      prompt,
      message: 'سرویس ویرایش تصویر در فاز بعدی توسعه فعال خواهد شد.',
      status: 'queued_or_ready'
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: 'خطا در پردازش ویرایش تصویر.'
    });
  }
});

module.exports = router;
