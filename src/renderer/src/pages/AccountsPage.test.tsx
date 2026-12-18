// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkbenchApi } from '../../../shared/api'
import type { Account } from '../../../core/accounts/accounts'
import type {
  Cardinality,
  Category,
  CategoryField,
  CategoryRelation,
} from '../../../core/accounts/categories'
import AccountsPage from './AccountsPage'

const CATEGORIES: Category[] = [
  { id: 'cat-jst', name: '聚水潭', profilePrefix: 'jst', sortOrder: 1 },
  { id: 'cat-store', name: '店铺', profilePrefix: 'store', sortOrder: 2 },
]

const FIELDS_BY_CATEGORY: Record<string, CategoryField[]> = {
  'cat-jst': [{ id: 'f1', categoryId: 'cat-jst', key: 'note', label: '备注', sortOrder: 1 }],
}

const RELATIONS: CategoryRelation[] = [
  {
    id: 'rel1',
    name: '店铺-店铺支付宝',
    fromCategoryId: 'cat-store',
    toCategoryId: 'cat-alipay',
    fromCardinality: 'one',
    toCardinality: 'one',
  },
]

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

interface StubData {
  categories?: Category[]
  fieldsByCategory?: Record<string, CategoryField[]>
  relations?: CategoryRelation[]
  accounts?: Account[]
}

