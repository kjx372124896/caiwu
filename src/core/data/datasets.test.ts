import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type Db, migrate, openDatabase } from '../db/database'
import {
  createDatasetRegistry,
  getRawFilePath,
  listRawFiles,
  queryDataset,
  type DatasetDef,
} from './datasets'

const T0 = '2026-01-01T00:00:00.000Z'

const ordersDef: DatasetDef = {
  id: 'jst-orders',
  title: '聚水潭订单明细',
  itemId: 'jst-orders',
  table: 'jst_orders',
  columns: [
    { key: 'store_name', label: '店铺', kind: 'text' },
    { key: 'order_no', label: '订单号', kind: 'text' },
    { key: 'amount_cents', label: '金额', kind: 'money' },
  ],
}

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
    seed.path ?? `C:/raw/${seed.id}.xlsx`,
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

let orderSeq = 0

function seedOrder(
  db: Db,
  rawFileId: string,
  row: {
    storeName?: string
    orderNo?: string
    bizDate?: string
    amountCents?: number
    expenseCents?: number
    period?: string
    accountId?: string
  } = {},
): void {
  db.prepare(
    `INSERT INTO jst_orders
       (raw_file_id, account_id, period, store_name, order_no, biz_date, amount_cents, expense_cents, raw_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, '{}')`,
  ).run(
    rawFileId,
    row.accountId ?? 'acc-1',
    row.period ?? '2026-11',
    row.storeName ?? '联调店',
    row.orderNo ?? `A${++orderSeq}`,
    row.bizDate ?? '2026-11-01',
    row.amountCents ?? 10000,
    row.expenseCents ?? 0,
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

describe('createDatasetRegistry', () => {
  const freshDef = (): DatasetDef => ({
    ...ordersDef,
    columns: ordersDef.columns.map((c) => ({ ...c })),
  })

  it('registers, gets and lists dataset definitions', () => {
    const registry = createDatasetRegistry()
    const def = freshDef()
    registry.register(def)

    expect(registry.get('jst-orders')).toEqual(def)
    expect(registry.list()).toEqual([def])

    // list() returns a copy; mutating it does not change the registry.
    const listed = registry.list()
    listed.pop()
    expect(registry.list()).toHaveLength(1)
  })

  it('rejects a duplicate dataset id', () => {
    const registry = createDatasetRegistry()
    registry.register(freshDef())
    expect(() => registry.register(freshDef())).toThrow(/重复/)
    expect(registry.list()).toHaveLength(1)
  })

  it('validates id, table and column keys against lowercase identifiers', () => {
    expect(() => createDatasetRegistry().register({ ...freshDef(), table: 'Jst; DROP' })).toThrow(/数据表/)
    expect(() => createDatasetRegistry().register({ ...freshDef(), table: 'Jst_Orders' })).toThrow(/数据表/)
    expect(() => createDatasetRegistry().register({ ...freshDef(), table: 'jst-orders' })).toThrow(/数据表/)
    expect(() => createDatasetRegistry().register({ ...freshDef(), table: '1orders' })).toThrow(/数据表/)
    expect(() => createDatasetRegistry().register({ ...freshDef(), table: '' })).toThrow(/数据表/)
    expect(() => createDatasetRegistry().register({ ...freshDef(), id: 'Jst-Orders' })).toThrow(/数据集 id/)
    expect(() => createDatasetRegistry().register({ ...freshDef(), id: 'jst orders' })).toThrow(/数据集 id/)
    expect(() =>
      createDatasetRegistry().register({
        ...freshDef(),
        columns: [{ key: 'Amount_Cents', label: '金额', kind: 'money' }],
      }),
    ).toThrow(/列名/)
    expect(() =>
      createDatasetRegistry().register({
        ...freshDef(),
        columns: [{ key: 'amount_cents); DROP TABLE raw_files; --', label: '金额', kind: 'money' }],
      }),
    ).toThrow(/列名/)

    const registry = createDatasetRegistry()
    expect(() => registry.register({ ...freshDef(), table: 'Jst; DROP' })).toThrow()
    expect(registry.list()).toEqual([])
  })

  it('throws a descriptive error for unknown ids', () => {
    const registry = createDatasetRegistry()
    expect(() => registry.get('missing')).toThrow(/未注册的数据集/)
  })
})

describe('queryDataset', () => {
  let db: Db

  beforeEach(() => {
    db = openDatabase(':memory:')
    migrate(db)
    seedRawFile(db, { id: 'rf-cur', isCurrent: true, importedAt: '2026-11-02T10:00:00.000Z' })
    seedRawFile(db, { id: 'rf-old', isCurrent: false, importedAt: '2026-11-01T10:00:00.000Z' })
    seedOrder(db, 'rf-cur', { storeName: '联调店', orderNo: 'A1', amountCents: 10000, expenseCents: 1000 })
    seedOrder(db, 'rf-old', { storeName: '联调店', orderNo: 'A0', amountCents: 999 })
  })

  afterEach(() => {
    db.close()
  })

  it('returns only rows linked to current raw files, echoes columns and reports total', () => {
    const result = queryDataset(db, ordersDef)

    expect(result.columns).toEqual(ordersDef.columns)
    expect(result.total).toBe(1)
    expect(result.rows).toEqual([{ store_name: '联调店', order_no: 'A1', amount_cents: 10000 }])
    expect(Object.keys(result.rows[0])).toEqual(['store_name', 'order_no', 'amount_cents'])
  })

  it('filters by period and returns every period when omitted', () => {
    seedRawFile(db, { id: 'rf-oct', period: '2026-10', importedAt: '2026-10-02T10:00:00.000Z' })
    seedOrder(db, 'rf-oct', { storeName: '测试店', orderNo: 'B1', period: '2026-10', amountCents: 500 })

    expect(queryDataset(db, ordersDef).total).toBe(2)

    const nov = queryDataset(db, ordersDef, { period: '2026-11' })
    expect(nov.total).toBe(1)
    expect(nov.rows.map((r) => r.order_no)).toEqual(['A1'])

    const oct = queryDataset(db, ordersDef, { period: '2026-10' })
    expect(oct.total).toBe(1)
    expect(oct.rows).toEqual([{ store_name: '测试店', order_no: 'B1', amount_cents: 500 }])

    expect(queryDataset(db, ordersDef, { period: '2026-09' })).toEqual({
      columns: ordersDef.columns,
      rows: [],
      total: 0,
    })
  })

  it('applies substring filters to text and numeric columns, ANDs them and ignores blank values', () => {
    seedRawFile(db, { id: 'rf-cur2', importedAt: '2026-11-03T10:00:00.000Z' })
    seedOrder(db, 'rf-cur2', { storeName: '测试店', orderNo: 'A2', amountCents: 2550 })

    const byStore = queryDataset(db, ordersDef, { filters: { store_name: '联调' } })
    expect(byStore.total).toBe(1)
    expect(byStore.rows.map((r) => r.order_no)).toEqual(['A1'])

    expect(queryDataset(db, ordersDef, { filters: { store_name: '不存在' } })).toMatchObject({
      rows: [],
      total: 0,
    })

    // Numbers are matched as text, so the filter works on numeric/money columns too.
    const byAmount = queryDataset(db, ordersDef, { filters: { amount_cents: '255' } })
    expect(byAmount.total).toBe(1)
    expect(byAmount.rows[0].order_no).toBe('A2')
    expect(queryDataset(db, ordersDef, { filters: { amount_cents: '10000' } }).rows[0].order_no).toBe('A1')
    expect(queryDataset(db, ordersDef, { filters: { amount_cents: '999' } }).total).toBe(0)

    // Multiple filters are combined with AND.
    expect(queryDataset(db, ordersDef, { filters: { store_name: '联调', order_no: 'A2' } }).total).toBe(0)
    expect(queryDataset(db, ordersDef, { filters: { store_name: '联调', order_no: 'A1' } }).total).toBe(1)

    // Blank filter values are ignored.
    expect(queryDataset(db, ordersDef, { filters: { store_name: '', order_no: '' } }).total).toBe(2)
    expect(queryDataset(db, ordersDef, { filters: { store_name: '' } }).total).toBe(2)
    expect(queryDataset(db, ordersDef, { filters: {} }).total).toBe(2)
  })

  it('binds filter values as parameters and rejects unknown filter columns', () => {
    expect(() => queryDataset(db, ordersDef, { filters: { nope: 'x' } })).toThrow(/未知过滤列/)
    // Present in the table but not exposed as a dataset column.
    expect(() => queryDataset(db, ordersDef, { filters: { account_id: 'acc-1' } })).toThrow(/未知过滤列/)
    expect(() => queryDataset(db, ordersDef, { filters: { 'store_name" OR 1=1 --': 'x' } })).toThrow(
      /未知过滤列/,
    )

    const injected = queryDataset(db, ordersDef, { filters: { store_name: "%' OR '1'='1" } })
    expect(injected.rows).toEqual([])
    expect(injected.total).toBe(0)
    expect(queryDataset(db, ordersDef).total).toBe(1)
  })

  it('orders by id desc, defaults limit to 100, caps it at 500, applies offset and totals filtered rows', () => {
    seedRawFile(db, { id: 'rf-bulk' })
    db.exec('BEGIN')
    for (let i = 1; i <= 520; i++) {
      seedOrder(db, 'rf-bulk', { storeName: '测试店', orderNo: `B${String(i).padStart(3, '0')}` })
    }
    db.exec('COMMIT')

    const defaults = queryDataset(db, ordersDef)
    expect(defaults.total).toBe(521)
    expect(defaults.rows).toHaveLength(100)
    expect(defaults.rows[0].order_no).toBe('B520')
    expect(defaults.rows[99].order_no).toBe('B421')

    const capped = queryDataset(db, ordersDef, { limit: 10_000 })
    expect(capped.total).toBe(521)
    expect(capped.rows).toHaveLength(500)
    expect(capped.rows[0].order_no).toBe('B520')

    const offset = queryDataset(db, ordersDef, { limit: 10, offset: 5 })
    expect(offset.total).toBe(521)
    expect(offset.rows).toHaveLength(10)
    expect(offset.rows[0].order_no).toBe('B515')
    expect(offset.rows[9].order_no).toBe('B506')

    const tail = queryDataset(db, ordersDef, { offset: 518 })
    expect(tail.rows.map((r) => r.order_no)).toEqual(['B002', 'B001', 'A1'])

    const beyond = queryDataset(db, ordersDef, { limit: 10, offset: 1000 })
    expect(beyond.rows).toEqual([])
    expect(beyond.total).toBe(521)

    // total reflects the filtered set, not the returned page.
    const filtered = queryDataset(db, ordersDef, { filters: { store_name: '联调' }, limit: 5 })
    expect(filtered.total).toBe(1)
    expect(filtered.rows).toHaveLength(1)
  })

  it('refuses unsafe identifiers even when the definition was not registered', () => {
    expect(() =>
      queryDataset(db, { ...ordersDef, table: 'jst_orders; DROP TABLE raw_files' }),
    ).toThrow(/数据表/)
    expect(() =>
      queryDataset(db, {
        ...ordersDef,
        columns: [{ key: 'x" FROM raw_files --', label: 'x', kind: 'text' }],
      }),
    ).toThrow(/列名/)
    // Tables are untouched.
    expect(queryDataset(db, ordersDef).total).toBe(1)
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
      path: 'C:/raw/r2.xlsx',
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
    // Missing account -> empty owner name.
    expect(all[1].ownerName).toBe('')
    // Old (non-current) version still listed, with its account name and boolean flags.
    expect(all[2].isCurrent).toBe(false)
    expect(all[2].parseStatus).toBe('pending')
    expect(all[2].ownerName).toBe('联调账号')
    expect(all[3].ownerName).toBe('联调账号')
  })

  it('filters by period and source when provided', () => {
    expect(listRawFiles(db, { period: '2026-11' }).map((f) => f.id)).toEqual(['r2', 'r1'])
    expect(listRawFiles(db, { source: 'jst-orders' }).map((f) => f.id)).toEqual(['r4', 'r1'])
    expect(listRawFiles(db, { period: '2026-10', source: 'jst-orders' }).map((f) => f.id)).toEqual(['r4'])
    expect(listRawFiles(db, { source: 'missing' })).toEqual([])
    expect(listRawFiles(db, { period: '2026-09' })).toEqual([])
    // Blank filter values are treated as not provided.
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
    seedRawFile(db, { id: 'r1', path: join(rawRoot, '2026-11', 'r1.xlsx') })
    seedRawFile(db, { id: 'r2', path: join(rawRoot, '..', 'evil.xlsx') })
    seedRawFile(db, { id: 'r3', path: `${rawRoot}-sibling/x.xlsx` })
  })

  afterEach(() => {
    db.close()
  })

  it('returns the resolved path for a raw file inside rawRoot', () => {
    expect(getRawFilePath(db, rawRoot, 'r1')).toBe(resolve(join(rawRoot, '2026-11', 'r1.xlsx')))
  })

  it('rejects unknown raw file ids', () => {
    expect(() => getRawFilePath(db, rawRoot, 'missing')).toThrow('原始文件不存在：missing')
  })

  it('rejects paths that escape rawRoot or share only a prefix with it', () => {
    expect(() => getRawFilePath(db, rawRoot, 'r2')).toThrow('原始文件路径超出数据目录')
    expect(() => getRawFilePath(db, rawRoot, 'r3')).toThrow('原始文件路径超出数据目录')
  })
})
