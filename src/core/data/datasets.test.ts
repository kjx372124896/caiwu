import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeCollectionRows } from '../collection/tables'
import { type Db, migrate, openDatabase } from '../db/database'
import {
  getRawFilePath,
  listCollectionDatasets,
  listRawFiles,
  queryDataset,
  type DatasetDef,
} from './datasets'

const T0 = '2026-01-01T00:00:00.000Z'
const NOW = '2026-12-18T10:00:00.000Z'

interface RawSeed {
  id: string
  ownerId?: string
  source?: string
  period?: string
  isCurrent?: boolean
  importedAt?: string
  path?: string
  sha256?: string
  batchId?: string
  parseStatus?: string
}

function seedRawFile(db: Db, seed: RawSeed): void {
  db.prepare(
    `INSERT INTO raw_files
       (id, path, sha256, source, period, owner_type, owner_id, batch_id, is_current, parse_status, imported_at)
     VALUES (?, ?, ?, ?, ?, 'account', ?, ?, ?, ?, ?)`,
  ).run(
    seed.id,
    seed.path ?? `C:/raw/${seed.id}.json`,
    seed.sha256 ?? `sha-${seed.id}`,
    seed.source ?? 'jst-orders',
    seed.period ?? '2026-11',
    seed.ownerId ?? 'acc-1',
    seed.batchId ?? `batch-${seed.id}`,
    seed.isCurrent === false ? 0 : 1,
    seed.parseStatus ?? 'done',
    seed.importedAt ?? '2026-11-01T00:00:00.000Z',
  )
}

function seedAccount(db: Db, id: string, name: string): void {
  db.prepare(
    `INSERT INTO accounts (id, category_id, name, profile_dir_name, login_status, note, created_at, updated_at)
     VALUES (?, 'cat-1', ?, ?, 'ready', '', ?, ?)`,
  ).run(id, name, `profile-${id}`, T0, T0)
}

function seedCategory(db: Db): void {
  db.prepare(
    `INSERT INTO account_categories (id, name, profile_prefix, sort_order, created_at, updated_at)
     VALUES ('cat-1', '店铺', 'shop', 0, ?, ?)`,
  ).run(T0, T0)
}

function writeRows(
  db: Db,
  input: {
    rawFileId: string
    period: string
    rows: Record<string, unknown>[]
    itemId?: string
    tableName?: string
    title?: string
  },
): DatasetDef {
  writeCollectionRows(db, {
    itemId: input.itemId ?? 'jst-orders',
    tableName: input.tableName ?? 'jst_orders_data',
    title: input.title ?? '聚水潭订单明细',
    rawFileId: input.rawFileId,
    accountId: 'acc-1',
    period: input.period,
    rows: input.rows,
    now: NOW,
  })
  return listCollectionDatasets(db).find((def) => def.id === (input.itemId ?? 'jst-orders'))!
}

describe('listCollectionDatasets', () => {
  let db: Db

  beforeEach(() => {
    db = openDatabase(':memory:')
    migrate(db)
  })

  afterEach(() => {
    db.close()
  })

  it('returns no datasets before anything is collected', () => {
    expect(listCollectionDatasets(db)).toEqual([])
  })

  it('derives dataset definitions from collection_item_tables metadata', () => {
    seedRawFile(db, { id: 'rf-1' })
    writeRows(db, {
      rawFileId: 'rf-1',
      period: '2026-11',
      rows: [{ 内部订单号: 1, 店铺: '店' }],
    })
    writeCollectionRows(db, {
      itemId: 'other',
      tableName: 'other_data',
      title: '其他数据',
      rawFileId: 'rf-1',
      accountId: 'acc-1',
      period: '2026-11',
      rows: [{ x: 1 }],
      now: NOW,
    })

    expect(listCollectionDatasets(db)).toEqual([
      {
        id: 'jst-orders',
        title: '聚水潭订单明细',
        itemId: 'jst-orders',
        table: 'jst_orders_data',
        columns: [
          { key: '内部订单号', label: '内部订单号', kind: 'text' },
          { key: '店铺', label: '店铺', kind: 'text' },
        ],
      },
      {
        id: 'other',
        title: '其他数据',
        itemId: 'other',
        table: 'other_data',
        columns: [{ key: 'x', label: 'x', kind: 'text' }],
      },
    ])
  })
})

