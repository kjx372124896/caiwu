import { describe, expect, it } from 'vitest'
import { type Db, migrate, openDatabase } from '../db/database'
import { BUILTIN_CATEGORIES, createCategoryService, seedBuiltInCategories, type CategoryService } from './categories'  // built-in metadata

const T0 = '2026-01-01T00:00:00.000Z'

interface Harness {
  db: Db
  svc: CategoryService
  nowIso(): string
  advance(ms?: number): void
}

function setup(): Harness {
  const db = openDatabase(':memory:')
  migrate(db)
  let clock = new Date(T0)
  let seq = 0
  const svc = createCategoryService(db, {
    now: () => clock,
    newId: () => `id-${++seq}`,
  })
  return {
    db,
    svc,
    nowIso: () => clock.toISOString(),
    advance: (ms = 60_000) => {
      clock = new Date(clock.getTime() + ms)
    },
  }
}

function row<T>(db: Db, sql: string, ...params: (string | number)[]): T {
  return db.prepare(sql).get(...params) as unknown as T
}

function count(db: Db, sql: string, ...params: (string | number)[]): number {
  return Number(row<{ n: number }>(db, sql, ...params).n)
}

function insertAccount(db: Db, id: string, categoryId: string, name = '测试账号'): void {
  db.prepare(
    `INSERT INTO accounts (id, category_id, name, profile_dir_name, login_status, note, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'pending_login', '', ?, ?)`,
  ).run(id, categoryId, name, `${categoryId}-${id}-000000`, T0, T0)
}

describe('built-in categories', () => {
  it('seeds exactly the four built-in categories in order', () => {
    const h = setup()
    seedBuiltInCategories(h.db, { now: () => new Date(T0) })
    expect(h.svc.list()).toEqual([
      { id: BUILTIN_CATEGORIES[0].id, name: '聚水潭', profilePrefix: 'jst', sortOrder: 1, isBuiltin: true },
      { id: BUILTIN_CATEGORIES[1].id, name: '店铺账号', profilePrefix: 'store', sortOrder: 2, isBuiltin: true },
      { id: BUILTIN_CATEGORIES[2].id, name: '阿里巴巴', profilePrefix: 'alibaba', sortOrder: 3, isBuiltin: true },
      { id: BUILTIN_CATEGORIES[3].id, name: 'WPS', profilePrefix: 'wps', sortOrder: 4, isBuiltin: true },
    ])
    expect(h.db.prepare('SELECT created_at, updated_at FROM account_categories WHERE id = ?').get(
      BUILTIN_CATEGORIES[0].id,
    )).toEqual({ created_at: T0, updated_at: T0 })
  })

  it('is idempotent and keeps custom categories after the built-ins', () => {
    const h = setup()
    const customA = h.svc.create({ name: '自建分类A' })
    const existingStore = h.svc.create({ name: '店铺账号', profilePrefix: 'custom-store' })
    const customB = h.svc.create({ name: '自建分类B' })
    seedBuiltInCategories(h.db, { now: () => new Date(T0) })
    const first = h.svc.list()
    expect(first.map((category) => category.name)).toEqual([
      '聚水潭', '店铺账号', '阿里巴巴', 'WPS', '自建分类A', '自建分类B',
    ])
    expect(first[1].id).toBe(existingStore.id)
    expect(first[1].profilePrefix).toBe('custom-store')
    expect(first[1].isBuiltin).toBe(true)
    expect(first[4].id).toBe(customA.id)
    expect(first[4].isBuiltin).toBe(false)
    expect(first[5].id).toBe(customB.id)
    expect(first[5].isBuiltin).toBe(false)
    expect(first.map((category) => category.sortOrder)).toEqual([1, 2, 3, 4, 5, 6])

    seedBuiltInCategories(h.db, { now: () => new Date(T0) })
    expect(h.svc.list()).toEqual(first)
    const next = h.svc.create({ name: '后续自建分类' })
    expect(next.sortOrder).toBe(7)
  })
})

