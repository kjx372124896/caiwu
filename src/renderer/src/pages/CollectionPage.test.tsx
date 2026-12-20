// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkbenchApi } from '../../../shared/api'
import type { Account } from '../../../core/accounts/accounts'
import type { Category } from '../../../core/accounts/categories'
import type {
  CollectionBatch,
  CollectionBinding,
  CollectionRun,
} from '../../../core/collection/runner'
import type { CollectionItemInfo } from '../../../core/collection/types'
import { formatDateTime, lastMonth } from '../utils'
import { pickPeriod } from '../test-utils'
import CollectionPage from './CollectionPage'

const CATEGORIES: Category[] = [
  { id: 'cat-jst', name: '聚水潭', profilePrefix: 'jst', sortOrder: 0, isBuiltin: true },
  { id: 'cat-store', name: '店铺', profilePrefix: 'store', sortOrder: 1, isBuiltin: true },
]

const ITEMS: CollectionItemInfo[] = [
  {
    id: 'jst-orders',
    name: '聚水潭-订单明细',
    description: '采集聚水潭订单',
    categoryHint: '聚水潭',
    paramFields: [],
    tableName: 'jst_orders_data',
    tableTitle: '聚水潭订单明细',
  },
  {
    id: 'jst-refunds',
    name: '聚水潭-售后明细',
    description: '采集聚水潭售后',
    categoryHint: '聚水潭',
    paramFields: [],
    tableName: 'jst_refunds_data',
    tableTitle: '聚水潭售后明细',
  },
]

const ACCOUNTS: Account[] = [
  {
    id: 'acc1',
    categoryId: 'cat-jst',
    name: '二组',
    profileDirName: 'acct-acct-522273',
    defaultLoginUrl: '',
    loginStatus: 'ready',
    note: '',
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
    fields: {},
    links: {},
  },
]

function makeRun(
  overrides: Partial<CollectionRun> &
    Pick<CollectionRun, 'id' | 'itemId' | 'accountId' | 'accountName' | 'status'>,
): CollectionRun {
  return {
    batchId: 'b1',
    executorAccountId: null,
    itemName: '聚水潭-订单明细',
    message: '',
    logText: '',
    rawFileIds: [],
    rowCounts: {},
    parseErrors: [],
    startedAt: '2026-12-18T10:00:00.000Z',
    finishedAt: null,
    ...overrides,
  }
}

const RUNNING_BATCH: CollectionBatch = {
  id: 'b1',
  period: '2026-11',
  startedAt: '2026-12-18T10:00:00.000Z',
  finishedAt: null,
  runs: [
    makeRun({
      id: 'r-running',
      itemId: 'jst-orders',
      accountId: 'acc1',
      accountName: '二组',
      status: 'running',
    }),
  ],
}

const FINISHED_BATCH: CollectionBatch = {
  ...RUNNING_BATCH,
  finishedAt: '2026-12-18T10:01:00.000Z',
  runs: [
    makeRun({
      id: 'r-done',
      itemId: 'jst-orders',
      accountId: 'acc1',
      accountName: '二组',
      status: 'success',
      message: '',
      rowCounts: { 'jst-orders': 156 },
      startedAt: '2026-12-18T10:00:00.000Z',
      finishedAt: '2026-12-18T10:01:00.000Z',
    }),
  ],
}

const LOGIN_RUN = makeRun({
  id: 'r-login',
  batchId: 'b-old',
  itemId: 'jst-orders',
  accountId: 'acc1',
  accountName: '二组',
  status: 'login_required',
  message: '聚水潭登录已失效，请在环境中重新登录',
  finishedAt: '2026-12-18T09:00:00.000Z',
})

const FAILED_RUN = makeRun({
  id: 'r-failed',
  batchId: 'b-old',
  itemId: 'jst-refunds',
  itemName: '聚水潭-售后明细',
  accountId: 'acc1',
  accountName: '二组',
  status: 'failed',
  message: '脚本返回失败',
  finishedAt: '2026-12-18T09:00:00.000Z',
})

