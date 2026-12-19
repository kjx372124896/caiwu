import type { Db } from '../db/database'
import {
  WPS_ACCOUNT_ID,
  WPS_ACCOUNT_NAME,
  WPS_CATEGORY_ID,
  WPS_CATEGORY_NAME,
  WPS_LOGIN_URL,
  WPS_PROFILE_DIR_NAME,
} from './wpsConstants'

/** Ensures the fixed built-in WPS login account exists. Never touches an existing account row. */
export function ensureBuiltInWpsAccount(db: Db, deps?: { now?: () => Date }): void {
  const existing = db.prepare('SELECT id FROM accounts WHERE id = ?').get(WPS_ACCOUNT_ID)
  if (existing) return

  const category = db
    .prepare('SELECT id FROM account_categories WHERE id = ? OR name = ?')
    .get(WPS_CATEGORY_ID, WPS_CATEGORY_NAME) as { id: string } | undefined
  if (!category) throw new Error(`分类不存在：${WPS_CATEGORY_NAME}`)

  const takenDirs = new Set(
    (db.prepare('SELECT profile_dir_name AS name FROM accounts').all() as unknown as { name: string }[])
      .map((row) => row.name.toLowerCase()),
  )
  let dir = WPS_PROFILE_DIR_NAME
  if (takenDirs.has(dir.toLowerCase())) {
    let index = 2
    while (takenDirs.has(`${WPS_PROFILE_DIR_NAME} (${index})`.toLowerCase())) index++
    dir = `${WPS_PROFILE_DIR_NAME} (${index})`
  }
  const ts = (deps?.now ?? (() => new Date()))().toISOString()
  db.prepare(
    `INSERT INTO accounts
       (id, category_id, name, profile_dir_name, default_login_url, login_status, note, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'pending_login', '', ?, ?)`,
  ).run(WPS_ACCOUNT_ID, category.id, WPS_ACCOUNT_NAME, dir, WPS_LOGIN_URL, ts, ts)
}
