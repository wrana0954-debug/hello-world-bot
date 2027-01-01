const pad = (n: number) => String(n).padStart(2, '0');

// Local date as YYYY-MM-DD (toISOString would give the UTC date)
export function formatDate(date: Date = new Date()): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// [first day, last day] of the month
export function getMonthRange(date: Date = new Date()): [string, string] {
  const year = date.getFullYear();
  const month = date.getMonth();
  return [formatDate(new Date(year, month, 1)), formatDate(new Date(year, month + 1, 0))];
}

// "2027-01-01 09:20:00" -> "09:20", or "-" when there is no time
export function formatTime(value?: string | null): string {
  const match = /(\d{1,2}):(\d{2}):\d{2}/.exec(value || '');
  return match ? `${pad(Number(match[1]))}:${match[2]}` : '-';
}
