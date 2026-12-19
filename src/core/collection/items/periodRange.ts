export interface MonthPeriodRange {
  period: string
  startDate: string
  endDate: string
  startDateTime: string
  endDateTime: string
}

/** Converts a `YYYY-MM` period into its closed natural-month boundaries. */
export function monthPeriodRange(period: string): MonthPeriodRange {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
    throw new Error('无效的账期：' + period)
  }
  const [year, month] = period.split('-').map(Number)
  const lastDay = String(new Date(Date.UTC(year, month, 0)).getUTCDate()).padStart(2, '0')
  const startDate = `${period}-01`
  const endDate = `${period}-${lastDay}`
  return {
    period,
    startDate,
    endDate,
    startDateTime: `${startDate} 00:00:00`,
    endDateTime: `${endDate} 23:59:59`,
  }
}
