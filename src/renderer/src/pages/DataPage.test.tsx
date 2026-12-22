// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
import type { BillAccountMapping } from '../../../core/imports/accountMappings'
import type {
  CollectionBatch,
  CollectionBatchSummary,
  CollectionRun,
} from '../../../core/collection/runner'
import DataPage from './DataPage'
import { formatDateTime } from '../utils'
import { pickPeriod } from '../test-utils'

const COLUMNS: DatasetColumn[] = [
  { key: '店铺', label: '店铺', kind: 'text' },
  { key: '内部订单号', label: '内部订单号', kind: 'text' },
  { key: '金额', label: '金额', kind: 'text' },
]

const DATASETS: DatasetDef[] = [
  {
    id: 'jst-orders',
    title: '聚水潭订单明细',
    itemId: 'jst-orders',
    table: 'jst_orders_data',
    columns: COLUMNS,
  },
]

const SECOND_DATASET: DatasetDef = {
  id: 'jst-refunds',
  title: '聚水潭退款明细',
  itemId: 'jst-refunds',
  table: 'jst_refunds_data',
  columns: [{ key: '退款单号', label: '退款单号', kind: 'text' }],
}

const QUERY_RESULT: DatasetQueryResult = {
  columns: COLUMNS,
  rows: [{ 店铺: '联调店', 内部订单号: '2450750', 金额: 1100 }],
  total: 1,
}

const RAW_FILES: RawFileInfo[] = [
  {
    id: 'rf1',
    path: 'C:/raw/a.json',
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
    executorAccountId: null,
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
      importManualBill: vi.fn().mockResolvedValue({
        rawFile: RAW_FILES[0],
        parseStatus: 'done',
        rowCount: 2,
        parseErrors: [],
        failure: null,
        tableName: '店铺支付宝账单',
        columnCount: 12,
      }),
      listBillAccountMappings: vi.fn().mockResolvedValue([]),
      saveBillAccountMapping: vi.fn().mockResolvedValue({
        datasetId: 'store-alipay-bill',
        accountId: '2088',
        accountName: '一号店',
        updatedAt: '2026-12-19T00:00:00.000Z',
      }),
      removeBillAccountMapping: vi.fn().mockResolvedValue(undefined),
      exportDataset: vi.fn().mockResolvedValue({
        canceled: false,
        filePath: 'C:/exports/聚水潭订单明细.xlsx',
        rowCount: 1,
      }),
      exportTable: vi.fn().mockResolvedValue({
        canceled: false,
        filePath: 'C:/exports/table.xlsx',
        rowCount: 1,
      }),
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
  localStorage.clear()
  vi.restoreAllMocks()
  delete (window as unknown as Record<string, unknown>).workbench
})

