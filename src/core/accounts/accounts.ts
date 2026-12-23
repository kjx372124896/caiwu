import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { ProfileBrowser } from '../profiles/profileBrowser'
import { type Db, transaction } from '../db/database'
import { createProfileDir, MAX_PROFILE_DIR_NAME_LENGTH, profileDirName, removeProfileDir } from '../profiles/dirs'
import { EgoCliError, type EgoCli } from '../profiles/egoCli'
import {
  builtinLoginUrlForCategoryName,
  isBuiltinLoginCategoryName,
  resolveAccountLoginUrl,
} from './loginDefaults'
import {
  WPS_ACCOUNT_ID,
  WPS_CATEGORY_ID,
  WPS_CATEGORY_NAME,
} from './wpsConstants'

export type LoginStatus = 'pending_login' | 'ready' | 'expired'

export interface Account {
  id: string
  categoryId: string
  name: string
  profileDirName: string
  defaultLoginUrl: string
  loginStatus: LoginStatus
  note: string
  createdAt: string
  updatedAt: string
  fields: Record<string, string>
  links: Record<string, string[]>
}

export type CreateAccountInput = (
  | { categoryId: string; categoryName?: never }
  | { categoryName: string; categoryId?: never }
) & {
  name: string
  fields?: Record<string, string>
  links?: Record<string, string[]>
}

export interface AccountService {
  list(filter?: { categoryId?: string }): Account[]
  get(id: string): Account
  create(input: CreateAccountInput): Promise<Account>
  rename(id: string, name: string): void
  setDefaultLoginUrl(id: string, url: string): void
  updateFields(id: string, fields: Record<string, string>): void
  setLinks(accountId: string, relationId: string, toAccountIds: string[]): void
  refreshLoginStatus(id: string): Promise<LoginStatus>
  openEnv(id: string): Promise<void>
  remove(id: string): Promise<void>
}

interface AccountRow {
  id: string
  category_id: string
  name: string
  profile_dir_name: string
  default_login_url: string
  login_status: string
  note: string
  created_at: string
  updated_at: string
}

interface FieldValueRow {
  account_id: string
  key: string
  value: string
}

interface LinkRow {
  relation_id: string
  from_account_id: string
  to_account_id: string
}

interface RelationRow {
  id: string
  name: string
  from_category_id: string
  to_category_id: string
  from_cardinality: string
  to_cardinality: string
}

interface AccountRefRow {
  id: string
  name: string
  category_id: string
}

const ACCOUNT_COLUMNS =
  'a.id AS id, a.category_id AS category_id, a.name AS name, a.profile_dir_name AS profile_dir_name, ' +
  'a.default_login_url AS default_login_url, a.login_status AS login_status, ' +
  'a.note AS note, a.created_at AS created_at, a.updated_at AS updated_at'

const ACCOUNT_SELECT = `
SELECT ${ACCOUNT_COLUMNS}
FROM accounts a
JOIN account_categories c ON c.id = a.category_id
`