describe('built-in categories – purchase alipay cleanup', () => {
  it('deletes 采购支付宝 and its local dependents while preserving other categories', () => {
    const h = setup()
    seedBuiltInCategories(h.db, { now: () => new Date(T0) })
    h.db.prepare(
      `INSERT INTO account_categories (id, name, profile_prefix, sort_order, is_builtin, created_at, updated_at)
       VALUES ('builtin-category-purchase-alipay', '采购支付宝', 'alipay', 5, 1, ?, ?)`,
    ).run(T0, T0)
    const payCat = row<{ id: string }>(h.db, "SELECT id FROM account_categories WHERE name = '采购支付宝'")
    const field = h.svc.fields.create(payCat.id, { key: 'remark', label: '备注' })
    insertAccount(h.db, 'pay-acc', payCat.id, '采购账号')
    h.db.prepare('INSERT INTO account_field_values (account_id, field_id, value) VALUES (?, ?, ?)').run('pay-acc', field.id, 'x')
    const wpsCat = row<{ id: string }>(h.db, "SELECT id FROM account_categories WHERE name = 'WPS'")
    const rel = h.svc.relations.create({
      name: '店铺-采购', fromCategoryId: wpsCat.id, toCategoryId: payCat.id,
      fromCardinality: 'many', toCardinality: 'one',
    })
    const otherAcc = h.svc.create({ name: '临时' })
    insertAccount(h.db, 'other-acc', otherAcc.id, '其他账号')
    h.db.prepare(
      `INSERT INTO collection_bindings (item_id, category_id, account_ids_json, params_json, enabled, updated_at)
       VALUES ('demo', ?, ?, '{}', 1, ?)`,
    ).run(payCat.id, JSON.stringify(['pay-acc', 'other-acc']), T0)
    h.db.prepare(
      `INSERT INTO stat_bindings (stat_item_id, store_category_id, enabled, params_json, updated_at)
       VALUES ('stat', ?, 1, '{}', ?)`,
    ).run(payCat.id, T0)

    seedBuiltInCategories(h.db, { now: () => new Date(T0) })

    expect(count(h.db, "SELECT COUNT(*) AS n FROM account_categories WHERE name = '采购支付宝'")).toBe(0)
    expect(count(h.db, "SELECT COUNT(*) AS n FROM accounts WHERE id = 'pay-acc'")).toBe(0)
    expect(count(h.db, "SELECT COUNT(*) AS n FROM accounts WHERE id = 'other-acc'")).toBe(1)
    expect(count(h.db, "SELECT COUNT(*) AS n FROM category_fields WHERE category_id = ?", payCat.id)).toBe(0)
    expect(count(h.db, "SELECT COUNT(*) AS n FROM category_relations WHERE id = ?", rel.id)).toBe(0)
    expect(row<{ category_id: string | null; account_ids_json: string }>(
      h.db, "SELECT category_id, account_ids_json FROM collection_bindings WHERE item_id = 'demo'",
    )).toEqual({ category_id: null, account_ids_json: JSON.stringify(['other-acc']) })
    expect(row<{ store_category_id: string | null }>(
      h.db, "SELECT store_category_id FROM stat_bindings WHERE stat_item_id = 'stat'",
    )).toEqual({ store_category_id: null })
  })
})

