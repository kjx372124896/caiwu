import { randomUUID } from 'node:crypto'
import { type Db, transaction } from '../db/database'
import { WPS_ACCOUNT_ID } from './wpsConstants'

export interface WpsSpreadsheet {
  id: string
  accountId: string
  storeAccountId: string
  url: string
  remark: string
  sortOrder: number
  createdAt: string
  updatedAt: string
}

export interface WpsSpreadsheetEntry {
  id?: string
  storeAccountId: string
  url: string
  remark?: string
}

export interface WpsSpreadsheetService {
  list(filter?: { accountId?: string }): WpsSpreadsheet[]
  replaceForAccount(accountId: string, entries: WpsSpreadsheetEntry[]): WpsSpreadsheet[]
}

interface Row {
  id: string
  account_id: string
  store_account_id: string
  url: string
  remark: string
  sort_order: number
  created_at: string
  updated_at: string
}

const COLUMNS = 'id, account_id, store_account_id, url, remark, sort_order, created_at, updated_at'

function mapRow(row: Row): WpsSpreadsheet {
  return {
    id: row.id,
    accountId: row.account_id,
    storeAccountId: row.store_account_id,
    url: row.url,
    remark: row.remark ?? '',
    sortOrder: Number(row.sort_order),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function validateWpsSpreadsheetUrl(raw: string): string {
  const url = typeof raw === 'string' ? raw.trim() : ''
  try {
    const parsed = new URL(url)
    const host = parsed.hostname.toLowerCase()
    if (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (host === 'kdocs.cn' || host.endsWith('.kdocs.cn'))
    ) {
      return url
    }
  } catch {
    // Fall through to the same validation error.
  }
  throw new Error('在线表格链接必须是金山文档（kdocs.cn）的 http:// 或 https:// 地址')
}

export function createWpsSpreadsheetService(
  db: Db,
  deps?: { now?: () => Date; newId?: () => string },
): WpsSpreadsheetService {
  const now = deps?.now ?? (() => new Date())
  const newId = deps?.newId ?? randomUUID

  const list: WpsSpreadsheetService['list'] = (filter) => {
    const rows = (
      filter?.accountId === undefined
        ? db.prepare(`SELECT ${COLUMNS} FROM wps_spreadsheets ORDER BY sort_order, rowid`).all()
        : db
            .prepare(`SELECT ${COLUMNS} FROM wps_spreadsheets WHERE account_id = ? ORDER BY sort_order, rowid`)
            .all(filter.accountId)
    ) as unknown as Row[]
    return rows.map(mapRow)
  }

  const replaceForAccount: WpsSpreadsheetService['replaceForAccount'] = (accountId, entries) => {
    const ts = now().toISOString()
    return transaction(db, () => {
      const account = db
        .prepare('SELECT id FROM accounts WHERE id = ?')
        .get(accountId) as { id: string } | undefined
      if (!account || accountId !== WPS_ACCOUNT_ID) {
        throw new Error('WPS 账号不存在或不是内置 WPS 账号')
      }
      const existing = list({ accountId })
      const existingById = new Map(existing.map((row) => [row.id, row]))
      const storeIds = new Set<string>()
      const urls = new Set<string>()
      const seenIds = new Set<string>()
      const cleaned = entries.map((entry) => {
        const storeAccountId = String(entry.storeAccountId ?? '').trim()
        const store = db
          .prepare(
            `SELECT a.id AS id, a.category_id AS category_id
               FROM accounts a
               JOIN account_categories c ON c.id = a.category_id
              WHERE a.id = ? AND (c.id = 'builtin-category-store' OR c.name = '店铺账号')`,
          )
          .get(storeAccountId) as { id: string; category_id: string } | undefined
        if (!store) {
          throw new Error(`店铺账号不存在或不是店铺账号分类：${storeAccountId}`)
        }
        if (storeIds.has(storeAccountId)) throw new Error('店铺已绑定在线表格')
        storeIds.add(storeAccountId)
        const url = validateWpsSpreadsheetUrl(entry.url)
        if (urls.has(url)) throw new Error('在线表格已绑定')
        urls.add(url)
        const remark = typeof entry.remark === 'string' ? entry.remark.trim() : ''
        const id = entry.id?.trim()
        if (id) {
          if (!existingById.has(id)) throw new Error(`在线表格不存在：${id}`)
          if (seenIds.has(id)) throw new Error(`在线表格重复：${id}`)
          seenIds.add(id)
        }
        return { entryId: id || undefined, storeAccountId, url, remark }
      })

      const keptIds = new Set(cleaned.map((entry) => entry.entryId).filter((id): id is string => Boolean(id)))
      for (const row of existing) {
        if (!keptIds.has(row.id)) {
          db.prepare('DELETE FROM wps_spreadsheets WHERE id = ?').run(row.id)
        }
      }
      const insert = db.prepare(
        `INSERT INTO wps_spreadsheets
           (id, account_id, store_account_id, url, remark, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      const update = db.prepare(
        `UPDATE wps_spreadsheets SET store_account_id = ?, url = ?, remark = ?, sort_order = ?, updated_at = ? WHERE id = ?`,
      )
      cleaned.forEach((entry, index) => {
        if (entry.entryId) {
          update.run(entry.storeAccountId, entry.url, entry.remark, index + 1, ts, entry.entryId)
        } else {
          insert.run(newId(), accountId, entry.storeAccountId, entry.url, entry.remark, index + 1, ts, ts)
        }
      })
      return list({ accountId })
    })
  }

  return { list, replaceForAccount }
}
