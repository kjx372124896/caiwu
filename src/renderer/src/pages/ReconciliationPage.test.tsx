// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ReconciliationPage from './ReconciliationPage'

const latestRun = {
  runId: 'r1',
  status: 'success' as const,
  startedAt: '2026-12-01T00:00:00.000Z',
  metrics: [{ storeId: 's1', key: 'sales_cents', label: '销售额', valueCents: 110000 }],
  details: [
    {
      storeId: 's1',
      storeName: '联调店',
      orderSalesCents: 110000,
      expenseCents: 30000,
      salesCents: 110000,
      netCents: 80000
    }
  ],
  exceptions: [
    {
      id: 7,
      bizKey: 'k',
      itemId: 'store-sales-expense',
      period: '2026-11',
      type: 'orphan_refund',
      storeId: 's1',
      refKey: 's1:TB999',
      amountCents: 5000,
      message: '售后退款未找到对应订单：TB999',
      isOpen: true,
      disposition: 'pending' as const,
      note: '',
      handledBy: null,
      handledAt: null
    }
  ]
}

const stores = [
  { id: 's1', name: '联调店', storeAccountId: 'sa', jstAccountId: null, enabled: true, note: '' }
]

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('ReconciliationPage', () => {
  it('shows latest results, runs reconciliation with the chosen period and updates disposition', async () => {
    const list = vi
      .fn()
      .mockResolvedValue([{ id: 'store-sales-expense', name: '每店月度销售额与支出' }])
    const latest = vi.fn().mockResolvedValue(latestRun)
    const run = vi.fn().mockResolvedValue({ runId: 'r1' })
    const setDisposition = vi.fn().mockResolvedValue(undefined)
    ;(window as any).workbench = {
      reconciliations: { list, run, latest },
      exceptions: { setDisposition },
      records: { listStores: vi.fn().mockResolvedValue(stores) }
    }

    render(<ReconciliationPage />)

    expect((await screen.findAllByText('¥1100.00')).length).toBeGreaterThan(0)
    expect(await screen.findByText('售后退款未找到对应订单：TB999')).toBeInTheDocument()

    // Details table: Chinese headers and amounts formatted as yuan with two decimals.
    expect(screen.getByRole('columnheader', { name: '净额' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: '店铺' })).toBeInTheDocument()
    expect(screen.queryByText('netCents')).not.toBeInTheDocument()
    expect(screen.queryByText('salesCents')).not.toBeInTheDocument()
    expect(screen.getByText('¥800.00')).toBeInTheDocument()
    expect(screen.getByText('¥300.00')).toBeInTheDocument()
    expect(screen.queryByText('80000')).not.toBeInTheDocument()

    const periodInput = screen.getByLabelText('账期')
    await userEvent.clear(periodInput)
    await userEvent.type(periodInput, '2026-10')
    expect(periodInput).toHaveValue('2026-10')
    await userEvent.click(screen.getByRole('button', { name: '运行' }))

    await waitFor(() =>
      expect(run).toHaveBeenCalledWith({
        itemId: 'store-sales-expense',
        period: '2026-10',
        params: { includeRefunds: true }
      })
    )

    await userEvent.click(screen.getByRole('button', { name: '已处理' }))
    await waitFor(() =>
      expect(setDisposition).toHaveBeenCalledWith(7, { disposition: 'handled' })
    )
  })

  it('shows the empty hint when there is no run yet', async () => {
    ;(window as any).workbench = {
      reconciliations: {
        list: vi.fn().mockResolvedValue([{ id: 'store-sales-expense', name: '每店月度销售额与支出' }]),
        run: vi.fn(),
        latest: vi.fn().mockResolvedValue(null)
      },
      exceptions: { setDisposition: vi.fn() },
      records: { listStores: vi.fn().mockResolvedValue(stores) }
    }

    render(<ReconciliationPage />)

    expect(await screen.findByText('暂无结果')).toBeInTheDocument()
  })

  it('clears the previous result when the period changes and fetches the new selection', async () => {
    let resolveNew: ((value: typeof latestRun | null) => void) | undefined
    const latest = vi.fn((_itemId: string, period: string) => {
      if (period === '2026-11') return Promise.resolve(latestRun)
      return new Promise<typeof latestRun | null>((resolve) => {
        resolveNew = resolve
      })
    })
    ;(window as any).workbench = {
      reconciliations: {
        list: vi.fn().mockResolvedValue([{ id: 'store-sales-expense', name: '每店月度销售额与支出' }]),
        run: vi.fn(),
        latest
      },
      exceptions: { setDisposition: vi.fn() },
      records: { listStores: vi.fn().mockResolvedValue(stores) }
    }

    render(<ReconciliationPage />)
    expect(await screen.findByText('售后退款未找到对应订单：TB999')).toBeInTheDocument()

    const periodInput = screen.getByLabelText('账期')
    await userEvent.clear(periodInput)
    await userEvent.type(periodInput, '2026-10')

    await waitFor(() => expect(latest).toHaveBeenCalledWith('store-sales-expense', '2026-10'))
    expect(screen.queryByText('售后退款未找到对应订单：TB999')).not.toBeInTheDocument()
    expect(screen.getByText('加载中…')).toBeInTheDocument()

    await act(async () => resolveNew?.(null))
    expect(await screen.findByText('暂无结果')).toBeInTheDocument()
  })

  it('ignores a stale refresh that resolves after the selection changed', async () => {
    let resolveRun!: (value: { runId: string }) => void
    const runPromise = new Promise<{ runId: string }>((resolve) => {
      resolveRun = resolve
    })
    let runStarted = false
    let staleResolve: ((value: typeof latestRun) => void) | undefined
    let newResolve: ((value: typeof latestRun) => void) | undefined
    const latest = vi.fn((_itemId: string, period: string) => {
      if (period === '2026-11' && !runStarted) return Promise.resolve(latestRun)
      if (period === '2026-12') {
        return new Promise<typeof latestRun>((resolve) => {
          newResolve = resolve
        })
      }
      if (period === '2026-10' && runStarted) {
        return new Promise<typeof latestRun>((resolve) => {
          staleResolve = resolve
        })
      }
      return Promise.resolve(null)
    })
    const run = vi.fn(() => {
      runStarted = true
      return runPromise
    })
    ;(window as any).workbench = {
      reconciliations: {
        list: vi.fn().mockResolvedValue([{ id: 'store-sales-expense', name: '每店月度销售额与支出' }]),
        run,
        latest
      },
      exceptions: { setDisposition: vi.fn() },
      records: { listStores: vi.fn().mockResolvedValue(stores) }
    }

    render(<ReconciliationPage />)
    expect((await screen.findAllByText('¥1100.00')).length).toBeGreaterThan(0)

    const periodInput = screen.getByLabelText('账期')
    await userEvent.clear(periodInput)
    await userEvent.type(periodInput, '2026-10')
    expect(await screen.findByText('暂无结果')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '运行' }))
    await waitFor(() =>
      expect(run).toHaveBeenCalledWith({
        itemId: 'store-sales-expense',
        period: '2026-10',
        params: { includeRefunds: true }
      })
    )

    await act(async () => {
      resolveRun({ runId: 'r-old' })
    })
    await waitFor(() => expect(staleResolve).toBeDefined())

    // Change selection while the refresh for the old period is still in flight.
    await userEvent.clear(periodInput)
    await userEvent.type(periodInput, '2026-12')
    await waitFor(() => expect(newResolve).toBeDefined())

    const newRun = {
      ...latestRun,
      runId: 'r-new',
      metrics: [{ storeId: 's1', key: 'sales_cents', label: '销售额', valueCents: 220000 }],
      details: [],
      exceptions: []
    }
    await act(async () => newResolve?.(newRun))
    expect((await screen.findAllByText('¥2200.00')).length).toBeGreaterThan(0)

    const staleRun = {
      ...latestRun,
      runId: 'r-stale',
      metrics: [{ storeId: 's1', key: 'sales_cents', label: '销售额', valueCents: 330000 }],
      details: [],
      exceptions: []
    }
    await act(async () => staleResolve?.(staleRun))
    expect(screen.queryByText('¥3300.00')).not.toBeInTheDocument()
    expect(screen.getAllByText('¥2200.00').length).toBeGreaterThan(0)
  })
})
