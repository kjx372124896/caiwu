import { describe, expect, it } from 'vitest'
import { migrate, openDatabase } from '../db/database'
import { seedBuiltInCategories } from './categories'
import { ensureBuiltInWpsAccount } from './wpsAccount'
import { WPS_ACCOUNT_ID } from './wpsConstants'
import {
  createWpsSpreadsheetService,
  validateWpsSpreadsheetUrl,
} from './wpsSpreadsheets'

const T0 = '2026-01-01T00:00:00.000Z'

function setup() {
  const db = openDatabase(':memory:')
  migrate(db)
  seedBuiltInCategories(db, { now: () => new Date(T0) })
  ensureBuiltInWpsAccount(db, { now: () => new Date(T0) })
  db.prepare(
    `INSERT INTO accounts (id, category_id, name, profile_dir_name, login_status, note, created_at, updated_at)
     VALUES (?, 'builtin-category-store', '店铺一号', '店铺账号店铺一号', 'ready', '', ?, ?)`,
  ).run('store-1', T0, T0)
  db.prepare(
    `INSERT INTO accounts (id, category_id, name, profile_dir_name, login_status, note, created_at, updated_at)
     VALUES (?, 'builtin-category-store', '店铺二号', '店铺账号店铺二号', 'ready', '', ?, ?)`,
  ).run('store-2', T0, T0)
  db.prepare(
    `INSERT INTO accounts (id, category_id, name, profile_dir_name, login_status, note, created_at, updated_at)
     VALUES (?, 'builtin-category-jst', '非店铺', '聚水潭非店铺', 'ready', '', ?, ?)`,
  ).run('jst-1', T0, T0)
  let seq = 0
  const svc = createWpsSpreadsheetService(db, {
    now: () => new Date(T0),
    newId: () => `ws-${++seq}`,
  })
  return { db, svc }
}

describe('validateWpsSpreadsheetUrl', () => {
  it('accepts kdocs.cn http(s) URLs and rejects others', () => {
    expect(validateWpsSpreadsheetUrl('  https://www.kdocs.cn/l/abc  ')).toBe(
      'https://www.kdocs.cn/l/abc',
    )
    expect(validateWpsSpreadsheetUrl('http://kdocs.cn/l/abc')).toBe('http://kdocs.cn/l/abc')
    for (const bad of ['', 'not-a-url', 'ftp://www.kdocs.cn/x', 'https://example.com/x', 'https://kdocs.cn.evil.com/x']) {
      expect(() => validateWpsSpreadsheetUrl(bad)).toThrow(/金山文档/)
    }
  })
})

