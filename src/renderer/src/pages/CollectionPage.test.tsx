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
  CollectionBatchSummary,
  CollectionBinding,
  CollectionRun,
} from '../../../core/collection/runner'
import type { CollectionItemInfo } from '../../../core/collection/types'
import { formatDateTime, lastMonth } from '../utils'
import CollectionPage from './CollectionPage'

const CATEGORIES: Category[] = [
  { id: 'cat-jst', name: '聚水潭', profilePrefix: 'jst', sortOrder: 0 },
  { id: 'cat-store', name: '店铺', profilePrefix: 'store', sortOrder: 1 },
]

const ITEMS: CollectionItemInfo[] = [
  {
    id: 'jst-orders',
    name: '聚水潭-订单明细',
    description: '采订单',
    categoryHint: '聚水潭',
    paramFields: [
      { key: 'storeColumn', label: '店铺列', kind: 'text', default: '店铺' },
      { key: 'includeRefunds', label: '扣减', kind: 'boolean', default: true },
    ],
    datasets: [],
  },
]

const EMPTY_BINDING: CollectionBinding = {
  itemId: 'jst-orders',
  categoryId: null,
  accountIds: [],
  params: { storeColumn: '店铺', includeRefunds: true },
  enabled: true,
}

const ACCOUNTS: Account[] = [
  {
    id: 'acc1',
    categoryId: 'cat-jst',
    name: '聚水潭一号',
    profileDirName: 'jst-acct-111111',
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
    Pick<CollectionRun, 'id' | 'accountId' | 'accountName' | 'status'>,
): CollectionRun {
  return {
    batchId: 'b1',
    itemId: 'jst-orders',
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
      id: 'r1',
      accountId: 'acc1',
      accountName: '聚水潭一号',
      status: 'login_required',
      message: '登录已失效',
    }),
    makeRun({
      id: 'r2',
      accountId: 'acc2',
      accountName: '聚水潭二号',
      status: 'success',
      message: '采集完成',
      rowCounts: { orders: 12 },
      parseErrors: [{ rowNumber: 3, message: '金额为空' }],
    }),
    makeRun({
      id: 'r3',
      accountId: 'acc3',
      accountName: '聚水潭三号',
      status: 'failed',
      message: '页面超时',
    }),
    makeRun({ id: 'r4', accountId: 'acc4', accountName: '聚水潭四号', status: 'running' }),
    makeRun({ id: 'r5', accountId: 'acc5', accountName: '聚水潭五号', status: 'queued' }),
  ],
}

const FINISHED_BATCH: CollectionBatch = {
  ...RUNNING_BATCH,
  finishedAt: '2026-12-18T10:02:00.000Z',
  runs: RUNNING_BATCH.runs.map((run) => ({
    ...run,
    finishedAt: run.finishedAt ?? '2026-12-18T10:02:00.000Z',
  })),
}

const RETRY_RUNNING_BATCH: CollectionBatch = {
  id: 'b1',
  period: '2026-11',
  startedAt: '2026-12-18T10:00:00.000Z',
  finishedAt: null,
  runs: [
    ...FINISHED_BATCH.runs,
    makeRun({
      id: 'r-new',
      accountId: 'acc3',
      accountName: '聚水潭三号',
      status: 'running',
      startedAt: '2026-12-18T10:03:00.000Z',
    }),
  ],
}

const RETRY_FINISHED_BATCH: CollectionBatch = {
  ...RETRY_RUNNING_BATCH,
  finishedAt: '2026-12-18T10:04:00.000Z',
  runs: RETRY_RUNNING_BATCH.runs.map((run) =>
    run.id === 'r-new'
      ? { ...run, status: 'success' as const, finishedAt: '2026-12-18T10:04:00.000Z' }
      : run,
  ),
}

const BATCH_SUMMARIES: CollectionBatchSummary[] = [
  {
    id: 'b1',
    period: '2026-11',
    startedAt: '2026-12-18T10:00:00.000Z',
    finishedAt: '2026-12-18T10:02:00.000Z',
    total: 5,
    succeeded: 1,
    failed: 1,
    loginRequired: 1,
  },
]

