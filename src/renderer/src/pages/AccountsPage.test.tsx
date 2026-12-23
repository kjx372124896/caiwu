// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkbenchApi } from '../../../shared/api'
import type { Account } from '../../../core/accounts/accounts'
import type {
  LoginBatchResult,
  LoginCheckProgress,
  LoginCheckResult,
} from '../../../core/accounts/loginService'
import AccountsPage from './AccountsPage'

const JST_URL = 'https://account.scm121.com/user/login'
const STORE_URL = 'https://loginmyseller.taobao.com/'
const LOGIN_URL = 'https://myseller.taobao.com/home.htm'
const ACCOUNT: Account = {
  id: 'acc1', categoryId: 'cat-jst', name: '聚水潭一号', profileDirName: 'jst-acct-111111',
  defaultLoginUrl: JST_URL, loginStatus: 'ready', note: '',
  createdAt: '2026-12-18T00:00:00.000Z', updatedAt: '2026-12-18T00:00:00.000Z',
  fields: { note: '原有字段' }, links: { rel1: ['acc2'] },
}
const STORE_ACCOUNT: Account = {
  ...ACCOUNT, id: 'acc2', categoryId: 'cat-store', name: '店铺一号', profileDirName: 'store-acct-222222',
  defaultLoginUrl: STORE_URL,
}
const SECOND_JST_ACCOUNT: Account = {
  ...ACCOUNT, id: 'acc-jst-2', name: '聚水潭二号', profileDirName: 'jst-acct-222222', loginStatus: 'expired',
}
const SELF_CATEGORY = { id: 'cat-custom', name: '自建分类', profilePrefix: 'custom', sortOrder: 5, isBuiltin: false }
const SELF_ACCOUNT: Account = {
  ...ACCOUNT, id: 'acc-custom', categoryId: 'cat-custom', name: '自建账号',
  profileDirName: '自建分类自建账号', defaultLoginUrl: '',
}
const CATEGORIES = [
  { id: 'cat-jst', name: '聚水潭', profilePrefix: 'jst', sortOrder: 1, isBuiltin: true },
  { id: 'cat-store', name: '店铺账号', profilePrefix: 'store', sortOrder: 2, isBuiltin: true },
  { id: 'builtin-category-wps', name: 'WPS', profilePrefix: 'wps', sortOrder: 3, isBuiltin: true },
  { id: 'cat-alibaba', name: '阿里巴巴', profilePrefix: 'alibaba', sortOrder: 4, isBuiltin: true },
]
const NEW_CATEGORY = { id: 'cat-new', name: '支付宝', profilePrefix: 'acct', sortOrder: 5, isBuiltin: false }

