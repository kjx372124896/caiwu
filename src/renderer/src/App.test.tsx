// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkbenchApi } from '../../shared/api'
import { App } from './App'

function stubWorkbench(): WorkbenchApi {
  const api = {
    auth: {
      status: vi.fn().mockResolvedValue({
        serverUrl: 'http://srv',
        loggedIn: true,
        user: { id: 'u1', username: 'admin', displayName: '管理员' },
      }),
      login: vi.fn(),
      logout: vi.fn().mockResolvedValue(undefined),
    },
    settings: {
      getProfileRoot: vi.fn().mockResolvedValue('C:/root'),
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
        accounts: [],
        summary: {
          alipayPaymentCount: 0,
          alipayPaymentCents: 0,
          alipayRefundCount: 0,
          alipayRefundCents: 0,
          alipayNetCents: 0,
          allocatedPaymentCents: 0,
          unallocatedPaymentCents: 0,
          allocatedRefundCents: 0,
          unallocatedRefundCents: 0,
          alibabaOrderCount: 0,
          alibabaPaidOrderCount: 0,
          alibabaPaidCents: 0,
          alibabaDiffCents: 0,
          registeredNetCents: 0,
          registeredOrderCount: 0,
          registeredNetDiffCents: 0,
          abnormalOrderCount: 0,
          issueCounts: {
            missing_registration: 0,
            purchase_diff: 0,
            refund_diff: 0,
            alibaba_missing: 0,
            alibaba_diff: 0,
            alipay_payment_unmatched: 0,
            registration_pending: 0,
            multi_account_payment: 0,
            multi_store_registration: 0,
          },
          pendingRegistrationCount: 0,
          pendingRegistrationPurchaseCents: 0,
          pendingRegistrationRefundCents: 0,
        },
        orders: [],
        storeSummaries: [],
        unregisteredSummary: { missingOrderCount: 0, alipayNetCents: 0 },
        pendingRegistrations: [],
        unmatchedPayments: [],
        unmatchedIncomes: [],
        transfers: [],
      }),
    },
    exceptions: {
      setDisposition: vi.fn().mockResolvedValue(undefined),
    },
    events: {
      onUnauthorized: vi.fn(() => () => {}),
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
  it('renders the sidebar with four nav buttons, the accounts page by default and the profile root', async () => {
    stubWorkbench()
    render(<App />)

    const nav = await screen.findByRole('navigation', { name: '主导航' })
    expect(within(nav).getByText('淘宝对账工作台')).toBeInTheDocument()

    const accountsButton = within(nav).getByRole('button', { name: '账号管理' })
    expect(accountsButton).toHaveAttribute('aria-current', 'page')
    expect(accountsButton).toHaveClass('active')
    expect(within(nav).getByRole('button', { name: '采集管理' })).toBeInTheDocument()
    expect(within(nav).getByRole('button', { name: '数据管理' })).toBeInTheDocument()
    expect(within(nav).getByRole('button', { name: '财务统计' })).toBeInTheDocument()

    expect(await screen.findByRole('heading', { name: '账号列表' })).toBeInTheDocument()
    expect(await screen.findByText('环境根目录：C:/root')).toBeInTheDocument()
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
    expect(await screen.findByText('暂无采购对账数据')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '账号管理' }))
    expect(await screen.findByRole('heading', { name: '账号列表' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '账号管理' })).toHaveAttribute('aria-current', 'page')
  })

  it('shows the login screen when logged out and enters the app after login', async () => {
    const api = stubWorkbench()
    const auth = api.auth as unknown as {
      status: ReturnType<typeof vi.fn>
      login: ReturnType<typeof vi.fn>
    }
    auth.status.mockResolvedValue({ serverUrl: 'http://srv', loggedIn: false, user: null })
    auth.login.mockResolvedValue({
      id: 'u1',
      username: 'admin',
      displayName: '管理员',
    })
    const user = userEvent.setup()
    render(<App />)

    expect(await screen.findByLabelText('用户名')).toBeInTheDocument()
    expect(screen.getByLabelText('服务端地址')).toHaveValue('http://srv')
    await user.type(screen.getByLabelText('用户名'), 'admin')
    await user.type(screen.getByLabelText('密码'), 'pw')
    await user.click(screen.getByRole('button', { name: '连接' }))

    expect(auth.login).toHaveBeenCalledWith({
      serverUrl: 'http://srv',
      username: 'admin',
      password: 'pw',
    })
    expect(await screen.findByRole('navigation', { name: '主导航' })).toBeInTheDocument()
    expect(screen.getByText(/管理员/)).toBeInTheDocument()
  })

  it('returns to the login screen when the server reports an unauthorized event', async () => {
    const api = stubWorkbench()
    render(<App />)
    await screen.findByRole('navigation', { name: '主导航' })

    const events = api.events as unknown as {
      onUnauthorized: ReturnType<typeof vi.fn>
    }
    expect(events.onUnauthorized).toHaveBeenCalledTimes(1)
    const listener = events.onUnauthorized.mock.calls[0][0] as () => void
    act(() => listener())
    expect(await screen.findByLabelText('用户名')).toBeInTheDocument()
    expect(screen.getByLabelText('服务端地址')).toHaveValue('http://srv')
  })

  it('logs out back to the login screen', async () => {
    const api = stubWorkbench()
    const auth = api.auth as unknown as {
      status: ReturnType<typeof vi.fn>
      logout: ReturnType<typeof vi.fn>
    }
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('navigation', { name: '主导航' })

    auth.status.mockResolvedValue({ serverUrl: 'http://srv', loggedIn: false, user: null })
    await user.click(screen.getByRole('button', { name: '退出登录' }))
    expect(auth.logout).toHaveBeenCalledTimes(1)
    expect(await screen.findByLabelText('用户名')).toBeInTheDocument()
  })
})
