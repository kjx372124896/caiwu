// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkbenchApi } from '../../shared/api'
import { App } from './App'

function stubWorkbench(): WorkbenchApi {
  const api = {
    settings: {
      getProfileRoot: vi.fn().mockResolvedValue('C:/profiles'),
      setProfileRoot: vi.fn().mockResolvedValue(undefined),
    },
    categories: {
      list: vi.fn().mockResolvedValue([]),
      create: vi.fn(),
      rename: vi.fn(),
      updateProfilePrefix: vi.fn(),
      remove: vi.fn(),
    },
    categoryFields: {
      listByCategory: vi.fn().mockResolvedValue([]),
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
    },
    relations: {
      list: vi.fn().mockResolvedValue([]),
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
    },
    accounts: {
      list: vi.fn().mockResolvedValue([]),
      create: vi.fn(),
      rename: vi.fn(),
      setDefaultLoginUrl: vi.fn(),
      updateFields: vi.fn(),
      setLinks: vi.fn(),
      refreshLoginStatus: vi.fn(),
      remove: vi.fn(),
      openEnv: vi.fn().mockResolvedValue(undefined),
    },
    collection: {
      items: vi.fn().mockResolvedValue([]),
      bindings: vi.fn().mockResolvedValue([]),
      saveBinding: vi.fn(),
      run: vi.fn(),
      runItem: vi.fn(),
      latestRuns: vi.fn().mockResolvedValue({}),
      getBatch: vi.fn(),
      listBatches: vi.fn().mockResolvedValue([]),
      retryRun: vi.fn(),
      cancelBatch: vi.fn(),
    },
    data: {
      datasets: vi.fn().mockResolvedValue([]),
      queryDataset: vi.fn(),
      listRawFiles: vi.fn().mockResolvedValue([]),
      revealRawFile: vi.fn().mockResolvedValue(undefined),
    },
    statistics: {
      items: vi.fn().mockResolvedValue([]),
      bindings: vi.fn().mockResolvedValue([]),
      saveBinding: vi.fn(),
      run: vi.fn(),
      latest: vi.fn(),
      procurementReconciliation: vi.fn().mockResolvedValue({
        period: '2026-11',
        sources: {
          procurementAlipay: { tableFound: false, rowCount: 0, missingColumns: [] },
          alibabaOrders: { tableFound: false, rowCount: 0, missingColumns: [] },
          purchaseRegistration: { tableFound: false, rowCount: 0, missingColumns: [] },
        },
        warnings: ['缺少数据表：采购支付宝账单'],
        alipayRows: [],
        orderAlipayRows: [],
        registrationRows: [],
        orderRegistrationRows: [],
        staleManualMatches: 0,
      }),
      alipayReconciliation: vi.fn().mockResolvedValue({
        period: '2026-11',
        store: { tableFound: false, rowCount: 0, missingColumns: [], warnings: [], accounts: [] },
        procurement: { tableFound: false, rowCount: 0, missingColumns: [], warnings: [], accounts: [] },
      }),
      jstReconciliation: vi.fn().mockResolvedValue({
        source: { tableFound: false, rowCount: 0, missingColumns: [] },
        warnings: ['缺少数据表：聚水潭订单明细'],
        storeStatuses: [],
        refundStatuses: [],
        rows: [],
      }),
      saveAlipayManualMatch: vi.fn(),
      removeAlipayManualMatch: vi.fn(),
      saveRegistrationManualMatch: vi.fn(),
      removeRegistrationManualMatch: vi.fn(),
    },
    exceptions: {
      setDisposition: vi.fn().mockResolvedValue(undefined),
    },
  }
  window.workbench = api as unknown as WorkbenchApi
  return window.workbench
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  delete (window as unknown as Record<string, unknown>).workbench
})

describe('App', () => {
  it('renders the sidebar immediately without a login screen and shows the profile root', async () => {
    stubWorkbench()
    render(<App />)

    const nav = screen.getByRole('navigation', { name: '主导航' })
    expect(within(nav).getByText('淘宝对账工作台')).toBeInTheDocument()
    expect(screen.queryByText(/登录/)).not.toBeInTheDocument()
    expect(screen.queryByLabelText('用户名')).not.toBeInTheDocument()

    const accountsButton = within(nav).getByRole('button', { name: '账号管理' })
    expect(accountsButton).toHaveAttribute('aria-current', 'page')
    expect(accountsButton).toHaveClass('active')
    expect(within(nav).getByRole('button', { name: '采集管理' })).toBeInTheDocument()
    expect(within(nav).getByRole('button', { name: '数据管理' })).toBeInTheDocument()
    expect(within(nav).getByRole('button', { name: '财务统计' })).toBeInTheDocument()
    expect(screen.queryByText(/当前用户/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '退出登录' })).not.toBeInTheDocument()

    expect(await screen.findByRole('heading', { name: '账号列表' })).toBeInTheDocument()
    expect(await screen.findByText('环境根目录：C:/profiles')).toBeInTheDocument()
  })

  it('switches the main area when clicking the other nav buttons', async () => {
    stubWorkbench()
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '账号列表' })

    await user.click(screen.getByRole('button', { name: '采集管理' }))
    expect(await screen.findByText('暂无采集功能')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '采集管理' })).toBeInTheDocument()
    expect(screen.getByLabelText('账期')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '账号列表' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '采集管理' })).toHaveAttribute('aria-current', 'page')

    await user.click(screen.getByRole('button', { name: '数据管理' }))
    expect(screen.getByRole('heading', { name: '数据管理' })).toBeInTheDocument()
    expect(await screen.findByText('暂无数据表')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '数据表' })).toHaveAttribute('aria-pressed', 'true')

    await user.click(screen.getByRole('button', { name: '财务统计' }))
    expect(screen.getByRole('heading', { name: '财务统计' })).toBeInTheDocument()
    expect(await screen.findByText('缺少数据表：采购支付宝账单')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '账号管理' }))
    expect(await screen.findByRole('heading', { name: '账号列表' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '账号管理' })).toHaveAttribute('aria-current', 'page')
  })
})