describe('category service – categories', () => {
  it('create defaults profilePrefix to acct, trims name, assigns sort_order and timestamps', () => {
    const h = setup()
    const c1 = h.svc.create({ name: '  聚水潭  ' })
    expect(c1).toEqual({ id: 'id-1', name: '聚水潭', profilePrefix: 'acct', sortOrder: expect.any(Number), isBuiltin: false })
    expect(h.svc.get(c1.id)).toEqual(c1)
    const dbRow = row<{ created_at: string; updated_at: string; profile_prefix: string }>(
      h.db,
      'SELECT created_at, updated_at, profile_prefix FROM account_categories WHERE id = ?',
      c1.id,
    )
    expect(dbRow.created_at).toBe(T0)
    expect(dbRow.updated_at).toBe(T0)
    expect(dbRow.profile_prefix).toBe('acct')

    const c2 = h.svc.create({ name: '店铺', profilePrefix: 'store' })
    expect(c2.profilePrefix).toBe('store')
    expect(c2.sortOrder).toBeGreaterThan(c1.sortOrder)
    expect(h.svc.list().map((c) => c.id)).toEqual([c1.id, c2.id])
  })

  it('create normalizes profilePrefix (trim + lowercase) and rejects prefixes not matching DIR_NAME_RE', () => {
    const h = setup()
    const c = h.svc.create({ name: '店铺', profilePrefix: '  Store ' })
    expect(c.profilePrefix).toBe('store')

    for (const bad of ['中文', 'a b', '../x', '-bad', 'JST_1', '']) {
      expect(() => h.svc.create({ name: `坏前缀-${bad}`, profilePrefix: bad })).toThrow(/环境目录前缀/)
    }
    expect(h.svc.list()).toHaveLength(1)
  })

  it('create rejects blank and duplicate names without writing rows', () => {
    const h = setup()
    expect(() => h.svc.create({ name: '   ' })).toThrow(/分类名称不能为空/)
    h.svc.create({ name: '店铺' })
    expect(() => h.svc.create({ name: ' 店铺 ' })).toThrow(/分类名称已存在/)
    expect(h.svc.list()).toHaveLength(1)
  })

  it('get throws for an unknown id', () => {
    const h = setup()
    expect(() => h.svc.get('missing')).toThrow(/分类不存在/)
  })

  it('list orders categories by sort_order', () => {
    const h = setup()
    const a = h.svc.create({ name: 'A' })
    const b = h.svc.create({ name: 'B' })
    const c = h.svc.create({ name: 'C' })
    expect(h.svc.list().map((x) => x.id)).toEqual([a.id, b.id, c.id])

    h.db.prepare('UPDATE account_categories SET sort_order = 0 WHERE id = ?').run(c.id)
    expect(h.svc.list().map((x) => x.id)).toEqual([c.id, a.id, b.id])
  })

  it('rename and updateProfilePrefix take effect and bump updated_at', () => {
    const h = setup()
    const c = h.svc.create({ name: '店铺' })

    h.advance()
    h.svc.rename(c.id, ' 店铺一号 ')
    expect(h.svc.get(c.id)).toEqual({ ...c, name: '店铺一号' })
    let dbRow = row<{ name: string; created_at: string; updated_at: string }>(
      h.db,
      'SELECT name, created_at, updated_at FROM account_categories WHERE id = ?',
      c.id,
    )
    expect(dbRow.name).toBe('店铺一号')
    expect(dbRow.created_at).toBe(T0)
    expect(dbRow.updated_at).toBe(h.nowIso())
    expect(dbRow.updated_at).not.toBe(T0)

    h.advance()
    h.svc.updateProfilePrefix(c.id, ' JST ')
    expect(h.svc.get(c.id).profilePrefix).toBe('jst')
    dbRow = row<{ name: string; created_at: string; updated_at: string }>(
      h.db,
      'SELECT name, created_at, updated_at FROM account_categories WHERE id = ?',
      c.id,
    )
    expect(dbRow.updated_at).toBe(h.nowIso())
  })

  it('rename rejects blank/duplicate names and unknown ids, leaving data unchanged', () => {
    const h = setup()
    const a = h.svc.create({ name: '店铺' })
    const b = h.svc.create({ name: '支付宝' })
    const before = row<{ updated_at: string }>(h.db, 'SELECT updated_at FROM account_categories WHERE id = ?', a.id).updated_at

    h.advance()
    expect(() => h.svc.rename(a.id, '   ')).toThrow(/分类名称不能为空/)
    expect(() => h.svc.rename(a.id, ' 支付宝 ')).toThrow(/分类名称已存在/)
    expect(() => h.svc.rename('missing', '新名')).toThrow(/分类不存在/)
    expect(h.svc.get(a.id)).toEqual(a)
    expect(h.svc.get(b.id)).toEqual(b)
    expect(row<{ updated_at: string }>(h.db, 'SELECT updated_at FROM account_categories WHERE id = ?', a.id).updated_at).toBe(before)

    // Renaming to its own name is allowed.
    h.svc.rename(a.id, '店铺')
    expect(h.svc.get(a.id).name).toBe('店铺')
  })

  it('updateProfilePrefix rejects invalid prefixes and unknown ids without changing data', () => {
    const h = setup()
    const a = h.svc.create({ name: '店铺' })
    expect(() => h.svc.updateProfilePrefix(a.id, 'bad prefix')).toThrow(/环境目录前缀/)
    expect(() => h.svc.updateProfilePrefix('missing', 'jst')).toThrow(/分类不存在/)
    expect(h.svc.get(a.id).profilePrefix).toBe('acct')
  })
})

