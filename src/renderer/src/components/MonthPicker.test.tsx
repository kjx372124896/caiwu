// @vitest-environment jsdom
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import MonthPicker from './MonthPicker'

function Harness(props: { initial?: string; allowClear?: boolean; disabled?: boolean }) {
  const [value, setValue] = useState(props.initial ?? '2026-11')
  return (
    <>
      <label htmlFor="test-period">账期</label>
      <MonthPicker
        id="test-period"
        value={value}
        onChange={setValue}
        allowClear={props.allowClear}
        disabled={props.disabled}
      />
      <output data-testid="value">{value}</output>
    </>
  )
}

afterEach(() => {
  cleanup()
})

describe('MonthPicker', () => {
  it('shows the current value and opens a month grid on click', () => {
    render(<Harness />)
    const input = screen.getByLabelText('账期') as HTMLInputElement
    expect(input).toHaveValue('2026-11')
    expect(input).toHaveAttribute('readonly')
    expect(screen.queryByRole('dialog', { name: '选择月份' })).not.toBeInTheDocument()

    fireEvent.click(input)
    const dialog = screen.getByRole('dialog', { name: '选择月份' })
    expect(within(dialog).getByText('2026年')).toBeInTheDocument()
    for (let month = 1; month <= 12; month++) {
      expect(within(dialog).getByRole('button', { name: `${month}月` })).toBeInTheDocument()
    }
    expect(within(dialog).getByRole('button', { name: '11月' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(within(dialog).getByRole('button', { name: '10月' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
  })

  it('selects a month, closes the popover and calls onChange', () => {
    const onChange = vi.fn()
    function Controlled() {
      const [value, setValue] = useState('2026-11')
      return (
        <>
          <label htmlFor="p">账期</label>
          <MonthPicker
            id="p"
            value={value}
            onChange={(next) => {
              onChange(next)
              setValue(next)
            }}
          />
        </>
      )
    }
    render(<Controlled />)
    fireEvent.click(screen.getByLabelText('账期'))
    fireEvent.click(within(screen.getByRole('dialog', { name: '选择月份' })).getByRole('button', { name: '3月' }))
    expect(onChange).toHaveBeenCalledWith('2026-03')
    expect(screen.getByLabelText('账期')).toHaveValue('2026-03')
    expect(screen.queryByRole('dialog', { name: '选择月份' })).not.toBeInTheDocument()
  })

  it('navigates years and selects a month in another year', () => {
    render(<Harness />)
    fireEvent.click(screen.getByLabelText('账期'))
    const dialog = screen.getByRole('dialog', { name: '选择月份' })
    fireEvent.click(within(dialog).getByRole('button', { name: '上一年' }))
    expect(within(dialog).getByText('2025年')).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: '12月' }))
    expect(screen.getByTestId('value')).toHaveTextContent('2025-12')

    fireEvent.click(screen.getByLabelText('账期'))
    const reopened = screen.getByRole('dialog', { name: '选择月份' })
    expect(within(reopened).getByText('2025年')).toBeInTheDocument()
    fireEvent.click(within(reopened).getByRole('button', { name: '下一年' }))
    expect(within(reopened).getByText('2026年')).toBeInTheDocument()
  })

  it('opens at the current year when the value is empty and supports clearing', () => {
    render(<Harness initial="" allowClear />)
    const input = screen.getByLabelText('账期')
    expect(input).toHaveValue('')
    fireEvent.click(input)
    const dialog = screen.getByRole('dialog', { name: '选择月份' })
    const currentYear = String(new Date().getFullYear())
    expect(within(dialog).getByText(`${currentYear}年`)).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: '2月' }))
    expect(screen.getByTestId('value')).toHaveTextContent(`${currentYear}-02`)

    fireEvent.click(screen.getByLabelText('账期'))
    fireEvent.click(within(screen.getByRole('dialog', { name: '选择月份' })).getByRole('button', { name: '清空（全部）' }))
    expect(screen.getByTestId('value')).toHaveTextContent('')
    expect(screen.queryByRole('dialog', { name: '选择月份' })).not.toBeInTheDocument()
  })

  it('closes on Escape, outside click and does not open when disabled', () => {
    const { rerender } = render(<Harness />)
    fireEvent.click(screen.getByLabelText('账期'))
    expect(screen.getByRole('dialog', { name: '选择月份' })).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: '选择月份' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('账期'))
    expect(screen.getByRole('dialog', { name: '选择月份' })).toBeInTheDocument()
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('dialog', { name: '选择月份' })).not.toBeInTheDocument()

    rerender(<Harness disabled />)
    fireEvent.click(screen.getByLabelText('账期'))
    expect(screen.queryByRole('dialog', { name: '选择月份' })).not.toBeInTheDocument()
  })

  it('aligns the popover to the right and opens upward near viewport edges', () => {
    const originalWidth = window.innerWidth
    const originalHeight = window.innerHeight
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 140 })
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 1150,
      right: 1270,
      top: 80,
      bottom: 112,
      width: 120,
      height: 32,
      x: 1150,
      y: 80,
      toJSON: () => ({}),
    } as DOMRect)
    try {
      render(<Harness />)
      fireEvent.click(screen.getByLabelText('账期'))
      const dialog = screen.getByRole('dialog', { name: '选择月份' })
      expect(dialog).toHaveClass('align-right')
      expect(dialog).toHaveClass('open-up')
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth })
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalHeight })
    }
  })

  it('keeps the popover below and left-aligned when there is room', () => {
    const originalWidth = window.innerWidth
    const originalHeight = window.innerHeight
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 })
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 200,
      right: 320,
      top: 80,
      bottom: 112,
      width: 120,
      height: 32,
      x: 200,
      y: 80,
      toJSON: () => ({}),
    } as DOMRect)
    try {
      render(<Harness />)
      fireEvent.click(screen.getByLabelText('账期'))
      const dialog = screen.getByRole('dialog', { name: '选择月份' })
      expect(dialog).not.toHaveClass('align-right')
      expect(dialog).not.toHaveClass('open-up')
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth })
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalHeight })
    }
  })

  it('does not show the clear action unless allowClear is set', () => {
    render(<Harness />)
    fireEvent.click(screen.getByLabelText('账期'))
    const dialog = screen.getByRole('dialog', { name: '选择月份' })
    expect(within(dialog).queryByRole('button', { name: '清空（全部）' })).not.toBeInTheDocument()
  })
})
