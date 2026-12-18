// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkbenchApi } from '../../../shared/api'
import type {
  DatasetColumn,
  DatasetDef,
  DatasetQueryResult,
  RawFileInfo,
} from '../../../core/data/datasets'
import type {
  CollectionBatch,
  CollectionBatchSummary,
  CollectionRun,
} from '../../../core/collection/runner'
import DataPage from './DataPage'
import { formatDateTime } from '../utils'

const COLUMNS: DatasetColumn[] = [
  { key: 'store_name', label: '店铺', kind: 'text' },
  { key: 'order_no', label: '订单号', kind: 'text' },
  { key: 'amount_cents', label: '金额', kind: 'money' },
]

const DATASETS: DatasetDef[] = [
  {
    id: 'jst-orders',
    title: '聚水潭订单明细',
    itemId: 'jst-orders',
    table: 'jst_orders',
    columns: COLUMNS,
  },
]

const SECOND_DATASET: DatasetDef = {
  id: 'jst-refunds',
  title: '聚水潭退款明细',
  itemId: 'jst-refunds',
  table: 'jst_refunds',
  columns: [{ key: 'refund_no', label: '退款单号', kind: 'text' }],
}

const QUERY_RESULT: DatasetQueryResult = {
  columns: COLUMNS,
  rows: [{ store_name: '联调店', order_no: 'A1', amount_cents: 110000 }],
  total: 1,
}

const RAW_FILES: RawFileInfo[] = [
  {
    id: 'rf1',
    path: 'C:/raw/a.xlsx',
    sha256: 'x',
    source: 'jst-orders',
    period: '2026-11',
    ownerType: 'account',
    ownerId: 'acc1',
    ownerName: '聚水潭一号',
    batchId: 'b',
    isCurrent: true,
    parseStatus: 'done',
    importedAt: '2026-12-01T00:00:00.000Z',
  },
]

const BATCH_SUMMARIES: CollectionBatchSummary[] = [
  {
    id: 'b1',
    period: '2026-11',
    startedAt: '2026-12-01T09:00:00.000Z',
    finishedAt: '2026-12-01T09:05:00.000Z',
    total: 1,
    succeeded: 1,
    failed: 0,
    loginRequired: 0,
  },
]

const BATCH_RUNS: CollectionRun[] = [
  {
    id: 'r1',
    batchId: 'b1',
    itemId: 'jst-orders',
    itemName: '聚水潭订单明细',
    accountId: 'acc1',
    accountName: '聚水潭一号',
    status: 'success',
    message: '采集完成',
    logText: '',
    rawFileIds: ['rf1'],
    rowCounts: { orders: 12 },
    parseErrors: [],
    startedAt: '2026-12-01T09:00:00.000Z',
    finishedAt: '2026-12-01T09:05:00.000Z',
  },
]

const BATCH: CollectionBatch = {
  id: 'b1',
  period: '2026-11',
  startedAt: '2026-12-01T09:00:00.000Z',
  finishedAt: '2026-12-01T09:05:00.000Z',
  runs: BATCH_RUNS,
}

