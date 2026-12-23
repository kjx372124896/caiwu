import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Db, migrate, openDatabase } from '../db/database'
import { EgoCliError, type EgoCli, type EgoProfile } from '../profiles/egoCli'
import { createCategoryService, type CategoryService } from './categories'
import { type AccountService, createAccountService } from './accounts'
import { BUILTIN_LOGIN_URLS } from './loginDefaults'

const T0 = '2026-01-01T00:00:00.000Z'
const JST_LOGIN_URL = BUILTIN_LOGIN_URLS['聚水潭']

const IDS = [
  'a1b2c3d4-0000-4000-8000-000000000001',
  'b2c3d4e5-0000-4000-8000-000000000002',
  'c3d4e5f6-0000-4000-8000-000000000003',
  'd4e5f6a7-0000-4000-8000-000000000004',
  'e5f6a7b8-0000-4000-8000-000000000005',
  'f6a7b8c9-0000-4000-8000-000000000006',
  'a7b8c9d0-0000-4000-8000-000000000007',
  'b8c9d0e1-0000-4000-8000-000000000008',
]

interface EgoState {
  profiles: EgoProfile[]
  error: Error | null
  calls: number
}

interface Harness {
  root: string
  db: Db
  categories: CategoryService
  svc: AccountService
  ego: EgoState
  nowIso(): string
  advance(ms?: number): void
  makeService(overrides?: { db?: Db; ego?: EgoCli; newId?: () => string; hasCollectedData?: (id: string) => Promise<boolean> }): AccountService
}

const removeTestProfile = async (root: string, dir: string): Promise<void> => {
  rmSync(join(root, dir), { recursive: true, force: true })
}

const roots: string[] = []

afterEach(() => {
  while (roots.length > 0) {
    rmSync(roots.pop()!, { recursive: true, force: true })
  }
})

function setup(): Harness {
  const root = mkdtempSync(join(tmpdir(), 'wb-acc-'))
  roots.push(root)
  const db = openDatabase(':memory:')
  migrate(db)

  let clock = new Date(T0)
  let catSeq = 0
  let accSeq = 0
  const categories = createCategoryService(db, {
    now: () => clock,
    newId: () => `cid-${++catSeq}`,
  })

  const ego: EgoState = { profiles: [], error: null, calls: 0 }
  const egoImpl: EgoCli = {
    async listProfiles() {
      ego.calls += 1
      if (ego.error) throw ego.error
      return ego.profiles
    },
  }

  const defaultNewId = (): string => IDS[accSeq++] ?? `zzzzzz-${accSeq}`

  const makeService: Harness['makeService'] = (overrides = {}) =>
    createAccountService(overrides.db ?? db, {
      profileRoot: () => root,
      ego: overrides.ego ?? egoImpl,
      profileBrowser: { openProfile: async () => {}, removeProfile: removeTestProfile },
      now: () => clock,
      newId: overrides.newId ?? defaultNewId,
      hasCollectedData: overrides.hasCollectedData,
    })

  return {
    root,
    db,
    categories,
    svc: makeService(),
    ego,
    nowIso: () => clock.toISOString(),
    advance: (ms = 60_000) => {
      clock = new Date(clock.getTime() + ms)
    },
    makeService,
  }
}

function count(db: Db, sql: string, ...params: (string | number)[]): number {
  const row = db.prepare(sql).get(...params) as unknown as { n: number }
  return Number(row.n)
}

async function linkFixture(h: Harness) {
  const shop = h.categories.create({ name: '店铺', profilePrefix: 'store' })
  const alipay = h.categories.create({ name: '支付宝', profilePrefix: 'ali' })
  const jst = h.categories.create({ name: '聚水潭', profilePrefix: 'jst' })
  h.categories.fields.create(shop.id, { key: 'shop_name', label: '店铺名' })
  const rFromOne = h.categories.relations.create({
    name: '店铺-支付宝(一对多)',
    fromCategoryId: shop.id,
    toCategoryId: alipay.id,
    fromCardinality: 'one',
    toCardinality: 'many',
  })
  const rToOne = h.categories.relations.create({
    name: '店铺-支付宝(多对一)',
    fromCategoryId: shop.id,
    toCategoryId: alipay.id,
    fromCardinality: 'many',
    toCardinality: 'one',
  })
  const rMany = h.categories.relations.create({
    name: '店铺-支付宝(多对多)',
    fromCategoryId: shop.id,
    toCategoryId: alipay.id,
    fromCardinality: 'many',
    toCardinality: 'many',
  })
  const rReverse = h.categories.relations.create({
    name: '支付宝-店铺',
    fromCategoryId: alipay.id,
    toCategoryId: shop.id,
    fromCardinality: 'many',
    toCardinality: 'many',
  })
  return { shop, alipay, jst, rFromOne, rToOne, rMany, rReverse }
}