describe('DataPage', () => {
  it('shows the data tables tab by default, renders raw field columns and queries with the period', async () => {
    const api = stubWorkbench()
    const user = userEvent.setup()
    render(<DataPage />)

    expect(screen.getByRole('button', { name: '数据表' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '原始报表' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    expect(screen.getByRole('button', { name: '采集记录' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )

    expect(
      await screen.findByRole('button', { name: /聚水潭订单明细/ }),
    ).toBeInTheDocument()
    expect(api.data.datasets).toHaveBeenCalledTimes(1)

    const table = await screen.findByRole('table')
    expect(within(table).getByRole('columnheader', { name: '店铺' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '内部订单号' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '金额' })).toBeInTheDocument()
    expect(within(table).getByText('联调店')).toBeInTheDocument()
    expect(within(table).getByText('2450750')).toBeInTheDocument()
    expect(within(table).getByText('1100')).toBeInTheDocument()
    expect(screen.getByText('第 1–1 条，共 1 条')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '下一页' })).not.toBeInTheDocument()

    pickPeriod('账期', '2026-11')
    await user.click(screen.getByRole('button', { name: '查询' }))
    await waitFor(() => {
      expect(api.data.queryDataset).toHaveBeenLastCalledWith({
        datasetId: 'jst-orders',
        period: '2026-11',
        keyword: undefined,
        limit: 50,
        offset: 0,
      })
    })
  })

  it('searches all fields with the keyword input', async () => {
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
        keyword: '联调店',
        limit: 50,
        offset: 0,
      })
    })
  })

  it('submits the query when pressing Enter in the keyword input', async () => {
    const api = stubWorkbench()
    const user = userEvent.setup()
    render(<DataPage />)
    await screen.findByRole('table')

    await user.type(screen.getByLabelText('关键词'), '联调店')
    await user.keyboard('{Enter}')

    await waitFor(() => {
      expect(api.data.queryDataset).toHaveBeenLastCalledWith({
        datasetId: 'jst-orders',
        period: undefined,
        keyword: '联调店',
        limit: 50,
        offset: 0,
      })
    })
  })

  it('resets the inputs and applied filters from the 重置 button', async () => {
    const api = stubWorkbench()
    const user = userEvent.setup()
    render(<DataPage />)
    await screen.findByRole('table')

    expect(screen.queryByRole('button', { name: '重置' })).not.toBeInTheDocument()

    pickPeriod('账期', '2026-11')
    await user.click(screen.getByRole('button', { name: '查询' }))
    await waitFor(() => {
      expect(api.data.queryDataset).toHaveBeenLastCalledWith(
        expect.objectContaining({ period: '2026-11', keyword: undefined }),
      )
    })
    expect(screen.getByRole('button', { name: '重置' })).toBeInTheDocument()

    await user.type(screen.getByLabelText('关键词'), '联调店')
    await user.click(screen.getByRole('button', { name: '查询' }))
    await waitFor(() => {
      expect(api.data.queryDataset).toHaveBeenLastCalledWith(
        expect.objectContaining({ period: '2026-11', keyword: '联调店' }),
      )
    })

    await user.click(screen.getByRole('button', { name: '重置' }))

    expect(screen.getByLabelText('关键词')).toHaveValue('')
    expect(screen.getByLabelText('账期')).toHaveValue('')
    await waitFor(() => {
      expect(api.data.queryDataset).toHaveBeenLastCalledWith({
        datasetId: 'jst-orders',
        period: undefined,
        keyword: undefined,
        limit: 50,
        offset: 0,
      })
    })
    expect(screen.queryByRole('button', { name: '重置' })).not.toBeInTheDocument()
  })

  it('shows distinct empty states for an empty table and filtered-out results', async () => {
    const api = stubWorkbench()
    api.data.queryDataset.mockResolvedValue({ columns: COLUMNS, rows: [], total: 0 })
    const user = userEvent.setup()
    render(<DataPage />)

    expect(await screen.findByText('该数据表暂无数据')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '清空筛选' })).not.toBeInTheDocument()
    expect(screen.getByText('共 0 条')).toBeInTheDocument()

    await user.type(screen.getByLabelText('关键词'), '不存在')
    await user.click(screen.getByRole('button', { name: '查询' }))

    expect(await screen.findByText('没有匹配的数据')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '清空筛选' }))

    await waitFor(() => {
      expect(api.data.queryDataset).toHaveBeenLastCalledWith({
        datasetId: 'jst-orders',
        period: undefined,
        keyword: undefined,
        limit: 50,
        offset: 0,
      })
    })
    expect(await screen.findByText('该数据表暂无数据')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '清空筛选' })).not.toBeInTheDocument()
  })

  it('hides columns from column settings, persists them and keeps new fields visible', async () => {
    const api = stubWorkbench()
    const user = userEvent.setup()
    render(<DataPage />)
    const table = await screen.findByRole('table')

    await user.click(screen.getByRole('button', { name: '列设置 3/3' }))
    const dialog = screen.getByRole('dialog', { name: '列设置' })
    await user.click(within(dialog).getByRole('checkbox', { name: '店铺' }))

    expect(within(table).queryByRole('columnheader', { name: '店铺' })).not.toBeInTheDocument()
    const headers = within(table).getAllByRole('columnheader')
    expect(headers).toHaveLength(2)
    expect(headers[0]).toHaveAccessibleName('内部订单号')
    expect(headers[0]).toHaveClass('sticky-col')
    expect(within(table).queryByText('联调店')).not.toBeInTheDocument()
    const firstCell = table.querySelector('tbody tr td') as HTMLElement
    expect(firstCell).toHaveClass('sticky-col')
    expect(firstCell).toHaveAttribute('title', '2450750')
    expect(screen.getByRole('button', { name: '列设置 2/3' })).toBeInTheDocument()
    expect(localStorage.getItem('data-page:hidden-columns:jst-orders')).toBe('["店铺"]')

    cleanup()
    const extraColumn: DatasetColumn = { key: '备注', label: '备注', kind: 'text' }
    api.data.datasets.mockResolvedValue([
      { ...DATASETS[0], columns: [...COLUMNS, extraColumn] },
    ])
    api.data.queryDataset.mockResolvedValue({
      columns: [...COLUMNS, extraColumn],
      rows: [{ 店铺: '联调店', 内部订单号: '2450750', 金额: 1100, 备注: '加急' }],
      total: 1,
    })

    render(<DataPage />)
    const nextTable = await screen.findByRole('table')
    const nextHeaders = within(nextTable).getAllByRole('columnheader')
    await waitFor(() => {
      expect(nextHeaders.map((header) => header.textContent)).toEqual([
        '内部订单号',
        '金额',
        '备注',
      ])
    })
    expect(within(nextTable).queryByRole('columnheader', { name: '店铺' })).not.toBeInTheDocument()
    expect(within(nextTable).getByRole('columnheader', { name: '备注' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '列设置 3/4' })).toBeInTheDocument()
  })

  it('guides the user when all columns are hidden and restores them with 全选', async () => {
    stubWorkbench()
    const user = userEvent.setup()
    render(<DataPage />)
    await screen.findByRole('table')

    await user.click(screen.getByRole('button', { name: '列设置 3/3' }))
    const dialog = screen.getByRole('dialog', { name: '列设置' })
    await user.click(within(dialog).getByRole('button', { name: '清空' }))

    expect(screen.getByText('请在上方「列设置」中勾选要显示的列')).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '列设置 0/3' })).toBeInTheDocument()
    expect(localStorage.getItem('data-page:hidden-columns:jst-orders')).toBe(
      '["店铺","内部订单号","金额"]',
    )

    await user.click(within(dialog).getByRole('button', { name: '全选' }))
    expect(await screen.findByRole('table')).toBeInTheDocument()
    expect(screen.getAllByRole('columnheader')).toHaveLength(3)
    expect(screen.getByRole('button', { name: '列设置 3/3' })).toBeInTheDocument()
    expect(localStorage.getItem('data-page:hidden-columns:jst-orders')).toBeNull()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: '列设置' })).not.toBeInTheDocument()
  })

  it('ignores corrupted or stale hidden column storage', async () => {
    stubWorkbench()
    localStorage.setItem('data-page:hidden-columns:jst-orders', 'not-json')
    const { unmount } = render(<DataPage />)
    let table = await screen.findByRole('table')
    expect(within(table).getAllByRole('columnheader')).toHaveLength(3)
    expect(screen.getByRole('button', { name: '列设置 3/3' })).toBeInTheDocument()

    unmount()
    localStorage.setItem('data-page:hidden-columns:jst-orders', '["不存在字段"]')
    render(<DataPage />)
    table = await screen.findByRole('table')
    expect(within(table).getAllByRole('columnheader')).toHaveLength(3)
    expect(screen.getByRole('button', { name: '列设置 3/3' })).toBeInTheDocument()
  })

  it('sizes columns by header labels and marks header and first cell for ellipsis', async () => {
    stubWorkbench()
    render(<DataPage />)
    const table = await screen.findByRole('table')

    const cols = Array.from(table.querySelectorAll('col'))
    expect(cols.map((col) => col.style.width)).toEqual(['96px', '102px', '96px'])
    expect(table.style.width).toBe('294px')

    const headers = within(table).getAllByRole('columnheader')
    for (const header of headers) expect(header).toHaveClass('cell-ellipsis')
    expect(headers[0]).toHaveClass('sticky-col')
    expect(headers[1]).not.toHaveClass('sticky-col')

    const firstRow = table.querySelector('tbody tr') as HTMLElement
    const cells = Array.from(firstRow.querySelectorAll('td'))
    expect(cells[0]).toHaveClass('cell-ellipsis', 'sticky-col')
    expect(cells[0]).toHaveAttribute('title', '联调店')
    expect(cells[1]).toHaveClass('cell-ellipsis')
    expect(cells[1]).not.toHaveClass('sticky-col')
    expect(cells[1]).toHaveAttribute('title', '2450750')
  })

  it('shows the field count for each dataset in the list', async () => {
    stubWorkbench()
    render(<DataPage />)
    await screen.findByRole('table')

    const item = screen.getByRole('button', { name: /聚水潭订单明细/ })
    expect(within(item).getByText('3 个字段')).toBeInTheDocument()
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

    const fileCell = within(table).getByText('a.json')
    const row = fileCell.closest('tr') as HTMLElement
    expect(within(row).getByText('2026-11')).toBeInTheDocument()
    expect(within(row).getByText('jst-orders')).toBeInTheDocument()
    expect(within(row).getByText('聚水潭一号')).toBeInTheDocument()
    expect(within(row).getByText('当前')).toBeInTheDocument()
    expect(within(row).getByText('已解析')).toBeInTheDocument()
    expect(within(row).getByText(formatDateTime(RAW_FILES[0].importedAt))).toBeInTheDocument()
    expect(within(table).queryByText('C:/raw/a.json')).not.toBeInTheDocument()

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
    const row = within(table).getByText('a.json').closest('tr') as HTMLElement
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

  it('paginates results and resets to the first page when switching tables', async () => {
    const api = stubWorkbench()
    api.data.datasets.mockResolvedValue([...DATASETS, SECOND_DATASET])
    api.data.queryDataset.mockResolvedValue({ ...QUERY_RESULT, total: 120 })
    const user = userEvent.setup()
    render(<DataPage />)

    await screen.findByText(/共 120 条/)
    expect(screen.getByText('第 1–1 条，共 120 条')).toBeInTheDocument()
    expect(screen.getByText('1 / 3')).toBeInTheDocument()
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
    expect(screen.getByText('2 / 3')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /聚水潭退款明细/ }))
    await waitFor(() => {
      expect(api.data.queryDataset).toHaveBeenLastCalledWith(
        expect.objectContaining({ datasetId: 'jst-refunds', offset: 0 }),
      )
    })
  })

  it('marks the result pane as loading while a query is pending', async () => {
    const api = stubWorkbench()
    let resolveQuery: ((value: DatasetQueryResult) => void) | undefined
    api.data.queryDataset
      .mockResolvedValueOnce(QUERY_RESULT)
      .mockImplementationOnce(
        () =>
          new Promise<DatasetQueryResult>((resolve) => {
            resolveQuery = resolve
          }),
      )
    const user = userEvent.setup()
    render(<DataPage />)
    await screen.findByRole('table')
    const pane = screen.getByRole('region', { name: '数据表查询' })
    expect(pane).not.toHaveClass('loading')

    await user.click(screen.getByRole('button', { name: '查询' }))
    await waitFor(() => expect(pane).toHaveClass('loading'))

    await act(async () => {
      resolveQuery?.(QUERY_RESULT)
    })
    await waitFor(() => expect(pane).not.toHaveClass('loading'))
  })

  it('keeps hidden columns isolated per dataset', async () => {
    const api = stubWorkbench()
    const refundColumns: DatasetColumn[] = [
      { key: '退款单号', label: '退款单号', kind: 'text' },
      { key: '退款金额', label: '退款金额', kind: 'money' },
    ]
    const datasets: DatasetDef[] = [
      DATASETS[0],
      { ...SECOND_DATASET, columns: refundColumns },
    ]
    api.data.datasets.mockResolvedValue(datasets)
    api.data.queryDataset.mockImplementation((input: { datasetId: string }) =>
      Promise.resolve(
        input.datasetId === 'jst-orders'
          ? QUERY_RESULT
          : {
              columns: refundColumns,
              rows: [{ 退款单号: 'R1', 退款金额: 20 }],
              total: 1,
            },
      ),
    )
    localStorage.setItem('data-page:hidden-columns:jst-orders', '["店铺"]')
    localStorage.setItem('data-page:hidden-columns:jst-refunds', '["退款单号"]')
    const user = userEvent.setup()
    render(<DataPage />)

    let table = await screen.findByRole('table')
    await waitFor(() => {
      expect(within(table).getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
        '内部订单号',
        '金额',
      ])
    })
    expect(screen.getByRole('button', { name: '列设置 2/3' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /聚水潭退款明细/ }))
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '列设置 1/2' })).toBeInTheDocument()
    })
    table = await screen.findByRole('table')
    expect(within(table).getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      '退款金额',
    ])

    await user.click(screen.getByRole('button', { name: /聚水潭订单明细/ }))
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '列设置 2/3' })).toBeInTheDocument()
    })
    table = await screen.findByRole('table')
    expect(within(table).getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      '内部订单号',
      '金额',
    ])
  })

  it('resets the pager to the first page immediately when 重置 is clicked even if the reset fails', async () => {
    const api = stubWorkbench()
    api.data.queryDataset.mockResolvedValue({ ...QUERY_RESULT, total: 120 })
    const user = userEvent.setup()
    render(<DataPage />)
    await screen.findByText('第 1–1 条，共 120 条')

    await user.type(screen.getByLabelText('关键词'), '联调店')
    await user.click(screen.getByRole('button', { name: '查询' }))
    await waitFor(() => {
      expect(api.data.queryDataset).toHaveBeenLastCalledWith(
        expect.objectContaining({ keyword: '联调店', offset: 0 }),
      )
    })

    await user.click(screen.getByRole('button', { name: '下一页' }))
    expect(await screen.findByText('2 / 3')).toBeInTheDocument()

    api.data.queryDataset.mockRejectedValueOnce(new Error('查询失败'))
    await user.click(screen.getByRole('button', { name: '重置' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('查询失败')
    expect(screen.getByText('1 / 3')).toBeInTheDocument()
  })

  it('shows only the total when the returned page has no rows', async () => {
    const api = stubWorkbench()
    api.data.queryDataset
      .mockResolvedValueOnce({ ...QUERY_RESULT, total: 120 })
      .mockResolvedValueOnce({ columns: COLUMNS, rows: [], total: 45 })
    const user = userEvent.setup()
    render(<DataPage />)
    await screen.findByText('第 1–1 条，共 120 条')

    await user.click(screen.getByRole('button', { name: '下一页' }))

    expect(await screen.findByText('共 45 条')).toBeInTheDocument()
    expect(screen.queryByText(/第 \d+–\d+ 条/)).not.toBeInTheDocument()
  })

  it('shows an error banner instead of crashing when data tables fail to load', async () => {
    const api = stubWorkbench()
    api.data.datasets.mockRejectedValue(new Error('数据库不可用'))
    render(<DataPage />)

    expect(await screen.findByRole('alert')).toHaveTextContent('数据库不可用')
  })

  it('imports manual Alipay bills from a modal with dropped and picked files', async () => {
    const api = stubWorkbench()
    const manual: DatasetDef = {
      id: 'store-alipay-bill',
      title: '店铺支付宝账单',
      itemId: 'store-alipay-bill',
      table: '店铺支付宝账单',
      manualImport: true,
      columns: [{ key: '账务流水号', label: '账务流水号', kind: 'text' }],
    }
    api.data.datasets.mockResolvedValue([DATASETS[0], manual])
    api.data.queryDataset.mockResolvedValue({ columns: manual.columns, rows: [], total: 0 })
    api.data.importManualBill.mockImplementation(async (input) => {
      if (input.fileName.includes('bad')) {
        return {
          rawFile: { ...RAW_FILES[0], id: 'rf-bad', parseStatus: 'failed' },
          parseStatus: 'failed',
          rowCount: 0,
          parseErrors: [],
          failure: '解析失败：表头不正确',
          tableName: '店铺支付宝账单',
          columnCount: 0,
        }
      }
      return {
        rawFile: { ...RAW_FILES[0], id: 'rf-good', period: '2026-11', source: 'store-alipay-bill' },
        parseStatus: 'done',
        rowCount: 526,
        parseErrors: [],
        failure: null,
        tableName: '店铺支付宝账单',
        columnCount: 12,
      }
    })
    const user = userEvent.setup()
    render(<DataPage />)

    await screen.findByRole('button', { name: /聚水潭订单明细/ })
    await user.click(screen.getByRole('button', { name: /店铺支付宝账单/ }))
    await screen.findByRole('heading', { name: '店铺支付宝账单' })
    await waitFor(() => {
      expect(api.data.queryDataset).toHaveBeenLastCalledWith(
        expect.objectContaining({ datasetId: 'store-alipay-bill' }),
      )
    })

    await user.click(screen.getByRole('button', { name: '导入账单' }))
    const dialog = await screen.findByRole('dialog', { name: '导入店铺支付宝账单' })
    const good = new File([new Uint8Array([1, 2, 3])], '20886427316302000156_202611_账务明细_1.csv', {
      type: 'text/csv',
    })
    const bad = new File([new Uint8Array([4, 5])], 'bad.csv', { type: 'text/csv' })
    fireEvent.change(within(dialog).getByLabelText('选择账单文件'), {
      target: { files: [good] },
    })
    fireEvent.drop(within(dialog).getByRole('button', { name: '拖入或选择账单文件' }), {
      dataTransfer: { files: [bad] },
    })

    expect(within(dialog).getByText(good.name)).toBeInTheDocument()
    expect(within(dialog).getByText(bad.name)).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: '开始导入' }))

    expect(await within(dialog).findByText('导入成功：2026-11，写入 526 行')).toBeInTheDocument()
    expect(
      await within(dialog).findByText('导入失败：解析失败：表头不正确'),
    ).toBeInTheDocument()
    expect(api.data.importManualBill).toHaveBeenCalledTimes(2)
    expect(api.data.importManualBill).toHaveBeenCalledWith(
      expect.objectContaining({ datasetId: 'store-alipay-bill', fileName: good.name }),
    )
    expect(api.data.importManualBill.mock.calls[0][0].bytes).toBeInstanceOf(Uint8Array)
    await waitFor(() => expect(api.data.datasets).toHaveBeenCalledTimes(2))
    await waitFor(() => {
      expect(api.data.queryDataset).toHaveBeenLastCalledWith(
        expect.objectContaining({ datasetId: 'store-alipay-bill' }),
      )
    })

    await user.click(within(dialog).getByRole('button', { name: '关闭' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('ignores non-CSV files dropped into the import modal', async () => {
    const api = stubWorkbench()
    const manual: DatasetDef = {
      id: 'procurement-alipay-bill',
      title: '采购支付宝账单',
      itemId: 'procurement-alipay-bill',
      table: '采购支付宝账单',
      manualImport: true,
      columns: [{ key: '账务流水号', label: '账务流水号', kind: 'text' }],
    }
    api.data.datasets.mockResolvedValue([manual])
    api.data.queryDataset.mockResolvedValue({ columns: manual.columns, rows: [], total: 0 })
    const user = userEvent.setup()
    render(<DataPage />)
    await screen.findByRole('heading', { name: '采购支付宝账单' })
    await user.click(screen.getByRole('button', { name: '导入账单' }))
    const dialog = await screen.findByRole('dialog', { name: '导入采购支付宝账单' })
    fireEvent.drop(within(dialog).getByRole('button', { name: '拖入或选择账单文件' }), {
      dataTransfer: { files: [new File(['x'], 'notes.txt', { type: 'text/plain' })] },
    })
    expect(within(dialog).getByText(/仅支持 .csv 文件/)).toBeInTheDocument()
    expect(within(dialog).queryByText('notes.txt')).not.toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '开始导入' })).toBeDisabled()
  })

  it('shows the account mapping button before import only for manual bill tables', async () => {
    const api = stubWorkbench()
    const manual: DatasetDef = {
      id: 'store-alipay-bill',
      title: '店铺支付宝账单',
      itemId: 'store-alipay-bill',
      table: '店铺支付宝账单',
      manualImport: true,
      columns: [{ key: '账号名称', label: '账号名称', kind: 'text' }],
    }
    api.data.datasets.mockResolvedValue([DATASETS[0], manual])
    api.data.queryDataset.mockResolvedValue({ columns: manual.columns, rows: [], total: 0 })
    const user = userEvent.setup()
    render(<DataPage />)
    await screen.findByRole('heading', { name: '聚水潭订单明细' })
    expect(screen.queryByRole('button', { name: '账号映射' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /店铺支付宝账单/ }))
    await screen.findByRole('heading', { name: '店铺支付宝账单' })
    const mappingButton = screen.getByRole('button', { name: '账号映射' })
    const importButton = screen.getByRole('button', { name: '导入账单' })
    expect(
      mappingButton.compareDocumentPosition(importButton) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('configures account mappings in a modal for the selected bill table', async () => {
    const api = stubWorkbench()
    const manual: DatasetDef = {
      id: 'store-alipay-bill',
      title: '店铺支付宝账单',
      itemId: 'store-alipay-bill',
      table: '店铺支付宝账单',
      manualImport: true,
      columns: [{ key: '账号名称', label: '账号名称', kind: 'text' }],
    }
    api.data.datasets.mockResolvedValue([manual])
    api.data.queryDataset.mockResolvedValue({ columns: manual.columns, rows: [], total: 0 })
    const accountId = '20889805834192210156'
    const mappings: BillAccountMapping[] = []
    api.data.listBillAccountMappings.mockImplementation(async () => [...mappings])
    api.data.saveBillAccountMapping.mockImplementation(async (input) => {
      const saved: BillAccountMapping = {
        datasetId: input.datasetId,
        accountId: input.accountId,
        accountName: input.accountName,
        updatedAt: '2026-12-19T00:00:00.000Z',
      }
      const existing = mappings.find((item) => item.accountId === input.accountId)
      if (existing) Object.assign(existing, saved)
      else mappings.push(saved)
      return saved
    })
    api.data.removeBillAccountMapping.mockImplementation(async (input) => {
      const index = mappings.findIndex((item) => item.accountId === input.accountId)
      if (index >= 0) mappings.splice(index, 1)
    })
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<DataPage />)

    await screen.findByRole('heading', { name: '店铺支付宝账单' })
    await user.click(screen.getByRole('button', { name: '账号映射' }))
    const dialog = await screen.findByRole('dialog', { name: '账号映射 - 店铺支付宝账单' })
    expect(api.data.listBillAccountMappings).toHaveBeenCalledWith('store-alipay-bill')

    await user.type(within(dialog).getByLabelText('支付宝账号'), accountId)
    await user.type(within(dialog).getByLabelText('账号名称'), '一号店')
    await user.click(within(dialog).getByRole('button', { name: '添加映射' }))

    await waitFor(() => {
      expect(api.data.saveBillAccountMapping).toHaveBeenCalledWith({
        datasetId: 'store-alipay-bill',
        accountId,
        accountName: '一号店',
      })
    })
    expect(await within(dialog).findByText(accountId)).toBeInTheDocument()
    expect(within(dialog).getByText('一号店')).toBeInTheDocument()
    await waitFor(() => expect(api.data.datasets).toHaveBeenCalledTimes(2))

    await user.click(within(dialog).getByRole('button', { name: '修改' }))
    expect(within(dialog).getByLabelText('支付宝账号')).toBeDisabled()
    const nameInput = within(dialog).getByLabelText('账号名称')
    await user.clear(nameInput)
    await user.type(nameInput, '一号店改')
    await user.click(within(dialog).getByRole('button', { name: '保存修改' }))
    await waitFor(() => {
      expect(api.data.saveBillAccountMapping).toHaveBeenLastCalledWith({
        datasetId: 'store-alipay-bill',
        accountId,
        accountName: '一号店改',
      })
    })
    expect(await within(dialog).findByText('一号店改')).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: '删除' }))
    await waitFor(() => {
      expect(api.data.removeBillAccountMapping).toHaveBeenCalledWith({
        datasetId: 'store-alipay-bill',
        accountId,
      })
    })
    await waitFor(() => {
      expect(within(dialog).queryByText(accountId)).not.toBeInTheDocument()
    })

    await user.click(within(dialog).getByRole('button', { name: '关闭' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('shows the unmapped account error from the server in the import modal', async () => {
    const api = stubWorkbench()
    const manual: DatasetDef = {
      id: 'store-alipay-bill',
      title: '店铺支付宝账单',
      itemId: 'store-alipay-bill',
      table: '店铺支付宝账单',
      manualImport: true,
      columns: [{ key: '账号名称', label: '账号名称', kind: 'text' }],
    }
    api.data.datasets.mockResolvedValue([manual])
    api.data.queryDataset.mockResolvedValue({ columns: manual.columns, rows: [], total: 0 })
    api.data.importManualBill.mockRejectedValue(
      new Error(
        '账单账号 20880000000000000001 未配置账号映射，请先点击「账号映射」配置后再导入',
      ),
    )
    const user = userEvent.setup()
    render(<DataPage />)
    await screen.findByRole('heading', { name: '店铺支付宝账单' })
    await user.click(screen.getByRole('button', { name: '导入账单' }))
    const dialog = await screen.findByRole('dialog', { name: '导入店铺支付宝账单' })
    fireEvent.change(within(dialog).getByLabelText('选择账单文件'), {
      target: { files: [new File(['x'], 'bill.csv', { type: 'text/csv' })] },
    })
    await user.click(within(dialog).getByRole('button', { name: '开始导入' }))
    expect(
      await within(dialog).findByText(
        '导入失败：账单账号 20880000000000000001 未配置账号映射，请先点击「账号映射」配置后再导入',
      ),
    ).toBeInTheDocument()
  })

  it('exports the current dataset with applied filters and visible columns', async () => {
    const api = stubWorkbench()
    const user = userEvent.setup()
    render(<DataPage />)
    await screen.findByRole('table')

    pickPeriod('账期', '2026-11')
    await user.click(screen.getByRole('button', { name: '查询' }))
    await waitFor(() => {
      expect(api.data.queryDataset).toHaveBeenLastCalledWith(
        expect.objectContaining({ period: '2026-11' }),
      )
    })

    await user.click(screen.getByRole('button', { name: '列设置 3/3' }))
    const dialog = screen.getByRole('dialog', { name: '列设置' })
    await user.click(within(dialog).getByRole('checkbox', { name: '店铺' }))
    await user.keyboard('{Escape}')

    await user.click(screen.getByRole('button', { name: '导出 Excel' }))
    await waitFor(() => {
      expect(api.data.exportDataset).toHaveBeenCalledWith({
        fileName: '聚水潭订单明细.xlsx',
        datasetId: 'jst-orders',
        title: '聚水潭订单明细',
        period: '2026-11',
        keyword: undefined,
        columns: ['内部订单号', '金额'],
      })
    })
    expect(await screen.findByRole('status')).toHaveTextContent(
      '已导出 1 条到 C:/exports/聚水潭订单明细.xlsx',
    )
  })

  it('exports raw files and collection batches to Excel', async () => {
    const api = stubWorkbench()
    const user = userEvent.setup()
    render(<DataPage />)
    await screen.findByRole('table')

    await user.click(screen.getByRole('button', { name: '原始报表' }))
    await screen.findByRole('table')
    await user.click(screen.getByRole('button', { name: '导出 Excel' }))
    await waitFor(() => {
      expect(api.data.exportTable).toHaveBeenCalledWith(
        expect.objectContaining({
          fileName: '原始报表.xlsx',
          sheetName: '原始报表',
          rows: [
            expect.objectContaining({
              period: '2026-11',
              ownerName: '聚水潭一号',
              fileName: 'a.json',
              version: '当前',
              parseStatus: '已解析',
            }),
          ],
        }),
      )
    })

    await user.click(screen.getByRole('button', { name: '采集记录' }))
    await screen.findByRole('button', { name: 'b1' })
    await user.click(screen.getByRole('button', { name: '导出 Excel' }))
    await waitFor(() => {
      expect(api.data.exportTable).toHaveBeenLastCalledWith(
        expect.objectContaining({
          fileName: '采集记录.xlsx',
          sheetName: '采集记录',
          rows: [expect.objectContaining({ id: 'b1', period: '2026-11', total: 1 })],
        }),
      )
    })

    await user.click(screen.getByRole('button', { name: 'b1' }))
    const detail = screen.getByRole('region', { name: '批次明细' })
    await within(detail).findByRole('table')
    await user.click(within(detail).getByRole('button', { name: '导出 Excel' }))
    await waitFor(() => {
      expect(api.data.exportTable).toHaveBeenLastCalledWith(
        expect.objectContaining({
          fileName: '批次明细-b1.xlsx',
          sheetName: '批次明细',
          rows: [
            expect.objectContaining({
              item: '聚水潭订单明细',
              account: '聚水潭一号',
              status: '成功',
              rowCounts: 'orders: 12',
            }),
          ],
        }),
      )
    })
  })
})