function stubWorkbench() {
  const api = {
    data: {
      datasets: vi.fn().mockResolvedValue(DATASETS),
      queryDataset: vi.fn().mockResolvedValue(QUERY_RESULT),
      listRawFiles: vi.fn().mockResolvedValue(RAW_FILES),
      revealRawFile: vi.fn().mockResolvedValue(undefined),
    },
    collection: {
      listBatches: vi.fn().mockResolvedValue(BATCH_SUMMARIES),
      getBatch: vi.fn().mockResolvedValue(BATCH),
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

describe('DataPage', () => {
  it('shows the datasets tab by default, renders the dataset list and localized money cells, and queries with the period', async () => {
    const api = stubWorkbench()
    const user = userEvent.setup()
    render(<DataPage />)

    expect(screen.getByRole('button', { name: '数据集' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '原始报表' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    expect(screen.getByRole('button', { name: '采集记录' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )

    expect(await screen.findByRole('button', { name: '聚水潭订单明细' })).toBeInTheDocument()
    expect(api.data.datasets).toHaveBeenCalledTimes(1)

    const table = await screen.findByRole('table')
    expect(within(table).getByRole('columnheader', { name: '店铺' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '订单号' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '金额' })).toBeInTheDocument()
    expect(within(table).getByText('联调店')).toBeInTheDocument()
    expect(within(table).getByText('A1')).toBeInTheDocument()
    expect(within(table).getByText('¥1100.00')).toBeInTheDocument()
    expect(screen.getByText('共 1 条')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '下一页' })).not.toBeInTheDocument()

    await user.type(screen.getByLabelText('账期'), '2026-11')
    await user.click(screen.getByRole('button', { name: '查询' }))
    await waitFor(() => {
      expect(api.data.queryDataset).toHaveBeenLastCalledWith({
        datasetId: 'jst-orders',
        period: '2026-11',
        filters: undefined,
        limit: 50,
        offset: 0,
      })
    })
  })

  it('filters by the first text column when a keyword is entered', async () => {
    const api = stubWorkbench()
    const user = userEvent.setup()
    render(<DataPage />)
    await screen.findByRole('table')

    await user.type(screen.getByLabelText('关键词'), '联调店')
    await user.click(screen.getByRole('button', { name: '查询' }))

    await waitFor(() => {
      expect(api.data.queryDataset).toHaveBeenLastCalledWith({
        datasetId: 'jst-orders',
        period: undefined,
        filters: { store_name: '联调店' },
        limit: 50,
        offset: 0,
      })
    })
  })

  it('switches to raw files and shows basename, owner, version and localized parse status', async () => {
    const api = stubWorkbench()
    const user = userEvent.setup()
    render(<DataPage />)
    await screen.findByRole('table')

    await user.click(screen.getByRole('button', { name: '原始报表' }))
    expect(screen.getByRole('button', { name: '原始报表' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(api.data.listRawFiles).toHaveBeenCalled()

    const table = await screen.findByRole('table')
    expect(within(table).getByRole('columnheader', { name: '账期' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '来源' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '所属账号' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '文件名' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '采集时间' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '版本' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '解析状态' })).toBeInTheDocument()

    const fileCell = within(table).getByText('a.xlsx')
    const row = fileCell.closest('tr') as HTMLElement
    expect(within(row).getByText('2026-11')).toBeInTheDocument()
    expect(within(row).getByText('jst-orders')).toBeInTheDocument()
    expect(within(row).getByText('聚水潭一号')).toBeInTheDocument()
    expect(within(row).getByText('当前')).toBeInTheDocument()
    expect(within(row).getByText('已解析')).toBeInTheDocument()
    expect(within(row).getByText(formatDateTime(RAW_FILES[0].importedAt))).toBeInTheDocument()
    expect(within(table).queryByText('C:/raw/a.xlsx')).not.toBeInTheDocument()

    await user.click(within(row).getByRole('button', { name: '在文件夹中显示' }))
    await waitFor(() => expect(api.data.revealRawFile).toHaveBeenCalledWith('rf1'))
  })

  it('shows an error banner when revealing a raw file fails', async () => {
    const api = stubWorkbench()
    api.data.revealRawFile.mockRejectedValue(new Error('原始文件不存在：rf1'))
    const user = userEvent.setup()
    render(<DataPage />)
    await screen.findByRole('table')

    await user.click(screen.getByRole('button', { name: '原始报表' }))
    const table = await screen.findByRole('table')
    const row = within(table).getByText('a.xlsx').closest('tr') as HTMLElement
    await user.click(within(row).getByRole('button', { name: '在文件夹中显示' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('原始文件不存在：rf1')
  })

  it('switches to collection batches and shows run details for a clicked batch', async () => {
    const api = stubWorkbench()
    const user = userEvent.setup()
    render(<DataPage />)
    await screen.findByRole('table')

    await user.click(screen.getByRole('button', { name: '采集记录' }))
    expect(screen.getByRole('button', { name: '采集记录' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(api.collection.listBatches).toHaveBeenCalled()

    const batchButton = await screen.findByRole('button', { name: 'b1' })
    expect(screen.getByText('2026-11')).toBeInTheDocument()
    await user.click(batchButton)

    await waitFor(() => expect(api.collection.getBatch).toHaveBeenCalledWith('b1'))
    const detail = screen.getByRole('region', { name: '批次明细' })
    const table = await within(detail).findByRole('table')
    expect(within(table).getByText('聚水潭订单明细')).toBeInTheDocument()
    expect(within(table).getByText('聚水潭一号')).toBeInTheDocument()
    expect(within(table).getByText('成功')).toBeInTheDocument()
    expect(within(table).getByText('采集完成')).toBeInTheDocument()
    expect(within(table).getByText('orders: 12')).toBeInTheDocument()
  })

  it('paginates results and resets to the first page when switching datasets', async () => {
    const api = stubWorkbench()
    api.data.datasets.mockResolvedValue([...DATASETS, SECOND_DATASET])
    api.data.queryDataset.mockResolvedValue({ ...QUERY_RESULT, total: 120 })
    const user = userEvent.setup()
    render(<DataPage />)

    await screen.findByText('共 120 条')
    expect(api.data.queryDataset).toHaveBeenLastCalledWith(
      expect.objectContaining({ datasetId: 'jst-orders', offset: 0 }),
    )

    await user.click(screen.getByRole('button', { name: '下一页' }))
    await waitFor(() => {
      expect(api.data.queryDataset).toHaveBeenLastCalledWith(
        expect.objectContaining({ datasetId: 'jst-orders', offset: 50 }),
      )
    })
    expect(screen.getByRole('button', { name: '上一页' })).toBeEnabled()

    await user.click(screen.getByRole('button', { name: '聚水潭退款明细' }))
    await waitFor(() => {
      expect(api.data.queryDataset).toHaveBeenLastCalledWith(
        expect.objectContaining({ datasetId: 'jst-refunds', offset: 0 }),
      )
    })
  })

  it('shows an error banner instead of crashing when datasets fail to load', async () => {
    const api = stubWorkbench()
    api.data.datasets.mockRejectedValue(new Error('数据库不可用'))
    render(<DataPage />)

    expect(await screen.findByRole('alert')).toHaveTextContent('数据库不可用')
  })
})
