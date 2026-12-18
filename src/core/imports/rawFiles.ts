import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { basename, join } from 'node:path'
import { type Db, transaction } from '../db/database'

/** Any non-empty collection item id, e.g. 'jst-orders'. */
export type RawFileSource = string

export interface RawFile {
  id: string
  path: string
  sha256: string
  source: string
  period: string
  ownerType: 'account'
  ownerId: string
  batchId: string
  isCurrent: boolean
  parseStatus: 'pending' | 'done' | 'failed'
  importedAt: string
}

export interface ImportRawFileInput {
  sourceFile: string
  rawRoot: string
  source: RawFileSource
  period: string
  ownerType: 'account'
  ownerId: string
}

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/
const OWNER_TYPES = new Set<string>(['account'])

const COLUMNS =
  'id, path, sha256, source, period, owner_type, owner_id, batch_id, is_current, parse_status, imported_at'

interface RawFileRow {
  id: string
  path: string
  sha256: string
  source: string
  period: string
  owner_type: string
  owner_id: string
  batch_id: string
  is_current: number
  parse_status: string
  imported_at: string
}

function mapRow(row: RawFileRow): RawFile {
  return {
    id: row.id,
    path: row.path,
    sha256: row.sha256,
    source: row.source,
    period: row.period,
    ownerType: row.owner_type as RawFile['ownerType'],
    ownerId: row.owner_id,
    batchId: row.batch_id,
    isCurrent: Number(row.is_current) === 1,
    parseStatus: row.parse_status as RawFile['parseStatus'],
    importedAt: row.imported_at,
  }
}

/** Source and ownerId become path segments under rawRoot, so reject anything that could traverse. */
function assertSafePathSegment(value: string, field: 'source' | 'ownerId'): void {
  if (
    value === '.' ||
    value.includes('..') ||
    value.includes('/') ||
    value.includes('\\') ||
    value.includes('\0')
  ) {
    throw new Error(`Invalid ${field} "${value}": must not contain path separators or ".."`)
  }
}

export function importRawFile(
  db: Db,
  input: ImportRawFileInput,
  deps?: { now?: () => Date; newId?: () => string },
): RawFile {
  if (!PERIOD_RE.test(input.period)) {
    throw new Error(`Invalid period "${input.period}": expected YYYY-MM`)
  }
  if (!input.sourceFile) throw new Error('sourceFile is required')
  if (typeof input.ownerId !== 'string' || !input.ownerId.trim()) {
    throw new Error('ownerId is required')
  }
  if (typeof input.source !== 'string' || !input.source.trim()) {
    throw new Error('source is required')
  }
  assertSafePathSegment(input.source, 'source')
  assertSafePathSegment(input.ownerId, 'ownerId')
  if (!OWNER_TYPES.has(input.ownerType)) throw new Error(`Invalid ownerType "${input.ownerType}"`)

  const bytes = readFileSync(input.sourceFile)
  const sha256 = createHash('sha256').update(bytes).digest('hex')

  const existing = db
    .prepare(
      `SELECT ${COLUMNS} FROM raw_files
       WHERE source = ? AND period = ? AND owner_type = ? AND owner_id = ? AND sha256 = ?`,
    )
    .get(input.source, input.period, input.ownerType, input.ownerId, sha256) as RawFileRow | undefined
  if (existing) return mapRow(existing)

  const now = deps?.now?.() ?? new Date()
  const nowMs = now.getTime()
  const nowIso = now.toISOString()
  const newId = deps?.newId ?? randomUUID

  // Generate the row id up front so the dest name is unique within one millisecond.
  const rowId = newId()
  const destDir = join(input.rawRoot, input.period, input.source, `${input.ownerType}-${input.ownerId}`)
  const dest = join(destDir, `${nowMs}-${rowId.slice(0, 8)}-${basename(input.sourceFile)}`)
  mkdirSync(destDir, { recursive: true })
  copyFileSync(input.sourceFile, dest)

  try {
    transaction(db, () => {
      db.prepare(
        `UPDATE raw_files SET is_current = 0
         WHERE source = ? AND period = ? AND owner_type = ? AND owner_id = ? AND is_current = 1`,
      ).run(input.source, input.period, input.ownerType, input.ownerId)
      const batchId = newId()
      db.prepare(
        `INSERT INTO raw_files
           (id, path, sha256, source, period, owner_type, owner_id, batch_id, is_current, parse_status, imported_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'pending', ?)`,
      ).run(
        rowId,
        dest,
        sha256,
        input.source,
        input.period,
        input.ownerType,
        input.ownerId,
        batchId,
        nowIso,
      )
      return rowId
    })
  } catch (err) {
    rmSync(dest, { force: true })
    throw err
  }

  const inserted = db.prepare(`SELECT ${COLUMNS} FROM raw_files WHERE id = ?`).get(rowId) as unknown as RawFileRow
  return mapRow(inserted)
}