function stubWorkbench() {
  const api = {
    categories: { list: vi.fn().mockResolvedValue(CATEGORIES) },
    accounts: {
      list: vi.fn().mockResolvedValue(ACCOUNTS),
      openEnv: vi.fn().mockResolvedValue(undefined),
    },
    wpsSpreadsheets: {
      list: vi.fn().mockResolvedValue([]),
    },
    collection: {
      items: vi.fn().mockResolvedValue(ITEMS),
      bindings: vi.fn().mockResolvedValue([
        { itemId: 'jst-orders', categoryId: null, accountIds: [], params: {}, enabled: true },
        { itemId: 'jst-refunds', categoryId: null, accountIds: [], params: {}, enabled: true },
      ] as CollectionBinding[]),
      saveBinding: vi.fn().mockImplementation(
        async (
          itemId: string,
          input: {
            categoryId: string | null
            accountIds: string[]
            params: Record<string, unknown>
            enabled: boolean
          },
        ): Promise<CollectionBinding> => ({ itemId, ...input }),
      ),
      runItem: vi.fn().mockResolvedValue({ batchId: 'b1' }),
      latestRuns: vi.fn().mockResolvedValue({
        'jst-orders': null,
        'jst-refunds': null,
      } as Record<string, CollectionRun | null>),
      getBatch: vi.fn().mockResolvedValue(FINISHED_BATCH),
      retryRun: vi.fn().mockResolvedValue({ runId: 'r-retry' }),
      inspectWpsSpreadsheet: vi.fn().mockResolvedValue({ sheets: [] }),
    },
  }
  window.workbench = api as unknown as WorkbenchApi
  return api
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  delete (window as unknown as Record<string, unknown>).workbench
})