function mapAccount(row: AccountRow): Omit<Account, 'fields' | 'links'> {
  return {
    id: row.id,
    categoryId: row.category_id,
    name: row.name,
    profileDirName: row.profile_dir_name,
    defaultLoginUrl: row.default_login_url ?? '',
    loginStatus: row.login_status as LoginStatus,
    note: row.note ?? '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function createAccountService(
  db: Db,
  deps: {
    profileRoot: () => string
    ego: EgoCli
    profileBrowser: ProfileBrowser
    hasCollectedData?: (accountId: string) => Promise<boolean>
    now?: () => Date
    newId?: () => string
  },
): AccountService {
  const now = deps.now ?? (() => new Date())
  const newId = deps.newId ?? randomUUID

  /** Deletes an account together with the rows that reference it (caller handles protection checks). */
  const deleteAccountRows = (id: string): void => {
    db.prepare('DELETE FROM account_links WHERE from_account_id = ? OR to_account_id = ?').run(id, id)
    db.prepare('DELETE FROM account_field_values WHERE account_id = ?').run(id)
    db.prepare('DELETE FROM accounts WHERE id = ?').run(id)
  }

  const requireAccount = (id: string): AccountRow => {
    const row = db
      .prepare(`SELECT ${ACCOUNT_COLUMNS} FROM accounts a WHERE a.id = ?`)
      .get(id) as unknown as AccountRow | undefined
    if (!row) throw new Error(`账号不存在：${id}`)
    return row
  }

  /** Batch-loads field values and links for the given rows (avoids N+1). */
  const hydrate = (rows: AccountRow[]): Account[] => {
    if (rows.length === 0) return []
    const ids = new Set(rows.map((r) => r.id))
    const fieldsByAccount: Record<string, Record<string, string>> = {}
    for (const id of ids) fieldsByAccount[id] = {}

    const fieldRows = db
      .prepare(
        `SELECT v.account_id AS account_id, f.key AS key, v.value AS value
         FROM account_field_values v
         JOIN category_fields f ON f.id = v.field_id
         WHERE v.value <> ''
         ORDER BY f.sort_order, f.key`,
      )
      .all() as unknown as FieldValueRow[]
    for (const fr of fieldRows) {
      if (ids.has(fr.account_id)) fieldsByAccount[fr.account_id][fr.key] = fr.value
    }

    const linksByAccount: Record<string, Record<string, string[]>> = {}
    const linkRows = db
      .prepare(
        `SELECT relation_id, from_account_id, to_account_id
         FROM account_links
         ORDER BY rowid`,
      )
      .all() as unknown as LinkRow[]
    for (const lr of linkRows) {
      if (!ids.has(lr.from_account_id)) continue
      const bucket = (linksByAccount[lr.from_account_id] ??= {})
      ;(bucket[lr.relation_id] ??= []).push(lr.to_account_id)
    }

    return rows.map((row) => ({
      ...mapAccount(row),
      fields: fieldsByAccount[row.id],
      links: linksByAccount[row.id] ?? {},
    }))
  }

  const list = (filter?: { categoryId?: string }): Account[] => {
    const rows = (
      filter?.categoryId === undefined
        ? db
            .prepare(`${ACCOUNT_SELECT} ORDER BY c.sort_order, a.name, a.id`)
            .all()
        : db
            .prepare(`${ACCOUNT_SELECT} WHERE a.category_id = ? ORDER BY c.sort_order, a.name, a.id`)
            .all(filter.categoryId)
    ) as unknown as AccountRow[]
    return hydrate(rows)
  }

  const get = (id: string): Account => {
    const row = db.prepare(`${ACCOUNT_SELECT} WHERE a.id = ?`).get(id) as unknown as
      | AccountRow
      | undefined
    if (!row) throw new Error(`账号不存在：${id}`)
    return hydrate([row])[0]
  }

  /** Validates field values against the category's fields; returns non-empty values paired with field ids. */
  const cleanFields = (
    categoryId: string,
    fields: Record<string, string>,
  ): Array<{ fieldId: string; value: string }> => {
    const defs = db
      .prepare('SELECT id, key FROM category_fields WHERE category_id = ?')
      .all(categoryId) as unknown as Array<{ id: string; key: string }>
    const idByKey = new Map(defs.map((d) => [d.key, d.id]))
    const values: Array<{ fieldId: string; value: string }> = []
    for (const [key, raw] of Object.entries(fields)) {
      const fieldId = idByKey.get(key)
      if (!fieldId) throw new Error(`未知字段：${key}`)
      if (typeof raw !== 'string') throw new Error(`字段值必须为文本：${key}`)
      const value = raw.trim()
      if (value !== '') values.push({ fieldId, value })
    }
    return values
  }

  const validateLinks = (
    categoryId: string,
    links: Record<string, string[]>,
    selfId?: string,
  ): void => {
    for (const [relationId, rawTargets] of Object.entries(links)) {
      const relation = db
        .prepare(
          `SELECT id, name, from_category_id, to_category_id, from_cardinality, to_cardinality
           FROM category_relations WHERE id = ?`,
        )
        .get(relationId) as unknown as RelationRow | undefined
      if (!relation) throw new Error(`关联不存在：${relationId}`)
      if (relation.from_category_id !== categoryId) {
        throw new Error(`关联「${relation.name}」不适用于该分类`)
      }
      const targets = [...new Set(rawTargets)]
      if (relation.from_cardinality === 'one' && targets.length > 1) {
        throw new Error(`关联「${relation.name}」最多只能选择 1 个目标账号`)
      }
      for (const targetId of targets) {
        const target = db
          .prepare('SELECT id, name, category_id FROM accounts WHERE id = ?')
          .get(targetId) as unknown as AccountRefRow | undefined
        if (!target || target.category_id !== relation.to_category_id) {
          throw new Error(`关联目标不属于该关联要求的分类：${targetId}`)
        }
        if (relation.to_cardinality === 'one') {
          const occupied = db
            .prepare(
              `SELECT a.name AS occupier
               FROM account_links l
               JOIN accounts a ON a.id = l.from_account_id
               WHERE l.relation_id = ? AND l.to_account_id = ? AND l.from_account_id <> ?
               LIMIT 1`,
            )
            .get(relationId, targetId, selfId ?? '') as unknown as { occupier: string } | undefined
          if (occupied) {
            throw new Error(`目标账号「${target.name}」已被账号「${occupied.occupier}」关联`)
          }
        }
      }
    }
  }

  const insertLinks = (fromAccountId: string, links: Record<string, string[]>): void => {
    const stmt = db.prepare(
      'INSERT INTO account_links (relation_id, from_account_id, to_account_id) VALUES (?, ?, ?)',
    )
    for (const [relationId, targets] of Object.entries(links)) {
      for (const targetId of new Set(targets)) stmt.run(relationId, fromAccountId, targetId)
    }
  }

  async function create(input: CreateAccountInput): Promise<Account> {
    const name = input.name.trim()
    if (!name) throw new Error('账号名称不能为空')
    const categoryName = input.categoryName?.trim()
    if (input.categoryName !== undefined && !categoryName) throw new Error('分类名称不能为空')
    const existingCategory = (categoryName !== undefined
      ? db.prepare('SELECT id, name, profile_prefix FROM account_categories WHERE name = ?').get(categoryName)
      : db.prepare('SELECT id, name, profile_prefix FROM account_categories WHERE id = ?').get(input.categoryId!)
    ) as unknown as { id: string; name: string; profile_prefix: string } | undefined
    if (!existingCategory && categoryName === undefined) throw new Error(`分类不存在：${input.categoryId}`)
    if (
      existingCategory?.id === WPS_CATEGORY_ID ||
      existingCategory?.name === WPS_CATEGORY_NAME ||
      categoryName === WPS_CATEGORY_NAME
    ) {
      throw new Error('WPS 分类下不能新增账号，只能新增在线表格')
    }
    const category = existingCategory ?? { id: randomUUID(), name: categoryName!, profile_prefix: 'acct' }
    const fieldValues = cleanFields(category.id, input.fields ?? {})
    const links = input.links ?? {}
    validateLinks(category.id, links)

    const id = newId()
    const baseDir = profileDirName(category.name, name)
    const root = deps.profileRoot()
    const takenDirs = new Set(
      (db.prepare('SELECT profile_dir_name AS name FROM accounts').all() as unknown as { name: string }[])
        .map((row) => row.name.toLowerCase()),
    )
    if (takenDirs.has(baseDir.toLowerCase())) {
      throw new Error(`账号已存在：${category.name}${name}`)
    }

    // An existing EGO profile in the shared User Data root is reused instead of creating a duplicate.
    let reusedProfiles: Awaited<ReturnType<EgoCli['listProfiles']>> | null = null
    let reused = false
    if (existsSync(join(root, baseDir))) {
      try {
        const profiles = await deps.ego.listProfiles()
        if (Array.isArray(profiles)) {
          reusedProfiles = profiles
          reused = profiles.some((p) => p.id === baseDir)
        }
      } catch (err) {
        if (!(err instanceof EgoCliError)) throw err
      }
    }

    let dir = baseDir
    if (!reused) {
      for (let index = 2; takenDirs.has(dir.toLowerCase()) || existsSync(join(root, dir)); index++) {
        const suffix = ` (${index})`
        const prefix = baseDir.slice(0, MAX_PROFILE_DIR_NAME_LENGTH - suffix.length).replace(/[ .]+$/g, '')
        dir = `${prefix}${suffix}`
      }
      // Throws (e.g. directory already exists) before anything is written to the database;
      // a pre-existing directory must never be cleaned up.
      createProfileDir(root, dir)
    }
    const created = now().toISOString()

    try {
      transaction(db, () => {
        if (!existingCategory) {
          // Keep automatic category creation and account insertion in the same transaction.
          db.prepare(
            `INSERT INTO account_categories (id, name, profile_prefix, sort_order, created_at, updated_at)
             SELECT ?, ?, ?, COALESCE(MAX(sort_order), 0) + 1, ?, ? FROM account_categories`,
          ).run(category.id, categoryName!, category.profile_prefix, created, created)
        }
        const defaultLoginUrl = builtinLoginUrlForCategoryName(category.name) ?? ''
        db.prepare(
          `INSERT INTO accounts (id, category_id, name, profile_dir_name, default_login_url, login_status, note, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'pending_login', '', ?, ?)`,
        ).run(id, category.id, name, dir, defaultLoginUrl, created, created)
        const insertValue = db.prepare(
          'INSERT INTO account_field_values (account_id, field_id, value) VALUES (?, ?, ?)',
        )
        for (const v of fieldValues) insertValue.run(id, v.fieldId, v.value)
        insertLinks(id, links)
      })

      if (reused) {
        // The EGO profile already exists; mark it ready from the profile list we just read.
        if (reusedProfiles?.some((p) => p.id === dir)) {
          db.prepare("UPDATE accounts SET login_status = 'ready' WHERE id = ?").run(id)
        }
      } else {
        // Initialize this profile inside the existing shared EGO User Data root.
        await deps.profileBrowser.openProfile(root, dir, { displayName: `${category.name}${name}` })

        // Registration is separate from website login; this is only a readiness probe.
        try {
          const profiles = await deps.ego.listProfiles()
          if (Array.isArray(profiles) && profiles.some((p) => p.id === dir)) {
            db.prepare("UPDATE accounts SET login_status = 'ready' WHERE id = ?").run(id)
          }
        } catch (err) {
          if (!(err instanceof EgoCliError)) throw err
        }
      }

      return get(id)
    } catch (err) {
      // Best-effort cleanup of both sides so no half-created account remains.
      if (!reused) {
        try {
          // Never remove browser-written data from a profile that may already be open.
          if (readdirSync(join(root, dir)).length === 0) removeProfileDir(root, dir)
        } catch {
          // Keep the original error.
        }
      }
      try {
        deleteAccountRows(id)
        if (!existingCategory) {
          db.prepare(
            `DELETE FROM account_categories WHERE id = ?
             AND NOT EXISTS (SELECT 1 FROM accounts WHERE category_id = ?)`,
          ).run(category.id, category.id)
        }
      } catch {
        // Keep the original error.
      }
      throw err
    }
  }

  const assertNotBuiltinWpsAccount = (id: string, action: string): void => {
    requireAccount(id)
    if (id === WPS_ACCOUNT_ID) throw new Error(`内置 WPS 账号不能${action}`)
  }

  const rename = (id: string, rawName: string): void => {
    const name = rawName.trim()
    if (!name) throw new Error('账号名称不能为空')
    assertNotBuiltinWpsAccount(id, '改名')
    db.prepare('UPDATE accounts SET name = ?, updated_at = ? WHERE id = ?').run(
      name,
      now().toISOString(),
      id,
    )
  }

  const cleanDefaultLoginUrl = (raw: string): string => {
    const url = raw.trim()
    if (!url) return ''
    try {
      const parsed = new URL(url)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return url
    } catch {
      // Report the same validation error for malformed and unsupported URLs.
    }
    throw new Error('默认登录页必须是 http:// 或 https:// 开头的有效网址')
  }

  const setDefaultLoginUrl = (id: string, rawUrl: string): void => {
    assertNotBuiltinWpsAccount(id, '修改默认登录页')
    const account = requireAccount(id)
    const category = db
      .prepare('SELECT name FROM account_categories WHERE id = ?')
      .get(account.category_id) as { name: string } | undefined
    if (category && isBuiltinLoginCategoryName(category.name)) {
      throw new Error('内置分类账号的默认登录页由系统提供，不能修改')
    }
    const defaultLoginUrl = cleanDefaultLoginUrl(rawUrl)
    db.prepare('UPDATE accounts SET default_login_url = ?, updated_at = ? WHERE id = ?').run(
      defaultLoginUrl,
      now().toISOString(),
      id,
    )
  }

  const updateFields = (id: string, fields: Record<string, string>): void => {
    const account = requireAccount(id)
    const values = cleanFields(account.category_id, fields)
    const ts = now().toISOString()
    transaction(db, () => {
      db.prepare('DELETE FROM account_field_values WHERE account_id = ?').run(id)
      const insertValue = db.prepare(
        'INSERT INTO account_field_values (account_id, field_id, value) VALUES (?, ?, ?)',
      )
      for (const v of values) insertValue.run(id, v.fieldId, v.value)
      db.prepare('UPDATE accounts SET updated_at = ? WHERE id = ?').run(ts, id)
    })
  }

  const setLinks = (accountId: string, relationId: string, toAccountIds: string[]): void => {
    const account = requireAccount(accountId)
    validateLinks(account.category_id, { [relationId]: toAccountIds }, accountId)
    const ts = now().toISOString()
    transaction(db, () => {
      db.prepare('DELETE FROM account_links WHERE relation_id = ? AND from_account_id = ?').run(
        relationId,
        accountId,
      )
      insertLinks(accountId, { [relationId]: toAccountIds })
      db.prepare('UPDATE accounts SET updated_at = ? WHERE id = ?').run(ts, accountId)
    })
  }

  async function refreshLoginStatus(id: string): Promise<LoginStatus> {
    const account = requireAccount(id)
    // EgoCliError (and any other failure) propagates to the caller; stored status stays untouched.
    const profiles = await deps.ego.listProfiles()
    const status: LoginStatus =
      Array.isArray(profiles) && profiles.some((p) => p.id === account.profile_dir_name)
        ? 'ready'
        : 'pending_login'
    db.prepare('UPDATE accounts SET login_status = ?, updated_at = ? WHERE id = ?').run(
      status,
      now().toISOString(),
      id,
    )
    return status
  }

  const openEnv = async (id: string): Promise<void> => {
    const account = requireAccount(id)
    if (id === WPS_ACCOUNT_ID) {
      const root = deps.profileRoot()
      if (!existsSync(join(root, account.profile_dir_name))) {
        createProfileDir(root, account.profile_dir_name)
      }
    }
    const category = db
      .prepare('SELECT name FROM account_categories WHERE id = ?')
      .get(account.category_id) as { name: string } | undefined
    const loginUrl = resolveAccountLoginUrl(category?.name ?? '', account.default_login_url)
    if (loginUrl) {
      await deps.profileBrowser.openProfile(deps.profileRoot(), account.profile_dir_name, {
        startUrl: loginUrl,
      })
      return
    }
    await deps.profileBrowser.openProfile(deps.profileRoot(), account.profile_dir_name)
  }

  const remove = async (id: string): Promise<void> => {
    const account = requireAccount(id)
    if (id === WPS_ACCOUNT_ID) throw new Error('内置 WPS 账号不能删除')

    const wpsBinding = db
      .prepare('SELECT id FROM wps_spreadsheets WHERE store_account_id = ? LIMIT 1')
      .get(id) as { id: string } | undefined
    if (wpsBinding) throw new Error('账号仍被 WPS 在线表格绑定，请先解除绑定')

    const bindings = db
      .prepare('SELECT item_id, account_ids_json FROM collection_bindings')
      .all() as unknown as Array<{ item_id: string; account_ids_json: string }>
    const boundItems: string[] = []
    for (const binding of bindings) {
      try {
        const parsed: unknown = JSON.parse(binding.account_ids_json)
        if (Array.isArray(parsed) && parsed.includes(id)) boundItems.push(binding.item_id)
      } catch {
        // Malformed payloads cannot reference the account.
      }
    }
    if (boundItems.length > 0) throw new Error(`账号仍被采集项勾选：${boundItems.join('、')}`)

    if (deps.hasCollectedData && (await deps.hasCollectedData(id))) {
      throw new Error('账号已有采集数据，不能删除')
    }

    await deps.profileBrowser.removeProfile(deps.profileRoot(), account.profile_dir_name)
    transaction(db, () => {
      deleteAccountRows(id)
    })
  }

  return {
    list,
    get,
    create,
    rename,
    setDefaultLoginUrl,
    updateFields,
    setLinks,
    refreshLoginStatus,
    openEnv,
    remove,
  }
}
