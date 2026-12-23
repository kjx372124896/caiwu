import { describe, expect, it } from 'vitest'
import { migrate, openDatabase } from '../db/database'
import { createCategoryService, seedBuiltInCategories } from './categories'
import {
  BUILTIN_LOGIN_URLS,
  builtinLoginUrlForCategoryName,
  isBuiltinLoginCategoryName,
  resolveAccountLoginUrl,
  syncBuiltinAccountLoginUrls,
} from './loginDefaults'

const T0 = '2026-01-01T00:00:00.000Z'
const JST_URL = 'https://account.scm121.com/user/login'
const STORE_URL = 'https://loginmyseller.taobao.com/'
const ALIBABA_URL =
  'https://login.taobao.com/?redirect_url=https%3A%2F%2Flogin.1688.com%2Fmember%2Fjump.htm%3Ftarget%3Dhttps%253A%252F%252Flogin.1688.com%252Fmember%252FmarketSigninJump.htm%253FDone%253Dhttps%25253A%25252F%25252Fmember.1688.com%25252Fmember%25252Foperations%25252Fmember_operations_jump_engine.htm%25253Ftracelog%25253Dlogin%252526operSceneId%25253Dafter_pass_from_taobao_new%252526defaultTarget%25253Dhttps%2525253A%2525252F%2525252Fwork.1688.com%2525252F%2525253Ftracelog%2525253Dlogin_target_is_blank_1688&style=tao_custom&from=1688web'
const WPS_URL = 'https://www.kdocs.cn/'

const urlOf = (db: ReturnType<typeof openDatabase>, id: string) =>
  db
    .prepare('SELECT default_login_url AS url, updated_at AS updatedAt FROM accounts WHERE id = ?')
    .get(id) as { url: string; updatedAt: string }

describe('builtin login defaults', () => {
  it('maps the four built-in categories to their exact login URLs', () => {
    expect(BUILTIN_LOGIN_URLS).toEqual({
      聚水潭: JST_URL,
      店铺账号: STORE_URL,
      阿里巴巴: ALIBABA_URL,
      WPS: WPS_URL,
    })
    expect(BUILTIN_LOGIN_URLS['阿里巴巴']).toContain('%252526defaultTarget')
    expect(BUILTIN_LOGIN_URLS['阿里巴巴']).toContain('from=1688web')
  })

  it('looks up built-in login URLs by category name only', () => {
    expect(builtinLoginUrlForCategoryName('聚水潭')).toBe(JST_URL)
    expect(builtinLoginUrlForCategoryName('自建')).toBeNull()
    expect(builtinLoginUrlForCategoryName('toString')).toBeNull()
    expect(isBuiltinLoginCategoryName('聚水潭')).toBe(true)
    expect(isBuiltinLoginCategoryName('自建')).toBe(false)
  })

  it('prefers the built-in URL for built-in categories and the stored URL otherwise', () => {
    expect(resolveAccountLoginUrl('聚水潭', '')).toBe(JST_URL)
    expect(resolveAccountLoginUrl('聚水潭', 'https://stale.test/login')).toBe(JST_URL)
    expect(resolveAccountLoginUrl('自建', 'https://x.test/login')).toBe('https://x.test/login')
    expect(resolveAccountLoginUrl('自建', '')).toBe('')
  })
})

describe('syncBuiltinAccountLoginUrls', () => {
  const setup = () => {
    const db = openDatabase(':memory:')
    migrate(db)
    seedBuiltInCategories(db, { now: () => new Date(T0) })
    const categories = createCategoryService(db, { now: () => new Date(T0) })
    categories.create({ name: '自建' })
    const categoryId = (name: string) =>
      (db.prepare('SELECT id FROM account_categories WHERE name = ?').get(name) as { id: string }).id
    const insert = db.prepare(
      `INSERT INTO accounts (id, category_id, name, profile_dir_name, default_login_url, login_status, note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'pending_login', '', ?, ?)`,
    )
    const add = (id: string, category: string, url = '') =>
      insert.run(id, categoryId(category), id, id, url, T0, T0)
    return { db, add }
  }

  it('updates built-in category accounts, including WPS, and leaves custom accounts untouched', () => {
    const { db, add } = setup()
    db.prepare(
      `INSERT INTO account_categories (id, name, profile_prefix, sort_order, is_builtin, created_at, updated_at)
       VALUES ('builtin-other', '其他内置', 'other', 9, 1, ?, ?)`,
    ).run(T0, T0)
    add('acc-jst', '聚水潭', '')
    add('acc-store', '店铺账号', 'https://wrong.test/login')
    add('acc-ali', '阿里巴巴', '')
    add('acc-wps', 'WPS', '')
    add('acc-other', '其他内置', 'https://keep.test/login')
    add('acc-custom', '自建', 'https://custom.test/login')

    syncBuiltinAccountLoginUrls(db)

    expect(urlOf(db, 'acc-jst')).toEqual({ url: JST_URL, updatedAt: T0 })
    expect(urlOf(db, 'acc-store')).toEqual({ url: STORE_URL, updatedAt: T0 })
    expect(urlOf(db, 'acc-ali')).toEqual({ url: ALIBABA_URL, updatedAt: T0 })
    expect(urlOf(db, 'acc-wps')).toEqual({ url: WPS_URL, updatedAt: T0 })
    expect(urlOf(db, 'acc-other')).toEqual({ url: 'https://keep.test/login', updatedAt: T0 })
    expect(urlOf(db, 'acc-custom')).toEqual({ url: 'https://custom.test/login', updatedAt: T0 })
  })
})
