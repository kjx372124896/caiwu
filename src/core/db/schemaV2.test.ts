import { describe, expect, it } from 'vitest'
import { migrate, openDatabase } from './database'
import { MIGRATIONS } from './schema'

describe('migration v2', () => {
  it('fresh database has v2 tables and no legacy tables', () => {
    const db = openDatabase(':memory:')
    migrate(db)
    const names = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((r) => r.name)
    for (const t of ['account_categories','category_fields','category_relations','accounts','account_field_values','account_links','collection_bindings','collection_batches','collection_runs','jst_orders','jst_refunds','raw_files','settings']) {
      expect(names).toContain(t)
    }
    for (const t of ['stores','alipay_accounts','operators','accounts_1688','procurement_account_stores','reconciliation_runs','reconciliation_results','exceptions','stat_bindings','statistics_runs','statistics_results','statistics_exceptions']) {
      expect(names).not.toContain(t)
    }
    db.close()
  })

  it('upgrading from v1 drops legacy tables and keeps settings', () => {
    const db = openDatabase(':memory:')
    db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)')
    db.exec(MIGRATIONS.find((m) => m.version === 1)!.sql)
    db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (1, ?)').run('x')
    db.prepare("INSERT INTO settings(key, value) VALUES ('profile_root', 'C:/x')").run()
    migrate(db)
    const names = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((r) => r.name)
    expect(names).toContain('account_categories')
    expect(names).not.toContain('stores')
    expect(names).not.toContain('reconciliation_runs')
    expect(db.prepare("SELECT value FROM settings WHERE key='profile_root'").get()).toEqual({ value: 'C:/x' })
    db.close()
  })
})

describe('migration v8', () => {
  it('creates wps_spreadsheets and adds executor_account_id to collection_runs', () => {
    const db = openDatabase(':memory:')
    migrate(db)
    const cols = (db.prepare('PRAGMA table_info(wps_spreadsheets)').all() as { name: string }[]).map((r) => r.name)
    expect(cols).toEqual(['id', 'account_id', 'store_account_id', 'url', 'sort_order', 'created_at', 'updated_at', 'remark'])
    const runCols = (db.prepare('PRAGMA table_info(collection_runs)').all() as { name: string }[]).map((r) => r.name)
    expect(runCols).toContain('executor_account_id')
    db.close()
  })
})
