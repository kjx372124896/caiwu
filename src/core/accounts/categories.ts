import { randomUUID } from 'node:crypto'
import { type Db, transaction } from '../db/database'
import { DIR_NAME_RE } from '../profiles/dirs'
import { WPS_CATEGORY_ID, WPS_CATEGORY_NAME } from './wpsConstants'

export interface Category {
  id: string
  name: string
  profilePrefix: string
  sortOrder: number
  isBuiltin: boolean
}

export interface CategoryField {
  id: string
  categoryId: string
  key: string
  label: string
  sortOrder: number
}

export type Cardinality = 'one' | 'many'

export interface CategoryRelation {
  id: string
  name: string
  fromCategoryId: string
  toCategoryId: string
  fromCardinality: Cardinality
  toCardinality: Cardinality
}

export interface CategoryService {
  list(): Category[]
  get(id: string): Category
  create(input: { name: string; profilePrefix?: string }): Category
  rename(id: string, name: string): void
  updateProfilePrefix(id: string, prefix: string): void
  remove(id: string): void
  fields: {
    listByCategory(categoryId: string): CategoryField[]
    create(categoryId: string, input: { key: string; label: string }): CategoryField
    update(id: string, input: { label: string }): void
    remove(id: string): void
  }
  relations: {
    list(): CategoryRelation[]
    create(input: {
      name: string
      fromCategoryId: string
      toCategoryId: string
      fromCardinality: Cardinality
      toCardinality: Cardinality
    }): CategoryRelation
    update(
      id: string,
      input: { name: string; fromCardinality: Cardinality; toCardinality: Cardinality },
    ): void
    remove(id: string): void
  }
}

const FIELD_KEY_RE = /^[a-z][a-z0-9_]*$/

export interface BuiltInCategory {
  id: string
  name: string
  profilePrefix: string
}

export const BUILTIN_CATEGORIES: readonly BuiltInCategory[] = [
  { id: 'builtin-category-jst', name: '聚水潭', profilePrefix: 'jst' },
  { id: 'builtin-category-store', name: '店铺账号', profilePrefix: 'store' },
  { id: 'builtin-category-alibaba', name: '阿里巴巴', profilePrefix: 'alibaba' },
  { id: WPS_CATEGORY_ID, name: WPS_CATEGORY_NAME, profilePrefix: 'wps' },
]

function deletePurchaseAlipayCategory(db: Db): void {
  const categories = db
    .prepare("SELECT id FROM account_categories WHERE name = '采购支付宝' OR id = 'builtin-category-purchase-alipay'")
    .all() as unknown as { id: string }[]
  for (const category of categories) {
    const accountIds = (
      db.prepare('SELECT id FROM accounts WHERE category_id = ?').all(category.id) as unknown as { id: string }[]
    ).map((row) => row.id)
    const fieldIds = (
      db.prepare('SELECT id FROM category_fields WHERE category_id = ?').all(category.id) as unknown as { id: string }[]
    ).map((row) => row.id)
    const relationIds = (
      db
        .prepare('SELECT id FROM category_relations WHERE from_category_id = ? OR to_category_id = ?')
        .all(category.id, category.id) as unknown as { id: string }[]
    ).map((row) => row.id)

    for (const accountId of accountIds) {
      db.prepare('DELETE FROM wps_spreadsheets WHERE account_id = ? OR store_account_id = ?').run(
        accountId,
        accountId,
      )
    }
    for (const relationId of relationIds) {
      db.prepare('DELETE FROM account_links WHERE relation_id = ?').run(relationId)
    }
    for (const accountId of accountIds) {
      db.prepare('DELETE FROM account_links WHERE from_account_id = ? OR to_account_id = ?').run(
        accountId,
        accountId,
      )
      db.prepare('DELETE FROM account_field_values WHERE account_id = ?').run(accountId)
    }
    for (const fieldId of fieldIds) {
      db.prepare('DELETE FROM account_field_values WHERE field_id = ?').run(fieldId)
    }
    db.prepare('DELETE FROM accounts WHERE category_id = ?').run(category.id)
    db.prepare('DELETE FROM category_fields WHERE category_id = ?').run(category.id)
    db.prepare('DELETE FROM category_relations WHERE from_category_id = ? OR to_category_id = ?').run(
      category.id,
      category.id,
    )

    const deletedAccounts = new Set(accountIds)
    const bindings = db
      .prepare('SELECT item_id, category_id, account_ids_json FROM collection_bindings')
      .all() as unknown as { item_id: string; category_id: string | null; account_ids_json: string }[]
    for (const binding of bindings) {
      let ids: string[] = []
      try {
        const parsed: unknown = JSON.parse(binding.account_ids_json)
        if (Array.isArray(parsed)) ids = parsed.filter((entry): entry is string => typeof entry === 'string')
      } catch {
        ids = []
      }
      const nextIds = ids.filter((id) => !deletedAccounts.has(id))
      const nextCategory = binding.category_id === category.id ? null : binding.category_id
      if (nextIds.length !== ids.length || nextCategory !== binding.category_id) {
        db.prepare(
          'UPDATE collection_bindings SET category_id = ?, account_ids_json = ? WHERE item_id = ?',
        ).run(nextCategory, JSON.stringify(nextIds), binding.item_id)
      }
    }
    db.prepare('UPDATE stat_bindings SET store_category_id = NULL WHERE store_category_id = ?').run(
      category.id,
    )
    db.prepare('DELETE FROM account_categories WHERE id = ?').run(category.id)
  }
}

