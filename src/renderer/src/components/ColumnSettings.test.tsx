// @vitest-environment jsdom
import { useState } from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DatasetColumn } from '../../../core/data/datasets'
import ColumnSettings from './ColumnSettings'

const COLUMNS: DatasetColumn[] = [
  { key: '店铺', label: '店铺', kind: 'text' },
  { key: '内部订单号', label: '内部订单号', kind: 'text' },
  { key: '金额', label: '金额', kind: 'money' },
]

function Harness(props: {
  columns?: DatasetColumn[]
  initialVisibleKeys?: string[]
  onChange?: (nextVisibleKeys: string[]) => void
}) {
  const columns = props.columns ?? COLUMNS
  const [visibleKeys, setVisibleKeys] = useState(
    props.initialVisibleKeys ?? columns.map((column) => column.key),
  )
  return (
    <ColumnSettings
      columns={columns}
      visibleKeys={visibleKeys}
      onChange={(next) => {
        props.onChange?.(next)
        setVisibleKeys(next)
      }}
    />
  )
}

afterEach(() => {
  cleanup()
})

describe('ColumnSettings', () => {
  it('shows the trigger count and opens a dialog with every column checked', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const trigger = screen.getByRole('button', { name: '列设置 3/3' })
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('dialog', { name: '列设置' })).not.toBeInTheDocument()

    await user.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    const dialog = screen.getByRole('dialog', { name: '列设置' })
    const checkboxes = within(dialog).getAllByRole('checkbox')
    expect(checkboxes).toHaveLength(3)
    for (const key of ['店铺', '内部订单号', '金额']) {
      expect(within(dialog).getByRole('checkbox', { name: key })).toBeChecked()
    }
    expect(within(dialog).getByLabelText('搜索字段')).toHaveValue('')
  })

  it('toggles a column in columns order and keeps the dialog open', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)
    await user.click(screen.getByRole('button', { name: '列设置 3/3' }))
    const dialog = screen.getByRole('dialog', { name: '列设置' })

    await user.click(within(dialog).getByRole('checkbox', { name: '店铺' }))
    expect(onChange).toHaveBeenCalledWith(['内部订单号', '金额'])
    expect(within(dialog).getByRole('checkbox', { name: '店铺' })).not.toBeChecked()
    expect(screen.getByRole('dialog', { name: '列设置' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '列设置 2/3' })).toBeInTheDocument()

    await user.click(within(dialog).getByRole('checkbox', { name: '店铺' }))
    expect(onChange).toHaveBeenLastCalledWith(['店铺', '内部订单号', '金额'])
    expect(within(dialog).getByRole('checkbox', { name: '店铺' })).toBeChecked()
    expect(screen.getByRole('button', { name: '列设置 3/3' })).toBeInTheDocument()
  })

  it('adds toggled columns in columns order', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<Harness initialVisibleKeys={['金额']} onChange={onChange} />)
    await user.click(screen.getByRole('button', { name: '列设置 1/3' }))
    const dialog = screen.getByRole('dialog', { name: '列设置' })

    await user.click(within(dialog).getByRole('checkbox', { name: '店铺' }))
    expect(onChange).toHaveBeenLastCalledWith(['店铺', '金额'])
  })

  it('supports 清空 and 全选 from the footer', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)
    await user.click(screen.getByRole('button', { name: '列设置 3/3' }))
    const dialog = screen.getByRole('dialog', { name: '列设置' })

    await user.click(within(dialog).getByRole('button', { name: '清空' }))
    expect(onChange).toHaveBeenLastCalledWith([])
    for (const checkbox of within(dialog).getAllByRole('checkbox')) {
      expect(checkbox).not.toBeChecked()
    }
    expect(screen.getByRole('button', { name: '列设置 0/3' })).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: '全选' }))
    expect(onChange).toHaveBeenLastCalledWith(['店铺', '内部订单号', '金额'])
    for (const checkbox of within(dialog).getAllByRole('checkbox')) {
      expect(checkbox).toBeChecked()
    }
    expect(screen.getByRole('button', { name: '列设置 3/3' })).toBeInTheDocument()
  })

  it('filters the checkbox list by the search query', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: '列设置 3/3' }))
    const dialog = screen.getByRole('dialog', { name: '列设置' })
    await user.type(within(dialog).getByLabelText('搜索字段'), '订单')
    const checkboxes = within(dialog).getAllByRole('checkbox')
    expect(checkboxes).toHaveLength(1)
    expect(checkboxes[0]).toHaveAccessibleName('内部订单号')

    await user.clear(within(dialog).getByLabelText('搜索字段'))
    await user.type(within(dialog).getByLabelText('搜索字段'), '不存在')
    expect(within(dialog).queryAllByRole('checkbox')).toHaveLength(0)
    expect(within(dialog).getByText('无匹配字段')).toBeInTheDocument()
  })

  it('closes on Escape and on outside click but stays open on inside clicks', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const trigger = screen.getByRole('button', { name: '列设置 3/3' })
    await user.click(trigger)
    const dialog = screen.getByRole('dialog', { name: '列设置' })

    await user.click(within(dialog).getByLabelText('搜索字段'))
    expect(screen.getByRole('dialog', { name: '列设置' })).toBeInTheDocument()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: '列设置' })).not.toBeInTheDocument()
    expect(trigger).toHaveAttribute('aria-expanded', 'false')

    await user.click(trigger)
    expect(screen.getByRole('dialog', { name: '列设置' })).toBeInTheDocument()
    await user.click(document.body)
    expect(screen.queryByRole('dialog', { name: '列设置' })).not.toBeInTheDocument()
  })
})
