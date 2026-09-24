/**
 * Campaign and Friday Discount Service
 *
 * Configured via Backend Environment Variables:
 * - FRIDAY_DISCOUNT_ENABLED: 'true' | 'false'
 * - FRIDAY_DISCOUNT_MIN: number (default 20)
 * - FRIDAY_DISCOUNT_MAX: number (default 70)
 * - FRIDAY_DISCOUNT_PERCENT: number (default 40)
 */

function getCampaignDetails() {
  const isExplicitlyEnabled = process.env.FRIDAY_DISCOUNT_ENABLED === 'true';

  const minDiscount = parseInt(process.env.FRIDAY_DISCOUNT_MIN, 10) || 20;
  const maxDiscount = parseInt(process.env.FRIDAY_DISCOUNT_MAX, 10) || 70;
  let configuredPercent = parseInt(process.env.FRIDAY_DISCOUNT_PERCENT, 10) || 40;

  // Clamp strictly between MIN and MAX (20% to 70%)
  if (configuredPercent < minDiscount) configuredPercent = minDiscount;
  if (configuredPercent > maxDiscount) configuredPercent = maxDiscount;

  // Check if today is Friday in Iran time (UTC+3.5)
  const now = new Date();
  const tehranOffsetMs = 3.5 * 60 * 60 * 1000;
  const tehranDate = new Date(now.getTime() + tehranOffsetMs);
  const isFriday = tehranDate.getUTCDay() === 5; // 5 is Friday

  const isActive = isExplicitlyEnabled || isFriday;

  // Calculate target countdown endsAt: End of Friday (Saturday 00:00:00 in Tehran time)
  const endsAtDate = new Date(tehranDate);
  endsAtDate.setUTCDate(endsAtDate.getUTCDate() + (isActive ? (5 - tehranDate.getUTCDay() + 1) : 1));
  endsAtDate.setUTCHours(0, 0, 0, 0);
  // Convert back to UTC ISO string
  const endsAtUtc = new Date(endsAtDate.getTime() - tehranOffsetMs).toISOString();

  return {
    active: isActive,
    title: '🔥 پیشنهاد ویژه جمعه',
    badgeText: 'تخفیف ویژه',
    description: `تا ${configuredPercent}٪ تخفیف شگفت‌انگیز اشتراک‌های سالانه و ماهانه در مایکت`,
    discountPercent: configuredPercent,
    minDiscount,
    maxDiscount,
    endsAt: endsAtUtc
  };
}

module.exports = {
  getCampaignDetails
};
