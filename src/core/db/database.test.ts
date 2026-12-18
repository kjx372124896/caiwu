import { describe, expect, it } from 'vitest'
import { migrate, openDatabase, transaction } from './database'

describe('database', () => {
  it('applies migrations idempotently and creates v2 tables', () => {
    const db = openDatabase(':memory:')
    migrate(db)
    migrate(db)
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((r) => r.name)
    for (const t of ['account_categories', 'category_fields', 'category_relations', 'accounts', 'account_field_values', 'account_links', 'collection_bindings', 'collection_batches', 'collection_runs', 'jst_orders', 'jst_refunds', 'stat_bindings', 'statistics_runs', 'statistics_results', 'statistics_exceptions', 'raw_files', 'settings'])
      expect(tables).toContain(t)
    const rows = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as { version: number }[]
    expect(rows.map((r) => r.version)).toEqual([1, 2])
  })

  it('rolls back a failed transaction', () => {
    const db = openDatabase(':memory:')
    migrate(db)
    expect(() => transaction(db, () => { db.exec("INSERT INTO settings(key, value) VALUES ('a', '1')"); throw new Error('boom') })).toThrow('boom')
    expect(db.prepare('SELECT COUNT(*) AS n FROM settings').get()).toEqual({ n: 0 })
  })
})