describe('queryDataset', () => {
  let db: Db
  let def: DatasetDef

  beforeEach(() => {
    db = openDatabase(':memory:')
    migrate(db)
    seedRawFile(db, { id: 'rf-cur', isCurrent: true, importedAt: '2026-11-02T10:00:00.000Z' })
    seedRawFile(db, { id: 'rf-old', isCurrent: false, importedAt: '2026-11-01T10:00:00.000Z' })
    writeRows(db, {
      rawFileId: 'rf-old',
      period: '2026-11',
      rows: [{ 店铺: '联调店', 订单号: 'A0', 金额: 999 }],
    })
    def = writeRows(db, {
      rawFileId: 'rf-cur',
      period: '2026-11',
      rows: [
        { 店铺: '联调店', 订单号: 'A1', 金额: 10000, 备注: null },
        { 店铺: '测试店', 订单号: 'A2', 金额: 2550, 备注: '取消' },
      ],
    })
  })

  afterEach(() => {
    db.close()
  })

  it('returns only rows linked to current raw files, echoes columns and reports total', () => {
    const result = queryDataset(db, def)

    expect(result.columns).toEqual(def.columns)
    expect(result.total).toBe(2)
    expect(result.rows).toEqual([
      { 店铺: '测试店', 订单号: 'A2', 金额: 2550, 备注: '取消' },
      { 店铺: '联调店', 订单号: 'A1', 金额: 10000, 备注: null },
    ])
    expect(Object.keys(result.rows[0])).toEqual(['店铺', '订单号', '金额', '备注'])
  })

  it('filters by period and returns every period when omitted', () => {
    seedRawFile(db, { id: 'rf-oct', period: '2026-10', importedAt: '2026-10-02T10:00:00.000Z' })
    writeRows(db, {
      rawFileId: 'rf-oct',
      period: '2026-10',
      rows: [{ 店铺: '测试店', 订单号: 'B1', 金额: 500 }],
    })

    expect(queryDataset(db, def).total).toBe(3)

    const nov = queryDataset(db, def, { period: '2026-11' })
    expect(nov.total).toBe(2)
    expect(nov.rows.map((r) => r.订单号)).toEqual(['A2', 'A1'])

    const oct = queryDataset(db, def, { period: '2026-10' })
    expect(oct.total).toBe(1)
    expect(oct.rows[0]).toEqual({ 店铺: '测试店', 订单号: 'B1', 金额: 500, 备注: null })

    expect(queryDataset(db, def, { period: '2026-09' })).toEqual({
      columns: def.columns,
      rows: [],
      total: 0,
    })
  })

  it('searches keywords across every data column and combines with period', () => {
    seedRawFile(db, { id: 'rf-oct', period: '2026-10', importedAt: '2026-10-02T10:00:00.000Z' })
    writeRows(db, {
      rawFileId: 'rf-oct',
      period: '2026-10',
      rows: [{ 店铺: '测试店', 订单号: 'B1', 金额: 500 }],
    })

    expect(queryDataset(db, def, { keyword: '联调' }).rows.map((r) => r.订单号)).toEqual(['A1'])
    expect(queryDataset(db, def, { keyword: 'A2' }).rows.map((r) => r.订单号)).toEqual(['A2'])
    // Numbers are matched as text too.
    expect(queryDataset(db, def, { keyword: '255' }).rows.map((r) => r.订单号)).toEqual(['A2'])
    expect(queryDataset(db, def, { keyword: '不存在的词' })).toMatchObject({ rows: [], total: 0 })
    expect(queryDataset(db, def, { keyword: '' }).total).toBe(3)
    expect(queryDataset(db, def, { period: '2026-10', keyword: '联调' }).total).toBe(0)
    expect(queryDataset(db, def, { period: '2026-10', keyword: 'B1' }).total).toBe(1)
  })

  it('applies filters to columns and rejects unknown filter columns', () => {
    const byStore = queryDataset(db, def, { filters: { 店铺: '联调' } })
    expect(byStore.total).toBe(1)
    expect(byStore.rows[0].订单号).toBe('A1')
    expect(queryDataset(db, def, { filters: { 店铺: '联调', 订单号: 'A2' } }).total).toBe(0)
    expect(queryDataset(db, def, { filters: { 店铺: '联调', 订单号: 'A1' } }).total).toBe(1)
    expect(queryDataset(db, def, { filters: { 店铺: '' } }).total).toBe(2)
    expect(() => queryDataset(db, def, { filters: { nope: 'x' } })).toThrow(/未知过滤列/)
    expect(() => queryDataset(db, def, { filters: { _wb_period: '2026-11' } })).toThrow(
      /未知过滤列/,
    )

    const injected = queryDataset(db, def, { filters: { 店铺: "%' OR '1'='1" } })
    expect(injected.rows).toEqual([])
    expect(injected.total).toBe(0)
  })

  it('orders by row id desc, defaults limit to 100, caps it at 500 and applies offset', () => {
    seedRawFile(db, { id: 'rf-bulk' })
    const rows: Record<string, unknown>[] = []
    for (let i = 1; i <= 520; i++) {
      rows.push({ 店铺: '测试店', 订单号: `B${String(i).padStart(3, '0')}`, 金额: i })
    }
    writeRows(db, { rawFileId: 'rf-bulk', period: '2026-11', rows })

    const defaults = queryDataset(db, def)
    expect(defaults.total).toBe(522)
    expect(defaults.rows).toHaveLength(100)
    expect(defaults.rows[0].订单号).toBe('B520')
    expect(defaults.rows[99].订单号).toBe('B421')

    const capped = queryDataset(db, def, { limit: 10_000 })
    expect(capped.total).toBe(522)
    expect(capped.rows).toHaveLength(500)

    const offset = queryDataset(db, def, { limit: 10, offset: 5 })
    expect(offset.rows[0].订单号).toBe('B515')
    expect(offset.rows[9].订单号).toBe('B506')

    const tail = queryDataset(db, def, { offset: 520 })
    expect(tail.rows.map((r) => r.订单号)).toEqual(['A2', 'A1'])

    const beyond = queryDataset(db, def, { limit: 10, offset: 1000 })
    expect(beyond.rows).toEqual([])
    expect(beyond.total).toBe(522)

    const filtered = queryDataset(db, def, { keyword: '联调', limit: 5 })
    expect(filtered.total).toBe(1)
    expect(filtered.rows).toHaveLength(1)
  })

  it('rejects unsafe table names, escapes column identifiers and handles empty-column tables', () => {
    expect(() =>
      queryDataset(db, { ...def, table: 'jst_orders_data; DROP TABLE raw_files' }),
    ).toThrow(/数据表名不合法/)
    expect(() => queryDataset(db, { ...def, table: 'Jst_Orders_Data' })).toThrow(/数据表名不合法/)
    expect(() => queryDataset(db, { ...def, table: '' })).toThrow(/数据表名不合法/)
    expect(queryDataset(db, def).total).toBe(2)

    // Column keys with quotes or SQL-looking text are quoted safely.
    seedRawFile(db, { id: 'rf-quote' })
    const quoted = writeRows(db, {
      itemId: 'quoted',
      tableName: 'quoted_data',
      title: '引号表',
      rawFileId: 'rf-quote',
      period: '2026-12',
      rows: [{ 'a"b': 'value' }],
    })
    expect(queryDataset(db, quoted, { keyword: 'value' }).rows).toEqual([{ 'a"b': 'value' }])
    expect(() =>
      queryDataset(db, {
        ...quoted,
        columns: [{ key: 'x" FROM raw_files --', label: 'x', kind: 'text' }],
      }),
    ).toThrow(/no such column/i)

    seedRawFile(db, { id: 'rf-empty' })
    writeCollectionRows(db, {
      itemId: 'empty-item',
      tableName: 'empty_item_data',
      title: '空表',
      rawFileId: 'rf-empty',
      accountId: 'acc-1',
      period: '2026-11',
      rows: [],
      now: NOW,
    })
    const emptyDef = listCollectionDatasets(db).find((item) => item.id === 'empty-item')!
    expect(queryDataset(db, emptyDef)).toEqual({ columns: [], rows: [], total: 0 })
  })
})

