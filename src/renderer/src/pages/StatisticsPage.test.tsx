// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkbenchApi } from '../../../shared/api'
import type { Account } from '../../../core/accounts/accounts'
import type { Category } from '../../../core/accounts/categories'
import type { StatBinding } from '../../../core/statistics/bindings'
import type { LatestStatRun } from '../../../core/statistics/runner'
import type { StatItemInfo } from '../../../core/statistics/types'
import { lastMonth } from '../utils'
import StatisticsPage from './StatisticsPage'

const ITEMS: StatItemInfo[] = [
  {
    id: 'store-sales-expense',
    name: '每店月度销售额与支出',
    description: '按聚水潭订单明细与售后明细计算每店销售额、支出与净额',
    paramFields: [{ key: 'includeRefunds', label: '扣减售后退款', kind: 'boolean', default: true }],
  },
]

const BINDINGS: StatBinding[] = [
  {
    itemId: 'store-sales-expense',
    storeCategoryId: 'cat-store',
    enabled: true,
    params: { includeRefunds: true },
  },
]

const CATEGORIES: Category[] = [
  { id: 'cat-store', name: '店铺', profilePrefix: 'store', sortOrder: 0 },
]

function makeAccount(id: string, name: string): Account {
  return {
    id,
    categoryId: 'cat-store',
    name,
    profileDirName: `store-acct-${id}`,
    loginStatus: 'ready',
    note: '',
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
    fields: {},
    links: {},
  }
}

const ACCOUNTS: Account[] = [makeAccount('s1', '联调店'), makeAccount('s2', '测试店')]

function makeLatest(): LatestStatRun {
  return {
    runId: 'r1',
    status: 'success',
    startedAt: '2026-12-18T10:00:00.000Z',
    metrics: [
      { storeId: 's1', key: 'sales_cents', label: '销售额', valueCents: 110000 },
      { storeId: 's1', key: 'expense_cents', label: '支出', valueCents: 30000 },
      { storeId: 's1', key: 'net_cents', label: '净额', valueCents: 80000 },
      { storeId: 's2', key: 'sales_cents', label: '销售额', valueCents: 0 },
      { storeId: 's2', key: 'expense_cents', label: '支出', valueCents: 0 },
      { storeId: 's2', key: 'net_cents', label: '净额', valueCents: 0 },
    ],
    details: [{ storeId: 's1', storeName: '联调店', salesCents: 110000, netCents: 80000 }],
    exceptions: [
      {
        id: 7,
        bizKey: 'k',
        itemId: 'store-sales-expense',
        period: '2026-11',
        type: 'orphan_refund',
        storeId: 's1',
        refKey: 's1:X',
        amountCents: 5000,
        message: '售后退款未找到对应订单：X',
        isOpen: true,
        disposition: 'pending',
        note: '',
        handledBy: null,
        handledAt: null,
      },
    ],
  }
}

function stubWorkbench() {
  const api = {
    statistics: {
      items: vi.fn().mockResolvedValue(ITEMS),
      bindings: vi.fn().mockResolvedValue(BINDINGS),
      saveBinding: vi
        .fn()
        .mockImplementation(
          async (
            itemId: string,
            input: {
              storeCategoryId: string | null
              enabled: boolean
              params: Record<string, unknown>
            },
          ): Promise<StatBinding> => ({ itemId, ...input }),
        ),
      run: vi.fn().mockResolvedValue({ runIds: { 'store-sales-expense': 'r1' } }),
      latest: vi.fn().mockResolvedValue(makeLatest()),
    },
    exceptions: {
      setDisposition: vi.fn().mockResolvedValue(undefined),
    },
    categories: {
      list: vi.fn().mockResolvedValue(CATEGORIES),
    },
    accounts: {
      list: vi.fn().mockResolvedValue(ACCOUNTS),
    },
  }
  window.workbench = api as unknown as WorkbenchApi
  return api
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  delete (window as unknown as Record<string, unknown>).workbench
})

