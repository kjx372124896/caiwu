import { fireEvent, screen, within } from '@testing-library/react'

/** Opens a MonthPicker labelled `labelText` and selects `target` (YYYY-MM). */
export function pickPeriod(labelText: string, target: string): void {
  fireEvent.click(screen.getByLabelText(labelText))
  const dialog = screen.getByRole('dialog', { name: '选择月份' })
  const targetYear = Number(target.slice(0, 4))
  const targetMonth = Number(target.slice(5, 7))
  for (let guard = 0; guard < 100; guard++) {
    const yearText = within(dialog).getByText(/^\d{4}年$/).textContent ?? ''
    const currentYear = Number(yearText.replace('年', ''))
    if (currentYear === targetYear) break
    const direction = currentYear < targetYear ? '下一年' : '上一年'
    fireEvent.click(within(dialog).getByRole('button', { name: direction }))
  }
  fireEvent.click(within(dialog).getByRole('button', { name: `${targetMonth}月` }))
}
