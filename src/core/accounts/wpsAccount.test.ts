import { describe, expect, it } from 'vitest'
import { migrate, openDatabase } from '../db/database'
import { seedBuiltInCategories } from './categories'
import { ensureBuiltInWpsAccount } from './wpsAccount'

const T0 = '2026-01-01T00:00:00.000Z'

describe('ensureBuiltInWpsAccount', () => {
  it('ensures the built-in WPS account with fixed profile and login URL', () => {
    const db = openDatabase(':memory:')
    migrate(db)
    seedBuiltInCategories(db, { now: () => new Date(T0) })
    ensureBuiltInWpsAccount(db, { now: () => new Date(T0) })
    const wps = db.prepare("SELECT * FROM accounts WHERE id = 'builtin-wps-account'").get() as any
    expect(wps.name).toBe('WPS')
    expect(wps.category_id).toBe('builtin-category-wps')
    expect(wps.profile_dir_name).toBe('WPS')
    expect(wps.default_login_url).toBe('https://www.kdocs.cn/')
    ensureBuiltInWpsAccount(db, { now: () => new Date(T0) })
    expect(db.prepare("SELECT COUNT(*) n FROM accounts WHERE id = 'builtin-wps-account'").get()).toEqual({ n: 1 })
    db.close()
  })
})