describe('StatisticsPage', () => {
  it('mounts with default period, renders stat item card controls and the store filter', async () => {
    stubWorkbench()
    render(<StatisticsPage />)

    expect(screen.getByLabelText('账期')).toHaveValue(lastMonth())

    const card = await screen.findByRole('article', { name: '每店月度销售额与支出' })
    expect(
      within(card).getByText('按聚水潭订单明细与售后明细计算每店销售额、支出与净额'),
    ).toBeInTheDocument()
    expect(within(card).getByRole('checkbox', { name: '扣减售后退款' })).toBeChecked()
    expect(within(card).getByLabelText('店铺分类')).toHaveValue('cat-store')
    expect(
      within(within(card).getByLabelText('店铺分类')).getByRole('option', { name: '未绑定分类' }),
    ).toBeInTheDocument()
    expect(within(card).getByRole('checkbox', { name: '启用' })).toBeChecked()
    expect(within(card).getByRole('button', { name: '保存绑定' })).toBeInTheDocument()

    const storeSelect = screen.getByLabelText('店铺')
    expect(storeSelect).toHaveValue('')
    const options = within(storeSelect)
      .getAllByRole('option')
      .map((option) => option.textContent)
    expect(options).toEqual(['全部店铺', '联调店', '测试店'])
  })

  it('loads latest results for enabled bound items and renders summary, details and exceptions', async () => {
    const api = stubWorkbench()
    render(<StatisticsPage />)

    const summary = await screen.findByRole('region', { name: '每店汇总' })
    await waitFor(() =>
      expect(api.statistics.latest).toHaveBeenCalledWith('store-sales-expense', lastMonth()),
    )

    expect(
      within(summary).getByText('每店月度销售额与支出-销售额'),
    ).toBeInTheDocument()
    expect(within(summary).getByText('每店月度销售额与支出-支出')).toBeInTheDocument()
    expect(within(summary).getByText('每店月度销售额与支出-净额')).toBeInTheDocument()

    const s1Row = (await within(summary).findByText('联调店')).closest('tr')!
    expect(within(s1Row).getByText('¥1100.00')).toBeInTheDocument()
    expect(within(s1Row).getByText('¥300.00')).toBeInTheDocument()
    expect(within(s1Row).getByText('¥800.00')).toBeInTheDocument()
    const s2Row = within(summary).getByText('测试店').closest('tr')!
    expect(within(s2Row).getAllByText('¥0.00')).toHaveLength(3)

    const itemResult = await screen.findByRole('region', { name: '每店月度销售额与支出结果' })
    expect(within(itemResult).getByText('净额')).toBeInTheDocument()
    expect(within(itemResult).getByText('店铺ID')).toBeInTheDocument()
    const detailRow = within(itemResult).getByText('联调店').closest('tr')!
    expect(within(detailRow).getByText('¥800.00')).toBeInTheDocument()
    expect(within(detailRow).getByText('¥1100.00')).toBeInTheDocument()

    expect(
      within(itemResult).getByText('售后退款未找到对应订单：X'),
    ).toBeInTheDocument()
    expect(within(itemResult).getByText('¥50.00')).toBeInTheDocument()
    expect(within(itemResult).getByText('待处理', { selector: 'span' })).toBeInTheDocument()
  })

  it('filters summary rows, details and exceptions by the selected store without re-fetching', async () => {
    const api = stubWorkbench()
    const user = userEvent.setup()
    render(<StatisticsPage />)

    const summary = await screen.findByRole('region', { name: '每店汇总' })
    await within(summary).findByText('联调店')
    const itemResult = await screen.findByRole('region', { name: '每店月度销售额与支出结果' })
    expect(within(itemResult).getByText('售后退款未找到对应订单：X')).toBeInTheDocument()

    const callsBeforeFilter = api.statistics.latest.mock.calls.length
    await user.selectOptions(screen.getByLabelText('店铺'), 's2')

    expect(within(summary).queryByText('联调店')).not.toBeInTheDocument()
    const s2Row = within(summary).getByText('测试店').closest('tr')!
    expect(within(s2Row).getAllByText('¥0.00')).toHaveLength(3)

    expect(
      within(itemResult).queryByText('售后退款未找到对应订单：X'),
    ).not.toBeInTheDocument()
    expect(within(itemResult).getByText('暂无异常')).toBeInTheDocument()
    expect(within(itemResult).queryByText('店铺ID')).not.toBeInTheDocument()
    expect(api.statistics.latest.mock.calls.length).toBe(callsBeforeFilter)

    await user.selectOptions(screen.getByLabelText('店铺'), '')
    expect(within(summary).getByText('联调店')).toBeInTheDocument()
    expect(within(summary).getByText('测试店')).toBeInTheDocument()
    expect(within(itemResult).getByText('售后退款未找到对应订单：X')).toBeInTheDocument()
    expect(within(itemResult).getByText('店铺ID')).toBeInTheDocument()
    expect(api.statistics.latest.mock.calls.length).toBe(callsBeforeFilter)
  })

  it('runs statistics for the entered period and re-fetches latest; disposition updates re-fetch latest', async () => {
    const api = stubWorkbench()
    const user = userEvent.setup()
    render(<StatisticsPage />)

    const summary = await screen.findByRole('region', { name: '每店汇总' })
    await within(summary).findByText('联调店')

    const periodInput = screen.getByLabelText('账期')
    const nextPeriod = lastMonth() === '2026-11' ? '2026-10' : '2026-11'
    fireEvent.change(periodInput, { target: { value: nextPeriod } })
    await waitFor(() =>
      expect(api.statistics.latest).toHaveBeenCalledWith('store-sales-expense', nextPeriod),
    )

    const callsBeforeRun = api.statistics.latest.mock.calls.length
    await user.click(screen.getByRole('button', { name: '运行统计' }))
    await waitFor(() => expect(api.statistics.run).toHaveBeenCalledWith({ period: nextPeriod }))
    await waitFor(() =>
      expect(api.statistics.latest.mock.calls.length).toBeGreaterThan(callsBeforeRun),
    )
    expect(api.statistics.latest).toHaveBeenLastCalledWith('store-sales-expense', nextPeriod)

    const itemResult = await screen.findByRole('region', { name: '每店月度销售额与支出结果' })
    const exceptionRow = within(itemResult)
      .getByText('售后退款未找到对应订单：X')
      .closest('li')!
    const callsBeforeDisposition = api.statistics.latest.mock.calls.length
    await user.click(within(exceptionRow).getByRole('button', { name: '已处理' }))
    await waitFor(() =>
      expect(api.exceptions.setDisposition).toHaveBeenCalledWith(7, { disposition: 'handled' }),
    )
    await waitFor(() =>
      expect(api.statistics.latest.mock.calls.length).toBeGreaterThan(callsBeforeDisposition),
    )
    expect(api.statistics.latest).toHaveBeenLastCalledWith('store-sales-expense', nextPeriod)
  })

  it('saves the binding with edited params and refreshes bindings and latest', async () => {
    const api = stubWorkbench()
    const user = userEvent.setup()
    render(<StatisticsPage />)

    const card = await screen.findByRole('article', { name: '每店月度销售额与支出' })
    const latestCallsBefore = api.statistics.latest.mock.calls.length
    await waitFor(() => expect(api.statistics.latest).toHaveBeenCalled())

    await user.click(within(card).getByRole('checkbox', { name: '扣减售后退款' }))
    await user.click(within(card).getByRole('button', { name: '保存绑定' }))

    await waitFor(() =>
      expect(api.statistics.saveBinding).toHaveBeenCalledWith('store-sales-expense', {
        storeCategoryId: 'cat-store',
        enabled: true,
        params: { includeRefunds: false },
      }),
    )
    await waitFor(() =>
      expect(api.statistics.bindings.mock.calls.length).toBeGreaterThanOrEqual(2),
    )
    await waitFor(() =>
      expect(api.statistics.latest.mock.calls.length).toBeGreaterThan(latestCallsBefore),
    )
  })

  it('shows the empty hint when latest returns null for every item', async () => {
    const api = stubWorkbench()
    api.statistics.latest.mockResolvedValue(null)
    render(<StatisticsPage />)

    expect(
      await screen.findByText('暂无统计结果，请先采集数据后运行统计'),
    ).toBeInTheDocument()
  })

  it('ignores stale run results when the period changes while a run is in flight', async () => {
    const api = stubWorkbench()
    const oldRun = makeLatest()
    oldRun.exceptions[0].message = '旧账期异常'
    const newRun = makeLatest()
    newRun.exceptions[0].message = '新账期异常'
    api.statistics.latest.mockImplementation((_itemId: string, targetPeriod: string) =>
      Promise.resolve(targetPeriod === lastMonth() ? oldRun : newRun),
    )
    let resolveRun!: (value: { runIds: Record<string, string> }) => void
    api.statistics.run.mockImplementation(
      () =>
        new Promise<{ runIds: Record<string, string> }>((resolve) => {
          resolveRun = resolve
        }),
    )
    render(<StatisticsPage />)

    await screen.findByText('旧账期异常')
    const runButton = screen.getByRole('button', { name: '运行统计' })
    fireEvent.click(runButton)
    await waitFor(() => expect(api.statistics.run).toHaveBeenCalledWith({ period: lastMonth() }))

    const nextPeriod = lastMonth() === '2026-11' ? '2026-10' : '2026-11'
    fireEvent.change(screen.getByLabelText('账期'), { target: { value: nextPeriod } })
    await screen.findByText('新账期异常')

    await act(async () => {
      resolveRun({ runIds: { 'store-sales-expense': 'r2' } })
    })
    await waitFor(() => expect(runButton).toBeEnabled())
    // The late fetch for the old period is ignored; the new period's result stays visible.
    expect(api.statistics.latest).toHaveBeenLastCalledWith('store-sales-expense', lastMonth())
    expect(screen.queryByText('旧账期异常')).not.toBeInTheDocument()
    expect(screen.getByText('新账期异常')).toBeInTheDocument()
  })

  it('shows an error banner when initial loading fails', async () => {
    const api = stubWorkbench()
    api.statistics.items.mockRejectedValue(new Error('加载统计项失败'))
    render(<StatisticsPage />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('加载统计项失败')
  })
})
