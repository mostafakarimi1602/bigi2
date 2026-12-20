/**
 * Campaign and Friday Discount Service for Cloudflare Worker
 * Ported from backend/src/services/campaignService.js.
 *
 * Evaluates Friday strictly in Iran Standard Time (UTC+03:30) and reads:
 * - FRIDAY_DISCOUNT_ENABLED ('true' | 'false')
 * - FRIDAY_DISCOUNT_MIN (default 20)
 * - FRIDAY_DISCOUNT_MAX (default 70)
 * - FRIDAY_DISCOUNT_PERCENT (default 40)
 */

const TEHRAN_OFFSET_MS = 3.5 * 60 * 60 * 1000;

function parseBoundedInt(rawValue, fallback, min = 0, max = 100) {
  if (rawValue === undefined || rawValue === null || rawValue === '') return fallback;
  const parsed = Number.parseInt(String(rawValue), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function getCampaignDetails(env = {}, options = {}) {
  const isExplicitlyEnabled =
    String(env?.FRIDAY_DISCOUNT_ENABLED || '').trim().toLowerCase() === 'true';

  const minDiscount = parseBoundedInt(env?.FRIDAY_DISCOUNT_MIN, 20, 0, 100);
  const rawMax = parseBoundedInt(env?.FRIDAY_DISCOUNT_MAX, 70, 0, 100);
  const maxDiscount = Math.max(minDiscount, rawMax);
  let configuredPercent = parseBoundedInt(env?.FRIDAY_DISCOUNT_PERCENT, 40, 0, 100);

  if (configuredPercent < minDiscount) configuredPercent = minDiscount;
  if (configuredPercent > maxDiscount) configuredPercent = maxDiscount;

  const now = options?.now instanceof Date
    ? options.now
    : (options?.now !== undefined && options?.now !== null ? new Date(options.now) : new Date());

  // Shift UTC instant by +03:30 so UTC getters reflect Tehran wall-clock calendar date/weekday
  const tehranDate = new Date(now.getTime() + TEHRAN_OFFSET_MS);
  const tehranDay = tehranDate.getUTCDay(); // 5 === Friday in Tehran
  const isFriday = tehranDay === 5;
  const isActive = isExplicitlyEnabled || isFriday;

  let endsAtUtc = null;
  if (isActive) {
    // Days until the end of the current/upcoming Friday in Tehran (00:00 Saturday Tehran).
    // Sun=6, Mon=5, Tue=4, Wed=3, Thu=2, Fri=1, Sat=7
    const daysToFridayEnd = ((5 - tehranDay + 7) % 7) + 1;
    const endsAtTehran = new Date(tehranDate.getTime());
    endsAtTehran.setUTCDate(endsAtTehran.getUTCDate() + daysToFridayEnd);
    endsAtTehran.setUTCHours(0, 0, 0, 0);
    endsAtUtc = new Date(endsAtTehran.getTime() - TEHRAN_OFFSET_MS).toISOString();
  }

  const effectivePercent = isActive ? configuredPercent : 0;

  return {
    success: true,
    campaign: {
      active: isActive,
      title: '🔥 پیشنهاد ویژه جمعه',
      badgeText: 'تخفیف ویژه',
      description: `تا ${effectivePercent}٪ تخفیف شگفت‌انگیز اشتراک‌های سالانه و ماهانه در مایکت`,
      discountPercent: effectivePercent,
      minDiscount,
      maxDiscount,
      endsAt: endsAtUtc
    },
    fridayDiscountActive: isActive,
    discountPercentage: effectivePercent,
    message: isActive
      ? 'تخفیف ویژه امروز فعال است.'
      : 'کمپین تخفیف در روزهای جمعه فعال می‌شود.'
  };
}
