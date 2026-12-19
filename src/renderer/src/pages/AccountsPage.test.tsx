// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkbenchApi } from '../../../shared/api'
import type { Account } from '../../../core/accounts/accounts'
import AccountsPage from './AccountsPage'

const LOGIN_URL = 'https://myseller.taobao.com/home.htm'
const ACCOUNT: Account = {
  id: 'acc1', categoryId: 'cat-jst', name: '聚水潭一号', profileDirName: 'jst-acct-111111',
  defaultLoginUrl: '', loginStatus: 'ready', note: '',
  createdAt: '2026-12-18T00:00:00.000Z', updatedAt: '2026-12-18T00:00:00.000Z',
  fields: { note: '原有字段' }, links: { rel1: ['acc2'] },
}
const STORE_ACCOUNT: Account = {
  ...ACCOUNT, id: 'acc2', categoryId: 'cat-store', name: '店铺一号', profileDirName: 'store-acct-222222',
}
const CATEGORIES = [
  { id: 'cat-jst', name: '聚水潭', profilePrefix: 'jst', sortOrder: 1, isBuiltin: true },
  { id: 'cat-store', name: '店铺账号', profilePrefix: 'store', sortOrder: 2, isBuiltin: true },
  { id: 'cat-alipay', name: '采购支付宝', profilePrefix: 'alipay', sortOrder: 3, isBuiltin: true },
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
    accounts: {
      list: vi.fn().mockResolvedValue([ACCOUNT]),
      create: vi.fn().mockResolvedValue(ACCOUNT),
      rename: vi.fn().mockResolvedValue(undefined),
      setDefaultLoginUrl: vi.fn().mockResolvedValue(undefined),
      updateFields: vi.fn(), setLinks: vi.fn(),
      openEnv: vi.fn().mockResolvedValue(undefined),
      refreshLoginStatus: vi.fn().mockResolvedValue('ready'),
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
    expect(within(nav).getByRole('button', { name: '采购支付宝' })).toBeInTheDocument()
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

  it('edits the account name and default login page without changing legacy fields or links', async () => {
    const api = stubWorkbench()
    const user = userEvent.setup()
    render(<AccountsPage />)
    await screen.findByText('聚水潭一号')
    expect(screen.getByRole('columnheader', { name: '默认登录页' })).toBeInTheDocument()
    expect(screen.getByText('未设置')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '编辑' }))
    const dialog = screen.getByRole('dialog', { name: '编辑账号' })
    const form = within(dialog).getByRole('form', { name: '编辑账号' })
    expect(within(form).getAllByRole('textbox')).toHaveLength(2)
    await user.clear(within(form).getByLabelText('名称'))
    await user.type(within(form).getByLabelText('名称'), '新名称')
    await user.type(within(form).getByLabelText('默认登录页'), LOGIN_URL)
    api.accounts.list.mockResolvedValue([{ ...ACCOUNT, name: '新名称', defaultLoginUrl: LOGIN_URL }])
    await user.click(within(form).getByRole('button', { name: '保存' }))
    expect(await screen.findByText('新名称')).toBeInTheDocument()
    expect(await screen.findByText(LOGIN_URL)).toBeInTheDocument()
    expect(api.accounts.rename).toHaveBeenCalledWith('acc1', '新名称')
    expect(api.accounts.setDefaultLoginUrl).toHaveBeenCalledWith('acc1', LOGIN_URL)
    expect(api.accounts.updateFields).not.toHaveBeenCalled()
    expect(api.accounts.setLinks).not.toHaveBeenCalled()
  })

  it('clears a saved default login page while leaving the account name unchanged', async () => {
    const api = stubWorkbench()
    const withUrl = { ...ACCOUNT, defaultLoginUrl: LOGIN_URL }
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
    await waitFor(() => expect(api.accounts.setDefaultLoginUrl).toHaveBeenCalledWith('acc1', ''))
    expect(api.accounts.rename).not.toHaveBeenCalled()
    expect(await screen.findByText('未设置')).toBeInTheDocument()
  })

  it('keeps the edit form open with the error when a default login page is rejected', async () => {
    const api = stubWorkbench()
    api.accounts.setDefaultLoginUrl.mockRejectedValue(new Error('默认登录页必须是 http:// 或 https:// 开头的有效网址'))
    const user = userEvent.setup()
    render(<AccountsPage />)
    await screen.findByText('聚水潭一号')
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

  it('opens environments, refreshes status and deletes confirmed accounts', async () => {
    const api = stubWorkbench()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<AccountsPage />)
    await screen.findByText('聚水潭一号')
    await user.click(screen.getByRole('button', { name: '打开环境' }))
    expect(api.accounts.openEnv).toHaveBeenCalledWith('acc1')
    api.accounts.list.mockResolvedValue([{ ...ACCOUNT, loginStatus: 'pending_login' }])
    await user.click(screen.getByRole('button', { name: '刷新登录状态' }))
    expect(await screen.findByText('待登录')).toBeInTheDocument()
    api.accounts.list.mockResolvedValue([])
    await user.click(screen.getByRole('button', { name: '删除' }))
    expect(await screen.findByText('暂无账号')).toBeInTheDocument()
    expect(api.accounts.remove).toHaveBeenCalledWith('acc1')
  })

  it('shows loading errors', async () => {
    const api = stubWorkbench()
    api.accounts.list.mockRejectedValue(new Error('加载账号失败'))
    render(<AccountsPage />)
    expect(await screen.findByRole('alert')).toHaveTextContent('加载账号失败')
  })
})