describe('category service – fields', () => {
  it('create validates key/label and rejects duplicate keys within the same category', () => {
    const h = setup()
    const cat = h.svc.create({ name: '店铺' })
    const other = h.svc.create({ name: '聚水潭' })

    const f = h.svc.fields.create(cat.id, { key: 'shop_name', label: ' 店铺名 ' })
    expect(f).toMatchObject({ categoryId: cat.id, key: 'shop_name', label: '店铺名' })
    expect(typeof f.id).toBe('string')
    expect(typeof f.sortOrder).toBe('number')
    expect(h.svc.fields.listByCategory(cat.id)).toEqual([f])

    // Same key is allowed in a different category.
    const f2 = h.svc.fields.create(other.id, { key: 'shop_name', label: '店铺名' })
    expect(f2.categoryId).toBe(other.id)

    for (const bad of ['Shop', '1shop', 'shop-name', 'shop name', '', '中文', '_shop']) {
      expect(() => h.svc.fields.create(cat.id, { key: bad, label: 'x' })).toThrow(/字段 key/)
    }
    expect(() => h.svc.fields.create(cat.id, { key: 'shop_name', label: '另一个' })).toThrow(/字段 key 已存在/)
    expect(() => h.svc.fields.create(cat.id, { key: 'ok_key', label: '   ' })).toThrow(/字段标签/)
    expect(() => h.svc.fields.create('missing', { key: 'ok_key', label: 'x' })).toThrow(/分类不存在/)
    expect(h.svc.fields.listByCategory(cat.id)).toEqual([f])
  })

  it('listByCategory sorts by sort_order then key and is scoped to the category', () => {
    const h = setup()
    const cat = h.svc.create({ name: '店铺' })
    const other = h.svc.create({ name: '聚水潭' })

    const fb = h.svc.fields.create(cat.id, { key: 'b', label: 'B' })
    h.svc.fields.create(cat.id, { key: 'a', label: 'A' })
    h.svc.fields.create(cat.id, { key: 'c', label: 'C' })
    h.svc.fields.create(other.id, { key: 'z', label: 'Z' })

    expect(h.svc.fields.listByCategory(cat.id).map((f) => f.key)).toEqual(['b', 'a', 'c'])

    // Force a tie on sort_order between 'b' (order 1) and 'a' (order 2): key breaks the tie.
    h.db.prepare('UPDATE category_fields SET sort_order = 2 WHERE id = ?').run(fb.id)
    expect(h.svc.fields.listByCategory(cat.id).map((f) => f.key)).toEqual(['a', 'b', 'c'])
    expect(h.svc.fields.listByCategory(other.id).map((f) => f.key)).toEqual(['z'])
  })

  it('update changes the label and rejects blank labels and unknown ids', () => {
    const h = setup()
    const cat = h.svc.create({ name: '店铺' })
    const f = h.svc.fields.create(cat.id, { key: 'shop_name', label: '店铺名' })

    h.svc.fields.update(f.id, { label: ' 新标签 ' })
    expect(h.svc.fields.listByCategory(cat.id)[0]).toEqual({ ...f, label: '新标签' })

    expect(() => h.svc.fields.update(f.id, { label: '   ' })).toThrow(/字段标签/)
    expect(h.svc.fields.listByCategory(cat.id)[0].label).toBe('新标签')
    expect(() => h.svc.fields.update('missing', { label: 'x' })).toThrow(/字段不存在/)
  })

  it('remove deletes the field together with its account_field_values', () => {
    const h = setup()
    const cat = h.svc.create({ name: '店铺' })
    const other = h.svc.create({ name: '聚水潭' })
    const keep = h.svc.fields.create(cat.id, { key: 'keep', label: '保留' })
    const drop = h.svc.fields.create(cat.id, { key: 'drop', label: '删除' })
    const otherField = h.svc.fields.create(other.id, { key: 'other_key', label: '其他' })

    insertAccount(h.db, 'acc-1', cat.id, '账号一')
    insertAccount(h.db, 'acc-2', other.id, '账号二')
    h.db
      .prepare('INSERT INTO account_field_values (account_id, field_id, value) VALUES (?, ?, ?)')
      .run('acc-1', drop.id, '要删的值')
    h.db
      .prepare('INSERT INTO account_field_values (account_id, field_id, value) VALUES (?, ?, ?)')
      .run('acc-1', keep.id, '保留值')
    h.db
      .prepare('INSERT INTO account_field_values (account_id, field_id, value) VALUES (?, ?, ?)')
      .run('acc-2', otherField.id, '其他值')

    expect(count(h.db, 'SELECT COUNT(*) AS n FROM account_field_values WHERE field_id = ?', drop.id)).toBe(1)

    h.svc.fields.remove(drop.id)

    expect(count(h.db, 'SELECT COUNT(*) AS n FROM account_field_values WHERE field_id = ?', drop.id)).toBe(0)
    expect(count(h.db, 'SELECT COUNT(*) AS n FROM category_fields WHERE id = ?', drop.id)).toBe(0)
    expect(h.svc.fields.listByCategory(cat.id).map((f) => f.id)).toEqual([keep.id])
    expect(count(h.db, 'SELECT COUNT(*) AS n FROM account_field_values WHERE field_id = ?', keep.id)).toBe(1)
    expect(count(h.db, 'SELECT COUNT(*) AS n FROM account_field_values WHERE field_id = ?', otherField.id)).toBe(1)

    expect(() => h.svc.fields.remove(drop.id)).toThrow(/字段不存在/)
  })
})