/**
 * Ensures the built-in categories exist on every startup. Existing categories with the same name
 * keep their IDs/data; non-built-in categories are preserved after the four built-ins.
 */
export function seedBuiltInCategories(db: Db, deps?: { now?: () => Date }): void {
  const ts = (deps?.now ?? (() => new Date()))().toISOString()
  transaction(db, () => {
    deletePurchaseAlipayCategory(db)
    const rows = db
      .prepare('SELECT id, name, profile_prefix, sort_order, is_builtin FROM account_categories ORDER BY sort_order, name')
      .all() as unknown as CategoryRow[]
    const byName = new Map(rows.map((row) => [row.name, row]))
    const ordered: CategoryRow[] = []
    const markBuiltIn = db.prepare(
      'UPDATE account_categories SET is_builtin = 1 WHERE id = ? AND is_builtin <> 1',
    )

    for (const builtIn of BUILTIN_CATEGORIES) {
      let row = byName.get(builtIn.name)
      if (!row) {
        const id = rows.some((existing) => existing.id === builtIn.id) ? randomUUID() : builtIn.id
        db.prepare(
          `INSERT INTO account_categories (id, name, profile_prefix, sort_order, is_builtin, created_at, updated_at)
           VALUES (?, ?, ?, 0, 1, ?, ?)`,
        ).run(id, builtIn.name, builtIn.profilePrefix, ts, ts)
        row = {
          id, name: builtIn.name, profile_prefix: builtIn.profilePrefix, sort_order: 0, is_builtin: 1,
        }
        byName.set(row.name, row)
        rows.push(row)
      } else {
        markBuiltIn.run(row.id)
      }
      ordered.push(row)
    }
    for (const row of rows) {
      if (!ordered.includes(row)) ordered.push(row)
    }

    const updateOrder = db.prepare(
      'UPDATE account_categories SET sort_order = ? WHERE id = ? AND sort_order <> ?',
    )
    ordered.forEach((row, index) => {
      const sortOrder = index + 1
      updateOrder.run(sortOrder, row.id, sortOrder)
    })
  })
}

const CARDINALITIES: ReadonlySet<string> = new Set<Cardinality>(['one', 'many'])
const DEFAULT_PROFILE_PREFIX = 'acct'

interface CategoryRow {
  id: string
  name: string
  profile_prefix: string
  sort_order: number
  is_builtin: number
}

interface FieldRow {
  id: string
  category_id: string
  key: string
  label: string
  sort_order: number
}

interface RelationRow {
  id: string
  name: string
  from_category_id: string
  to_category_id: string
  from_cardinality: string
  to_cardinality: string
}

const CATEGORY_COLUMNS = 'id, name, profile_prefix, sort_order, is_builtin'
const FIELD_COLUMNS = 'id, category_id, key, label, sort_order'
const RELATION_COLUMNS = 'id, name, from_category_id, to_category_id, from_cardinality, to_cardinality'

