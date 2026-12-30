// How the goal card reads. Pure helpers.
export type GoalMonth = { month: number; revenueCents: number; cumulativeCents: number };
export type RevenueGoalOverview = {
  year: number;
  years: { current: number; next: number };
  goal: { amountCents: number; updatedAt: string } | null;
  revenueCents: number;
  previousYearRevenueCents: number;
  progressBps: number | null;
  monthlyTargetCents: number | null;
  weeklyTargetCents: number | null;
  months: GoalMonth[];
  canManage: boolean;
};

export const monthLabels = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "25%", "2.5%" below ten percent, "0%" for nothing yet; progress may pass 100%. */
export function progressLabel(bps: number) {
  if (bps <= 0) return '0%';
  return bps < 1000 ? `${(Math.floor(bps / 10) / 10).toFixed(1).replace(/\.0$/, '')}%` : `${Math.floor(bps / 100)}%`;
}

/** Bar heights (0–100) for each month and the monthly target line, on one scale. */
export function chartScale(months: GoalMonth[], monthlyTargetCents: number | null) {
  const top = Math.max(1, monthlyTargetCents ?? 0, ...months.map((month) => month.revenueCents));
  return {
    bars: months.map((month) => Math.max(0, Math.round((month.revenueCents / top) * 100))),
    target: monthlyTargetCents ? Math.round((monthlyTargetCents / top) * 100) : null,
  };
}

/** Digits with at most two decimals; commas only between groups, as in 250,000 or 2,50,000. */
const amountText = /^(\d+|\d{1,3}(,\d{2,3})*,\d{3})(\.\d{1,2})?$/;

/**
 * A goal typed as currency (thousands separators allowed) to whole cents; null when it is not above zero, or not
 * clearly an amount: 1234,5 could be meant as 1234.50.
 */
export function goalCents(text: string) {
  const trimmed = text.trim();
  if (!amountText.test(trimmed)) return null;
  const cents = Math.round(Number(trimmed.replace(/,/g, '')) * 100);
  return cents > 0 && cents <= 2_000_000_000 ? cents : null;
}