function stubWorkbench() {
  const api = {
    settings: {
      getProfileRoot: vi.fn().mockResolvedValue('C:/root'),
      setProfileRoot: vi.fn().mockResolvedValue(undefined),
    },
    categories: {
      list: vi.fn().mockResolvedValue(CATEGORIES),
    },
    accounts: {
      list: vi.fn().mockResolvedValue(ACCOUNTS),
      openEnv: vi.fn().mockResolvedValue(undefined),
    },
    collection: {
      items: vi.fn().mockResolvedValue(ITEMS),
      bindings: vi.fn().mockResolvedValue([EMPTY_BINDING]),
      saveBinding: vi
        .fn()
        .mockImplementation(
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
      run: vi.fn().mockResolvedValue({ batchId: 'b1' }),
      getBatch: vi.fn().mockResolvedValue(FINISHED_BATCH),
      listBatches: vi.fn().mockResolvedValue(BATCH_SUMMARIES),
      retryRun: vi.fn().mockResolvedValue({ runId: 'r-new' }),
      cancelBatch: vi.fn().mockResolvedValue(undefined),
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
  it('renders item cards, preselects the hint category and saves bindings with params', async () => {
    const api = stubWorkbench()
    let stored: CollectionBinding[] = [EMPTY_BINDING]
    api.collection.bindings.mockImplementation(async () => stored)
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
        const saved: CollectionBinding = { itemId, ...input }
        stored = [saved]
        return saved
      },
    )
    const user = userEvent.setup()
    render(<CollectionPage />)

    expect(await screen.findByText('聚水潭-订单明细')).toBeInTheDocument()
    const card = screen.getByRole('article', { name: '聚水潭-订单明细' })
    expect(within(card).getByText('采订单')).toBeInTheDocument()
    expect(within(card).getByLabelText('分类')).toHaveValue('cat-jst')
    expect(within(card).getByLabelText('店铺列')).toHaveValue('店铺')
    expect(within(card).getByRole('checkbox', { name: '扣减' })).toBeChecked()
    expect(within(card).getByRole('checkbox', { name: '启用' })).toBeChecked()
    expect(within(card).getByText('未勾选任何账号 = 该分类全部账号')).toBeInTheDocument()

    await user.click(within(card).getByRole('checkbox', { name: '聚水潭一号' }))
    await user.click(within(card).getByRole('button', { name: '保存' }))

    await waitFor(() =>
      expect(api.collection.saveBinding).toHaveBeenCalledWith('jst-orders', {
        categoryId: 'cat-jst',
        accountIds: ['acc1'],
        params: { storeColumn: '店铺', includeRefunds: true },
        enabled: true,
      }),
    )
    expect(await within(card).findByText('已保存')).toBeInTheDocument()
    await waitFor(() =>
      expect(api.collection.bindings.mock.calls.length).toBeGreaterThanOrEqual(2),
    )

    await user.click(within(card).getByRole('checkbox', { name: '扣减' }))
    await user.click(within(card).getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(api.collection.saveBinding).toHaveBeenLastCalledWith('jst-orders', {
        categoryId: 'cat-jst',
        accountIds: ['acc1'],
        params: { storeColumn: '店铺', includeRefunds: false },
        enabled: true,
      }),
    )
  })

  it('keeps unsaved edits on other cards when one card is saved', async () => {
    const storeAccount: Account = {
      ...ACCOUNTS[0],
      id: 'acc-store',
      categoryId: 'cat-store',
      name: '店铺一号',
      profileDirName: 'store-acct-222222',
    }
    const secondItem: CollectionItemInfo = {
      id: 'store-expenses',
      name: '店铺-费用明细',
      description: '采费用',
      categoryHint: '店铺',
      paramFields: [{ key: 'storeColumn', label: '店铺列', kind: 'text', default: '店铺' }],
      datasets: [],
    }
    const api = stubWorkbench()
    api.collection.items.mockResolvedValue([ITEMS[0], secondItem])
    api.accounts.list.mockResolvedValue([...ACCOUNTS, storeAccount])
    const initialBindings: CollectionBinding[] = [
      {
        itemId: 'jst-orders',
        categoryId: 'cat-jst',
        accountIds: [],
        params: { storeColumn: '店铺', includeRefunds: true },
        enabled: true,
      },
      {
        itemId: 'store-expenses',
        categoryId: 'cat-store',
        accountIds: [],
        params: { storeColumn: '店铺' },
        enabled: true,
      },
    ]
    let stored: CollectionBinding[] = initialBindings
    api.collection.bindings.mockImplementation(async () =>
      stored.map((binding) => ({
        ...binding,
        accountIds: [...binding.accountIds],
        params: { ...binding.params },
      })),
    )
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
        const saved: CollectionBinding = { itemId, ...input }
        stored = [...stored.filter((binding) => binding.itemId !== itemId), saved]
        return saved
      },
    )
    const user = userEvent.setup()
    render(<CollectionPage />)

    const card1 = await screen.findByRole('article', { name: '聚水潭-订单明细' })
    const card2 = screen.getByRole('article', { name: '店铺-费用明细' })
    const storeInput = within(card2).getByLabelText('店铺列')
    await user.clear(storeInput)
    await user.type(storeInput, '店铺B')
    await user.click(within(card2).getByRole('checkbox', { name: '店铺一号' }))
    expect(within(card2).getByLabelText('店铺列')).toHaveValue('店铺B')
    expect(within(card2).getByRole('checkbox', { name: '店铺一号' })).toBeChecked()

    await user.click(within(card1).getByRole('checkbox', { name: '聚水潭一号' }))
    await user.click(within(card1).getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(api.collection.saveBinding).toHaveBeenCalledWith('jst-orders', {
        categoryId: 'cat-jst',
        accountIds: ['acc1'],
        params: { storeColumn: '店铺', includeRefunds: true },
        enabled: true,
      }),
    )
    expect(await within(card1).findByText('已保存')).toBeInTheDocument()
    await waitFor(() =>
      expect(api.collection.bindings.mock.calls.length).toBeGreaterThanOrEqual(2),
    )

    expect(within(card2).getByLabelText('店铺列')).toHaveValue('店铺B')
    expect(within(card2).getByRole('checkbox', { name: '店铺一号' })).toBeChecked()
    expect(within(card2).queryByRole('checkbox', { name: '聚水潭一号' })).not.toBeInTheDocument()
  })

  it('leaves category unbound when the hint matches no category', async () => {
    const api = stubWorkbench()
    api.collection.items.mockResolvedValue([
      { ...ITEMS[0], id: 'other', name: '未知采集项', categoryHint: '不存在的分类' },
    ])
    api.collection.bindings.mockResolvedValue([
      { ...EMPTY_BINDING, itemId: 'other', enabled: false },
    ])
    const user = userEvent.setup()
    render(<CollectionPage />)

    const card = await screen.findByRole('article', { name: '未知采集项' })
    expect(within(card).getByLabelText('分类')).toHaveValue('')
    expect(within(card).getByRole('checkbox', { name: '启用' })).not.toBeChecked()

    await user.click(within(card).getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(api.collection.saveBinding).toHaveBeenCalledWith('other', {
        categoryId: null,
        accountIds: [],
        params: { storeColumn: '店铺', includeRefunds: true },
        enabled: false,
      }),
    )
  })

  it('runs collection with the period, renders run rows, opens env and retries failed runs', async () => {
    vi.useFakeTimers()
    const api = stubWorkbench()
    api.collection.getBatch.mockResolvedValue(RUNNING_BATCH)
    render(<CollectionPage />)
    await flush()

    const periodInput = screen.getByLabelText('账期')
    expect(periodInput).toHaveValue(lastMonth())
    fireEvent.change(periodInput, { target: { value: '2026-11' } })
    expect(periodInput).toHaveValue('2026-11')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '一键采集' }))
    })
    await flush()

    expect(api.collection.run).toHaveBeenCalledWith({ period: '2026-11' })
    expect(api.collection.getBatch).toHaveBeenCalledWith('b1')

    const results = screen.getByRole('region', { name: '运行结果' })
    expect(within(results).getAllByText('聚水潭-订单明细')).toHaveLength(5)
    expect(within(results).getByText('聚水潭一号')).toBeInTheDocument()
    expect(within(results).getByText('成功')).toBeInTheDocument()
    expect(within(results).getByText('需重新登录')).toBeInTheDocument()
    expect(within(results).getByText('失败')).toBeInTheDocument()
    expect(within(results).getAllByText('进行中').length).toBeGreaterThanOrEqual(1)
    expect(within(results).getByText('排队')).toBeInTheDocument()
    expect(within(results).getByText('登录已失效')).toBeInTheDocument()
    expect(within(results).getByText('orders: 12')).toBeInTheDocument()
    expect(within(results).getByText('1 条：第3行：金额为空')).toBeInTheDocument()

    const loginRow = within(results).getByText('聚水潭一号').closest('tr')!
    await act(async () => {
      fireEvent.click(within(loginRow).getByRole('button', { name: '打开环境登录' }))
    })
    await flush()
    expect(api.accounts.openEnv).toHaveBeenCalledWith('acc1')

    await act(async () => {
      fireEvent.click(within(loginRow).getByRole('button', { name: '重试' }))
    })
    await flush()
    expect(api.collection.retryRun).toHaveBeenCalledWith('r1')

    const failedRow = within(results).getByText('聚水潭三号').closest('tr')!
    expect(within(failedRow).queryByRole('button', { name: '打开环境登录' })).not.toBeInTheDocument()
    await act(async () => {
      fireEvent.click(within(failedRow).getByRole('button', { name: '重试' }))
    })
    await flush()
    expect(api.collection.retryRun).toHaveBeenCalledWith('r3')
  })

  it('polls getBatch every second and stops polling once the batch is finished', async () => {
    vi.useFakeTimers()
    const api = stubWorkbench()
    api.collection.getBatch
      .mockResolvedValueOnce(RUNNING_BATCH)
      .mockResolvedValueOnce(FINISHED_BATCH)
      .mockResolvedValue(FINISHED_BATCH)
    render(<CollectionPage />)
    await flush()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '一键采集' }))
    })
    await flush()

    expect(api.collection.getBatch).toHaveBeenCalledTimes(1)
    const results = screen.getByRole('region', { name: '运行结果' })
    expect(within(results).queryByText('批次已完成')).not.toBeInTheDocument()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
    })
    await flush()

    expect(api.collection.getBatch).toHaveBeenCalledTimes(2)
    expect(within(results).getByText('批次已完成')).toBeInTheDocument()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    await flush()
    expect(api.collection.getBatch).toHaveBeenCalledTimes(2)
  })

  it('retries a failed run on a finished batch and resumes polling until it finishes again', async () => {
    vi.useFakeTimers()
    const api = stubWorkbench()
    api.collection.getBatch
      .mockResolvedValueOnce(FINISHED_BATCH)
      .mockResolvedValueOnce(RETRY_RUNNING_BATCH)
      .mockResolvedValue(RETRY_FINISHED_BATCH)
    render(<CollectionPage />)
    await flush()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '一键采集' }))
    })
    await flush()

    expect(api.collection.getBatch).toHaveBeenCalledTimes(1)
    const results = screen.getByRole('region', { name: '运行结果' })
    expect(within(results).getByText('批次已完成')).toBeInTheDocument()

    const failedRow = within(results).getByText('聚水潭三号').closest('tr')!
    await act(async () => {
      fireEvent.click(within(failedRow).getByRole('button', { name: '重试' }))
    })
    await flush()

    expect(api.collection.retryRun).toHaveBeenCalledWith('r3')
    expect(api.collection.getBatch).toHaveBeenCalledTimes(2)
    expect(within(results).queryByText('批次已完成')).not.toBeInTheDocument()
    expect(within(results).getByText('批次进行中')).toBeInTheDocument()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
    })
    await flush()
    expect(api.collection.getBatch).toHaveBeenCalledTimes(3)
    expect(within(results).getByText('批次已完成')).toBeInTheDocument()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })
    await flush()
    expect(api.collection.getBatch).toHaveBeenCalledTimes(3)
  })

  it('lists history batches on mount and loads a batch when clicked', async () => {
    const api = stubWorkbench()
    render(<CollectionPage />)

    const history = await screen.findByRole('region', { name: '历史批次' })
    const batchButton = await within(history).findByRole('button', { name: 'b1' })
    const row = batchButton.closest('tr')!
    expect(row).toHaveTextContent('2026-11')
    expect(row).toHaveTextContent(formatDateTime(BATCH_SUMMARIES[0].startedAt))
    expect(row).toHaveTextContent(formatDateTime(BATCH_SUMMARIES[0].finishedAt!))
    expect(row).toHaveTextContent('5')

    fireEvent.click(batchButton)
    await waitFor(() => expect(api.collection.getBatch).toHaveBeenCalledWith('b1'))

    const results = screen.getByRole('region', { name: '运行结果' })
    expect(await within(results).findByText('需重新登录')).toBeInTheDocument()
    expect(within(results).getByText('批次已完成')).toBeInTheDocument()
  })

  it('shows an error banner when initial loading fails', async () => {
    const api = stubWorkbench()
    api.collection.items.mockRejectedValue(new Error('加载采集项失败'))
    render(<CollectionPage />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('加载采集项失败')
  })
})
