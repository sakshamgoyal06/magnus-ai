/** Money and month helpers for the Spends screen (no app imports, so they test in plain Node). */

/** ₹ with Indian grouping (1,23,456), whole rupees unless there are paise. */
export function rupees(n: number): string {
  const neg = n < 0;
  const [whole, paise] = Math.abs(n).toFixed(2).split(".") as [string, string];
  const last3 = whole.slice(-3);
  const rest = whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return `${neg ? "−" : ""}₹${rest ? `${rest},` : ""}${last3}${paise !== "00" ? `.${paise}` : ""}`;
}

export function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return d.toISOString().slice(0, 7);
}

export function monthLabel(month: string, short = false): string {
  const names = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const [y, m] = month.split("-").map(Number) as [number, number];
  const n = names[m - 1]!;
  return short ? n.slice(0, 3) : `${n} ${y}`;
}