describe('category service – relations', () => {
  it('create persists a relation between two existing categories', () => {
    const h = setup()
    const store = h.svc.create({ name: '店铺' })
    const alipay = h.svc.create({ name: '店铺支付宝' })

    const r = h.svc.relations.create({
      name: ' 店铺-店铺支付宝 ',
      fromCategoryId: store.id,
      toCategoryId: alipay.id,
      fromCardinality: 'one',
      toCardinality: 'many',
    })
    expect(r).toEqual({
      id: expect.any(String),
      name: '店铺-店铺支付宝',
      fromCategoryId: store.id,
      toCategoryId: alipay.id,
      fromCardinality: 'one',
      toCardinality: 'many',
    })
    expect(h.svc.relations.list()).toEqual([r])
    const dbRow = row<{ created_at: string }>(h.db, 'SELECT created_at FROM category_relations WHERE id = ?', r.id)
    expect(dbRow.created_at).toBe(T0)
  })

  it('create rejects unknown categories, the same category on both ends, invalid cardinality and blank names', () => {
    const h = setup()
    const a = h.svc.create({ name: 'A' })
    const b = h.svc.create({ name: 'B' })
    const base = {
      name: 'rel',
      fromCategoryId: a.id,
      toCategoryId: b.id,
      fromCardinality: 'one' as const,
      toCardinality: 'one' as const,
    }

    expect(() => h.svc.relations.create({ ...base, fromCategoryId: 'missing' })).toThrow(/分类不存在/)
    expect(() => h.svc.relations.create({ ...base, toCategoryId: 'missing' })).toThrow(/分类不存在/)
    expect(() => h.svc.relations.create({ ...base, toCategoryId: a.id })).toThrow(/不能是同一分类/)
    expect(() => h.svc.relations.create({ ...base, fromCardinality: 'few' as never })).toThrow(/基数/)
    expect(() => h.svc.relations.create({ ...base, toCardinality: 'two' as never })).toThrow(/基数/)
    expect(() => h.svc.relations.create({ ...base, name: '   ' })).toThrow(/关联名称不能为空/)
    expect(h.svc.relations.list()).toEqual([])
  })

  it('remove deletes the relation together with its account_links', () => {
    const h = setup()
    const a = h.svc.create({ name: '店铺' })
    const b = h.svc.create({ name: '店铺支付宝' })
    const r1 = h.svc.relations.create({
      name: 'r1',
      fromCategoryId: a.id,
      toCategoryId: b.id,
      fromCardinality: 'one',
      toCardinality: 'one',
    })
    const r2 = h.svc.relations.create({
      name: 'r2',
      fromCategoryId: a.id,
      toCategoryId: b.id,
      fromCardinality: 'many',
      toCardinality: 'one',
    })
    insertAccount(h.db, 'acc-a', a.id, '店铺A')
    insertAccount(h.db, 'acc-b', b.id, '支付宝B')
    h.db
      .prepare('INSERT INTO account_links (relation_id, from_account_id, to_account_id) VALUES (?, ?, ?)')
      .run(r1.id, 'acc-a', 'acc-b')
    h.db
      .prepare('INSERT INTO account_links (relation_id, from_account_id, to_account_id) VALUES (?, ?, ?)')
      .run(r2.id, 'acc-a', 'acc-b')

    h.svc.relations.remove(r1.id)

    expect(h.svc.relations.list().map((r) => r.id)).toEqual([r2.id])
    expect(count(h.db, 'SELECT COUNT(*) AS n FROM account_links WHERE relation_id = ?', r1.id)).toBe(0)
    expect(count(h.db, 'SELECT COUNT(*) AS n FROM account_links WHERE relation_id = ?', r2.id)).toBe(1)
    expect(count(h.db, 'SELECT COUNT(*) AS n FROM category_relations WHERE id = ?', r1.id)).toBe(0)
    expect(() => h.svc.relations.remove(r1.id)).toThrow(/关联不存在/)
  })

  it('update renames and changes cardinality while preserving account_links', () => {
    const h = setup()
    const a = h.svc.create({ name: '店铺' })
    const b = h.svc.create({ name: '店铺支付宝' })
    const r = h.svc.relations.create({
      name: '旧名',
      fromCategoryId: a.id,
      toCategoryId: b.id,
      fromCardinality: 'one',
      toCardinality: 'many',
    })
    insertAccount(h.db, 'acc-a', a.id, '店铺A')
    insertAccount(h.db, 'acc-b', b.id, '支付宝B')
    h.db
      .prepare('INSERT INTO account_links (relation_id, from_account_id, to_account_id) VALUES (?, ?, ?)')
      .run(r.id, 'acc-a', 'acc-b')

    h.svc.relations.update(r.id, { name: ' 新名 ', fromCardinality: 'many', toCardinality: 'many' })
    expect(h.svc.relations.list()).toEqual([
      { ...r, name: '新名', fromCardinality: 'many', toCardinality: 'many' },
    ])
    expect(
      h.db
        .prepare('SELECT relation_id, from_account_id, to_account_id FROM account_links WHERE relation_id = ?')
        .all(r.id),
    ).toEqual([{ relation_id: r.id, from_account_id: 'acc-a', to_account_id: 'acc-b' }])

    // Narrowing back to one/one is allowed when no account_links violate it.
    h.svc.relations.update(r.id, { name: '新名', fromCardinality: 'one', toCardinality: 'one' })
    expect(h.svc.relations.list()).toEqual([
      { ...r, name: '新名', fromCardinality: 'one', toCardinality: 'one' },
    ])
    expect(count(h.db, 'SELECT COUNT(*) AS n FROM account_links WHERE relation_id = ?', r.id)).toBe(1)
  })

  it('update validates relation id, name and cardinalities without changing data', () => {
    const h = setup()
    const a = h.svc.create({ name: 'A' })
    const b = h.svc.create({ name: 'B' })
    const r = h.svc.relations.create({
      name: 'r',
      fromCategoryId: a.id,
      toCategoryId: b.id,
      fromCardinality: 'one',
      toCardinality: 'one',
    })

    expect(() =>
      h.svc.relations.update('missing', { name: 'x', fromCardinality: 'one', toCardinality: 'one' }),
    ).toThrow('关联不存在：missing')
    expect(() =>
      h.svc.relations.update(r.id, { name: '   ', fromCardinality: 'one', toCardinality: 'one' }),
    ).toThrow('关联名称不能为空')
    expect(() =>
      h.svc.relations.update(r.id, {
        name: 'x',
        fromCardinality: 'few' as never,
        toCardinality: 'one',
      }),
    ).toThrow(/基数/)
    expect(() =>
      h.svc.relations.update(r.id, {
        name: 'x',
        fromCardinality: 'one',
        toCardinality: 'two' as never,
      }),
    ).toThrow(/基数/)
    expect(h.svc.relations.list()).toEqual([r])
  })

  it('update refuses to narrow to one when existing account_links violate the cardinality', () => {
    const h = setup()
    const a = h.svc.create({ name: 'A' })
    const b = h.svc.create({ name: 'B' })
    const r = h.svc.relations.create({
      name: 'r',
      fromCategoryId: a.id,
      toCategoryId: b.id,
      fromCardinality: 'many',
      toCardinality: 'many',
    })
    insertAccount(h.db, 'acc-a1', a.id, 'A1')
    insertAccount(h.db, 'acc-a2', a.id, 'A2')
    insertAccount(h.db, 'acc-b1', b.id, 'B1')
    insertAccount(h.db, 'acc-b2', b.id, 'B2')
    const insertLink = h.db.prepare(
      'INSERT INTO account_links (relation_id, from_account_id, to_account_id) VALUES (?, ?, ?)',
    )
    insertLink.run(r.id, 'acc-a1', 'acc-b1')
    insertLink.run(r.id, 'acc-a1', 'acc-b2')
    insertLink.run(r.id, 'acc-a2', 'acc-b1')

    // acc-a1 has two targets -> from cardinality cannot become one.
    expect(() =>
      h.svc.relations.update(r.id, { name: 'r', fromCardinality: 'one', toCardinality: 'many' }),
    ).toThrow('已有账号关联了多个目标，不能改为一对一')
    // acc-b1 is targeted by two accounts -> to cardinality cannot become one.
    expect(() =>
      h.svc.relations.update(r.id, { name: 'r', fromCardinality: 'many', toCardinality: 'one' }),
    ).toThrow('已有目标账号被多个账号关联，不能改为一对一')
    expect(h.svc.relations.list()).toEqual([r])
    expect(count(h.db, 'SELECT COUNT(*) AS n FROM account_links WHERE relation_id = ?', r.id)).toBe(3)
  })
})

