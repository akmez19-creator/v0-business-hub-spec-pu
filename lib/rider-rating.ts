/**
 * Rider star rating, 0-5 (the rule of Deliveries > Riders, now shared with the Deliveries TV):
 * 5 x delivered rate - 2 x not delivered (CMS + refused) rate - 0.5 x postponed rate, kept within 0-5,
 * rounded to 0.1. No order = no rating (0).
 */
export function riderStars({ total, delivered, undelivered, postponed }: { total: number; delivered: number; undelivered: number; postponed: number }): number {
  if (total <= 0) return 0
  const rating = (delivered / total) * 5 - (undelivered / total) * 2 - (postponed / total) * 0.5
  return Math.round(Math.max(0, Math.min(5, rating)) * 10) / 10
}

/** Excellent >= 90 %, Good >= 70 %, below that Needs work: the Riders page's performance bands. */
export function deliveredBand(pct: number): 'excellent' | 'good' | 'low' {
  return pct >= 90 ? 'excellent' : pct >= 70 ? 'good' : 'low'
}