describe('account service – create', () => {
  it('initializes a real profile in the shared EGO root before reporting creation success', async () => {
    const h = setup()
    const openProfile = vi.fn().mockResolvedValue(undefined)
    const svc = createAccountService(h.db, {
      profileRoot: () => h.root,
      ego: { listProfiles: async () => [] },
      profileBrowser: { openProfile, removeProfile: removeTestProfile },
    })
    const account = await svc.create({ categoryName: '店铺', name: '一号' })
    expect(openProfile).toHaveBeenCalledWith(h.root, account.profileDirName, { displayName: '店铺一号' })
    expect(account.profileDirName).toBe('店铺一号')
  })

  it('uses the stored category name when creating profiles via categoryId', async () => {
    const h = setup()
    const category = h.categories.create({ name: '聚水潭', profilePrefix: 'jst' })
    const openProfile = vi.fn().mockResolvedValue(undefined)
    const svc = createAccountService(h.db, {
      profileRoot: () => h.root,
      ego: { listProfiles: async () => [] },
      profileBrowser: { openProfile, removeProfile: removeTestProfile },
    })
    const account = await svc.create({ categoryId: category.id, name: ' hongjiangchi ' })
    expect(openProfile).toHaveBeenCalledWith(h.root, account.profileDirName, { displayName: '聚水潭hongjiangchi' })
  })

  it('rejects account creation when EGO cannot initialize the profile', async () => {
    const h = setup()
    const svc = createAccountService(h.db, {
      profileRoot: () => h.root,
      ego: { listProfiles: async () => [] },
      profileBrowser: { openProfile: async () => { throw new Error('EGO profile 初始化失败') }, removeProfile: removeTestProfile },
    })
    await expect(svc.create({ categoryName: '店铺', name: '一号' })).rejects.toThrow('EGO profile 初始化失败')
    expect(h.svc.list()).toEqual([])
    expect(h.categories.list()).toEqual([])
  })

  it('preserves browser-written profile data when initialization reports an error', async () => {
    const h = setup()
    let createdDir = ''
    const svc = createAccountService(h.db, {
      profileRoot: () => h.root,
      ego: { listProfiles: async () => [] },
      profileBrowser: { removeProfile: removeTestProfile, openProfile: async (root, dir) => {
        createdDir = dir
        writeFileSync(join(root, dir, 'Preferences'), '{}')
        throw new Error('profile 登记失败')
      } },
    })
    await expect(svc.create({ categoryName: '店铺', name: '一号' })).rejects.toThrow('profile 登记失败')
    expect(existsSync(join(h.root, createdDir, 'Preferences'))).toBe(true)
    expect(h.svc.list()).toEqual([])
  })

  it('opens and initializes legacy empty profile directories through the browser', async () => {
    const h = setup()
    const account = await h.svc.create({ categoryName: '店铺', name: '一号' })
    const openProfile = vi.fn().mockResolvedValue(undefined)
    const svc = createAccountService(h.db, {
      profileRoot: () => h.root,
      ego: { listProfiles: async () => [] },
      profileBrowser: { openProfile, removeProfile: removeTestProfile },
    })
    await svc.openEnv(account.id)
    expect(openProfile).toHaveBeenCalledWith(h.root, account.profileDirName)
    await expect(svc.openEnv('missing')).rejects.toThrow('账号不存在')
    expect(openProfile).toHaveBeenCalledTimes(1)
  })

  it('creates an account from a typed category name and reuses it for subsequent accounts', async () => {
    const h = setup()
    const first = await h.svc.create({ categoryName: '  聚水潭  ', name: '一号' })
    const second = await h.svc.create({ categoryName: '聚水潭', name: '二号' })
    expect(h.categories.list()).toEqual([
      expect.objectContaining({ id: first.categoryId, name: '聚水潭', profilePrefix: 'acct' }),
    ])
    expect(second.categoryId).toBe(first.categoryId)
    expect(existsSync(join(h.root, first.profileDirName))).toBe(true)
  })

  it('reuses an existing category name for the directory instead of its legacy profile prefix', async () => {
    const h = setup()
    const category = h.categories.create({ name: '聚水潭', profilePrefix: 'jst' })
    const account = await h.svc.create({ categoryName: ' 聚水潭 ', name: '一号' })
    expect(account.categoryId).toBe(category.id)
    expect(account.profileDirName).toBe('聚水潭一号')
    expect(h.categories.list()).toHaveLength(1)
  })

  it('reuses an existing local EGO profile instead of creating a suffixed duplicate', async () => {
    const h = setup()
    const existing = join(h.root, '聚水潭一号')
    mkdirSync(existing)
    writeFileSync(join(existing, 'Preferences'), '{"profile":{"name":"聚水潭一号"}}')
    h.ego.profiles = [{ id: '聚水潭一号', name: '聚水潭一号', isDefault: false }]
    const openProfile = vi.fn().mockResolvedValue(undefined)
    const svc = createAccountService(h.db, {
      profileRoot: () => h.root,
      ego: {
        listProfiles: async () => h.ego.profiles,
      },
      profileBrowser: { openProfile, removeProfile: removeTestProfile },
    })

    const account = await svc.create({ categoryName: '聚水潭', name: '一号' })

    expect(account.profileDirName).toBe('聚水潭一号')
    expect(account.loginStatus).toBe('ready')
    expect(openProfile).not.toHaveBeenCalled()
    expect(readdirSync(h.root)).toEqual(['聚水潭一号'])
    expect(existsSync(join(existing, 'Preferences'))).toBe(true)
  })

  it('rejects creating an account whose profile directory is already used by another account', async () => {
    const h = setup()
    const openProfile = vi.fn().mockResolvedValue(undefined)
    const svc = createAccountService(h.db, {
      profileRoot: () => h.root,
      ego: { listProfiles: async () => [] },
      profileBrowser: { openProfile, removeProfile: removeTestProfile },
    })
    const first = await svc.create({ categoryName: '聚水潭', name: '一号' })
    expect(first.profileDirName).toBe('聚水潭一号')

    await expect(svc.create({ categoryName: '聚水潭', name: '一号' })).rejects.toThrow(
      '账号已存在：聚水潭一号',
    )
    expect(readdirSync(h.root)).toEqual(['聚水潭一号'])
    expect(openProfile).toHaveBeenCalledTimes(1)
    expect(h.svc.list()).toHaveLength(1)
  })

  it('does not delete a reused local profile when account creation fails', async () => {
    const h = setup()
    const existing = join(h.root, '聚水潭一号')
    mkdirSync(existing)
    h.ego.profiles = [{ id: '聚水潭一号', name: '聚水潭一号', isDefault: false }]
    const failingDb = new Proxy(h.db, {
      get(target, prop) {
        if (prop === 'prepare') {
          return (sql: string) => {
            if (sql.includes('UPDATE accounts SET login_status')) throw new Error('db write failed')
            return target.prepare(sql)
          }
        }
        const value = Reflect.get(target, prop, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    const svc = h.makeService({ db: failingDb as unknown as Db })

    await expect(svc.create({ categoryName: '聚水潭', name: '一号' })).rejects.toThrow('db write failed')
    expect(existsSync(existing)).toBe(true)
    expect(readdirSync(h.root)).toEqual(['聚水潭一号'])
    expect(h.svc.list()).toEqual([])
  })

  it('does not overwrite an existing unregistered folder when choosing a directory name', async () => {
    const h = setup()
    const existing = join(h.root, '店铺A Shop')
    mkdirSync(existing)
    writeFileSync(join(existing, 'keep.txt'), 'keep')
    const account = await h.svc.create({ categoryName: '店铺', name: 'A Shop' })
    expect(account.profileDirName).toBe('店铺A Shop (2)')
    expect(existsSync(join(existing, 'keep.txt'))).toBe(true)
    expect(existsSync(join(h.root, account.profileDirName))).toBe(true)
  })

  it('rejects names Windows cannot use in a directory before creating a category or folder', async () => {
    const h = setup()
    await expect(h.svc.create({ categoryName: '新分类', name: 'A/B' })).rejects.toThrow('Invalid profile directory name')
    expect(h.categories.list()).toEqual([])
    expect(h.svc.list()).toEqual([])
    expect(readdirSync(h.root)).toEqual([])
  })

  it('rejects a blank typed category without creating an account or directory', async () => {
    const h = setup()
    await expect(h.svc.create({ categoryName: '  ', name: '一号' })).rejects.toThrow('分类名称不能为空')
    expect(h.categories.list()).toEqual([])
    expect(h.svc.list()).toEqual([])
    expect(readdirSync(h.root)).toEqual([])
  })

  it('does not leave a new category behind when profile creation fails', async () => {
    const h = setup()
    const svc = createAccountService(h.db, {
      profileRoot: () => join(h.root, 'missing'),
      ego: { listProfiles: async () => [] },
      profileBrowser: { openProfile: async () => {}, removeProfile: removeTestProfile },
    })
    // A file used as the root prevents profile directory creation.
    writeFileSync(join(h.root, 'missing'), 'file')
    await expect(svc.create({ categoryName: '新分类', name: '一号' })).rejects.toThrow()
    expect(h.categories.list()).toEqual([])
    expect(h.svc.list()).toEqual([])
  })

  it('cleans up an automatically created category if the account creation probe fails unexpectedly', async () => {
    const h = setup()
    h.ego.error = new Error('unexpected probe failure')
    await expect(h.svc.create({ categoryName: '新分类', name: '一号' })).rejects.toThrow('unexpected probe failure')
    expect(h.categories.list()).toEqual([])
    expect(h.svc.list()).toEqual([])
    expect(readdirSync(h.root)).toEqual([])
  })

  it('preserves a new category if another account reused it while the first probe was pending', async () => {
    const h = setup()
    let failProbe!: (err: Error) => void
    const svc = h.makeService({ ego: { listProfiles: () => new Promise((_, reject) => { failProbe = reject }) } })
    const first = svc.create({ categoryName: '新分类', name: '一号' })
    const second = await h.svc.create({ categoryName: '新分类', name: '二号' })
    failProbe(new Error('probe failed'))
    await expect(first).rejects.toThrow('probe failed')
    expect(h.categories.list()).toHaveLength(1)
    expect(h.svc.list()).toEqual([second])
    expect(existsSync(join(h.root, second.profileDirName))).toBe(true)
  })

  it('creates the row and profile directory using category and account name and keeps legacy fields', async () => {
    const h = setup()
    const jst = h.categories.create({ name: '聚水潭', profilePrefix: 'jst' })
    const phone = h.categories.fields.create(jst.id, { key: 'phone', label: '手机号' })
    const memo = h.categories.fields.create(jst.id, { key: 'memo', label: '备注' })
    h.ego.profiles = [{ id: '聚水潭一号', name: '聚水潭一号', isDefault: false }]

    const acc = await h.svc.create({
      categoryId: jst.id,
      name: '  一号  ',
      fields: { phone: ' 13800000000 ', memo: '   ' },
    })

    expect(acc).toEqual({
      id: IDS[0],
      categoryId: jst.id,
      name: '一号',
      profileDirName: '聚水潭一号',
      defaultLoginUrl: JST_LOGIN_URL,
      loginStatus: 'ready',
      note: '',
      createdAt: T0,
      updatedAt: T0,
      fields: { phone: '13800000000' },
      links: {},
    })
    expect(existsSync(join(h.root, '聚水潭一号'))).toBe(true)
    expect(h.svc.get(IDS[0])).toEqual(acc)

    const row = h.db
      .prepare(
        'SELECT category_id, profile_dir_name, login_status, created_at, updated_at FROM accounts WHERE id = ?',
      )
      .get(IDS[0]) as unknown as {
      category_id: string
      profile_dir_name: string
      login_status: string
      created_at: string
      updated_at: string
    }
    expect(row).toEqual({
      category_id: jst.id,
      profile_dir_name: '聚水潭一号',
      login_status: 'ready',
      created_at: T0,
      updated_at: T0,
    })
    expect(
      count(h.db, 'SELECT COUNT(*) AS n FROM account_field_values WHERE account_id = ?', IDS[0]),
    ).toBe(1)
    expect(
      count(
        h.db,
        'SELECT COUNT(*) AS n FROM account_field_values WHERE account_id = ? AND field_id = ?',
        IDS[0],
        phone.id,
      ),
    ).toBe(1)
    // Blank field values are not stored.
    expect(
      count(
        h.db,
        'SELECT COUNT(*) AS n FROM account_field_values WHERE account_id = ? AND field_id = ?',
        IDS[0],
        memo.id,
      ),
    ).toBe(0)
  })

  it('builds the directory directly from the category and account name', async () => {
    const h = setup()
    const store = h.categories.create({ name: '店铺', profilePrefix: 'store' })
    h.categories.fields.create(store.id, { key: 'shop_name', label: '店铺名' })

    const acc = await h.svc.create({
      categoryId: store.id,
      name: 'Shop One',
      fields: { shop_name: '淘宝一号店' },
    })

    expect(acc.profileDirName).toBe('店铺Shop One')
    expect(existsSync(join(h.root, '店铺Shop One'))).toBe(true)
    expect(acc.loginStatus).toBe('pending_login')
    expect(acc.fields).toEqual({ shop_name: '淘宝一号店' })
    expect(acc.links).toEqual({})
    expect(h.ego.calls).toBe(1)
  })

  it('marks the account pending_login when no ego profile matches the directory id', async () => {
    const h = setup()
    const store = h.categories.create({ name: '店铺', profilePrefix: 'store' })
    // A different profile whose *name* matches must not count; only the profile id is compared.
    h.ego.profiles = [{ id: 'other-id', name: '店铺A Shop', isDefault: true }]

    const acc = await h.svc.create({ categoryId: store.id, name: 'A Shop' })

    expect(acc.loginStatus).toBe('pending_login')
    expect(acc.profileDirName).toBe('店铺A Shop')
    expect(existsSync(join(h.root, acc.profileDirName))).toBe(true)
  })

  it('still creates the account as pending_login when ego listProfiles throws EgoCliError', async () => {
    const h = setup()
    const store = h.categories.create({ name: '店铺', profilePrefix: 'store' })
    h.ego.error = new EgoCliError('ego-browser not installed')

    const acc = await h.svc.create({ categoryId: store.id, name: 'A Shop' })

    expect(acc.loginStatus).toBe('pending_login')
    expect(existsSync(join(h.root, acc.profileDirName))).toBe(true)
    expect(h.svc.list().map((a) => a.id)).toEqual([acc.id])
  })

  it('cleans up directory and rows when an unexpected ego error happens after insert', async () => {
    const h = setup()
    const f = await linkFixture(h)
    const ali = await h.svc.create({ categoryId: f.alipay.id, name: 'Ali One' })
    h.ego.error = new Error('unexpected ego failure')

    await expect(
      h.svc.create({
        categoryId: f.shop.id,
        name: 'A Shop',
        fields: { shop_name: 'A 店' },
        links: { [f.rMany.id]: [ali.id] },
      }),
    ).rejects.toThrow('unexpected ego failure')

    const shopId = IDS[1]
    expect(existsSync(join(h.root, '店铺A Shop'))).toBe(false)
    expect(readdirSync(h.root)).toEqual([ali.profileDirName])
    expect(h.svc.list().map((a) => a.id)).toEqual([ali.id])
    expect(count(h.db, 'SELECT COUNT(*) AS n FROM accounts WHERE id = ?', shopId)).toBe(0)
    expect(
      count(h.db, 'SELECT COUNT(*) AS n FROM account_field_values WHERE account_id = ?', shopId),
    ).toBe(0)
    expect(
      count(h.db, 'SELECT COUNT(*) AS n FROM account_links WHERE from_account_id = ?', shopId),
    ).toBe(0)
  })

  it('cleans up after a db failure that happens after the insert transaction commits', async () => {
    const h = setup()
    const store = h.categories.create({ name: '店铺', profilePrefix: 'store' })
    h.categories.fields.create(store.id, { key: 'shop_name', label: '店铺名' })
    h.ego.profiles = [{ id: '店铺A Shop', name: 'A Shop', isDefault: false }]

    const failingDb = new Proxy(h.db, {
      get(target, prop) {
        if (prop === 'prepare') {
          return (sql: string) => {
            if (sql.includes('UPDATE accounts SET login_status')) throw new Error('db write failed')
            return target.prepare(sql)
          }
        }
        const value = Reflect.get(target, prop, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    const svc = h.makeService({ db: failingDb as unknown as Db })

    await expect(
      svc.create({ categoryId: store.id, name: 'A Shop', fields: { shop_name: 'A 店' } }),
    ).rejects.toThrow('db write failed')

    expect(existsSync(join(h.root, '店铺A Shop'))).toBe(false)
    expect(readdirSync(h.root)).toEqual([])
    expect(count(h.db, 'SELECT COUNT(*) AS n FROM accounts')).toBe(0)
    expect(count(h.db, 'SELECT COUNT(*) AS n FROM account_field_values')).toBe(0)
  })

  it('validates category, name and field keys before touching disk or database', async () => {
    const h = setup()
    const store = h.categories.create({ name: '店铺', profilePrefix: 'store' })
    h.categories.fields.create(store.id, { key: 'shop_name', label: '店铺名' })
    const jst = h.categories.create({ name: '聚水潭', profilePrefix: 'jst' })
    h.categories.fields.create(jst.id, { key: 'jst_user', label: '聚水潭账号' })

    await expect(h.svc.create({ categoryId: 'missing', name: 'A Shop' })).rejects.toThrow(/分类不存在/)
    await expect(h.svc.create({ categoryId: store.id, name: '   ' })).rejects.toThrow(/账号名称不能为空/)
    await expect(
      h.svc.create({ categoryId: store.id, name: 'A Shop', fields: { unknown_key: 'x' } }),
    ).rejects.toThrow(/未知字段/)
    // A key that exists in another category is still unknown for this category.
    await expect(
      h.svc.create({ categoryId: store.id, name: 'A Shop', fields: { jst_user: 'x' } }),
    ).rejects.toThrow(/未知字段/)

    expect(readdirSync(h.root)).toEqual([])
    expect(h.svc.list()).toEqual([])
    expect(h.ego.calls).toBe(0)
  })
})

describe('account service – default login page', () => {
  it('writes built-in default login pages when creating accounts in built-in categories', async () => {
    const h = setup()
    const jst = await h.svc.create({ categoryName: '聚水潭', name: '一号' })
    const store = await h.svc.create({ categoryName: '店铺账号', name: '二号' })
    const custom = await h.svc.create({ categoryName: '测试分类', name: '三号' })
    expect(jst.defaultLoginUrl).toBe(JST_LOGIN_URL)
    expect(store.defaultLoginUrl).toBe(BUILTIN_LOGIN_URLS['店铺账号'])
    expect(custom.defaultLoginUrl).toBe('')
  })

  it('stores a trimmed HTTP(S) default login page and allows clearing it', async () => {
    const h = setup()
    const account = await h.svc.create({ categoryName: '测试分类', name: '一号' })
    expect(account.defaultLoginUrl).toBe('')
    h.advance()
    h.svc.setDefaultLoginUrl(account.id, '  https://myseller.taobao.com/home.htm  ')
    expect(h.svc.get(account.id)).toMatchObject({
      defaultLoginUrl: 'https://myseller.taobao.com/home.htm',
      updatedAt: h.nowIso(),
    })
    expect(h.svc.list()[0].defaultLoginUrl).toBe('https://myseller.taobao.com/home.htm')
    h.advance()
    h.svc.setDefaultLoginUrl(account.id, '   ')
    expect(h.svc.get(account.id)).toMatchObject({ defaultLoginUrl: '', updatedAt: h.nowIso() })
  })

  it('rejects invalid or non-HTTP(S) login pages without changing the stored value', async () => {
    const h = setup()
    const account = await h.svc.create({ categoryName: '测试分类', name: '一号' })
    h.svc.setDefaultLoginUrl(account.id, 'http://127.0.0.1:8080/login')
    const before = h.svc.get(account.id)
    for (const bad of ['javascript:alert(1)', 'file:///C:/secret.txt', 'ftp://example.com', 'not a url', 'https://']) {
      expect(() => h.svc.setDefaultLoginUrl(account.id, bad)).toThrow('默认登录页必须是 http:// 或 https://')
    }
    expect(h.svc.get(account.id)).toEqual(before)
    expect(() => h.svc.setDefaultLoginUrl('missing', 'https://example.com')).toThrow('账号不存在')
  })

  it('rejects changing the default login page of a built-in category account', async () => {
    const h = setup()
    const account = await h.svc.create({ categoryName: '聚水潭', name: '一号' })
    expect(() => h.svc.setDefaultLoginUrl(account.id, 'https://example.com')).toThrow(
      '内置分类账号的默认登录页由系统提供，不能修改',
    )
    expect(() => h.svc.setDefaultLoginUrl(account.id, '')).toThrow(
      '内置分类账号的默认登录页由系统提供，不能修改',
    )
    expect(h.svc.get(account.id).defaultLoginUrl).toBe(JST_LOGIN_URL)
  })

  it('opens the stored login page when opening the environment, or a blank page when unset', async () => {
    const h = setup()
    const openProfile = vi.fn().mockResolvedValue(undefined)
    const svc = createAccountService(h.db, {
      profileRoot: () => h.root,
      ego: { listProfiles: async () => [] },
      profileBrowser: { openProfile, removeProfile: removeTestProfile },
    })
    const account = await svc.create({ categoryName: '测试分类', name: '一号' })
    openProfile.mockClear()
    await svc.openEnv(account.id)
    expect(openProfile).toHaveBeenLastCalledWith(h.root, account.profileDirName)
    const url = 'https://myseller.taobao.com/home.htm'
    svc.setDefaultLoginUrl(account.id, url)
    await svc.openEnv(account.id)
    expect(openProfile).toHaveBeenLastCalledWith(h.root, account.profileDirName, { startUrl: url })
    svc.setDefaultLoginUrl(account.id, '')
    await svc.openEnv(account.id)
    expect(openProfile).toHaveBeenLastCalledWith(h.root, account.profileDirName)
  })

  it('opens built-in category accounts at the built-in login page even when the stored value is empty', async () => {
    const h = setup()
    const openProfile = vi.fn().mockResolvedValue(undefined)
    const svc = createAccountService(h.db, {
      profileRoot: () => h.root,
      ego: { listProfiles: async () => [] },
      profileBrowser: { openProfile, removeProfile: removeTestProfile },
    })
    const account = await svc.create({ categoryName: '聚水潭', name: '一号' })
    openProfile.mockClear()
    for (const stored of ['', 'https://stale.test/login']) {
      h.db.prepare('UPDATE accounts SET default_login_url = ? WHERE id = ?').run(stored, account.id)
      await svc.openEnv(account.id)
      expect(openProfile).toHaveBeenLastCalledWith(h.root, account.profileDirName, {
        startUrl: JST_LOGIN_URL,
      })
    }
  })
})

describe('account service – links', () => {
  it('create persists valid links and get returns target ids keyed by relation', async () => {
    const h = setup()
    const f = await linkFixture(h)
    const ali1 = await h.svc.create({ categoryId: f.alipay.id, name: 'Ali 1' })
    const ali2 = await h.svc.create({ categoryId: f.alipay.id, name: 'Ali 2' })

    const shop = await h.svc.create({
      categoryId: f.shop.id,
      name: 'Shop A',
      links: { [f.rMany.id]: [ali1.id, ali2.id] },
    })

    expect(shop.links).toEqual({ [f.rMany.id]: [ali1.id, ali2.id] })
    const fetched = h.svc.get(shop.id)
    expect(fetched.links).toEqual({ [f.rMany.id]: [ali1.id, ali2.id] })
    expect(
      count(h.db, 'SELECT COUNT(*) AS n FROM account_links WHERE from_account_id = ?', shop.id),
    ).toBe(2)
    // Hydrated links are fresh arrays; mutating a returned account does not leak into later reads.
    fetched.links[f.rMany.id].push('mutated')
    expect(h.svc.get(shop.id).links[f.rMany.id]).toEqual([ali1.id, ali2.id])
  })

  it('create rejects links whose relation is missing or does not apply to the account category', async () => {
    const h = setup()
    const f = await linkFixture(h)
    const ali = await h.svc.create({ categoryId: f.alipay.id, name: 'Ali 1' })
    const before = readdirSync(h.root)

    await expect(
      h.svc.create({ categoryId: f.shop.id, name: 'Shop A', links: { 'no-such-relation': [ali.id] } }),
    ).rejects.toThrow(/关联不存在/)
    await expect(
      h.svc.create({ categoryId: f.shop.id, name: 'Shop A', links: { [f.rReverse.id]: [ali.id] } }),
    ).rejects.toThrow(/不适用于该分类/)

    expect(h.svc.list().map((a) => a.id)).toEqual([ali.id])
    expect(readdirSync(h.root)).toEqual(before)
  })

  it('rejects link targets that are missing or outside the relation target category', async () => {
    const h = setup()
    const f = await linkFixture(h)
    const ali = await h.svc.create({ categoryId: f.alipay.id, name: 'Ali 1' })
    const shopA = await h.svc.create({ categoryId: f.shop.id, name: 'Shop A' })

    await expect(
      h.svc.create({ categoryId: f.shop.id, name: 'Shop B', links: { [f.rMany.id]: ['missing'] } }),
    ).rejects.toThrow(/关联目标不属于/)
    await expect(
      h.svc.create({ categoryId: f.shop.id, name: 'Shop B', links: { [f.rMany.id]: [shopA.id] } }),
    ).rejects.toThrow(/关联目标不属于/)
    expect(() => h.svc.setLinks(shopA.id, f.rMany.id, ['missing'])).toThrow(/关联目标不属于/)
    expect(() => h.svc.setLinks(shopA.id, f.rMany.id, [shopA.id])).toThrow(/关联目标不属于/)

    expect(h.svc.list().map((a) => a.id)).toEqual([shopA.id, ali.id])
    expect(h.svc.get(shopA.id).links).toEqual({})
  })

  it('enforces fromCardinality=one: at most one target may be selected', async () => {
    const h = setup()
    const f = await linkFixture(h)
    const ali1 = await h.svc.create({ categoryId: f.alipay.id, name: 'Ali 1' })
    const ali2 = await h.svc.create({ categoryId: f.alipay.id, name: 'Ali 2' })

    await expect(
      h.svc.create({
        categoryId: f.shop.id,
        name: 'Shop A',
        links: { [f.rFromOne.id]: [ali1.id, ali2.id] },
      }),
    ).rejects.toThrow(/最多只能选择 1 个/)
    expect(h.svc.list().map((a) => a.id)).toEqual([ali1.id, ali2.id])
    expect(readdirSync(h.root)).toEqual([ali1.profileDirName, ali2.profileDirName])

    const shop = await h.svc.create({
      categoryId: f.shop.id,
      name: 'Shop A',
      links: { [f.rFromOne.id]: [ali1.id] },
    })
    expect(shop.links).toEqual({ [f.rFromOne.id]: [ali1.id] })
    expect(() => h.svc.setLinks(shop.id, f.rFromOne.id, [ali1.id, ali2.id])).toThrow(
      /最多只能选择 1 个/,
    )
    expect(h.svc.get(shop.id).links).toEqual({ [f.rFromOne.id]: [ali1.id] })
  })

  it('enforces toCardinality=one and names the occupying account', async () => {
    const h = setup()
    const f = await linkFixture(h)
    const ali1 = await h.svc.create({ categoryId: f.alipay.id, name: 'Ali 1' })
    const ali2 = await h.svc.create({ categoryId: f.alipay.id, name: 'Ali 2' })
    const shopA = await h.svc.create({
      categoryId: f.shop.id,
      name: 'Shop A',
      links: { [f.rToOne.id]: [ali1.id] },
    })

    let message = ''
    try {
      await h.svc.create({
        categoryId: f.shop.id,
        name: 'Shop B',
        links: { [f.rToOne.id]: [ali1.id] },
      })
    } catch (err) {
      message = (err as Error).message
    }
    expect(message).toMatch(/已被/)
    expect(message).toMatch(/Shop A/)
    expect(h.svc.list().map((a) => a.id)).toEqual([shopA.id, ali1.id, ali2.id])
    expect([...readdirSync(h.root)].sort()).toEqual([
      ali1.profileDirName,
      ali2.profileDirName,
      shopA.profileDirName,
    ].sort())

    // A free target is allowed, and the same target may be used under a different relation.
    const shopB = await h.svc.create({
      categoryId: f.shop.id,
      name: 'Shop B',
      links: { [f.rToOne.id]: [ali2.id] },
    })
    expect(shopB.links).toEqual({ [f.rToOne.id]: [ali2.id] })
    const shopC = await h.svc.create({
      categoryId: f.shop.id,
      name: 'Shop C',
      links: { [f.rMany.id]: [ali1.id] },
    })
    expect(shopC.links).toEqual({ [f.rMany.id]: [ali1.id] })

    // setLinks enforces the same rule and leaves the old link untouched.
    expect(() => h.svc.setLinks(shopB.id, f.rToOne.id, [ali1.id])).toThrow(/已被/)
    let setMessage = ''
    try {
      h.svc.setLinks(shopB.id, f.rToOne.id, [ali1.id])
    } catch (err) {
      setMessage = (err as Error).message
    }
    expect(setMessage).toMatch(/Shop A/)
    expect(h.svc.get(shopB.id).links).toEqual({ [f.rToOne.id]: [ali2.id] })
  })

  it('setLinks replaces the links for that relation only and validates the new set atomically', async () => {
    const h = setup()
    const f = await linkFixture(h)
    const ali1 = await h.svc.create({ categoryId: f.alipay.id, name: 'Ali 1' })
    const ali2 = await h.svc.create({ categoryId: f.alipay.id, name: 'Ali 2' })
    const ali3 = await h.svc.create({ categoryId: f.alipay.id, name: 'Ali 3' })
    const shopA = await h.svc.create({
      categoryId: f.shop.id,
      name: 'Shop A',
      links: { [f.rFromOne.id]: [ali1.id], [f.rMany.id]: [ali1.id] },
    })

    h.advance()
    h.svc.setLinks(shopA.id, f.rMany.id, [ali2.id, ali3.id])
    const afterReplace = h.svc.get(shopA.id)
    expect(afterReplace.links).toEqual({
      [f.rFromOne.id]: [ali1.id],
      [f.rMany.id]: [ali2.id, ali3.id],
    })
    expect(afterReplace.updatedAt).toBe(h.nowIso())
    expect(
      count(
        h.db,
        'SELECT COUNT(*) AS n FROM account_links WHERE relation_id = ? AND from_account_id = ?',
        f.rMany.id,
        shopA.id,
      ),
    ).toBe(2)

    // Invalid replacements leave the old links unchanged.
    expect(() => h.svc.setLinks(shopA.id, f.rFromOne.id, [ali1.id, ali2.id])).toThrow(
      /最多只能选择 1 个/,
    )
    expect(h.svc.get(shopA.id).links[f.rFromOne.id]).toEqual([ali1.id])
    expect(() => h.svc.setLinks(shopA.id, f.rMany.id, [ali2.id, 'missing'])).toThrow(
      /关联目标不属于/,
    )
    expect(h.svc.get(shopA.id).links[f.rMany.id]).toEqual([ali2.id, ali3.id])

    // An empty target list clears the links for that relation.
    h.svc.setLinks(shopA.id, f.rMany.id, [])
    expect(h.svc.get(shopA.id).links).toEqual({ [f.rFromOne.id]: [ali1.id] })
    expect(
      count(
        h.db,
        'SELECT COUNT(*) AS n FROM account_links WHERE relation_id = ? AND from_account_id = ?',
        f.rMany.id,
        shopA.id,
      ),
    ).toBe(0)

    expect(() => h.svc.setLinks('missing', f.rMany.id, [])).toThrow(/账号不存在/)
    expect(() => h.svc.setLinks(shopA.id, 'missing', [])).toThrow(/关联不存在/)
    expect(() => h.svc.setLinks(shopA.id, f.rReverse.id, [])).toThrow(/不适用于该分类/)
  })

  it('setLinks lets an account re-save a toCardinality=one target it already holds', async () => {
    const h = setup()
    const f = await linkFixture(h)
    const ali1 = await h.svc.create({ categoryId: f.alipay.id, name: 'Ali 1' })
    const ali2 = await h.svc.create({ categoryId: f.alipay.id, name: 'Ali 2' })
    const shopA = await h.svc.create({
      categoryId: f.shop.id,
      name: 'Shop A',
      links: { [f.rToOne.id]: [ali1.id] },
    })

    h.svc.setLinks(shopA.id, f.rToOne.id, [ali1.id, ali2.id])
    expect(h.svc.get(shopA.id).links[f.rToOne.id]).toEqual([ali1.id, ali2.id])

    await expect(
      h.svc.create({
        categoryId: f.shop.id,
        name: 'Shop B',
        links: { [f.rToOne.id]: [ali2.id] },
      }),
    ).rejects.toThrow(/已被/)
  })
})

describe('account service – list, rename and updateFields', () => {
  it('lists accounts ordered by category sort_order then account name with fields and links hydrated', async () => {
    const h = setup()
    const f = await linkFixture(h)
    h.db.prepare('UPDATE account_categories SET sort_order = 10 WHERE id = ?').run(f.shop.id)
    h.db.prepare('UPDATE account_categories SET sort_order = 20 WHERE id = ?').run(f.alipay.id)
    h.db.prepare('UPDATE account_categories SET sort_order = 5 WHERE id = ?').run(f.jst.id)

    const jstAcc = await h.svc.create({ categoryId: f.jst.id, name: 'Jst 1' })
    const shopB = await h.svc.create({
      categoryId: f.shop.id,
      name: 'B Shop',
      fields: { shop_name: 'B 店' },
    })
    const shopA = await h.svc.create({
      categoryId: f.shop.id,
      name: 'A Shop',
      fields: { shop_name: 'A 店' },
    })
    const ali = await h.svc.create({ categoryId: f.alipay.id, name: 'Ali 1' })
    h.svc.setLinks(shopA.id, f.rMany.id, [ali.id])

    const all = h.svc.list()
    expect(all.map((a) => a.id)).toEqual([jstAcc.id, shopA.id, shopB.id, ali.id])
    expect(all[1]).toMatchObject({
      name: 'A Shop',
      fields: { shop_name: 'A 店' },
      links: { [f.rMany.id]: [ali.id] },
    })
    expect(all[0]).toMatchObject({ fields: {}, links: {} })
    expect(all[2]).toMatchObject({ name: 'B Shop', fields: { shop_name: 'B 店' }, links: {} })
    expect(all[3]).toMatchObject({ name: 'Ali 1', fields: {}, links: {} })

    expect(h.svc.list({ categoryId: f.shop.id }).map((a) => a.id)).toEqual([shopA.id, shopB.id])
    expect(h.svc.list({ categoryId: 'missing' })).toEqual([])
    expect(h.svc.get(shopB.id)).toEqual(shopB)
    expect(() => h.svc.get('missing')).toThrow(/账号不存在/)
  })

  it('rename trims the name, bumps updated_at and keeps the profile directory', async () => {
    const h = setup()
    const store = h.categories.create({ name: '店铺', profilePrefix: 'store' })
    h.categories.fields.create(store.id, { key: 'shop_name', label: '店铺名' })
    const acc = await h.svc.create({ categoryId: store.id, name: 'Shop A' })

    h.advance()
    h.svc.rename(acc.id, ' 新店铺名 ')
    expect(h.svc.get(acc.id)).toEqual({ ...acc, name: '新店铺名', updatedAt: h.nowIso() })
    expect(existsSync(join(h.root, acc.profileDirName))).toBe(true)
    expect(readdirSync(h.root)).toEqual([acc.profileDirName])

    expect(() => h.svc.rename(acc.id, '   ')).toThrow(/账号名称不能为空/)
    expect(() => h.svc.rename('missing', '新名')).toThrow(/账号不存在/)
  })

  it('updateFields replaces all values, deleting empty ones, and rejects unknown keys without changes', async () => {
    const h = setup()
    const store = h.categories.create({ name: '店铺', profilePrefix: 'store' })
    const shopName = h.categories.fields.create(store.id, { key: 'shop_name', label: '店铺名' })
    const owner = h.categories.fields.create(store.id, { key: 'owner', label: '负责人' })
    const other = h.categories.create({ name: '其他' })
    h.categories.fields.create(other.id, { key: 'other_key', label: '其他字段' })

    const acc = await h.svc.create({
      categoryId: store.id,
      name: 'Shop A',
      fields: { shop_name: '旧店名', owner: '张三' },
    })

    h.advance()
    h.svc.updateFields(acc.id, { shop_name: ' 新店名 ', owner: '   ' })
    const updated = h.svc.get(acc.id)
    expect(updated.fields).toEqual({ shop_name: '新店名' })
    expect(updated.updatedAt).toBe(h.nowIso())
    expect(
      count(h.db, 'SELECT COUNT(*) AS n FROM account_field_values WHERE account_id = ?', acc.id),
    ).toBe(1)
    const valueRow = h.db
      .prepare('SELECT value FROM account_field_values WHERE account_id = ? AND field_id = ?')
      .get(acc.id, shopName.id) as unknown as { value: string }
    expect(valueRow.value).toBe('新店名')
    expect(
      count(
        h.db,
        'SELECT COUNT(*) AS n FROM account_field_values WHERE account_id = ? AND field_id = ?',
        acc.id,
        owner.id,
      ),
    ).toBe(0)

    // Unknown keys (including keys from another category) leave existing values untouched.
    expect(() => h.svc.updateFields(acc.id, { unknown_key: 'x' })).toThrow(/未知字段/)
    expect(() => h.svc.updateFields(acc.id, { other_key: 'x' })).toThrow(/未知字段/)
    expect(h.svc.get(acc.id).fields).toEqual({ shop_name: '新店名' })

    // Full replacement with an empty map clears all values.
    h.svc.updateFields(acc.id, {})
    expect(h.svc.get(acc.id).fields).toEqual({})
    expect(
      count(h.db, 'SELECT COUNT(*) AS n FROM account_field_values WHERE account_id = ?', acc.id),
    ).toBe(0)

    expect(() => h.svc.updateFields('missing', {})).toThrow(/账号不存在/)
  })

  it('rejects non-string field values with a Chinese error', async () => {
    const h = setup()
    const store = h.categories.create({ name: '店铺', profilePrefix: 'store' })
    h.categories.fields.create(store.id, { key: 'shop_name', label: '店铺名' })
    const acc = await h.svc.create({ categoryId: store.id, name: 'Shop A' })

    await expect(
      h.svc.create({
        categoryId: store.id,
        name: 'Shop B',
        fields: { shop_name: 123 as unknown as string },
      }),
    ).rejects.toThrow('字段值必须为文本：shop_name')
    expect(h.svc.list().map((a) => a.name)).toEqual(['Shop A'])

    expect(() =>
      h.svc.updateFields(acc.id, { shop_name: { bad: true } as unknown as string }),
    ).toThrow('字段值必须为文本：shop_name')
    expect(() =>
      h.svc.updateFields(acc.id, { shop_name: null as unknown as string }),
    ).toThrow('字段值必须为文本：shop_name')
    expect(h.svc.get(acc.id).fields).toEqual({})
  })
})

describe('account service – refreshLoginStatus', () => {
  it('sets ready when the profile directory is present and bumps updated_at', async () => {
    const h = setup()
    const store = h.categories.create({ name: '店铺', profilePrefix: 'store' })
    const acc = await h.svc.create({ categoryId: store.id, name: 'Shop A' })
    expect(acc.loginStatus).toBe('pending_login')

    h.advance()
    h.ego.profiles = [{ id: acc.profileDirName, name: 'whatever', isDefault: false }]
    await expect(h.svc.refreshLoginStatus(acc.id)).resolves.toBe('ready')

    const after = h.svc.get(acc.id)
    expect(after.loginStatus).toBe('ready')
    expect(after.updatedAt).toBe(h.nowIso())
    const row = h.db.prepare('SELECT login_status FROM accounts WHERE id = ?').get(acc.id) as unknown as {
      login_status: string
    }
    expect(row.login_status).toBe('ready')
  })

  it('sets pending_login when the profile is absent (including previously expired accounts)', async () => {
    const h = setup()
    const store = h.categories.create({ name: '店铺', profilePrefix: 'store' })
    h.ego.profiles = [{ id: '店铺Shop A', name: 'Shop A', isDefault: false }]
    const acc = await h.svc.create({ categoryId: store.id, name: 'Shop A' })
    expect(acc.loginStatus).toBe('ready')
    h.db.prepare("UPDATE accounts SET login_status = 'expired' WHERE id = ?").run(acc.id)

    h.ego.profiles = [{ id: 'someone-else', name: acc.profileDirName, isDefault: true }]
    await expect(h.svc.refreshLoginStatus(acc.id)).resolves.toBe('pending_login')
    expect(h.svc.get(acc.id).loginStatus).toBe('pending_login')
  })

  it('propagates EgoCliError and leaves the stored status untouched', async () => {
    const h = setup()
    const store = h.categories.create({ name: '店铺', profilePrefix: 'store' })
    const acc = await h.svc.create({ categoryId: store.id, name: 'Shop A' })
    h.db.prepare("UPDATE accounts SET login_status = 'ready' WHERE id = ?").run(acc.id)
    const boom = new EgoCliError('ego-browser timed out')
    h.ego.error = boom

    await expect(h.svc.refreshLoginStatus(acc.id)).rejects.toBe(boom)
    expect(h.svc.get(acc.id).loginStatus).toBe('ready')
  })

  it('rejects for an unknown account without calling ego', async () => {
    const h = setup()
    await expect(h.svc.refreshLoginStatus('missing')).rejects.toThrow(/账号不存在/)
    expect(h.ego.calls).toBe(0)
  })
})

describe('account service – remove', () => {
  it('waits for EGO native profile removal before deleting the account record', async () => {
    const h = setup()
    const account = await h.svc.create({ categoryName: '店铺', name: '一号' })
    let complete!: () => void
    const removeProfile = vi.fn(() => new Promise<void>((resolve) => { complete = resolve }))
    const svc = createAccountService(h.db, {
      profileRoot: () => h.root,
      ego: { listProfiles: async () => [] },
      profileBrowser: { openProfile: async () => {}, removeProfile },
    })
    const deleting = svc.remove(account.id)
    expect(removeProfile).toHaveBeenCalledWith(h.root, account.profileDirName)
    expect(h.svc.get(account.id).id).toBe(account.id)
    complete()
    await deleting
    expect(() => h.svc.get(account.id)).toThrow('账号不存在')
  })

  it('keeps the account record and legacy links if native profile removal fails', async () => {
    const h = setup()
    const f = await linkFixture(h)
    const account = await h.svc.create({ categoryId: f.alipay.id, name: '一号' })
    const shop = await h.svc.create({ categoryId: f.shop.id, name: '店铺', links: { [f.rMany.id]: [account.id] } })
    const svc = createAccountService(h.db, {
      profileRoot: () => h.root,
      ego: { listProfiles: async () => [] },
      profileBrowser: {
        openProfile: async () => {},
        removeProfile: async () => { throw new Error('EGO profile 删除失败') },
      },
    })
    await expect(svc.remove(account.id)).rejects.toThrow('EGO profile 删除失败')
    expect(h.svc.get(account.id)).toEqual(account)
    expect(h.svc.get(shop.id).links).toEqual({ [f.rMany.id]: [account.id] })
    expect(existsSync(join(h.root, account.profileDirName))).toBe(true)
  })

  it('removes legacy incoming links when deleting an account, preserving other accounts and links', async () => {
    const h = setup()
    const f = await linkFixture(h)
    const ali = await h.svc.create({ categoryId: f.alipay.id, name: 'Ali 1' })
    const other = await h.svc.create({ categoryId: f.alipay.id, name: 'Ali 2' })
    const shop = await h.svc.create({
      categoryId: f.shop.id,
      name: 'Shop A',
      links: { [f.rMany.id]: [ali.id, other.id] },
    })

    await h.svc.remove(ali.id)
    expect(existsSync(join(h.root, ali.profileDirName))).toBe(false)
    expect(() => h.svc.get(ali.id)).toThrow(/账号不存在/)
    expect(h.svc.get(shop.id).links).toEqual({ [f.rMany.id]: [other.id] })
    expect(h.svc.get(other.id)).toEqual(other)
    expect(existsSync(join(h.root, shop.profileDirName))).toBe(true)
  })

  it('refuses to remove an account checked by a collection binding', async () => {
    const h = setup()
    const store = h.categories.create({ name: '店铺', profilePrefix: 'store' })
    const acc = await h.svc.create({ categoryId: store.id, name: 'Shop A' })
    h.db
      .prepare(
        'INSERT INTO collection_bindings (item_id, category_id, account_ids_json, updated_at) VALUES (?, ?, ?, ?)',
      )
      .run('jst-orders', store.id, JSON.stringify(['other', acc.id]), T0)

    await expect(h.svc.remove(acc.id)).rejects.toThrow(/仍被采集项勾选/)
    expect(existsSync(join(h.root, acc.profileDirName))).toBe(true)

    // Bindings that do not include the account (or malformed JSON) do not block removal.
    h.db
      .prepare('UPDATE collection_bindings SET account_ids_json = ? WHERE item_id = ?')
      .run(JSON.stringify(['other']), 'jst-orders')
    h.db
      .prepare('UPDATE collection_bindings SET account_ids_json = ? WHERE item_id = ?')
      .run('not-json', 'jst-orders')
    await expect(h.svc.remove(acc.id)).resolves.toBeUndefined()
  })

  it('refuses to remove an account that owns collected data on the server', async () => {
    const h = setup()
    const store = h.categories.create({ name: '店铺', profilePrefix: 'store' })
    const acc = await h.svc.create({ categoryId: store.id, name: 'Shop A' })
    const check = vi.fn(async (id: string) => id === acc.id)
    const svcWithCheck = h.makeService({ hasCollectedData: check })

    await expect(svcWithCheck.remove(acc.id)).rejects.toThrow('账号已有采集数据，不能删除')
    expect(svcWithCheck.get(acc.id).id).toBe(acc.id)
    expect(existsSync(join(h.root, acc.profileDirName))).toBe(true)
    expect(check).toHaveBeenCalledWith(acc.id)

    const other = await h.svc.create({ categoryId: store.id, name: 'Shop B' })
    await expect(svcWithCheck.remove(other.id)).resolves.toBeUndefined()
  })

  it('removes the directory, field values and links owned by the account, leaving other data intact', async () => {
    const h = setup()
    const f = await linkFixture(h)
    const ali = await h.svc.create({ categoryId: f.alipay.id, name: 'Ali 1' })
    const shop = await h.svc.create({
      categoryId: f.shop.id,
      name: 'Shop A',
      fields: { shop_name: 'A 店' },
      links: { [f.rMany.id]: [ali.id] },
    })
    const shopB = await h.svc.create({
      categoryId: f.shop.id,
      name: 'Shop B',
      fields: { shop_name: 'B 店' },
    })
    h.svc.setLinks(shopB.id, f.rMany.id, [ali.id])

    await h.svc.remove(shop.id)

    expect(existsSync(join(h.root, shop.profileDirName))).toBe(false)
    expect(existsSync(join(h.root, shopB.profileDirName))).toBe(true)
    expect(h.svc.list().map((a) => a.id)).toEqual([shopB.id, ali.id])
    expect(count(h.db, 'SELECT COUNT(*) AS n FROM accounts WHERE id = ?', shop.id)).toBe(0)
    expect(
      count(h.db, 'SELECT COUNT(*) AS n FROM account_field_values WHERE account_id = ?', shop.id),
    ).toBe(0)
    expect(
      count(h.db, 'SELECT COUNT(*) AS n FROM account_links WHERE from_account_id = ?', shop.id),
    ).toBe(0)
    expect(h.svc.get(shopB.id)).toMatchObject({
      fields: { shop_name: 'B 店' },
      links: { [f.rMany.id]: [ali.id] },
    })
    await expect(h.svc.remove(shop.id)).rejects.toThrow(/账号不存在/)
  })

  it('throws for an unknown account id', async () => {
    const h = setup()
    await expect(h.svc.remove('missing')).rejects.toThrow(/账号不存在/)
  })
})

describe('account service – WPS built-in account guards', () => {
  it('rejects creating accounts in the WPS category', async () => {
    const h = setup()
    const { seedBuiltInCategories } = await import('./categories')
    seedBuiltInCategories(h.db, { now: () => new Date(T0) })
    await expect(h.svc.create({ categoryName: 'WPS', name: '另一个 WPS' })).rejects.toThrow(/只能新增在线表格/)
  })

  it('rejects deleting, renaming or changing the login URL of the built-in WPS account', async () => {
    const h = setup()
    const { seedBuiltInCategories } = await import('./categories')
    const { ensureBuiltInWpsAccount } = await import('./wpsAccount')
    const { WPS_ACCOUNT_ID } = await import('./wpsConstants')
    seedBuiltInCategories(h.db, { now: () => new Date(T0) })
    ensureBuiltInWpsAccount(h.db, { now: () => new Date(T0) })
    expect(() => h.svc.rename(WPS_ACCOUNT_ID, '改名')).toThrow(/内置 WPS 账号/)
    expect(() => h.svc.setDefaultLoginUrl(WPS_ACCOUNT_ID, 'https://example.com')).toThrow(/内置 WPS 账号/)
    await expect(h.svc.remove(WPS_ACCOUNT_ID)).rejects.toThrow(/内置 WPS 账号不能删除/)
  })

  it('refuses to remove a store account still bound to a WPS spreadsheet', async () => {
    const h = setup()
    const { seedBuiltInCategories } = await import('./categories')
    const { ensureBuiltInWpsAccount } = await import('./wpsAccount')
    const store = h.categories.create({ name: '店铺', profilePrefix: 'store' })
    seedBuiltInCategories(h.db, { now: () => new Date(T0) })
    ensureBuiltInWpsAccount(h.db, { now: () => new Date(T0) })
    const acc = await h.svc.create({ categoryId: store.id, name: 'Shop A' })
    h.db.prepare(
      `INSERT INTO wps_spreadsheets (id, account_id, store_account_id, url, sort_order, created_at, updated_at)
       VALUES ('ws-1', 'builtin-wps-account', ?, 'https://www.kdocs.cn/l/a', 1, ?, ?)`,
    ).run(acc.id, T0, T0)
    await expect(h.svc.remove(acc.id)).rejects.toThrow(/WPS 在线表格绑定/)
  })

  it('creates the WPS profile directory and opens the WPS login URL on openEnv', async () => {
    const h = setup()
    const { seedBuiltInCategories } = await import('./categories')
    const { ensureBuiltInWpsAccount } = await import('./wpsAccount')
    const { WPS_ACCOUNT_ID, WPS_LOGIN_URL } = await import('./wpsConstants')
    seedBuiltInCategories(h.db, { now: () => new Date(T0) })
    ensureBuiltInWpsAccount(h.db, { now: () => new Date(T0) })
    const openProfile = vi.fn(async () => {})
    const svc = createAccountService(h.db, {
      profileRoot: () => h.root,
      ego: { listProfiles: async () => [] },
      profileBrowser: { openProfile, removeProfile: removeTestProfile },
      now: () => new Date(T0),
    })
    await svc.openEnv(WPS_ACCOUNT_ID)
    expect(existsSync(join(h.root, 'WPS'))).toBe(true)
    expect(openProfile).toHaveBeenCalledWith(h.root, 'WPS', { startUrl: WPS_LOGIN_URL })
  })
})
