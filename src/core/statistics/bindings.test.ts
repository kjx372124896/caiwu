import { beforeEach, describe, expect, it } from 'vitest'
import { ZodError, z } from 'zod'
import { type Db, migrate, openDatabase } from '../db/database'
import { createStatisticsBindings } from './bindings'
import { createStatisticsRegistry, type StatisticsRegistry } from './registry'
import type { StatItem } from './types'

const T0 = '2026-01-01T00:00:00.000Z'

function makeItem(id: string): StatItem<{ flag: boolean }> {
  return {
    id,
    name: id,
    description: `${id} 描述`,
    paramFields: [{ key: 'flag', label: '标志', kind: 'boolean', default: true }],
    paramsSchema: z.object({ flag: z.boolean().default(true) }),
    run: () => ({ metrics: [], details: [], exceptions: [] }),
  }
}

function addCategory(db: Db, id: string, name: string): void {
  db.prepare(
    `INSERT INTO account_categories (id, name, profile_prefix, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, 0, ?, ?)`,
  ).run(id, name, id.toLowerCase(), T0, T0)
}

function row<T>(db: Db, sql: string, ...params: (string | number)[]): T {
  return db.prepare(sql).get(...params) as unknown as T
}

describe('createStatisticsBindings', () => {
  let db: Db
  let registry: StatisticsRegistry

  beforeEach(() => {
    db = openDatabase(':memory:')
    migrate(db)
    registry = createStatisticsRegistry()
    registry.register(makeItem('store-sales'))
    registry.register(makeItem('expense'))
  })

  it('list() returns defaults for every registered item with no stored row', () => {
    addCategory(db, 'cat-store', '店铺账号')
    addCategory(db, 'cat-other', '其他')
    const bindings = createStatisticsBindings(db, registry)

    expect(bindings.list()).toEqual([
      { itemId: 'store-sales', storeCategoryId: 'cat-store', enabled: true, params: { flag: true } },
      { itemId: 'expense', storeCategoryId: 'cat-store', enabled: true, params: { flag: true } },
    ])
  })

  it('list() defaults storeCategoryId to null when no 店铺账号 category exists', () => {
    addCategory(db, 'cat-other', '其他')
    const bindings = createStatisticsBindings(db, registry)
    expect(bindings.list().map((b) => b.storeCategoryId)).toEqual([null, null])
    expect(bindings.list().every((b) => b.enabled && b.params.flag === true)).toBe(true)
  })

  it('save persists the binding and list reflects the saved values', () => {
    addCategory(db, 'cat-store', '店铺账号')
    addCategory(db, 'cat-other', '其他')
    const bindings = createStatisticsBindings(db, registry, {
      now: () => new Date('2026-12-18T01:02:03.000Z'),
    })

    const saved = bindings.save('store-sales', {
      storeCategoryId: 'cat-other',
      enabled: false,
      params: { flag: false },
    })
    expect(saved).toEqual({
      itemId: 'store-sales',
      storeCategoryId: 'cat-other',
      enabled: false,
      params: { flag: false },
    })
    expect(bindings.list()).toEqual([
      { itemId: 'store-sales', storeCategoryId: 'cat-other', enabled: false, params: { flag: false } },
      { itemId: 'expense', storeCategoryId: 'cat-store', enabled: true, params: { flag: true } },
    ])
    const dbRow = row<{
      store_category_id: string | null
      enabled: number
      params_json: string
      updated_at: string
    }>(db, 'SELECT store_category_id, enabled, params_json, updated_at FROM stat_bindings WHERE stat_item_id = ?', 'store-sales')
    expect(dbRow).toEqual({
      store_category_id: 'cat-other',
      enabled: 0,
      params_json: JSON.stringify({ flag: false }),
      updated_at: '2026-12-18T01:02:03.000Z',
    })

    // Saving again overwrites the existing row.
    bindings.save('store-sales', { storeCategoryId: null, enabled: true, params: {} })
    expect(bindings.list()[0]).toEqual({
      itemId: 'store-sales',
      storeCategoryId: null,
      enabled: true,
      params: { flag: true },
    })
  })

  it('save applies schema defaults to partial params', () => {
    addCategory(db, 'cat-store', '店铺账号')
    const bindings = createStatisticsBindings(db, registry)
    const saved = bindings.save('store-sales', { storeCategoryId: 'cat-store', enabled: true, params: {} })
    expect(saved.params).toEqual({ flag: true })
  })

  it('save rejects an unknown category without writing', () => {
    addCategory(db, 'cat-store', '店铺账号')
    const bindings = createStatisticsBindings(db, registry)
    expect(() =>
      bindings.save('store-sales', { storeCategoryId: 'missing', enabled: true, params: { flag: true } }),
    ).toThrow(/分类不存在/)
    expect(bindings.list()[0].storeCategoryId).toBe('cat-store')
  })

  it('save rejects params that fail the schema with a ZodError and writes nothing', () => {
    addCategory(db, 'cat-store', '店铺账号')
    const bindings = createStatisticsBindings(db, registry)
    expect(() =>
      bindings.save('store-sales', { storeCategoryId: 'cat-store', enabled: true, params: { flag: 'x' } }),
    ).toThrow(ZodError)
    const count = row<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM stat_bindings')
    expect(Number(count.n)).toBe(0)
  })

  it('save rejects unknown items', () => {
    const bindings = createStatisticsBindings(db, registry)
    expect(() =>
      bindings.save('missing', { storeCategoryId: null, enabled: true, params: {} }),
    ).toThrow('未注册的统计项：missing')
  })
})
