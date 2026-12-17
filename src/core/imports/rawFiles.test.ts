import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { migrate, openDatabase, type Db } from '../db/database'
import { importRawFile, type RawFile } from './rawFiles'

const sha256 = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')

function listAll(db: Db): RawFile[] {
  const rows = db.prepare('SELECT * FROM raw_files ORDER BY rowid').all() as Record<string, unknown>[]
  return rows.map((r) => ({
    id: r.id as string,
    path: r.path as string,
    sha256: r.sha256 as string,
    source: r.source as string,
    period: r.period as string,
    ownerType: r.owner_type as RawFile['ownerType'],
    ownerId: r.owner_id as string,
    batchId: r.batch_id as string,
    isCurrent: r.is_current === 1,
    parseStatus: r.parse_status as RawFile['parseStatus'],
    importedAt: r.imported_at as string,
  }))
}

describe('importRawFile', () => {
  let root: string
  let rawRoot: string
  let fileA: string
  let fileB: string
  let db: Db
  let ids: string[]
  let newId: () => string
  let nowMs: number
  let base: {
    sourceFile: string
    rawRoot: string
    source: 'jst_order'
    period: string
    ownerType: 'account'
    ownerId: string
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'rawfiles-'))
    rawRoot = join(root, 'raw')
    const srcDir = join(root, 'src')
    mkdirSync(srcDir, { recursive: true })
    fileA = join(srcDir, 'a.xlsx')
    fileB = join(srcDir, 'b.xlsx')
    writeFileSync(fileA, 'content-A')
    writeFileSync(fileB, 'content-B')
    db = openDatabase(':memory:')
    migrate(db)
    ids = ['rf-1', 'batch-1', 'rf-2', 'batch-2', 'rf-3', 'batch-3', 'rf-4', 'batch-4']
    newId = () => {
      const next = ids.shift()
      if (!next) throw new Error('id sequence exhausted')
      return next
    }
    nowMs = Date.UTC(2026, 0, 15, 8, 30, 0)
    base = {
      sourceFile: fileA,
      rawRoot,
      source: 'jst_order',
      period: '2026-01',
      ownerType: 'account',
      ownerId: 'acc-1',
    }
  })

  afterEach(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })

  const deps = () => ({ now: () => new Date(nowMs), newId })

  it('first import copies the file under rawRoot and marks it current and pending', () => {
    const first = importRawFile(db, base, deps())
    const expectedDir = join(rawRoot, '2026-01', 'jst_order', 'account-acc-1')
    const expectedPath = join(expectedDir, `${nowMs}-a.xlsx`)

    expect(first.path).toBe(expectedPath)
    expect(existsSync(expectedPath)).toBe(true)
    expect(readFileSync(expectedPath, 'utf8')).toBe('content-A')
    expect(readdirSync(expectedDir)).toEqual([`${nowMs}-a.xlsx`])

    expect(first.id).toBe('rf-1')
    expect(first.batchId).toBe('batch-1')
    expect(first.sha256).toBe(sha256(fileA))
    expect(first.source).toBe('jst_order')
    expect(first.period).toBe('2026-01')
    expect(first.ownerType).toBe('account')
    expect(first.ownerId).toBe('acc-1')
    expect(first.isCurrent).toBe(true)
    expect(first.parseStatus).toBe('pending')
    expect(first.importedAt).toBe(new Date(nowMs).toISOString())

    const rows = listAll(db)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toEqual(first)
  })

  it('re-importing the same content returns the same row without copying and keeps one current', () => {
    const first = importRawFile(db, base, deps())
    const firstPath = first.path
    nowMs += 60_000
    const again = importRawFile(db, base, deps())

    expect(again).toEqual(first)
    expect(again.id).toBe(first.id)
    expect(listAll(db)).toHaveLength(1)
    expect(listAll(db).filter((f) => f.isCurrent).map((f) => f.id)).toEqual([first.id])
    const dir = join(rawRoot, '2026-01', 'jst_order', 'account-acc-1')
    expect(readdirSync(dir)).toEqual([basename(firstPath)])
  })

  it('importing a different file supersedes the previous version but keeps its row and file', () => {
    const first = importRawFile(db, base, deps())
    nowMs += 60_000
    const second = importRawFile(db, { ...base, sourceFile: fileB }, deps())

    expect(second.id).toBe('rf-2')
    expect(second.isCurrent).toBe(true)
    expect(second.sha256).toBe(sha256(fileB))
    expect(second.path).toBe(join(rawRoot, '2026-01', 'jst_order', 'account-acc-1', `${nowMs}-b.xlsx`))
    expect(existsSync(second.path)).toBe(true)

    const rows = listAll(db)
    expect(rows).toHaveLength(2)
    const oldRow = rows.find((r) => r.id === first.id)!
    expect(oldRow.isCurrent).toBe(false)
    expect(oldRow.path).toBe(first.path)
    expect(existsSync(first.path)).toBe(true)
    expect(readFileSync(first.path, 'utf8')).toBe('content-A')
    expect(rows.filter((f) => f.isCurrent).map((f) => f.id)).toEqual([second.id])
  })

  it('re-importing an old file returns its old row and does not change the current version', () => {
    const first = importRawFile(db, base, deps())
    nowMs += 60_000
    const second = importRawFile(db, { ...base, sourceFile: fileB }, deps())
    nowMs += 60_000
    const oldAgain = importRawFile(db, base, deps())

    expect(oldAgain.id).toBe(first.id)
    expect(oldAgain.isCurrent).toBe(false)
    expect(oldAgain.path).toBe(first.path)
    expect(listAll(db)).toHaveLength(2)
    expect(listAll(db).filter((f) => f.isCurrent).map((f) => f.id)).toEqual([second.id])
    expect(listAll(db).find((f) => f.id === second.id)!.isCurrent).toBe(true)
    const dir = join(rawRoot, '2026-01', 'jst_order', 'account-acc-1')
    expect(readdirSync(dir)).toHaveLength(2)
  })

  it('keeps versions separate per import scope', () => {
    const first = importRawFile(db, base, deps())
    const otherOwner = importRawFile(db, { ...base, ownerId: 'acc-2' }, deps())
    expect(otherOwner.isCurrent).toBe(true)
    expect(otherOwner.path).toBe(join(rawRoot, '2026-01', 'jst_order', 'account-acc-2', `${nowMs}-a.xlsx`))
    expect(listAll(db).filter((f) => f.isCurrent).map((f) => f.id)).toEqual([first.id, otherOwner.id])
  })

  it.each(['2026-13', '2026-1', '2026-00', '202601', ''])(
    'rejects invalid period %j before touching the filesystem',
    (period) => {
      expect(() =>
        importRawFile(
          db,
          { ...base, sourceFile: join(root, 'does-not-exist.xlsx'), period },
          deps(),
        ),
      ).toThrow(/period/i)
      expect(listAll(db)).toHaveLength(0)
      expect(existsSync(rawRoot)).toBe(false)
    },
  )

  it('throws when the source file does not exist', () => {
    const missing = join(root, 'missing.xlsx')
    expect(() => importRawFile(db, { ...base, sourceFile: missing }, deps())).toThrow()
    expect(listAll(db)).toHaveLength(0)
    expect(existsSync(rawRoot)).toBe(false)
  })

  it('rejects empty sourceFile/ownerId and invalid source/ownerType', () => {
    expect(() => importRawFile(db, { ...base, sourceFile: '' }, deps())).toThrow(/sourceFile/i)
    expect(() => importRawFile(db, { ...base, ownerId: '' }, deps())).toThrow(/ownerId/i)
    expect(() =>
      importRawFile(db, { ...base, source: 'other' as typeof base.source }, deps()),
    ).toThrow(/source/i)
    expect(() =>
      importRawFile(db, { ...base, ownerType: 'other' as typeof base.ownerType }, deps()),
    ).toThrow(/ownerType/i)
    expect(listAll(db)).toHaveLength(0)
  })

  it('removes the copied file if the database write fails', () => {
    db.exec("CREATE TRIGGER fail_raw_files BEFORE INSERT ON raw_files BEGIN SELECT RAISE(ABORT, 'boom'); END")
    expect(() => importRawFile(db, base, deps())).toThrow(/boom/)
    expect(listAll(db)).toHaveLength(0)
    const dir = join(rawRoot, '2026-01', 'jst_order', 'account-acc-1')
    expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([])
  })

  it('keeps the original basename for paths outside cwd and deterministic timestamps', () => {
    const first = importRawFile(db, base, deps())
    expect(basename(first.path)).toBe(`${nowMs}-a.xlsx`)
  })
})