function mapCategory(row: CategoryRow): Category {
  return {
    id: row.id,
    name: row.name,
    profilePrefix: row.profile_prefix,
    sortOrder: Number(row.sort_order),
    isBuiltin: Number(row.is_builtin) === 1,
  }
}

function mapField(row: FieldRow): CategoryField {
  return {
    id: row.id,
    categoryId: row.category_id,
    key: row.key,
    label: row.label,
    sortOrder: Number(row.sort_order),
  }
}

function mapRelation(row: RelationRow): CategoryRelation {
  return {
    id: row.id,
    name: row.name,
    fromCategoryId: row.from_category_id,
    toCategoryId: row.to_category_id,
    fromCardinality: row.from_cardinality as Cardinality,
    toCardinality: row.to_cardinality as Cardinality,
  }
}

function cleanCategoryName(raw: string): string {
  const name = raw.trim()
  if (!name) throw new Error('分类名称不能为空')
  return name
}

function cleanProfilePrefix(raw: string): string {
  const prefix = raw.trim().toLowerCase()
  if (!DIR_NAME_RE.test(prefix)) {
    throw new Error(
      `环境目录前缀不合法：${JSON.stringify(raw)}（需以小写字母或数字开头，仅含小写字母、数字、连字符）`,
    )
  }
  return prefix
}