function stubWorkbench(data: StubData = {}) {
  const categories = data.categories ?? CATEGORIES
  const fieldsByCategory = data.fieldsByCategory ?? FIELDS_BY_CATEGORY
  const relations = data.relations ?? RELATIONS
  const accounts = data.accounts ?? ACCOUNTS

  const api = {
    settings: {
      getProfileRoot: vi.fn().mockResolvedValue('C:/root'),
      setProfileRoot: vi.fn().mockResolvedValue(undefined),
    },
    categories: {
      list: vi.fn().mockResolvedValue(categories),
      create: vi
        .fn()
        .mockImplementation(async (input: { name: string; profilePrefix?: string }): Promise<Category> => ({
          id: 'cat-new',
          name: input.name,
          profilePrefix: input.profilePrefix ?? 'acct',
          sortOrder: 99,
        })),
      rename: vi.fn().mockResolvedValue(undefined),
      updateProfilePrefix: vi.fn().mockResolvedValue(undefined),
      remove: vi.fn().mockResolvedValue(undefined),
    },
    categoryFields: {
      listByCategory: vi
        .fn()
        .mockImplementation(async (categoryId: string): Promise<CategoryField[]> => fieldsByCategory[categoryId] ?? []),
      create: vi
        .fn()
        .mockImplementation(
          async (categoryId: string, input: { key: string; label: string }): Promise<CategoryField> => ({
            id: 'field-new',
            categoryId,
            key: input.key,
            label: input.label,
            sortOrder: 99,
          }),
        ),
      update: vi.fn().mockResolvedValue(undefined),
      remove: vi.fn().mockResolvedValue(undefined),
    },
    relations: {
      list: vi.fn().mockResolvedValue(relations),
      create: vi
        .fn()
        .mockImplementation(
          async (input: {
            name: string
            fromCategoryId: string
            toCategoryId: string
            fromCardinality: Cardinality
            toCardinality: Cardinality
          }): Promise<CategoryRelation> => ({ id: 'rel-new', ...input }),
        ),
      update: vi.fn().mockResolvedValue(undefined),
      remove: vi.fn().mockResolvedValue(undefined),
    },
    accounts: {
      list: vi.fn().mockResolvedValue(accounts),
      create: vi
        .fn()
        .mockImplementation(
          async (input: {
            categoryId: string
            name: string
            fields?: Record<string, string>
            links?: Record<string, string[]>
          }): Promise<Account> => ({
            ...ACCOUNTS[0],
            id: 'acc-new',
            categoryId: input.categoryId,
            name: input.name,
            fields: input.fields ?? {},
            links: input.links ?? {},
          }),
        ),
      rename: vi.fn().mockResolvedValue(undefined),
      updateFields: vi.fn().mockResolvedValue(undefined),
      setLinks: vi.fn().mockResolvedValue(undefined),
      refreshLoginStatus: vi.fn().mockResolvedValue('ready'),
      remove: vi.fn().mockResolvedValue(undefined),
      openEnv: vi.fn().mockResolvedValue(undefined),
    },
    collection: {
      items: vi.fn().mockResolvedValue([]),
      bindings: vi.fn().mockResolvedValue([]),
      saveBinding: vi.fn(),
      run: vi.fn(),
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
    },
    exceptions: {
      setDisposition: vi.fn().mockResolvedValue(undefined),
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
  it('lists categories and accounts; creates a category and reloads the list', async () => {
    const api = stubWorkbench()
    const created: Category = { id: 'cat-proc', name: '采购支付宝', profilePrefix: 'proc', sortOrder: 9 }
    api.categories.list.mockResolvedValueOnce(CATEGORIES).mockResolvedValue([...CATEGORIES, created])
    const user = userEvent.setup()
    render(<AccountsPage />)

    expect(await screen.findByRole('button', { name: '聚水潭' })).toBeInTheDocument()
    expect(await screen.findByText('聚水潭一号')).toBeInTheDocument()
    expect(screen.getByText('jst')).toBeInTheDocument()

    const form = screen.getByRole('form', { name: '新增分类' })
    await user.type(within(form).getByLabelText('名称'), '采购支付宝')
    await user.type(within(form).getByLabelText('前缀'), 'proc')
    await user.click(within(form).getByRole('button', { name: '新增分类' }))

    await waitFor(() =>
      expect(api.categories.create).toHaveBeenCalledWith({ name: '采购支付宝', profilePrefix: 'proc' }),
    )
    expect(await screen.findByRole('button', { name: '采购支付宝' })).toBeInTheDocument()
    expect(api.categories.list).toHaveBeenCalledTimes(2)
  })

  it('shows an error banner when creating a category is rejected', async () => {
    const api = stubWorkbench()
    api.categories.create.mockRejectedValue(new Error('分类名称已存在：采购支付宝'))
    const user = userEvent.setup()
    render(<AccountsPage />)

    await screen.findByRole('button', { name: '聚水潭' })
    const form = screen.getByRole('form', { name: '新增分类' })
    await user.type(within(form).getByLabelText('名称'), '采购支付宝')
    await user.click(within(form).getByRole('button', { name: '新增分类' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('分类名称已存在：采购支付宝')
  })

  it('shows the selected category fields and adds a new field', async () => {
    const api = stubWorkbench()
    const user = userEvent.setup()
    render(<AccountsPage />)

    await user.click(await screen.findByRole('button', { name: '聚水潭' }))
    expect(await screen.findByText('备注')).toBeInTheDocument()

    const form = screen.getByRole('form', { name: '新增字段' })
    await user.type(within(form).getByLabelText('key'), 'shop_id')
    await user.type(within(form).getByLabelText('标签'), '店铺ID')
    await user.click(within(form).getByRole('button', { name: '新增字段' }))

    await waitFor(() =>
      expect(api.categoryFields.create).toHaveBeenCalledWith('cat-jst', {
        key: 'shop_id',
        label: '店铺ID',
      }),
    )
  })

  it('shows relations of the selected category and creates a new relation', async () => {
    const api = stubWorkbench()
    const user = userEvent.setup()
    render(<AccountsPage />)

    await user.click(await screen.findByRole('button', { name: '店铺' }))
    expect(await screen.findByText('店铺-店铺支付宝')).toBeInTheDocument()

    const form = screen.getByRole('form', { name: '新建关联' })
    await user.type(within(form).getByLabelText('名称'), '店铺-聚水潭')
    await user.selectOptions(within(form).getByLabelText('对方分类'), 'cat-jst')
    await user.selectOptions(within(form).getByLabelText('我方基数'), 'one')
    await user.selectOptions(within(form).getByLabelText('对方基数'), 'many')
    await user.click(within(form).getByRole('button', { name: '新建关联' }))

    await waitFor(() =>
      expect(api.relations.create).toHaveBeenCalledWith({
        name: '店铺-聚水潭',
        fromCategoryId: 'cat-store',
        toCategoryId: 'cat-jst',
        fromCardinality: 'one',
        toCardinality: 'many',
      }),
    )
  })

  it('creates an account with dynamic field inputs for the chosen category', async () => {
    const api = stubWorkbench()
    const created: Account = {
      ...ACCOUNTS[0],
      id: 'acc2',
      name: '聚水潭二号',
      fields: { note: '主账号备注' },
    }
    api.accounts.list.mockResolvedValueOnce(ACCOUNTS).mockResolvedValue([...ACCOUNTS, created])
    const user = userEvent.setup()
    render(<AccountsPage />)

    await screen.findByText('聚水潭一号')
    const form = screen.getByRole('form', { name: '新增账号' })
    await user.selectOptions(within(form).getByLabelText('分类'), 'cat-jst')
    const noteInput = await within(form).findByLabelText('备注')
    await user.type(noteInput, '主账号备注')
    await user.type(within(form).getByLabelText('名称'), '聚水潭二号')
    await user.click(within(form).getByRole('button', { name: '新增账号' }))

    await waitFor(() =>
      expect(api.accounts.create).toHaveBeenCalledWith({
        categoryId: 'cat-jst',
        name: '聚水潭二号',
        fields: { note: '主账号备注' },
        links: {},
      }),
    )
    expect(await screen.findByText('聚水潭二号')).toBeInTheDocument()
  })

  it('renders a relation target selector and sends links when creating an account', async () => {
    const alipayCategory: Category = {
      id: 'cat-alipay',
      name: '店铺支付宝',
      profilePrefix: 'alipay',
      sortOrder: 3,
    }
    const storeAccount: Account = {
      ...ACCOUNTS[0],
      id: 'acc-store',
      categoryId: 'cat-store',
      name: '店铺一号',
      profileDirName: 'store-acct-222222',
    }
    const alipayAccount: Account = {
      ...ACCOUNTS[0],
      id: 'acc-alipay',
      categoryId: 'cat-alipay',
      name: '支付宝一号',
      profileDirName: 'alipay-acct-333333',
    }
    const api = stubWorkbench({
      categories: [...CATEGORIES, alipayCategory],
      accounts: [ACCOUNTS[0], storeAccount, alipayAccount],
    })
    const user = userEvent.setup()
    render(<AccountsPage />)

    await screen.findByText('聚水潭一号')
    const form = screen.getByRole('form', { name: '新增账号' })
    await user.selectOptions(within(form).getByLabelText('分类'), 'cat-store')
    const linkSelect = await within(form).findByLabelText('店铺-店铺支付宝')
    await user.selectOptions(linkSelect, 'acc-alipay')
    await user.type(within(form).getByLabelText('名称'), '店铺二号')
    await user.click(within(form).getByRole('button', { name: '新增账号' }))

    await waitFor(() =>
      expect(api.accounts.create).toHaveBeenCalledWith({
        categoryId: 'cat-store',
        name: '店铺二号',
        fields: {},
        links: { rel1: ['acc-alipay'] },
      }),
    )
  })

  it('opens env, refreshes login status and removes an account from row actions', async () => {
    const api = stubWorkbench()
    const expired: Account = { ...ACCOUNTS[0], loginStatus: 'expired' }
    api.accounts.list.mockResolvedValueOnce(ACCOUNTS).mockResolvedValue([expired])
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<AccountsPage />)

    const nameCell = await screen.findByText('聚水潭一号')
    const row = nameCell.closest('tr')!
    expect(within(row).getByText('已就绪')).toBeInTheDocument()
    expect(within(row).getByText('jst-acct-111111')).toBeInTheDocument()

    await user.click(within(row).getByRole('button', { name: '打开环境' }))
    await waitFor(() => expect(api.accounts.openEnv).toHaveBeenCalledWith('acc1'))

    await user.click(within(row).getByRole('button', { name: '刷新登录状态' }))
    await waitFor(() => expect(api.accounts.refreshLoginStatus).toHaveBeenCalledWith('acc1'))
    expect(await within(row).findByText('登录失效')).toBeInTheDocument()
    expect(api.accounts.list).toHaveBeenCalledTimes(2)

    await user.click(within(row).getByRole('button', { name: '删除' }))
    await waitFor(() => expect(api.accounts.remove).toHaveBeenCalledWith('acc1'))
    expect(confirmSpy).toHaveBeenCalled()
  })

  it('filters accounts by category', async () => {
    const storeAccount: Account = {
      ...ACCOUNTS[0],
      id: 'acc-store',
      categoryId: 'cat-store',
      name: '店铺一号',
      profileDirName: 'store-acct-222222',
    }
    stubWorkbench({ accounts: [ACCOUNTS[0], storeAccount] })
    const user = userEvent.setup()
    render(<AccountsPage />)

    expect(await screen.findByText('聚水潭一号')).toBeInTheDocument()
    expect(screen.getByText('店铺一号')).toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText('分类筛选'), 'cat-store')
    expect(screen.queryByText('聚水潭一号')).not.toBeInTheDocument()
    expect(screen.getByText('店铺一号')).toBeInTheDocument()
  })

  it('shows an error banner instead of crashing when loading fails', async () => {
    const api = stubWorkbench()
    api.categories.list.mockRejectedValue(new Error('加载分类失败'))
    render(<AccountsPage />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('加载分类失败')
  })

  it('renames the selected category and updates its profile prefix', async () => {
    const api = stubWorkbench()
    const user = userEvent.setup()
    render(<AccountsPage />)

    await user.click(await screen.findByRole('button', { name: '聚水潭' }))

    const renameForm = screen.getByRole('form', { name: '修改分类名称' })
    const nameInput = within(renameForm).getByLabelText('分类名称')
    expect(nameInput).toHaveValue('聚水潭')
    await user.clear(nameInput)
    await user.type(nameInput, '聚水潭ERP')
    await user.click(within(renameForm).getByRole('button', { name: '保存名称' }))
    await waitFor(() => expect(api.categories.rename).toHaveBeenCalledWith('cat-jst', '聚水潭ERP'))

    const prefixForm = screen.getByRole('form', { name: '更新前缀' })
    const prefixInput = within(prefixForm).getByLabelText('环境目录前缀')
    expect(prefixInput).toHaveValue('jst')
    await user.clear(prefixInput)
    await user.type(prefixInput, 'jsterp')
    await user.click(within(prefixForm).getByRole('button', { name: '更新前缀' }))
    await waitFor(() =>
      expect(api.categories.updateProfilePrefix).toHaveBeenCalledWith('cat-jst', 'jsterp'),
    )
  })

  it('updates a field label inline and reloads data', async () => {
    const api = stubWorkbench()
    const user = userEvent.setup()
    render(<AccountsPage />)

    await user.click(await screen.findByRole('button', { name: '聚水潭' }))
    const fieldRow = (await screen.findByText('备注')).closest('li')!
    const labelInput = within(fieldRow).getByLabelText('标签')
    expect(labelInput).toHaveValue('备注')
    await user.clear(labelInput)
    await user.type(labelInput, '账号备注')
    const listCallsBefore = api.categoryFields.listByCategory.mock.calls.length
    await user.click(within(fieldRow).getByRole('button', { name: '保存' }))

    await waitFor(() =>
      expect(api.categoryFields.update).toHaveBeenCalledWith('f1', { label: '账号备注' }),
    )
    await waitFor(() =>
      expect(api.categoryFields.listByCategory.mock.calls.length).toBeGreaterThan(listCallsBefore),
    )
  })

  it('shows an error banner when updating a field label is rejected', async () => {
    const api = stubWorkbench()
    api.categoryFields.update.mockRejectedValue(new Error('字段标签不能为空'))
    const user = userEvent.setup()
    render(<AccountsPage />)

    await user.click(await screen.findByRole('button', { name: '聚水潭' }))
    const fieldRow = (await screen.findByText('备注')).closest('li')!
    const labelInput = within(fieldRow).getByLabelText('标签')
    await user.clear(labelInput)
    await user.type(labelInput, '新标签')
    await user.click(within(fieldRow).getByRole('button', { name: '保存' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('字段标签不能为空')
  })

  it('removes fields, relations and categories after confirmation', async () => {
    const api = stubWorkbench()
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<AccountsPage />)

    await user.click(await screen.findByRole('button', { name: '聚水潭' }))
    const fieldRow = (await screen.findByText('备注')).closest('li')!
    await user.click(within(fieldRow).getByRole('button', { name: '删除字段' }))
    await waitFor(() => expect(api.categoryFields.remove).toHaveBeenCalledWith('f1'))

    await user.click(screen.getByRole('button', { name: '店铺' }))
    const relationRow = (await screen.findByText('店铺-店铺支付宝')).closest('li')!
    await user.click(within(relationRow).getByRole('button', { name: '删除关联' }))
    await waitFor(() => expect(api.relations.remove).toHaveBeenCalledWith('rel1'))

    await user.click(screen.getByRole('button', { name: '删除分类' }))
    await waitFor(() => expect(api.categories.remove).toHaveBeenCalledWith('cat-store'))
    expect(confirmSpy).toHaveBeenCalledTimes(3)
  })

  it('renders checkboxes and sends multiple links for many-cardinality relations', async () => {
    const alipayCategory: Category = {
      id: 'cat-alipay',
      name: '店铺支付宝',
      profilePrefix: 'alipay',
      sortOrder: 3,
    }
    const manyRelation: CategoryRelation = {
      id: 'rel2',
      name: '店铺-多个支付宝',
      fromCategoryId: 'cat-store',
      toCategoryId: 'cat-alipay',
      fromCardinality: 'many',
      toCardinality: 'many',
    }
    const alipayOne: Account = {
      ...ACCOUNTS[0],
      id: 'acc-alipay-1',
      categoryId: 'cat-alipay',
      name: '支付宝一号',
      profileDirName: 'alipay-acct-333331',
    }
    const alipayTwo: Account = {
      ...ACCOUNTS[0],
      id: 'acc-alipay-2',
      categoryId: 'cat-alipay',
      name: '支付宝二号',
      profileDirName: 'alipay-acct-333332',
    }
    const api = stubWorkbench({
      categories: [...CATEGORIES, alipayCategory],
      relations: [manyRelation],
      accounts: [ACCOUNTS[0], alipayOne, alipayTwo],
    })
    const user = userEvent.setup()
    render(<AccountsPage />)

    await screen.findByText('聚水潭一号')
    const form = screen.getByRole('form', { name: '新增账号' })
    await user.selectOptions(within(form).getByLabelText('分类'), 'cat-store')
    await user.click(await within(form).findByRole('checkbox', { name: '支付宝一号' }))
    await user.click(within(form).getByRole('checkbox', { name: '支付宝二号' }))
    await user.type(within(form).getByLabelText('名称'), '店铺三号')
    await user.click(within(form).getByRole('button', { name: '新增账号' }))

    await waitFor(() =>
      expect(api.accounts.create).toHaveBeenCalledWith({
        categoryId: 'cat-store',
        name: '店铺三号',
        fields: {},
        links: { rel2: ['acc-alipay-1', 'acc-alipay-2'] },
      }),
    )
  })

  it('edits an account inline with prefilled name, fields and links, then saves through the account API', async () => {
    const alipayCategory: Category = {
      id: 'cat-alipay',
      name: '店铺支付宝',
      profilePrefix: 'alipay',
      sortOrder: 3,
    }
    const storeField: CategoryField = {
      id: 'f-store',
      categoryId: 'cat-store',
      key: 'shop_name',
      label: '店铺名',
      sortOrder: 1,
    }
    const storeRelation: CategoryRelation = {
      id: 'rel1',
      name: '店铺-店铺支付宝',
      fromCategoryId: 'cat-store',
      toCategoryId: 'cat-alipay',
      fromCardinality: 'one',
      toCardinality: 'one',
    }
    const storeAccount: Account = {
      ...ACCOUNTS[0],
      id: 'acc-store',
      categoryId: 'cat-store',
      name: '店铺一号',
      profileDirName: 'store-acct-222222',
      fields: { shop_name: '旧店名' },
      links: { rel1: ['acc-alipay-1'] },
    }
    const alipayOne: Account = {
      ...ACCOUNTS[0],
      id: 'acc-alipay-1',
      categoryId: 'cat-alipay',
      name: '支付宝一号',
      profileDirName: 'alipay-acct-333331',
    }
    const alipayTwo: Account = {
      ...ACCOUNTS[0],
      id: 'acc-alipay-2',
      categoryId: 'cat-alipay',
      name: '支付宝二号',
      profileDirName: 'alipay-acct-333332',
    }
    const api = stubWorkbench({
      categories: [...CATEGORIES, alipayCategory],
      fieldsByCategory: { 'cat-store': [storeField] },
      relations: [storeRelation],
      accounts: [ACCOUNTS[0], storeAccount, alipayOne, alipayTwo],
    })
    const user = userEvent.setup()
    render(<AccountsPage />)

    const nameCell = await screen.findByText('店铺一号')
    const row = nameCell.closest('tr')!
    await user.click(within(row).getByRole('button', { name: '编辑' }))

    const form = screen.getByRole('form', { name: '编辑账号' })
    expect(within(form).getByLabelText('名称')).toHaveValue('店铺一号')
    expect(within(form).getByLabelText('店铺名')).toHaveValue('旧店名')
    expect(within(form).getByLabelText('店铺-店铺支付宝')).toHaveValue('acc-alipay-1')

    const nameInput = within(form).getByLabelText('名称')
    await user.clear(nameInput)
    await user.type(nameInput, '店铺一号改')
    const fieldInput = within(form).getByLabelText('店铺名')
    await user.clear(fieldInput)
    await user.type(fieldInput, '新店名')
    await user.selectOptions(within(form).getByLabelText('店铺-店铺支付宝'), 'acc-alipay-2')
    const listCallsBefore = api.accounts.list.mock.calls.length
    await user.click(within(form).getByRole('button', { name: '保存' }))

    await waitFor(() =>
      expect(api.accounts.rename).toHaveBeenCalledWith('acc-store', '店铺一号改'),
    )
    expect(api.accounts.updateFields).toHaveBeenCalledWith('acc-store', { shop_name: '新店名' })
    expect(api.accounts.setLinks).toHaveBeenCalledWith('acc-store', 'rel1', ['acc-alipay-2'])
    await waitFor(() =>
      expect(screen.queryByRole('form', { name: '编辑账号' })).not.toBeInTheDocument(),
    )
    await waitFor(() => expect(api.accounts.list.mock.calls.length).toBeGreaterThan(listCallsBefore))
  })

  it('closes the account edit form on cancel without calling the API', async () => {
    const api = stubWorkbench()
    const user = userEvent.setup()
    render(<AccountsPage />)

    const nameCell = await screen.findByText('聚水潭一号')
    await user.click(within(nameCell.closest('tr')!).getByRole('button', { name: '编辑' }))
    const form = screen.getByRole('form', { name: '编辑账号' })
    await user.click(within(form).getByRole('button', { name: '取消' }))

    expect(screen.queryByRole('form', { name: '编辑账号' })).not.toBeInTheDocument()
    expect(api.accounts.rename).not.toHaveBeenCalled()
    expect(api.accounts.updateFields).not.toHaveBeenCalled()
    expect(api.accounts.setLinks).not.toHaveBeenCalled()
  })

  it('updates a relation inline and reloads', async () => {
    const api = stubWorkbench()
    const user = userEvent.setup()
    render(<AccountsPage />)

    await user.click(await screen.findByRole('button', { name: '店铺' }))
    const relationRow = (await screen.findByText('店铺-店铺支付宝')).closest('li')!
    const nameInput = within(relationRow).getByLabelText('名称')
    expect(nameInput).toHaveValue('店铺-店铺支付宝')
    expect(within(relationRow).getByLabelText('我方基数')).toHaveValue('one')
    expect(within(relationRow).getByLabelText('对方基数')).toHaveValue('one')

    await user.clear(nameInput)
    await user.type(nameInput, '店铺-支付宝')
    await user.selectOptions(within(relationRow).getByLabelText('对方基数'), 'many')
    const listCallsBefore = api.relations.list.mock.calls.length
    await user.click(within(relationRow).getByRole('button', { name: '保存' }))

    await waitFor(() =>
      expect(api.relations.update).toHaveBeenCalledWith('rel1', {
        name: '店铺-支付宝',
        fromCardinality: 'one',
        toCardinality: 'many',
      }),
    )
    await waitFor(() =>
      expect(api.relations.list.mock.calls.length).toBeGreaterThan(listCallsBefore),
    )
  })
})