describe('category service – remove protection', () => {
  it('refuses to remove any of the four built-in categories', () => {
    const h = setup()
    seedBuiltInCategories(h.db, { now: () => new Date(T0) })
    const builtIns = h.svc.list()
    expect(builtIns).toHaveLength(4)
    for (const category of builtIns) {
      expect(category.isBuiltin).toBe(true)
      expect(() => h.svc.remove(category.id)).toThrow('内置分类不能删除')
    }
    expect(h.svc.list()).toEqual(builtIns)
  })

  it('allows removing a user-added category while keeping the built-ins', () => {
    const h = setup()
    seedBuiltInCategories(h.db, { now: () => new Date(T0) })
    const custom = h.svc.create({ name: '自建分类' })
    expect(custom.isBuiltin).toBe(false)
    h.svc.remove(custom.id)
    expect(h.svc.list().map((category) => category.name)).toEqual([
      '聚水潭', '店铺账号', '阿里巴巴', 'WPS',
    ])
  })

  it('refuses to remove a category that still has accounts', () => {
    const h = setup()
    const cat = h.svc.create({ name: '店铺' })
    const f = h.svc.fields.create(cat.id, { key: 'shop_name', label: '店铺名' })
    insertAccount(h.db, 'acc-1', cat.id)

    expect(() => h.svc.remove(cat.id)).toThrow(/仍有账号/)
    expect(h.svc.get(cat.id).id).toBe(cat.id)
    expect(h.svc.fields.listByCategory(cat.id).map((x) => x.id)).toEqual([f.id])
  })

  it('refuses to remove a category referenced by a relation from either end', () => {
    const h = setup()
    const a = h.svc.create({ name: '店铺' })
    const b = h.svc.create({ name: '店铺支付宝' })
    const r = h.svc.relations.create({
      name: '店铺-店铺支付宝',
      fromCategoryId: a.id,
      toCategoryId: b.id,
      fromCardinality: 'one',
      toCardinality: 'one',
    })

    expect(() => h.svc.remove(a.id)).toThrow(/仍被关联引用/)
    expect(() => h.svc.remove(b.id)).toThrow(/仍被关联引用/)
    expect(h.svc.list()).toHaveLength(2)

    h.svc.relations.remove(r.id)
    expect(() => h.svc.remove(a.id)).not.toThrow()
    expect(h.svc.list().map((c) => c.id)).toEqual([b.id])
  })

  it('refuses to remove a category bound by collection_bindings or stat_bindings', () => {
    const h = setup()
    const cat = h.svc.create({ name: '店铺' })

    h.db
      .prepare('INSERT INTO collection_bindings (item_id, category_id, updated_at) VALUES (?, ?, ?)')
      .run('jst-orders', cat.id, T0)
    expect(() => h.svc.remove(cat.id)).toThrow(/仍被采集项或统计项绑定/)
    h.db.prepare('DELETE FROM collection_bindings WHERE item_id = ?').run('jst-orders')

    h.db
      .prepare('INSERT INTO stat_bindings (stat_item_id, store_category_id, updated_at) VALUES (?, ?, ?)')
      .run('store-sales-expense', cat.id, T0)
    expect(() => h.svc.remove(cat.id)).toThrow(/仍被采集项或统计项绑定/)
    h.db.prepare('DELETE FROM stat_bindings WHERE stat_item_id = ?').run('store-sales-expense')

    expect(h.svc.list().map((c) => c.id)).toEqual([cat.id])
    h.svc.remove(cat.id)
    expect(h.svc.list()).toEqual([])
  })

  it('checks accounts before relations and bindings', () => {
    const h = setup()
    const cat = h.svc.create({ name: 'A' })
    const other = h.svc.create({ name: 'B' })
    insertAccount(h.db, 'acc-1', cat.id)
    h.svc.relations.create({
      name: 'A->B',
      fromCategoryId: cat.id,
      toCategoryId: other.id,
      fromCardinality: 'one',
      toCardinality: 'many',
    })
    h.db
      .prepare('INSERT INTO collection_bindings (item_id, category_id, updated_at) VALUES (?, ?, ?)')
      .run('x', cat.id, T0)

    expect(() => h.svc.remove(cat.id)).toThrow(/仍有账号/)
  })

  it('removes the category with its fields and field values, leaving no residue', () => {
    const h = setup()
    const cat = h.svc.create({ name: '店铺' })
    const other = h.svc.create({ name: '其他' })
    const f1 = h.svc.fields.create(cat.id, { key: 'k1', label: 'K1' })
    const f2 = h.svc.fields.create(cat.id, { key: 'k2', label: 'K2' })
    const fOther = h.svc.fields.create(other.id, { key: 'k3', label: 'K3' })

    // An account in another category may hold a value for a field of the removed category
    // (e.g. left over from manual editing); it must not block removal or linger.
    insertAccount(h.db, 'acc-other', other.id)
    h.db
      .prepare('INSERT INTO account_field_values (account_id, field_id, value) VALUES (?, ?, ?)')
      .run('acc-other', f1.id, 'v1')
    h.db
      .prepare('INSERT INTO account_field_values (account_id, field_id, value) VALUES (?, ?, ?)')
      .run('acc-other', fOther.id, 'v3')

    h.svc.remove(cat.id)

    expect(h.svc.list().map((c) => c.id)).toEqual([other.id])
    expect(count(h.db, 'SELECT COUNT(*) AS n FROM account_categories WHERE id = ?', cat.id)).toBe(0)
    expect(count(h.db, 'SELECT COUNT(*) AS n FROM category_fields WHERE category_id = ?', cat.id)).toBe(0)
    expect(
      count(h.db, 'SELECT COUNT(*) AS n FROM account_field_values WHERE field_id IN (?, ?)', f1.id, f2.id),
    ).toBe(0)
    expect(count(h.db, 'SELECT COUNT(*) AS n FROM category_fields WHERE id = ?', fOther.id)).toBe(1)
    expect(count(h.db, 'SELECT COUNT(*) AS n FROM account_field_values WHERE field_id = ?', fOther.id)).toBe(1)

    expect(() => h.svc.get(cat.id)).toThrow(/分类不存在/)
    expect(() => h.svc.remove(cat.id)).toThrow(/分类不存在/)
  })

  it('remove throws for an unknown id', () => {
    const h = setup()
    expect(() => h.svc.remove('missing')).toThrow(/分类不存在/)
  })
})
