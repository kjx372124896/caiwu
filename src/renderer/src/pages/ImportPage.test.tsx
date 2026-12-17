// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ImportPage from './ImportPage'

function setupWorkbench(): { importJstFile: ReturnType<typeof vi.fn> } {
  const importJstFile = vi.fn().mockResolvedValue({ inserted: 1, errors: [] })
  ;(window as any).workbench = {
    accounts: {
      list: vi.fn().mockResolvedValue([
        { id: 'jst-1', type: 'jst', name: '聚水潭一号', fields: {}, profileDir: 'jst-acct-1', profileId: null, loginStatus: 'pending_login', lastUsedAt: null, archivedAt: null, createdAt: '2026-12-17T00:00:00.000Z' }
      ])
    },
    imports: {
      pickFile: vi.fn().mockResolvedValue('/tmp/orders.xlsx'),
      importJstFile
    }
  }
  return { importJstFile }
}

async function fillMapping(values: { store: string; orderNo: string; date: string; amount: string; expense?: string }): Promise<void> {
  await userEvent.type(screen.getByLabelText('店铺列'), values.store)
  await userEvent.type(screen.getByLabelText('订单号列'), values.orderNo)
  await userEvent.type(screen.getByLabelText('日期列'), values.date)
  await userEvent.type(screen.getByLabelText('金额列'), values.amount)
  if (values.expense) await userEvent.type(screen.getByLabelText('支出列（可空）'), values.expense)
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('ImportPage', () => {
  it('refuses to call the API and shows an error banner when a required mapping field is empty', async () => {
    const { importJstFile } = setupWorkbench()
    render(<ImportPage />)
    await screen.findByText('聚水潭一号')
    await userEvent.type(screen.getByLabelText('文件路径'), '/tmp/orders.xlsx')
    await fillMapping({ store: '店铺', orderNo: '  ', date: '付款时间', amount: '实付金额' })

    await userEvent.click(screen.getByRole('button', { name: '导入并解析' }))

    expect(await screen.findByText(/请填写所有必填的列映射/)).toBeInTheDocument()
    expect(importJstFile).not.toHaveBeenCalled()
  })

  it('trims mapping inputs and keeps the expense column for order imports', async () => {
    const { importJstFile } = setupWorkbench()
    render(<ImportPage />)
    await screen.findByText('聚水潭一号')
    await userEvent.type(screen.getByLabelText('文件路径'), '  /tmp/orders.xlsx  ')
    await fillMapping({ store: ' 店铺 ', orderNo: ' 订单编号 ', date: ' 付款时间 ', amount: ' 实付金额 ', expense: ' 运费 ' })

    await userEvent.click(screen.getByRole('button', { name: '导入并解析' }))

    await waitFor(() =>
      expect(importJstFile).toHaveBeenCalledWith({
        filePath: '/tmp/orders.xlsx',
        kind: 'order',
        period: expect.any(String),
        jstAccountId: 'jst-1',
        mapping: {
          storeColumn: '店铺',
          orderNoColumn: '订单编号',
          dateColumn: '付款时间',
          amountColumn: '实付金额',
          expenseColumn: '运费'
        }
      })
    )
    expect(await screen.findByText('成功导入 1 条')).toBeInTheDocument()
  })

  it('strips the expense column for refund imports', async () => {
    const { importJstFile } = setupWorkbench()
    render(<ImportPage />)
    await screen.findByText('聚水潭一号')
    await userEvent.selectOptions(screen.getByLabelText('报表类型'), 'refund')
    await userEvent.type(screen.getByLabelText('文件路径'), '/tmp/refunds.xlsx')
    await fillMapping({ store: '店铺', orderNo: '订单编号', date: '付款时间', amount: '实付金额', expense: '运费' })

    await userEvent.click(screen.getByRole('button', { name: '导入并解析' }))

    await waitFor(() => expect(importJstFile).toHaveBeenCalled())
    const sent = importJstFile.mock.calls[0][0]
    expect(sent.kind).toBe('refund')
    expect(sent.mapping).toEqual({
      storeColumn: '店铺',
      orderNoColumn: '订单编号',
      dateColumn: '付款时间',
      amountColumn: '实付金额'
    })
    expect(sent.mapping).not.toHaveProperty('expenseColumn')
  })
})