function stubWorkbench() {
  const api = {
    categories: {
      list: vi.fn().mockResolvedValue(CATEGORIES),
      create: vi.fn().mockResolvedValue(NEW_CATEGORY),
      remove: vi.fn().mockResolvedValue(undefined),
    },
    categoryFields: { listByCategory: vi.fn().mockResolvedValue([]) },
    relations: { list: vi.fn().mockResolvedValue([]) },
    wpsSpreadsheets: {
      list: vi.fn().mockResolvedValue([]),
      replaceForAccount: vi.fn().mockImplementation(async (_accountId: string, entries: any[]) =>
        entries.map((entry, index) => ({
          id: entry.id ?? `ws-${index + 1}`,
          accountId: 'builtin-wps-account',
          storeAccountId: entry.storeAccountId,
          url: entry.url,
          sortOrder: index + 1,
          createdAt: '2026-12-19T00:00:00.000Z',
          updatedAt: '2026-12-19T00:00:00.000Z',
        })),
      ),
    },
    accounts: {
      list: vi.fn().mockResolvedValue([ACCOUNT]),
      create: vi.fn().mockResolvedValue(ACCOUNT),
      rename: vi.fn().mockResolvedValue(undefined),
      setDefaultLoginUrl: vi.fn().mockResolvedValue(undefined),
      updateFields: vi.fn(), setLinks: vi.fn(),
      openEnv: vi.fn().mockResolvedValue(undefined),
      checkLoginStatus: vi.fn().mockResolvedValue({
        accountId: 'acc1', status: 'ready', outcome: 'already_logged_in', message: '',
      } satisfies LoginCheckResult),
      checkAllLoginStatus: vi.fn().mockResolvedValue({ results: [], errors: [] } satisfies LoginBatchResult),
      onLoginCheckProgress: vi.fn((_listener: (progress: LoginCheckProgress) => void) => () => {}),
      remove: vi.fn().mockResolvedValue(undefined),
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

describe('AccountsPage', () => {
  it('shows category navigation and only the active category account list', async () => {
    const api = stubWorkbench()
    render(<AccountsPage />)
    expect(await screen.findByText('聚水潭一号')).toBeInTheDocument()
    const nav = screen.getByRole('navigation', { name: '账号分类' })
    expect(within(nav).getByRole('button', { name: '聚水潭' })).toHaveAttribute('aria-current', 'page')
    expect(within(nav).getByRole('button', { name: '店铺账号' })).toBeInTheDocument()
    expect(within(nav).getByRole('button', { name: 'WPS' })).toBeInTheDocument()
    expect(within(nav).getByRole('button', { name: '阿里巴巴' })).toBeInTheDocument()
    expect(within(nav).getByRole('button', { name: /新增分类/ })).toBeInTheDocument()
    expect(within(nav).queryAllByRole('button', { name: /删除分类/ })).toHaveLength(0)
    expect(screen.getByRole('heading', { name: '账号列表' })).toBeInTheDocument()
    expect(screen.getByText('当前分类：聚水潭')).toBeInTheDocument()
    expect(screen.queryByLabelText('分类筛选')).not.toBeInTheDocument()
    expect(screen.queryByText('分类与关联')).not.toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: '字段值摘要' })).not.toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: '关联摘要' })).not.toBeInTheDocument()
    expect(api.categoryFields.listByCategory).not.toHaveBeenCalled()
    expect(api.relations.list).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('form')).not.toBeInTheDocument()
  })

  it('switches to another category page and shows only that category accounts', async () => {
    const api = stubWorkbench()
    api.accounts.list.mockResolvedValue([ACCOUNT, STORE_ACCOUNT])
    const user = userEvent.setup()
    render(<AccountsPage />)
    await screen.findByText('聚水潭一号')
    expect(screen.queryByText('店铺一号')).not.toBeInTheDocument()
    const nav = screen.getByRole('navigation', { name: '账号分类' })
    await user.click(within(nav).getByRole('button', { name: '店铺账号' }))
    expect(screen.getByText('店铺一号')).toBeInTheDocument()
    expect(screen.queryByText('聚水潭一号')).not.toBeInTheDocument()
    expect(within(nav).getByRole('button', { name: '店铺账号' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByText('当前分类：店铺账号')).toBeInTheDocument()
  })

  it('adds a category directly from the top navigation and selects its page', async () => {
    const api = stubWorkbench()
    const user = userEvent.setup()
    render(<AccountsPage />)
    await screen.findByText('聚水潭一号')
    await user.click(screen.getByRole('button', { name: /新增分类/ }))
    const dialog = screen.getByRole('dialog', { name: '新增分类' })
    const form = within(dialog).getByRole('form', { name: '新增分类' })
    await user.type(within(form).getByLabelText('分类名称'), ' 支付宝 ')
    api.categories.list.mockResolvedValue([...CATEGORIES, NEW_CATEGORY])
    await user.click(within(form).getByRole('button', { name: '添加' }))
    await waitFor(() => expect(api.categories.create).toHaveBeenCalledWith({ name: '支付宝' }))
    const nav = screen.getByRole('navigation', { name: '账号分类' })
    await waitFor(() => expect(within(nav).getByRole('button', { name: '支付宝' })).toHaveAttribute('aria-current', 'page'))
    expect(screen.getByText('当前分类：支付宝')).toBeInTheDocument()
    expect(screen.queryByText('聚水潭一号')).not.toBeInTheDocument()
    expect(screen.getByText('暂无账号')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(within(nav).getByRole('button', { name: '删除分类 支付宝' })).toBeInTheDocument()
  })

  it('shows delete only for user-added categories and deletes after modal confirmation', async () => {
    const api = stubWorkbench()
    api.categories.list.mockResolvedValue([...CATEGORIES, NEW_CATEGORY])
    const user = userEvent.setup()
    render(<AccountsPage />)
    await screen.findByText('聚水潭一号')
    const nav = screen.getByRole('navigation', { name: '账号分类' })
    for (const builtIn of CATEGORIES) {
      expect(within(nav).queryByRole('button', { name: `删除分类 ${builtIn.name}` })).not.toBeInTheDocument()
    }
    await user.click(within(nav).getByRole('button', { name: '支付宝' }))
    expect(screen.getByText('当前分类：支付宝')).toBeInTheDocument()
    await user.click(within(nav).getByRole('button', { name: '删除分类 支付宝' }))
    const dialog = screen.getByRole('dialog', { name: '删除分类' })
    expect(within(dialog).getByText('确定删除分类「支付宝」吗？')).toBeInTheDocument()
    api.categories.list.mockResolvedValue(CATEGORIES)
    await user.click(within(dialog).getByRole('button', { name: '删除' }))
    await waitFor(() => expect(api.categories.remove).toHaveBeenCalledWith('cat-new'))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(within(nav).queryByRole('button', { name: '删除分类 支付宝' })).not.toBeInTheDocument()
    expect(within(nav).queryByRole('button', { name: '支付宝' })).not.toBeInTheDocument()
    expect(within(nav).getByRole('button', { name: '聚水潭' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByText('当前分类：聚水潭')).toBeInTheDocument()
    expect(screen.getByText('聚水潭一号')).toBeInTheDocument()
  })

  it('keeps the delete category dialog open with the backend reason when deletion is refused', async () => {
    const api = stubWorkbench()
    api.categories.list.mockResolvedValue([...CATEGORIES, { ...NEW_CATEGORY, name: '有账号的分类', id: 'cat-used' }])
    api.categories.remove.mockRejectedValue(new Error('该分类下仍有账号，请先删除或转移账号'))
    const user = userEvent.setup()
    render(<AccountsPage />)
    await screen.findByText('聚水潭一号')
    await user.click(screen.getByRole('button', { name: '删除分类 有账号的分类' }))
    const dialog = screen.getByRole('dialog', { name: '删除分类' })
    await user.click(within(dialog).getByRole('button', { name: '删除' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('该分类下仍有账号')
    expect(screen.getByRole('dialog', { name: '删除分类' })).toBeInTheDocument()
    expect(api.categories.remove).toHaveBeenCalledWith('cat-used')
  })

  it('keeps the category form and input when adding a category fails', async () => {
    const api = stubWorkbench()
    api.categories.create.mockRejectedValue(new Error('分类名称已存在：聚水潭'))
    const user = userEvent.setup()
    render(<AccountsPage />)
    await screen.findByText('聚水潭一号')
    await user.click(screen.getByRole('button', { name: /新增分类/ }))
    const dialog = screen.getByRole('dialog', { name: '新增分类' })
    const form = within(dialog).getByRole('form', { name: '新增分类' })
    await user.type(within(form).getByLabelText('分类名称'), '聚水潭')
    await user.click(within(form).getByRole('button', { name: '添加' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('分类名称已存在：聚水潭')
    expect(within(form).getByLabelText('分类名称')).toHaveValue('聚水潭')
  })

  it('requires a category before creating an account and creates inside the active category', async () => {
    const api = stubWorkbench()
    const user = userEvent.setup()
    render(<AccountsPage />)
    await screen.findByText('聚水潭一号')
    await user.click(screen.getByRole('button', { name: '新增账号' }))
    const dialog = screen.getByRole('dialog', { name: /新增账号/ })
    const form = within(dialog).getByRole('form', { name: '新增账号' })
    expect(within(form).getAllByRole('textbox')).toHaveLength(1)
    expect(within(form).queryByLabelText('账号分类')).not.toBeInTheDocument()
    await user.type(within(form).getByLabelText('名称'), ' 二号 ')
    api.accounts.list.mockResolvedValue([ACCOUNT, { ...ACCOUNT, id: 'acc2', name: '二号', profileDirName: '聚水潭二号' }])
    await user.click(within(form).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(api.accounts.create).toHaveBeenCalledWith({ categoryId: 'cat-jst', name: '二号' }))
    expect(await screen.findByText('二号')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('disables account creation when there are no categories', async () => {
    const api = stubWorkbench()
    api.categories.list.mockResolvedValue([])
    render(<AccountsPage />)
    expect(await screen.findByText('暂无分类，请先点击顶部“新增分类”。')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '新增账号' })).toBeDisabled()
    expect(screen.getByRole('button', { name: /新增分类/ })).toBeEnabled()
  })

  it('retains the form and shows the error when creation fails', async () => {
    const api = stubWorkbench()
    api.accounts.create.mockRejectedValue(new Error('环境目录创建失败'))
    const user = userEvent.setup()
    render(<AccountsPage />)
    await screen.findByText('聚水潭一号')
    await user.click(screen.getByRole('button', { name: '新增账号' }))
    const dialog = screen.getByRole('dialog', { name: /新增账号/ })
    const form = within(dialog).getByRole('form', { name: '新增账号' })
    await user.type(within(form).getByLabelText('名称'), '二号')
    await user.click(within(form).getByRole('button', { name: '保存' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('环境目录创建失败')
    expect(within(form).getByLabelText('名称')).toHaveValue('二号')
  })

  it('prevents duplicate submissions while creation is pending', async () => {
    const api = stubWorkbench()
    let finish!: (account: Account) => void
    api.accounts.create.mockImplementation(() => new Promise<Account>((resolve) => { finish = resolve }))
    const user = userEvent.setup()
    render(<AccountsPage />)
    await screen.findByText('聚水潭一号')
    await user.click(screen.getByRole('button', { name: '新增账号' }))
    const dialog = screen.getByRole('dialog', { name: /新增账号/ })
    const form = within(dialog).getByRole('form', { name: '新增账号' })
    await user.type(within(form).getByLabelText('名称'), '二号')
    await user.dblClick(within(form).getByRole('button', { name: '保存' }))
    expect(api.accounts.create).toHaveBeenCalledTimes(1)
    expect(within(dialog).getByRole('button', { name: '保存中…' })).toBeDisabled()
    expect(within(dialog).getByRole('button', { name: '取消' })).toBeDisabled()
    finish(ACCOUNT)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('edits only the account name for a built-in category account and shows the read-only built-in login page', async () => {
    const api = stubWorkbench()
    const user = userEvent.setup()
    render(<AccountsPage />)
    await screen.findByText('聚水潭一号')
    expect(screen.getByRole('columnheader', { name: '默认登录页' })).toBeInTheDocument()
    expect(screen.getByText(JST_URL)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '编辑' }))
    const dialog = screen.getByRole('dialog', { name: '编辑账号' })
    const form = within(dialog).getByRole('form', { name: '编辑账号' })
    expect(within(form).getAllByRole('textbox')).toHaveLength(1)
    expect(within(form).queryByLabelText('默认登录页')).not.toBeInTheDocument()
    expect(within(form).getByText(`默认登录页（内置）：${JST_URL}`)).toBeInTheDocument()
    expect(
      within(form).getByText('自动登录使用 EGO 内置密码管理工具，请确保每个环境只保存该账号在本站点的密码。'),
    ).toBeInTheDocument()
    await user.clear(within(form).getByLabelText('名称'))
    await user.type(within(form).getByLabelText('名称'), '新名称')
    api.accounts.list.mockResolvedValue([{ ...ACCOUNT, name: '新名称' }])
    await user.click(within(form).getByRole('button', { name: '保存' }))
    expect(await screen.findByText('新名称')).toBeInTheDocument()
    expect(api.accounts.rename).toHaveBeenCalledWith('acc1', '新名称')
    expect(api.accounts.setDefaultLoginUrl).not.toHaveBeenCalled()
    expect(api.accounts.updateFields).not.toHaveBeenCalled()
    expect(api.accounts.setLinks).not.toHaveBeenCalled()
  })

  it('edits the account name and default login page for a custom category account without changing legacy fields or links', async () => {
    const api = stubWorkbench()
    api.categories.list.mockResolvedValue([SELF_CATEGORY, ...CATEGORIES])
    api.accounts.list.mockResolvedValue([SELF_ACCOUNT])
    const user = userEvent.setup()
    render(<AccountsPage />)
    await screen.findByText('自建账号')
    expect(screen.getByText('未设置')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '编辑' }))
    const dialog = screen.getByRole('dialog', { name: '编辑账号' })
    const form = within(dialog).getByRole('form', { name: '编辑账号' })
    expect(within(form).getAllByRole('textbox')).toHaveLength(2)
    expect(
      within(form).getByText('自动登录使用 EGO 内置密码管理工具，请确保每个环境只保存该账号在本站点的密码。'),
    ).toBeInTheDocument()
    await user.clear(within(form).getByLabelText('名称'))
    await user.type(within(form).getByLabelText('名称'), '新名称')
    await user.type(within(form).getByLabelText('默认登录页'), LOGIN_URL)
    api.accounts.list.mockResolvedValue([{ ...SELF_ACCOUNT, name: '新名称', defaultLoginUrl: LOGIN_URL }])
    await user.click(within(form).getByRole('button', { name: '保存' }))
    expect(await screen.findByText('新名称')).toBeInTheDocument()
    expect(await screen.findByText(LOGIN_URL)).toBeInTheDocument()
    expect(api.accounts.rename).toHaveBeenCalledWith('acc-custom', '新名称')
    expect(api.accounts.setDefaultLoginUrl).toHaveBeenCalledWith('acc-custom', LOGIN_URL)
    expect(api.accounts.updateFields).not.toHaveBeenCalled()
    expect(api.accounts.setLinks).not.toHaveBeenCalled()
  })

  it('clears a saved default login page for a custom category account while leaving the account name unchanged', async () => {
    const api = stubWorkbench()
    const withUrl = { ...SELF_ACCOUNT, defaultLoginUrl: LOGIN_URL }
    api.categories.list.mockResolvedValue([SELF_CATEGORY, ...CATEGORIES])
    api.accounts.list.mockResolvedValue([withUrl])
    const user = userEvent.setup()
    render(<AccountsPage />)
    await screen.findByText(LOGIN_URL)
    await user.click(screen.getByRole('button', { name: '编辑' }))
    const dialog = screen.getByRole('dialog', { name: '编辑账号' })
    const form = within(dialog).getByRole('form', { name: '编辑账号' })
    const urlInput = within(form).getByLabelText('默认登录页')
    expect(urlInput).toHaveValue(LOGIN_URL)
    await user.clear(urlInput)
    api.accounts.list.mockResolvedValue([{ ...withUrl, defaultLoginUrl: '' }])
    await user.click(within(form).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(api.accounts.setDefaultLoginUrl).toHaveBeenCalledWith('acc-custom', ''))
    expect(api.accounts.rename).not.toHaveBeenCalled()
    expect(await screen.findByText('未设置')).toBeInTheDocument()
  })

  it('keeps the edit form open with the error when a default login page is rejected', async () => {
    const api = stubWorkbench()
    api.categories.list.mockResolvedValue([SELF_CATEGORY, ...CATEGORIES])
    api.accounts.list.mockResolvedValue([SELF_ACCOUNT])
    api.accounts.setDefaultLoginUrl.mockRejectedValue(new Error('默认登录页必须是 http:// 或 https:// 开头的有效网址'))
    const user = userEvent.setup()
    render(<AccountsPage />)
    await screen.findByText('自建账号')
    await user.click(screen.getByRole('button', { name: '编辑' }))
    const dialog = screen.getByRole('dialog', { name: '编辑账号' })
    const form = within(dialog).getByRole('form', { name: '编辑账号' })
    await user.type(within(form).getByLabelText('默认登录页'), 'taobao.com')
    await user.click(within(form).getByRole('button', { name: '保存' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('默认登录页必须是 http:// 或 https://')
    expect(within(form).getByLabelText('默认登录页')).toHaveValue('taobao.com')
  })

  it('cancels creation and editing without saving', async () => {
    const api = stubWorkbench()
    const user = userEvent.setup()
    render(<AccountsPage />)
    await screen.findByText('聚水潭一号')
    await user.click(screen.getByRole('button', { name: '新增账号' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '编辑' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(api.accounts.create).not.toHaveBeenCalled()
    expect(api.accounts.rename).not.toHaveBeenCalled()
    expect(api.accounts.setDefaultLoginUrl).not.toHaveBeenCalled()
  })

  it('closes an edit modal with Escape or the backdrop without saving', async () => {
    const api = stubWorkbench()
    const user = userEvent.setup()
    render(<AccountsPage />)
    await screen.findByText('聚水潭一号')
    await user.click(screen.getByRole('button', { name: '编辑' }))
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '编辑' }))
    fireEvent.mouseDown(screen.getByRole('dialog').parentElement!)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(api.accounts.rename).not.toHaveBeenCalled()
  })

  it('opens environments, checks status and deletes confirmed accounts', async () => {
    const api = stubWorkbench()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<AccountsPage />)
    await screen.findByText('聚水潭一号')
    await user.click(screen.getByRole('button', { name: '打开环境' }))
    expect(api.accounts.openEnv).toHaveBeenCalledWith('acc1')
    api.accounts.list.mockResolvedValue([{ ...ACCOUNT, loginStatus: 'pending_login' }])
    await user.click(screen.getByRole('button', { name: '检测状态' }))
    expect(api.accounts.checkLoginStatus).toHaveBeenCalledWith('acc1')
    expect(await screen.findByText('待登录')).toBeInTheDocument()
    const nav = screen.getByRole('navigation', { name: '账号分类' })
    expect(within(nav).getByRole('button', { name: 'WPS' })).toBeInTheDocument()
    api.accounts.list.mockResolvedValue([])
    await user.click(screen.getByRole('button', { name: '删除' }))
    expect(await screen.findByText('暂无账号')).toBeInTheDocument()
    expect(api.accounts.remove).toHaveBeenCalledWith('acc1')
  })

  it('shows a one-click login status check button in the toolbar and disables it when there are no accounts', async () => {
    const api = stubWorkbench()
    api.accounts.list.mockResolvedValue([])
    render(<AccountsPage />)
    const button = await screen.findByRole('button', { name: '一键检测状态' })
    expect(button).toBeDisabled()
    expect(api.accounts.onLoginCheckProgress).toHaveBeenCalledTimes(1)
    expect(await screen.findByText('暂无账号')).toBeInTheDocument()
  })

  it('checks all accounts with progress, disables controls while running and shows the summary and updated badges', async () => {
    const api = stubWorkbench()
    api.accounts.list.mockResolvedValueOnce([ACCOUNT, SECOND_JST_ACCOUNT])
    let resolveCheck!: (batch: LoginBatchResult) => void
    api.accounts.checkAllLoginStatus.mockImplementation(
      () => new Promise<LoginBatchResult>((resolve) => { resolveCheck = resolve }),
    )
    const user = userEvent.setup()
    render(<AccountsPage />)
    await screen.findByText('聚水潭一号')
    expect(screen.getByText('登录失效')).toBeInTheDocument()
    expect(api.accounts.list).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('button', { name: '一键检测状态' }))
    expect(api.accounts.checkAllLoginStatus).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: '检测中…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '新增账号' })).toBeDisabled()
    const nav = screen.getByRole('navigation', { name: '账号分类' })
    expect(within(nav).getByRole('button', { name: '店铺账号' })).toBeDisabled()
    expect(within(nav).getByRole('button', { name: /新增分类/ })).toBeDisabled()
    const firstRow = screen.getByText('聚水潭一号').closest('tr') as HTMLElement
    expect(within(firstRow).getByRole('button', { name: '检测状态' })).toBeDisabled()
    expect(within(firstRow).getByRole('button', { name: '编辑' })).toBeDisabled()
    expect(screen.getByText('正在检测…')).toBeInTheDocument()

    const listener = api.accounts.onLoginCheckProgress.mock.calls[0][0]
    act(() => {
      listener({ index: 1, total: 2, accountId: 'acc1', accountName: '聚水潭一号' })
    })
    const progress = screen.getByText('正在检测 1/2：聚水潭一号')
    expect(progress).toHaveClass('login-check-progress')
    expect(progress).toHaveAttribute('aria-live', 'polite')

    api.accounts.list.mockResolvedValue([ACCOUNT, { ...SECOND_JST_ACCOUNT, loginStatus: 'ready' }])
    await act(async () => {
      resolveCheck({
        results: [
          { accountId: 'acc1', status: 'ready', outcome: 'already_logged_in', message: '' },
          { accountId: 'acc-jst-2', status: 'ready', outcome: 'auto_login_success', message: '' },
        ],
        errors: [],
      })
    })

    const summary = screen.getByRole('status')
    expect(summary.querySelector('p')?.textContent).toBe('检测完成：1 个在线，1 个自动重登成功')
    expect(within(summary).queryByRole('list')).not.toBeInTheDocument()
    expect(screen.queryByText('正在检测 1/2：聚水潭一号')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '一键检测状态' })).toBeEnabled()
    expect(api.accounts.list).toHaveBeenCalledTimes(2)
    expect(screen.getAllByText('已就绪')).toHaveLength(2)
    expect(screen.queryByText('登录失效')).not.toBeInTheDocument()
  })

  it('ignores progress events while idle or after the batch completes', async () => {
    const api = stubWorkbench()
    api.accounts.checkAllLoginStatus.mockResolvedValue({
      results: [{ accountId: 'acc1', status: 'ready', outcome: 'already_logged_in', message: '' }],
      errors: [],
    })
    const user = userEvent.setup()
    render(<AccountsPage />)
    await screen.findByText('聚水潭一号')
    const listener = api.accounts.onLoginCheckProgress.mock.calls[0][0]

    act(() => {
      listener({ index: 1, total: 1, accountId: 'acc1', accountName: '聚水潭一号' })
    })
    expect(screen.queryByText(/正在检测/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '一键检测状态' })).toBeEnabled()

    await user.click(screen.getByRole('button', { name: '一键检测状态' }))
    await screen.findByRole('status')
    expect(screen.getByRole('button', { name: '一键检测状态' })).toBeInTheDocument()

    act(() => {
      listener({ index: 1, total: 2, accountId: 'acc1', accountName: '聚水潭一号' })
    })
    expect(screen.queryByText('正在检测 1/2：聚水潭一号')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '检测中…' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '一键检测状态' })).toBeEnabled()
  })

  it('summarizes manual login outcomes and batch errors with account issue lines', async () => {
    const api = stubWorkbench()
    api.accounts.list
      .mockResolvedValueOnce([ACCOUNT, SECOND_JST_ACCOUNT])
      .mockResolvedValue([{ ...ACCOUNT, loginStatus: 'expired' }, SECOND_JST_ACCOUNT])
    api.accounts.checkAllLoginStatus.mockResolvedValue({
      results: [
        { accountId: 'acc1', status: 'expired', outcome: 'manual_login_required', message: '需要人工完成验证' },
      ],
      errors: [{ accountId: 'acc-jst-2', accountName: '聚水潭二号', message: '浏览器启动失败' }],
    })
    const user = userEvent.setup()
    render(<AccountsPage />)
    await screen.findByText('聚水潭一号')

    await user.click(screen.getByRole('button', { name: '一键检测状态' }))
    const summary = await screen.findByRole('status')
    await waitFor(() =>
      expect(summary.querySelector('p')?.textContent).toBe('检测完成：1 个需人工登录，1 个检测失败'),
    )
    const items = within(summary).getAllByRole('listitem')
    expect(items.map((item) => item.textContent)).toEqual([
      '聚水潭一号：需要人工完成验证',
      '聚水潭二号：检测失败：浏览器启动失败',
    ])
  })

  it('keeps the fixed outcome order and falls back to outcome labels when messages are empty', async () => {
    const api = stubWorkbench()
    api.accounts.list.mockResolvedValue([ACCOUNT, SECOND_JST_ACCOUNT])
    api.accounts.checkAllLoginStatus.mockResolvedValue({
      results: [
        { accountId: 'acc-jst-2', status: 'expired', outcome: 'not_configured', message: '' },
        { accountId: 'acc1', status: 'expired', outcome: 'profile_missing', message: '' },
      ],
      errors: [],
    })
    const user = userEvent.setup()
    render(<AccountsPage />)
    await screen.findByText('聚水潭一号')

    await user.click(screen.getByRole('button', { name: '一键检测状态' }))
    const summary = await screen.findByRole('status')
    await waitFor(() =>
      expect(summary.querySelector('p')?.textContent).toBe('检测完成：1 个环境未初始化，1 个未配置登录页'),
    )
    expect(within(summary).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      '聚水潭二号：未配置登录页',
      '聚水潭一号：环境未初始化',
    ])
  })

  it('shows the single-account check result message with the updated status badge', async () => {
    const api = stubWorkbench()
    api.accounts.checkLoginStatus.mockResolvedValue({
      accountId: 'acc1', status: 'expired', outcome: 'manual_login_required', message: '需要人工完成验证',
    })
    api.accounts.list.mockResolvedValue([{ ...ACCOUNT, loginStatus: 'expired' }])
    const user = userEvent.setup()
    render(<AccountsPage />)
    await screen.findByText('聚水潭一号')

    await user.click(screen.getByRole('button', { name: '检测状态' }))
    expect(api.accounts.checkLoginStatus).toHaveBeenCalledWith('acc1')
    expect(await screen.findByText('登录失效')).toBeInTheDocument()
    const summary = screen.getByRole('status')
    expect(summary.querySelector('p')?.textContent).toBe('聚水潭一号：需人工登录（需要人工完成验证）')
    expect(within(summary).queryByRole('list')).not.toBeInTheDocument()
    expect(api.accounts.checkAllLoginStatus).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '一键检测状态' })).toBeEnabled()
  })

  it('shows an error banner and restores the one-click check button when the batch API rejects', async () => {
    const api = stubWorkbench()
    api.accounts.checkAllLoginStatus.mockRejectedValue(new Error('登录检测服务不可用'))
    const user = userEvent.setup()
    render(<AccountsPage />)
    await screen.findByText('聚水潭一号')

    await user.click(screen.getByRole('button', { name: '一键检测状态' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('登录检测服务不可用')
    expect(screen.getByRole('button', { name: '一键检测状态' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: '检测中…' })).not.toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('shows loading errors', async () => {
    const api = stubWorkbench()
    api.accounts.list.mockRejectedValue(new Error('加载账号失败'))
    render(<AccountsPage />)
    expect(await screen.findByRole('alert')).toHaveTextContent('加载账号失败')
  })
  it('shows the fixed WPS environment without add/edit/delete and manages online spreadsheets', async () => {
    const api = stubWorkbench()
    const wpsAccount: Account = {
      ...ACCOUNT,
      id: 'builtin-wps-account',
      categoryId: 'builtin-category-wps',
      name: 'WPS',
      profileDirName: 'WPS',
      defaultLoginUrl: 'https://www.kdocs.cn/',
    }
    const STORE2: Account = { ...STORE_ACCOUNT, id: 'acc3', name: '店铺二号', profileDirName: 'store-acct-333333' }
    api.accounts.list.mockResolvedValue([ACCOUNT, STORE_ACCOUNT, STORE2, wpsAccount])
    api.wpsSpreadsheets.list.mockResolvedValue([
      {
        id: 'ws-1', accountId: 'builtin-wps-account', storeAccountId: 'acc2',
        url: 'https://www.kdocs.cn/l/a', remark: '旧备注', sortOrder: 1,
        createdAt: '2026-12-19T00:00:00.000Z', updatedAt: '2026-12-19T00:00:00.000Z',
      },
    ])
    const user = userEvent.setup()
    render(<AccountsPage />)
    await screen.findByText('聚水潭一号')
    const nav = screen.getByRole('navigation', { name: '账号分类' })
    await user.click(within(nav).getByRole('button', { name: 'WPS' }))

    expect(screen.queryByRole('button', { name: '新增账号' })).not.toBeInTheDocument()
    expect(within(screen.getByRole('table')).getAllByText('WPS').length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: '打开环境' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '检测状态' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '编辑' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '删除' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '管理在线表格' }))
    const dialog = await screen.findByRole('dialog', { name: 'WPS 在线表格' })
    await waitFor(() => expect(api.wpsSpreadsheets.list).toHaveBeenCalledWith({ accountId: 'builtin-wps-account' }))
    expect(within(dialog).getByLabelText('在线表格链接 1')).toHaveValue('https://www.kdocs.cn/l/a')
    expect(within(dialog).getByLabelText('对应店铺 1')).toHaveValue('acc2')
    expect(within(dialog).getByLabelText('备注 1')).toHaveValue('旧备注')

    const addButton = within(dialog).getByRole('button', { name: /新增在线表格/ })
    const footer = addButton.closest('.wps-spreadsheet-footer')
    expect(footer).not.toBeNull()
    expect(within(footer as HTMLElement).getByRole('button', { name: '取消' })).toBeInTheDocument()
    expect(within(footer as HTMLElement).getByRole('button', { name: '保存' })).toBeInTheDocument()

    await user.click(addButton)
    await user.type(within(dialog).getByLabelText('在线表格链接 2'), 'https://www.kdocs.cn/l/b')
    await user.selectOptions(within(dialog).getByLabelText('对应店铺 2'), 'acc3')
    await user.type(within(dialog).getByLabelText('备注 2'), ' 二号店 ')
    await user.click(within(dialog).getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(api.wpsSpreadsheets.replaceForAccount).toHaveBeenCalledWith('builtin-wps-account', [
        { id: 'ws-1', storeAccountId: 'acc2', url: 'https://www.kdocs.cn/l/a', remark: '旧备注' },
        { storeAccountId: 'acc3', url: 'https://www.kdocs.cn/l/b', remark: ' 二号店 ' },
      ]),
    )
  })

  it('shows a hint when no store accounts exist in the WPS spreadsheet modal', async () => {
    const api = stubWorkbench()
    const wpsAccount: Account = {
      ...ACCOUNT, id: 'builtin-wps-account', categoryId: 'builtin-category-wps',
      name: 'WPS', profileDirName: 'WPS', defaultLoginUrl: 'https://www.kdocs.cn/',
    }
    api.accounts.list.mockResolvedValue([ACCOUNT, wpsAccount])
    const user = userEvent.setup()
    render(<AccountsPage />)
    await screen.findByText('聚水潭一号')
    await user.click(within(screen.getByRole('navigation', { name: '账号分类' })).getByRole('button', { name: 'WPS' }))
    await user.click(screen.getByRole('button', { name: '管理在线表格' }))
    const dialog = await screen.findByRole('dialog', { name: 'WPS 在线表格' })
    expect(within(dialog).getByText('请先在店铺账号分类中创建店铺账号')).toBeInTheDocument()
  })

})