describe('CollectionPage', () => {
  it('renders one row per collection item with summary, last run and actions', async () => {
    const api = stubWorkbench()
    api.collection.latestRuns.mockResolvedValue({
      'jst-orders': LOGIN_RUN,
      'jst-refunds': FAILED_RUN,
    })
    render(<CollectionPage />)

    const ordersRow = (await screen.findByText('聚水潭-订单明细')).closest('tr')!
    expect(within(ordersRow).getByText('采集聚水潭订单')).toBeInTheDocument()
    expect(within(ordersRow).getByText('未配置账号')).toBeInTheDocument()
    expect(within(ordersRow).getByText('需重新登录')).toBeInTheDocument()
    expect(within(ordersRow).getByText('聚水潭登录已失效，请在环境中重新登录')).toBeInTheDocument()
    expect(within(ordersRow).getByText(formatDateTime(LOGIN_RUN.finishedAt!))).toBeInTheDocument()
    expect(within(ordersRow).getByRole('button', { name: '配置' })).toBeInTheDocument()
    expect(within(ordersRow).getByRole('button', { name: '采集' })).toBeInTheDocument()
    expect(within(ordersRow).getByRole('button', { name: '打开环境登录' })).toBeInTheDocument()
    expect(within(ordersRow).getByRole('button', { name: '重试' })).toBeInTheDocument()

    const refundsRow = screen.getByText('聚水潭-售后明细').closest('tr')!
    expect(within(refundsRow).getByText('失败')).toBeInTheDocument()
    expect(within(refundsRow).queryByRole('button', { name: '打开环境登录' })).not.toBeInTheDocument()
    expect(within(refundsRow).getByRole('button', { name: '重试' })).toBeInTheDocument()

    expect(screen.queryByRole('button', { name: '一键采集' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('账期')).toHaveValue(lastMonth())
  })

  it('configures an item binding through the modal and shows the saved summary', async () => {
    const api = stubWorkbench()
    const stored: CollectionBinding[] = []
    api.collection.saveBinding.mockImplementation(
      async (
        itemId: string,
        input: {
          categoryId: string | null
          accountIds: string[]
          params: Record<string, unknown>
          enabled: boolean
        },
      ): Promise<CollectionBinding> => {
        const saved = { itemId, ...input }
        stored.push(saved)
        return saved
      },
    )
    api.collection.bindings.mockImplementation(async () => stored)
    const user = userEvent.setup()
    render(<CollectionPage />)

    const row = (await screen.findByText('聚水潭-订单明细')).closest('tr')!
    await user.click(within(row).getByRole('button', { name: '配置' }))

    const dialog = screen.getByRole('dialog', { name: '配置 · 聚水潭-订单明细' })
    expect(within(dialog).getByLabelText('分类')).toHaveValue('cat-jst')
    await user.click(within(dialog).getByRole('checkbox', { name: '二组' }))
    await user.click(within(dialog).getByRole('button', { name: '保存' }))

    await waitFor(() =>
      expect(api.collection.saveBinding).toHaveBeenCalledWith('jst-orders', {
        categoryId: 'cat-jst',
        accountIds: ['acc1'],
        params: {},
        enabled: true,
      }),
    )
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '配置 · 聚水潭-订单明细' })).not.toBeInTheDocument(),
    )
    expect(within(row).getByText('聚水潭 / 二组')).toBeInTheDocument()
  })

  it('runs one item with the chosen period, polls the batch and shows progress then success', async () => {
    vi.useFakeTimers()
    const api = stubWorkbench()
    api.collection.getBatch
      .mockResolvedValueOnce(RUNNING_BATCH)
      .mockResolvedValueOnce(FINISHED_BATCH)
      .mockResolvedValue(FINISHED_BATCH)
    api.collection.latestRuns
      .mockResolvedValueOnce({ 'jst-orders': null, 'jst-refunds': null })
      .mockResolvedValue({ 'jst-orders': FINISHED_BATCH.runs[0], 'jst-refunds': null })
    render(<CollectionPage />)
    await flush()

    pickPeriod('账期', '2026-10')
    expect(screen.getByLabelText('账期')).toHaveValue('2026-10')
    const row = screen.getByText('聚水潭-订单明细').closest('tr')!
    await act(async () => {
      fireEvent.click(within(row).getByRole('button', { name: '采集' }))
    })
    await flush()

    expect(api.collection.runItem).toHaveBeenCalledWith('jst-orders', { period: '2026-10' })
    expect(api.collection.getBatch).toHaveBeenCalledWith('b1')
    expect(within(row).getByRole('button', { name: '采集中…' })).toBeDisabled()
    expect(within(row).getByText('进行中')).toBeInTheDocument()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
    })
    await flush()

    expect(api.collection.getBatch).toHaveBeenCalledTimes(2)
    expect(within(row).getByText('成功')).toBeInTheDocument()
    expect(within(row).getByText('写入 156 行')).toBeInTheDocument()
    expect(within(row).getByRole('button', { name: '采集' })).toBeEnabled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })
    await flush()
    expect(api.collection.getBatch).toHaveBeenCalledTimes(2)
  })

  it('opens the account environment and retries a failed run, resuming polling', async () => {
    vi.useFakeTimers()
    const api = stubWorkbench()
    const retryRunning: CollectionBatch = {
      id: 'b-old',
      period: '2026-11',
      startedAt: '2026-12-18T10:05:00.000Z',
      finishedAt: null,
      runs: [
        LOGIN_RUN,
        makeRun({
          id: 'r-retry',
          batchId: 'b-old',
          itemId: 'jst-orders',
          accountId: 'acc1',
          accountName: '二组',
          status: 'running',
          startedAt: '2026-12-18T10:05:00.000Z',
        }),
      ],
    }
    const retryFinished: CollectionBatch = {
      ...retryRunning,
      finishedAt: '2026-12-18T10:06:00.000Z',
      runs: retryRunning.runs.map((run) =>
        run.id === 'r-retry'
          ? { ...run, status: 'success' as const, rowCounts: { 'jst-orders': 9 }, finishedAt: '2026-12-18T10:06:00.000Z' }
          : run,
      ),
    }
    api.collection.latestRuns.mockResolvedValue({
      'jst-orders': LOGIN_RUN,
      'jst-refunds': FAILED_RUN,
    })
    api.collection.getBatch
      .mockResolvedValueOnce(retryRunning)
      .mockResolvedValueOnce(retryFinished)
      .mockResolvedValue(retryFinished)
    render(<CollectionPage />)
    await flush()

    const row = screen.getByText('聚水潭-订单明细').closest('tr')!
    await act(async () => {
      fireEvent.click(within(row).getByRole('button', { name: '打开环境登录' }))
    })
    await flush()
    expect(api.accounts.openEnv).toHaveBeenCalledWith('acc1')

    await act(async () => {
      fireEvent.click(within(row).getByRole('button', { name: '重试' }))
    })
    await flush()
    expect(api.collection.retryRun).toHaveBeenCalledWith('r-login')
    expect(api.collection.getBatch).toHaveBeenCalledWith('b-old')
    expect(within(row).getByRole('button', { name: '采集中…' })).toBeDisabled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
    })
    await flush()
    expect(api.collection.getBatch).toHaveBeenCalledTimes(2)
    expect(within(row).getByText('成功')).toBeInTheDocument()
    expect(within(row).getByText('写入 9 行')).toBeInTheDocument()
  })

  it('shows an error banner when running fails and on initial loading failure', async () => {
    const api = stubWorkbench()
    render(<CollectionPage />)
    const row = (await screen.findByText('聚水潭-订单明细')).closest('tr')!
    api.collection.runItem.mockRejectedValueOnce(new Error('请先配置账号分类'))
    await act(async () => {
      fireEvent.click(within(row).getByRole('button', { name: '采集' }))
    })
    await flush()
    expect(screen.getByRole('alert')).toHaveTextContent('请先配置账号分类')

    cleanup()
    const errorApi = stubWorkbench()
    errorApi.collection.items.mockRejectedValue(new Error('加载采集项失败'))
    render(<CollectionPage />)
    expect(await screen.findByRole('alert')).toHaveTextContent('加载采集项失败')
  })
  it('configures WPS purchase mapping with live sheet/header reading and saves tables', async () => {
    const api = stubWorkbench()
    const storeAccount: Account = {
      ...ACCOUNTS[0], id: 'store-1', categoryId: 'builtin-category-store', name: '店铺一号', profileDirName: '店铺账号店铺一号',
    }
    api.accounts.list.mockResolvedValue([storeAccount])
    const wpsItem: CollectionItemInfo = {
      id: 'wps-purchase-registration',
      name: 'WPS-采购登记',
      description: '采集 WPS 采购登记',
      categoryHint: 'WPS',
      paramFields: [],
      tableName: '采购登记明细',
      tableTitle: '采购登记明细',
    }
    api.collection.items.mockResolvedValue([...ITEMS, wpsItem])
    api.wpsSpreadsheets.list.mockResolvedValue([
      {
        id: 'ws-1', accountId: 'builtin-wps-account', storeAccountId: 'store-1',
        url: 'https://www.kdocs.cn/l/a', remark: '', sortOrder: 1,
        createdAt: '2026-12-19T00:00:00.000Z', updatedAt: '2026-12-19T00:00:00.000Z',
      },
    ])
    api.collection.bindings.mockResolvedValue([
      { itemId: 'jst-orders', categoryId: null, accountIds: [], params: {}, enabled: true },
      { itemId: 'jst-refunds', categoryId: null, accountIds: [], params: {}, enabled: true },
      { itemId: 'wps-purchase-registration', categoryId: null, accountIds: [], params: { tables: [] }, enabled: true },
    ] as CollectionBinding[])
    api.collection.inspectWpsSpreadsheet.mockImplementation(async (input: { spreadsheetId: string; sheetName?: string; previewRows?: number }) => {
      if (!input.sheetName) return { sheets: ['采购登记', '其他'] }
      if (input.previewRows) {
        return {
          firstRow: 1,
          previewRows: [
            ['采购登记表', '', '', '', '', ''],
            ['日期', '子订单号', '采购单号', '采购金额', '退款金额', '备注'],
            ['2026-11-02', 'SO-1', 'PO-1', '10', '0', ''],
          ],
        }
      }
      return { columns: ['日期', '子订单号', '采购单号', '采购金额', '退款金额', '备注'] }
    })
    const user = userEvent.setup()
    render(<CollectionPage />)
    const row = (await screen.findByText('WPS-采购登记')).closest('tr')!
    expect(within(row).getByText('未配置')).toBeInTheDocument()
    await user.click(within(row).getByRole('button', { name: '配置' }))

    const dialog = await screen.findByRole('dialog', { name: '配置 · WPS-采购登记' })
    await waitFor(() => expect(api.wpsSpreadsheets.list).toHaveBeenCalled())
    expect(within(dialog).queryByLabelText('分类')).not.toBeInTheDocument()
    expect(api.collection.inspectWpsSpreadsheet).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('checkbox', { name: /店铺一号/ }))
    await user.click(within(dialog).getByRole('button', { name: '刷新子表' }))
    await waitFor(() =>
      expect(api.collection.inspectWpsSpreadsheet).toHaveBeenCalledWith({ spreadsheetId: 'ws-1' }),
    )
    await user.selectOptions(within(dialog).getByLabelText('子表'), '采购登记')
    await waitFor(() =>
      expect(api.collection.inspectWpsSpreadsheet).toHaveBeenCalledWith({
        spreadsheetId: 'ws-1', sheetName: '采购登记', previewRows: 10,
      }),
    )
    const headerSelect = within(dialog).getByLabelText('表头行号')
    await waitFor(() =>
      expect(within(headerSelect).getByRole('option', { name: /第 2 行/ })).toBeInTheDocument(),
    )
    await user.selectOptions(headerSelect, '2')
    const fieldLabels: Record<string, string> = {
      日期: '日期', 子订单编号: '子订单号', 采购单号: '采购单号',
      登记采购金额: '采购金额', 登记退款金额: '退款金额',
    }
    for (const [label, option] of Object.entries(fieldLabels)) {
      await user.selectOptions(within(dialog).getByLabelText(label), option)
    }
    await user.click(within(dialog).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(api.collection.saveBinding).toHaveBeenCalled())
    expect(api.collection.saveBinding).toHaveBeenCalledWith('wps-purchase-registration', {
      categoryId: null,
      accountIds: [],
      params: {
        tables: [
          {
            spreadsheetId: 'ws-1',
            sheetName: '采购登记',
            headerRow: 2,
            columns: {
              date: '日期', subOrderNo: '子订单号', purchaseNo: '采购单号',
              purchaseAmount: '采购金额', refundAmount: '退款金额',
            },
          },
        ],
      },
      enabled: true,
    })
  })

  it('shows saved WPS mapping without re-reading and summarizes configured tables', async () => {
    const api = stubWorkbench()
    const storeAccount: Account = {
      ...ACCOUNTS[0], id: 'store-1', categoryId: 'builtin-category-store', name: '店铺一号', profileDirName: '店铺账号店铺一号',
    }
    api.accounts.list.mockResolvedValue([storeAccount])
    const wpsItem: CollectionItemInfo = {
      id: 'wps-purchase-registration', name: 'WPS-采购登记', description: '采集 WPS 采购登记',
      categoryHint: 'WPS', paramFields: [], tableName: '采购登记明细', tableTitle: '采购登记明细',
    }
    api.collection.items.mockResolvedValue([...ITEMS, wpsItem])
    api.wpsSpreadsheets.list.mockResolvedValue([
      {
        id: 'ws-1', accountId: 'builtin-wps-account', storeAccountId: 'store-1',
        url: 'https://www.kdocs.cn/l/a', remark: '', sortOrder: 1,
        createdAt: '2026-12-19T00:00:00.000Z', updatedAt: '2026-12-19T00:00:00.000Z',
      },
    ])
    api.collection.bindings.mockResolvedValue([
      { itemId: 'jst-orders', categoryId: null, accountIds: [], params: {}, enabled: true },
      { itemId: 'jst-refunds', categoryId: null, accountIds: [], params: {}, enabled: true },
      {
        itemId: 'wps-purchase-registration', categoryId: null, accountIds: [],
        params: {
          tables: [
            {
              spreadsheetId: 'ws-1', sheetName: '采购登记', headerRow: 2,
              columns: {
                date: '日期', subOrderNo: '子订单号', purchaseNo: '采购单号',
                purchaseAmount: '采购金额', refundAmount: '退款金额',
              },
            },
          ],
        },
        enabled: true,
      },
    ] as CollectionBinding[])
    const user = userEvent.setup()
    render(<CollectionPage />)
    const row = (await screen.findByText('WPS-采购登记')).closest('tr')!
    expect(within(row).getByText('已配置 1 份表格')).toBeInTheDocument()
    await user.click(within(row).getByRole('button', { name: '配置' }))
    const dialog = await screen.findByRole('dialog', { name: '配置 · WPS-采购登记' })
    await waitFor(() => expect(api.wpsSpreadsheets.list).toHaveBeenCalled())
    expect(within(dialog).getByLabelText('子表')).toHaveValue('采购登记')
    expect(within(dialog).getByLabelText('表头行号')).toHaveValue('2')
    expect(within(dialog).getByLabelText('子订单编号')).toHaveValue('子订单号')
    expect(api.collection.inspectWpsSpreadsheet).not.toHaveBeenCalled()
  })

  it('opens the WPS executor environment for a login_required WPS run', async () => {
    const api = stubWorkbench()
    const wpsItem: CollectionItemInfo = {
      id: 'wps-purchase-registration', name: 'WPS-采购登记', description: '采集 WPS 采购登记',
      categoryHint: 'WPS', paramFields: [], tableName: '采购登记明细', tableTitle: '采购登记明细',
    }
    api.collection.items.mockResolvedValue([...ITEMS, wpsItem])
    api.collection.latestRuns.mockResolvedValue({
      'jst-orders': null,
      'jst-refunds': null,
      'wps-purchase-registration': makeRun({
        id: 'r-wps-login', itemId: 'wps-purchase-registration', itemName: 'WPS-采购登记',
        accountId: 'store-1', accountName: '店铺一号', executorAccountId: 'builtin-wps-account',
        status: 'login_required', message: 'WPS 登录已失效，请在 WPS 环境中重新登录',
        finishedAt: '2026-12-18T09:00:00.000Z',
      }),
    })
    const user = userEvent.setup()
    render(<CollectionPage />)
    const row = (await screen.findByText('WPS-采购登记')).closest('tr')!
    await user.click(within(row).getByRole('button', { name: '打开环境登录' }))
    await waitFor(() => expect(api.accounts.openEnv).toHaveBeenCalledWith('builtin-wps-account'))
  })

})