export function createCategoryService(
  db: Db,
  deps?: { now?: () => Date; newId?: () => string },
): CategoryService {
  const now = deps?.now ?? (() => new Date())
  const newId = deps?.newId ?? randomUUID

  const get = (id: string): Category => {
    const row = db
      .prepare(`SELECT ${CATEGORY_COLUMNS} FROM account_categories WHERE id = ?`)
      .get(id) as unknown as CategoryRow | undefined
    if (!row) throw new Error(`分类不存在：${id}`)
    return mapCategory(row)
  }

  const list = (): Category[] => {
    const rows = db
      .prepare(`SELECT ${CATEGORY_COLUMNS} FROM account_categories ORDER BY sort_order, name`)
      .all() as unknown as CategoryRow[]
    return rows.map(mapCategory)
  }

  const assertCategoryNameFree = (name: string, exceptId?: string): void => {
    const existing = db.prepare('SELECT id FROM account_categories WHERE name = ?').get(name) as unknown as
      | { id: string }
      | undefined
    if (existing && existing.id !== exceptId) throw new Error(`分类名称已存在：${name}`)
  }

  const requireCategory = (id: string): void => {
    const found = db.prepare('SELECT id FROM account_categories WHERE id = ?').get(id)
    if (!found) throw new Error(`分类不存在：${id}`)
  }

  const requireField = (id: string): void => {
    const found = db.prepare('SELECT id FROM category_fields WHERE id = ?').get(id)
    if (!found) throw new Error(`字段不存在：${id}`)
  }

  const create = (input: { name: string; profilePrefix?: string }): Category => {
    const name = cleanCategoryName(input.name)
    const profilePrefix = cleanProfilePrefix(
      input.profilePrefix === undefined ? DEFAULT_PROFILE_PREFIX : input.profilePrefix,
    )
    const id = newId()
    const ts = now().toISOString()
    const sortOrder = transaction(db, () => {
      assertCategoryNameFree(name)
      const row = db
        .prepare('SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM account_categories')
        .get() as unknown as { max_order: number }
      const order = Number(row.max_order) + 1
      db.prepare(
        `INSERT INTO account_categories (id, name, profile_prefix, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(id, name, profilePrefix, order, ts, ts)
      return order
    })
    return { id, name, profilePrefix, sortOrder, isBuiltin: false }
  }

  const rename = (id: string, rawName: string): void => {
    const name = cleanCategoryName(rawName)
    const ts = now().toISOString()
    transaction(db, () => {
      requireCategory(id)
      assertCategoryNameFree(name, id)
      db.prepare('UPDATE account_categories SET name = ?, updated_at = ? WHERE id = ?').run(name, ts, id)
    })
  }

  const updateProfilePrefix = (id: string, prefix: string): void => {
    const profilePrefix = cleanProfilePrefix(prefix)
    const ts = now().toISOString()
    transaction(db, () => {
      requireCategory(id)
      db.prepare('UPDATE account_categories SET profile_prefix = ?, updated_at = ? WHERE id = ?').run(
        profilePrefix,
        ts,
        id,
      )
    })
  }

  const remove = (id: string): void => {
    transaction(db, () => {
      const category = db
        .prepare('SELECT is_builtin FROM account_categories WHERE id = ?')
        .get(id) as unknown as { is_builtin: number } | undefined
      if (!category) throw new Error(`分类不存在：${id}`)
      if (Number(category.is_builtin) === 1) throw new Error('内置分类不能删除')
      const accounts = db
        .prepare('SELECT COUNT(*) AS n FROM accounts WHERE category_id = ?')
        .get(id) as unknown as { n: number }
      if (Number(accounts.n) > 0) throw new Error('该分类下仍有账号，请先删除或转移账号')

      const relations = db
        .prepare(
          'SELECT COUNT(*) AS n FROM category_relations WHERE from_category_id = ? OR to_category_id = ?',
        )
        .get(id, id) as unknown as { n: number }
      if (Number(relations.n) > 0) throw new Error('该分类仍被关联引用，请先删除相关关联')

      const collectionBindings = db
        .prepare('SELECT COUNT(*) AS n FROM collection_bindings WHERE category_id = ?')
        .get(id) as unknown as { n: number }
      const statBindings = db
        .prepare('SELECT COUNT(*) AS n FROM stat_bindings WHERE store_category_id = ?')
        .get(id) as unknown as { n: number }
      if (Number(collectionBindings.n) > 0 || Number(statBindings.n) > 0) {
        throw new Error('该分类仍被采集项或统计项绑定，请先解除绑定')
      }

      db.prepare(
        'DELETE FROM account_field_values WHERE field_id IN (SELECT id FROM category_fields WHERE category_id = ?)',
      ).run(id)
      db.prepare('DELETE FROM category_fields WHERE category_id = ?').run(id)
      db.prepare('DELETE FROM account_categories WHERE id = ?').run(id)
    })
  }

  const fields: CategoryService['fields'] = {
    listByCategory(categoryId: string): CategoryField[] {
      const rows = db
        .prepare(
          `SELECT ${FIELD_COLUMNS} FROM category_fields WHERE category_id = ? ORDER BY sort_order, key`,
        )
        .all(categoryId) as unknown as FieldRow[]
      return rows.map(mapField)
    },

    create(categoryId: string, input: { key: string; label: string }): CategoryField {
      const key = input.key.trim()
      if (!FIELD_KEY_RE.test(key)) {
        throw new Error(`字段 key 不合法：${JSON.stringify(input.key)}（需以小写字母开头，仅含小写字母、数字、下划线）`)
      }
      const label = input.label.trim()
      if (!label) throw new Error('字段标签不能为空')
      const id = newId()
      const sortOrder = transaction(db, () => {
        requireCategory(categoryId)
        const duplicate = db
          .prepare('SELECT id FROM category_fields WHERE category_id = ? AND key = ?')
          .get(categoryId, key)
        if (duplicate) throw new Error(`字段 key 已存在：${key}`)
        const row = db
          .prepare(
            'SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM category_fields WHERE category_id = ?',
          )
          .get(categoryId) as unknown as { max_order: number }
        const order = Number(row.max_order) + 1
        db.prepare(
          `INSERT INTO category_fields (id, category_id, key, label, sort_order)
           VALUES (?, ?, ?, ?, ?)`,
        ).run(id, categoryId, key, label, order)
        return order
      })
      return { id, categoryId, key, label, sortOrder }
    },

    update(id: string, input: { label: string }): void {
      const label = input.label.trim()
      if (!label) throw new Error('字段标签不能为空')
      transaction(db, () => {
        requireField(id)
        db.prepare('UPDATE category_fields SET label = ? WHERE id = ?').run(label, id)
      })
    },

    remove(id: string): void {
      transaction(db, () => {
        requireField(id)
        db.prepare('DELETE FROM account_field_values WHERE field_id = ?').run(id)
        db.prepare('DELETE FROM category_fields WHERE id = ?').run(id)
      })
    },
  }

  const relations: CategoryService['relations'] = {
    list(): CategoryRelation[] {
      const rows = db
        .prepare(`SELECT ${RELATION_COLUMNS} FROM category_relations ORDER BY created_at, rowid`)
        .all() as unknown as RelationRow[]
      return rows.map(mapRelation)
    },

    create(input: {
      name: string
      fromCategoryId: string
      toCategoryId: string
      fromCardinality: Cardinality
      toCardinality: Cardinality
    }): CategoryRelation {
      const id = newId()
      const ts = now().toISOString()
      transaction(db, () => {
        requireCategory(input.fromCategoryId)
        requireCategory(input.toCategoryId)
        if (input.fromCategoryId === input.toCategoryId) {
          throw new Error('关联两端的分类不能是同一分类')
        }
        if (!CARDINALITIES.has(input.fromCardinality)) {
          throw new Error(`关联基数不合法：${JSON.stringify(input.fromCardinality)}（只接受 one 或 many）`)
        }
        if (!CARDINALITIES.has(input.toCardinality)) {
          throw new Error(`关联基数不合法：${JSON.stringify(input.toCardinality)}（只接受 one 或 many）`)
        }
        const name = input.name.trim()
        if (!name) throw new Error('关联名称不能为空')
        db.prepare(
          `INSERT INTO category_relations
             (id, name, from_category_id, to_category_id, from_cardinality, to_cardinality, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          name,
          input.fromCategoryId,
          input.toCategoryId,
          input.fromCardinality,
          input.toCardinality,
          ts,
        )
      })
      return {
        id,
        name: input.name.trim(),
        fromCategoryId: input.fromCategoryId,
        toCategoryId: input.toCategoryId,
        fromCardinality: input.fromCardinality,
        toCardinality: input.toCardinality,
      }
    },

    update(
      id: string,
      input: { name: string; fromCardinality: Cardinality; toCardinality: Cardinality },
    ): void {
      transaction(db, () => {
        const found = db.prepare('SELECT id FROM category_relations WHERE id = ?').get(id)
        if (!found) throw new Error(`关联不存在：${id}`)
        const name = input.name.trim()
        if (!name) throw new Error('关联名称不能为空')
        if (!CARDINALITIES.has(input.fromCardinality)) {
          throw new Error(
            `关联基数不合法：${JSON.stringify(input.fromCardinality)}（只接受 one 或 many）`,
          )
        }
        if (!CARDINALITIES.has(input.toCardinality)) {
          throw new Error(
            `关联基数不合法：${JSON.stringify(input.toCardinality)}（只接受 one 或 many）`,
          )
        }
        if (input.fromCardinality === 'one') {
          const violating = db
            .prepare(
              `SELECT from_account_id FROM account_links
               WHERE relation_id = ?
               GROUP BY from_account_id
               HAVING COUNT(*) > 1
               LIMIT 1`,
            )
            .get(id) as { from_account_id: string } | undefined
          if (violating) throw new Error('已有账号关联了多个目标，不能改为一对一')
        }
        if (input.toCardinality === 'one') {
          const violating = db
            .prepare(
              `SELECT to_account_id FROM account_links
               WHERE relation_id = ?
               GROUP BY to_account_id
               HAVING COUNT(*) > 1
               LIMIT 1`,
            )
            .get(id) as { to_account_id: string } | undefined
          if (violating) throw new Error('已有目标账号被多个账号关联，不能改为一对一')
        }
        db.prepare(
          `UPDATE category_relations
              SET name = ?, from_cardinality = ?, to_cardinality = ?
            WHERE id = ?`,
        ).run(name, input.fromCardinality, input.toCardinality, id)
      })
    },

    remove(id: string): void {
      transaction(db, () => {
        const found = db.prepare('SELECT id FROM category_relations WHERE id = ?').get(id)
        if (!found) throw new Error(`关联不存在：${id}`)
        db.prepare('DELETE FROM account_links WHERE relation_id = ?').run(id)
        db.prepare('DELETE FROM category_relations WHERE id = ?').run(id)
      })
    },
  }

  return {
    list,
    get,
    create,
    rename,
    updateProfilePrefix,
    remove,
    fields,
    relations,
  }
}
