export function lastMonth(now: Date = new Date()): string {
  const year = now.getFullYear()
  const month = now.getMonth()
  if (month === 0) return `${year - 1}-12`
  return `${year}-${String(month).padStart(2, '0')}`
}