describe('wps spreadsheet service', () => {
  it('replaces rows for the WPS account, preserving ids and timestamps for existing entries', () => {
    const { db, svc } = setup()
    const first = svc.replaceForAccount(WPS_ACCOUNT_ID, [
      { storeAccountId: 'store-1', url: 'https://www.kdocs.cn/l/a' },
      { storeAccountId: 'store-2', url: 'https://www.kdocs.cn/l/b' },
    ])
    expect(first.map((row) => [row.id, row.storeAccountId, row.url, row.sortOrder])).toEqual([
      ['ws-1', 'store-1', 'https://www.kdocs.cn/l/a', 1],
      ['ws-2', 'store-2', 'https://www.kdocs.cn/l/b', 2],
    ])

    const second = svc.replaceForAccount(WPS_ACCOUNT_ID, [
      { id: 'ws-2', storeAccountId: 'store-2', url: ' https://www.kdocs.cn/l/b2 ' },
    ])
    expect(second).toHaveLength(1)
    expect(second[0]).toMatchObject({ id: 'ws-2', storeAccountId: 'store-2', url: 'https://www.kdocs.cn/l/b2', sortOrder: 1 })
    expect(second[0].createdAt).toBe(first[1].createdAt)
    expect(db.prepare('SELECT COUNT(*) AS n FROM wps_spreadsheets').get()).toEqual({ n: 1 })
  })

  it('rejects non-store accounts, duplicates, wrong accounts and unknown ids', () => {
    const { svc } = setup()
    expect(() => svc.replaceForAccount(WPS_ACCOUNT_ID, [{ storeAccountId: 'jst-1', url: 'https://www.kdocs.cn/l/a' }])).toThrow(/店铺账号/)
    expect(() => svc.replaceForAccount('missing', [{ storeAccountId: 'store-1', url: 'https://www.kdocs.cn/l/a' }])).toThrow(/WPS/)
    svc.replaceForAccount(WPS_ACCOUNT_ID, [{ storeAccountId: 'store-1', url: 'https://www.kdocs.cn/l/a' }])
    expect(() => svc.replaceForAccount(WPS_ACCOUNT_ID, [{ storeAccountId: 'store-1', url: 'https://www.kdocs.cn/l/x' }])).not.toThrow()
    expect(() =>
      svc.replaceForAccount(WPS_ACCOUNT_ID, [
        { storeAccountId: 'store-1', url: 'https://www.kdocs.cn/l/a' },
        { storeAccountId: 'store-1', url: 'https://www.kdocs.cn/l/b' },
      ]),
    ).toThrow(/店铺已绑定在线表格/)
    expect(() =>
      svc.replaceForAccount(WPS_ACCOUNT_ID, [
        { storeAccountId: 'store-1', url: 'https://www.kdocs.cn/l/c' },
        { storeAccountId: 'store-2', url: 'https://www.kdocs.cn/l/c' },
      ]),
    ).toThrow(/在线表格已绑定/)
    expect(() =>
      svc.replaceForAccount(WPS_ACCOUNT_ID, [{ id: 'unknown', storeAccountId: 'store-2', url: 'https://www.kdocs.cn/l/d' }]),
    ).toThrow(/在线表格不存在/)
  })
  it('trims and persists remarks for created and updated rows', () => {
    const { db, svc } = setup()
    const created = svc.replaceForAccount(WPS_ACCOUNT_ID, [
      { storeAccountId: 'store-1', url: 'https://www.kdocs.cn/l/a', remark: '  主账号表格  ' },
    ])
    expect(created[0].remark).toBe('主账号表格')
    expect(db.prepare('SELECT remark FROM wps_spreadsheets WHERE id = ?').get('ws-1')).toEqual({
      remark: '主账号表格',
    })

    const updated = svc.replaceForAccount(WPS_ACCOUNT_ID, [
      { id: 'ws-1', storeAccountId: 'store-1', url: 'https://www.kdocs.cn/l/a', remark: '  新备注 ' },
    ])
    expect(updated[0].remark).toBe('新备注')

    const cleared = svc.replaceForAccount(WPS_ACCOUNT_ID, [
      { id: 'ws-1', storeAccountId: 'store-1', url: 'https://www.kdocs.cn/l/a' },
    ])
    expect(cleared[0].remark).toBe('')
  })

  it('accepts store accounts when the store category was adopted by name with a custom id', () => {
    const db = openDatabase(':memory:')
    migrate(db)
    const ts = '2026-01-01T00:00:00.000Z'
    db.prepare(
      `INSERT INTO account_categories (id, name, profile_prefix, sort_order, is_builtin, created_at, updated_at)
       VALUES ('custom-store-cat', '店铺账号', 'store', 1, 0, ?, ?)`,
    ).run(ts, ts)
    seedBuiltInCategories(db, { now: () => new Date(ts) })
    ensureBuiltInWpsAccount(db, { now: () => new Date(ts) })
    db.prepare(
      `INSERT INTO accounts (id, category_id, name, profile_dir_name, login_status, note, created_at, updated_at)
       VALUES ('store-custom', 'custom-store-cat', 'hongjiangchi', '店铺账号hongjiangchi', 'ready', '', ?, ?)`,
    ).run(ts, ts)
    const svc = createWpsSpreadsheetService(db, { now: () => new Date(ts), newId: () => 'ws-1' })
    const rows = svc.replaceForAccount(WPS_ACCOUNT_ID, [
      { storeAccountId: 'store-custom', url: 'https://www.kdocs.cn/l/ct1MC7FLd6ik', remark: '' },
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0].storeAccountId).toBe('store-custom')
    db.close()
  })

})
