export function addMonths(date: Date, months: number): Date {
  const d = new Date(date.getTime());
  const day = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() + months);
  // Clamp (Jan 31 + 1 month → Feb 28/29, not Mar 3).
  if (d.getUTCDate() < day) d.setUTCDate(0);
  return d;
}