describe('listRawFiles', () => {
  let db: Db

  beforeEach(() => {
    db = openDatabase(':memory:')
    migrate(db)
    seedCategory(db)
    seedAccount(db, 'acc-1', '联调账号')
    seedAccount(db, 'acc-2', '测试账号')
    seedRawFile(db, {
      id: 'r1',
      ownerId: 'acc-1',
      source: 'jst-orders',
      period: '2026-11',
      isCurrent: true,
      parseStatus: 'done',
      importedAt: '2026-11-01T08:00:00.000Z',
    })
    seedRawFile(db, {
      id: 'r2',
      ownerId: 'acc-2',
      source: 'jst-refunds',
      period: '2026-11',
      isCurrent: true,
      parseStatus: 'done',
      importedAt: '2026-11-03T08:00:00.000Z',
    })
    seedRawFile(db, {
      id: 'r3',
      ownerId: 'acc-1',
      source: 'jst-refunds',
      period: '2026-10',
      isCurrent: false,
      parseStatus: 'pending',
      importedAt: '2026-11-02T08:00:00.000Z',
    })
    seedRawFile(db, {
      id: 'r4',
      ownerId: 'ghost',
      source: 'jst-orders',
      period: '2026-10',
      isCurrent: true,
      parseStatus: 'done',
      importedAt: '2026-11-02T08:00:00.000Z',
    })
  })

  afterEach(() => {
    db.close()
  })

  it('orders newest first with rowid tie-break and joins the owning account name', () => {
    const all = listRawFiles(db)
    expect(all.map((f) => f.id)).toEqual(['r2', 'r4', 'r3', 'r1'])
    expect(all[0]).toEqual({
      id: 'r2',
      path: 'C:/raw/r2.json',
      sha256: 'sha-r2',
      source: 'jst-refunds',
      period: '2026-11',
      ownerType: 'account',
      ownerId: 'acc-2',
      batchId: 'batch-r2',
      isCurrent: true,
      parseStatus: 'done',
      importedAt: '2026-11-03T08:00:00.000Z',
      ownerName: '测试账号',
    })
    expect(all[1].ownerName).toBe('')
    expect(all[2].isCurrent).toBe(false)
    expect(all[2].parseStatus).toBe('pending')
    expect(all[3].ownerName).toBe('联调账号')
  })

  it('filters by period and source when provided', () => {
    expect(listRawFiles(db, { period: '2026-11' }).map((f) => f.id)).toEqual(['r2', 'r1'])
    expect(listRawFiles(db, { source: 'jst-orders' }).map((f) => f.id)).toEqual(['r4', 'r1'])
    expect(listRawFiles(db, { period: '2026-10', source: 'jst-orders' }).map((f) => f.id)).toEqual([
      'r4',
    ])
    expect(listRawFiles(db, { source: 'missing' })).toEqual([])
    expect(listRawFiles(db, { period: '2026-09' })).toEqual([])
    expect(listRawFiles(db, { period: '', source: '' })).toHaveLength(4)
    expect(listRawFiles(db, {})).toHaveLength(4)
  })
})

describe('getRawFilePath', () => {
  let db: Db
  const rawRoot = join(tmpdir(), 'wb-raw-root')

  beforeEach(() => {
    db = openDatabase(':memory:')
    migrate(db)
    seedRawFile(db, { id: 'r1', path: join(rawRoot, '2026-11', 'r1.json') })
    seedRawFile(db, { id: 'r2', path: join(rawRoot, '..', 'evil.json') })
    seedRawFile(db, { id: 'r3', path: `${rawRoot}-sibling/x.json` })
  })

  afterEach(() => {
    db.close()
  })

  it('returns the resolved path for a raw file inside rawRoot', () => {
    expect(getRawFilePath(db, rawRoot, 'r1')).toBe(resolve(join(rawRoot, '2026-11', 'r1.json')))
  })

  it('rejects unknown raw file ids', () => {
    expect(() => getRawFilePath(db, rawRoot, 'missing')).toThrow('原始文件不存在：missing')
  })

  it('rejects paths that escape rawRoot or share only a prefix with it', () => {
    expect(() => getRawFilePath(db, rawRoot, 'r2')).toThrow('原始文件路径超出数据目录')
    expect(() => getRawFilePath(db, rawRoot, 'r3')).toThrow('原始文件路径超出数据目录')
  })
})
