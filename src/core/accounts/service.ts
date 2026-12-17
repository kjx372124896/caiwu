import { randomUUID } from 'node:crypto'
import type { Db } from '../db/database'
import { createProfileDir, profileDirName, removeProfileDir } from '../profiles/dirs'
import { EgoCliError, type EgoCli } from '../profiles/egoCli'
import type { AccountTypeRegistry } from './registry'

export type LoginStatus = 'pending_login' | 'ready' | 'expired'

export interface Account {
  id: string
  type: string
  name: string
  fields: Record<string, string>
  profileDir: string
  profileId: string | null
  loginStatus: LoginStatus
  lastUsedAt: string | null
  archivedAt: string | null
  createdAt: string
}

export interface AccountService {
  create(input: { type: string; name: string; fields?: Record<string, string> }): Promise<Account>
  list(opts?: { includeArchived?: boolean }): Account[]
  get(id: string): Account
  rename(id: string, name: string): void
  archive(id: string): void
  remove(id: string, opts?: { deleteDir?: boolean }): void
}

interface AccountRow {
  id: string
  type: string
  name: string
  fields_json: string
  profile_dir: string
  profile_id: string | null
  login_status: string
  last_used_at: string | null
  archived_at: string | null
  created_at: string
}

function rowToAccount(row: AccountRow): Account {
  return {
    id: row.id,
    type: row.type,
    name: row.name,
    fields: JSON.parse(row.fields_json) as Record<string, string>,
    profileDir: row.profile_dir,
    profileId: row.profile_id ?? null,
    loginStatus: row.login_status as LoginStatus,
    lastUsedAt: row.last_used_at ?? null,
    archivedAt: row.archived_at ?? null,
    createdAt: row.created_at
  }
}

export function createAccountService(
  db: Db,
  deps: {
    registry: AccountTypeRegistry
    profileRoot: () => string
    ego: EgoCli
    now?: () => Date
    newId?: () => string
  }
): AccountService {
  const now = deps.now ?? (() => new Date())
  const newId = deps.newId ?? randomUUID

  const get = (id: string): Account => {
    const row = db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as AccountRow | undefined
    if (!row) throw new Error(`Account not found: ${id}`)
    return rowToAccount(row)
  }

  return {
    async create(input) {
      const name = input.name.trim()
      if (!name) throw new Error('name is required')
      const fields = deps.registry.validateFields(input.type, input.fields ?? {})
      const def = deps.registry.get(input.type)
      const id = newId()
      const root = deps.profileRoot()
      const dir = profileDirName(def.profilePrefix, name, id)

      // Throws (e.g. dir exists) before any DB row is written.
      createProfileDir(root, dir)

      db.prepare(
        `INSERT INTO accounts (id, type, name, fields_json, profile_dir, login_status, created_at)
         VALUES (?, ?, ?, ?, ?, 'pending_login', ?)`
      ).run(id, input.type, name, JSON.stringify(fields), dir, now().toISOString())

      try {
        try {
          const profiles = await deps.ego.listProfiles()
          const hit = profiles.find((p) => p.id === dir)
          if (hit) {
            db.prepare(`UPDATE accounts SET profile_id = ?, login_status = 'ready' WHERE id = ?`).run(
              hit.id,
              id
            )
          }
        } catch (err) {
          if (!(err instanceof EgoCliError)) throw err
        }
        return get(id)
      } catch (err) {
        // Best-effort cleanup of both sides so no half-created account remains.
        try {
          removeProfileDir(root, dir)
        } catch {
          // Keep the original error.
        }
        try {
          db.prepare('DELETE FROM accounts WHERE id = ?').run(id)
        } catch {
          // Keep the original error.
        }
        throw err
      }
    },

    list(opts) {
      const sql = opts?.includeArchived
        ? 'SELECT * FROM accounts ORDER BY created_at, id'
        : 'SELECT * FROM accounts WHERE archived_at IS NULL ORDER BY created_at, id'
      const rows = db.prepare(sql).all() as unknown as AccountRow[]
      return rows.map(rowToAccount)
    },

    get,

    rename(id, name) {
      const trimmed = name.trim()
      if (!trimmed) throw new Error('name is required')
      get(id)
      db.prepare('UPDATE accounts SET name = ? WHERE id = ?').run(trimmed, id)
    },

    archive(id) {
      get(id)
      db.prepare('UPDATE accounts SET archived_at = ? WHERE id = ?').run(now().toISOString(), id)
    },

    remove(id, opts) {
      const acc = get(id)
      if (opts?.deleteDir) removeProfileDir(deps.profileRoot(), acc.profileDir)
      db.prepare('DELETE FROM accounts WHERE id = ?').run(id)
    }
  }
}
