import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import ExcelJS from 'exceljs'
import type { IpcMain } from 'electron'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { registerIpc } from '../main/ipc'
import { CHANNELS } from '../shared/channels'
import type { Account } from './accounts/service'
import { createWorkbenchApp, type WorkbenchApp } from './app'
import { openDatabase } from './db/database'
import type { EgoCli } from './profiles/egoCli'

const MAPPING = {
  storeColumn: '店铺',
  orderNoColumn: '订单编号',
  dateColumn: '付款时间',
  amountColumn: '实付金额'
}

const fakeEgo = (): EgoCli => ({ listProfiles: async () => [] })

async function writeWorkbook(file: string, rows: (string | number)[][]): Promise<void> {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('Sheet1')
  for (const row of rows) ws.addRow(row)
  await wb.xlsx.writeFile(file)
}

describe('workbench app', () => {
  let base: string
  let dataDir: string
  let defaultRoot: string
  let inputDir: string
  let idSeq: number
  let apps: WorkbenchApp[]

  const fixedNow = (): Date => new Date('2026-12-17T08:00:00.000Z')
  const newId = (): string => `id-${String(++idSeq).padStart(4, '0')}`

  const openApp = (overrides?: { ego?: EgoCli; defaultProfileRoot?: string; dataDir?: string }): WorkbenchApp => {
    const app = createWorkbenchApp({
      dataDir: overrides?.dataDir ?? dataDir,
      defaultProfileRoot: overrides?.defaultProfileRoot ?? defaultRoot,
      ego: overrides?.ego ?? fakeEgo(),
      now: fixedNow,
      newId
    })
    apps.push(app)
    return app
  }

  const queryParseStatuses = (): string[] => {
    const db = openDatabase(join(dataDir, 'data.db'))
    try {
      const rows = db.prepare('SELECT parse_status FROM raw_files ORDER BY rowid').all() as unknown as {
        parse_status: string
      }[]
      return rows.map((row) => row.parse_status)
    } finally {
      db.close()
    }
  }

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'wb-app-'))
    dataDir = join(base, 'data')
    defaultRoot = join(base, 'ego-default')
    inputDir = join(base, 'inputs')
    mkdirSync(inputDir, { recursive: true })
    idSeq = 0
    apps = []
  })

  afterEach(() => {
    for (const app of apps) {
      try {
        app.close()
      } catch {
        // Already closed by the test itself.
      }
    }
    rmSync(base, { recursive: true, force: true })
  })

  it('creates dataDir, seeds profileRoot from defaultProfileRoot and persists setProfileRoot', () => {
    const app = openApp()
    expect(existsSync(dataDir)).toBe(true)
    expect(existsSync(join(dataDir, 'data.db'))).toBe(true)
    expect(app.dataDir()).toBe(dataDir)
    expect(app.settings.getProfileRoot()).toBe(defaultRoot)

    const otherRoot = join(base, 'custom-ego')
    app.settings.setProfileRoot(`  ${otherRoot}  `)
    expect(app.settings.getProfileRoot()).toBe(resolve(otherRoot))
    expect(existsSync(resolve(otherRoot))).toBe(true)
    expect(() => app.settings.setProfileRoot('   ')).toThrow()
    app.close()

    const reopened = openApp()
    expect(reopened.settings.getProfileRoot()).toBe(resolve(otherRoot))
  })

  it('creates account profile directories under the configured profile root and lists account types', async () => {
    const app = openApp()
    const otherRoot = join(base, 'custom-ego')
    app.settings.setProfileRoot(otherRoot)

    const acc = await app.accounts.create({ type: 'jst', name: 'JST One' })
    expect(existsSync(join(resolve(otherRoot), acc.profileDir))).toBe(true)
    expect(app.accountTypes.list().map((t) => t.type)).toEqual(['jst', 'store', 'procurement'])
  })

  it('imports a JST order file, reconciles store sales and disposes an orphan refund exception', async () => {
    const app = openApp()
    const jst = await app.accounts.create({ type: 'jst', name: '聚水潭主账号' })
    const storeAccount = await app.accounts.create({ type: 'store', name: '联调店' })
    const store = app.records.createStore({
      name: '联调店',
      storeAccountId: storeAccount.id,
      jstAccountId: jst.id
    })
    expect(app.records.listStores()).toEqual([store])

    const orderFile = join(inputDir, 'orders.xlsx')
    await writeWorkbook(orderFile, [
      ['店铺', '订单编号', '付款时间', '实付金额'],
      ['联调店', 'TB001', '2026-11-05 10:00:00', 123.45]
    ])

    const orderInput = {
      filePath: orderFile,
      kind: 'order' as const,
      period: '2026-11',
      jstAccountId: jst.id,
      mapping: MAPPING
    }
    const orderImport = await app.imports.importJstFile(orderInput)
    expect(orderImport.inserted).toBe(1)
    expect(orderImport.errors).toEqual([])
    expect(orderImport.rawFile).toMatchObject({
      source: 'jst_order',
      period: '2026-11',
      ownerType: 'account',
      ownerId: jst.id,
      parseStatus: 'done'
    })
    expect(orderImport.rawFile.path.startsWith(join(dataDir, 'raw') + sep)).toBe(true)
    expect(existsSync(orderImport.rawFile.path)).toBe(true)
    expect(readFileSync(orderImport.rawFile.path).equals(readFileSync(orderFile))).toBe(true)

    // Re-importing the same file reuses the raw file row and reports its current status.
    const reimport = await app.imports.importJstFile(orderInput)
    expect(reimport.rawFile.id).toBe(orderImport.rawFile.id)
    expect(reimport.rawFile.parseStatus).toBe('done')
    expect(reimport.inserted).toBe(1)
    expect(queryParseStatuses()).toEqual(['done'])

    const firstRun = await app.reconciliations.run({
      itemId: 'store-sales-expense',
      period: '2026-11',
      params: {}
    })
    const latest = app.reconciliations.latest('store-sales-expense', '2026-11')
    expect(latest?.runId).toBe(firstRun.runId)
    expect(latest?.status).toBe('success')
    expect(latest?.metrics.find((m) => m.storeId === store.id && m.key === 'sales_cents')?.valueCents).toBe(
      12345
    )
    expect(latest?.exceptions).toEqual([])

    // A refund without a matching order yields an orphan_refund exception.
    const refundFile = join(inputDir, 'refunds.xlsx')
    await writeWorkbook(refundFile, [
      ['店铺', '订单编号', '付款时间', '实付金额'],
      ['联调店', 'TB999', '2026-11-06 09:00:00', 50]
    ])
    const refundImport = await app.imports.importJstFile({
      filePath: refundFile,
      kind: 'refund',
      period: '2026-11',
      jstAccountId: jst.id,
      mapping: MAPPING
    })
    expect(refundImport.inserted).toBe(1)
    expect(refundImport.rawFile).toMatchObject({
      source: 'jst_refund',
      ownerId: jst.id,
      parseStatus: 'done'
    })

    const secondRun = await app.reconciliations.run({
      itemId: 'store-sales-expense',
      period: '2026-11',
      params: {}
    })
    const afterRefund = app.reconciliations.latest('store-sales-expense', '2026-11')
    expect(afterRefund?.runId).toBe(secondRun.runId)
    expect(afterRefund?.metrics.find((m) => m.storeId === store.id && m.key === 'sales_cents')?.valueCents).toBe(
      12345
    )
    expect(afterRefund?.exceptions).toHaveLength(1)
    const exception = afterRefund!.exceptions[0]
    expect(exception).toMatchObject({
      type: 'orphan_refund',
      storeId: store.id,
      refKey: `${store.id}:TB999`,
      amountCents: 5000,
      disposition: 'pending',
      isOpen: true
    })

    app.exceptions.setDisposition(exception.id, {
      disposition: 'handled',
      note: '已与运营确认',
      handledBy: '小王'
    })
    const disposed = app.reconciliations.latest('store-sales-expense', '2026-11')
    expect(disposed?.exceptions[0]).toMatchObject({
      id: exception.id,
      disposition: 'handled',
      note: '已与运营确认',
      handledBy: '小王',
      handledAt: fixedNow().toISOString()
    })

    expect(app.reconciliations.list()).toEqual([{ id: 'store-sales-expense', name: '每店月度销售额与支出' }])
  })

  it('rejects importJstFile when jstAccountId is not a jst account', async () => {
    const app = openApp()
    const storeAccount = await app.accounts.create({ type: 'store', name: '联调店' })
    const orderFile = join(inputDir, 'orders.xlsx')
    await writeWorkbook(orderFile, [
      ['店铺', '订单编号', '付款时间', '实付金额'],
      ['联调店', 'TB001', '2026-11-05 10:00:00', 10]
    ])

    await expect(
      app.imports.importJstFile({
        filePath: orderFile,
        kind: 'order',
        period: '2026-11',
        jstAccountId: storeAccount.id,
        mapping: MAPPING
      })
    ).rejects.toThrow(/聚水潭/)
    expect(queryParseStatuses()).toEqual([])
  })

  it('marks the raw file failed and keeps existing rows when a mapped column is missing from the header', async () => {
    const app = openApp()
    const jst = await app.accounts.create({ type: 'jst', name: '聚水潭主账号' })
    const storeAccount = await app.accounts.create({ type: 'store', name: '联调店' })
    app.records.createStore({
      name: '联调店',
      storeAccountId: storeAccount.id,
      jstAccountId: jst.id
    })
    const orderFile = join(inputDir, 'orders.xlsx')
    await writeWorkbook(orderFile, [
      ['店铺', '订单编号', '付款时间', '实付金额'],
      ['联调店', 'TB001', '2026-11-05 10:00:00', 123.45]
    ])
    const good = await app.imports.importJstFile({
      filePath: orderFile,
      kind: 'order',
      period: '2026-11',
      jstAccountId: jst.id,
      mapping: MAPPING
    })
    expect(good.inserted).toBe(1)

    await expect(
      app.imports.importJstFile({
        filePath: orderFile,
        kind: 'order',
        period: '2026-11',
        jstAccountId: jst.id,
        mapping: { ...MAPPING, orderNoColumn: '订单号' }
      })
    ).rejects.toThrow('列映射中的列不存在于表头：订单号')

    expect(queryParseStatuses()).toEqual(['failed'])
    const db = openDatabase(join(dataDir, 'data.db'))
    try {
      const rows = db.prepare('SELECT order_no FROM jst_orders').all() as unknown as { order_no: string }[]
      expect(rows.map((row) => row.order_no)).toEqual(['TB001'])
    } finally {
      db.close()
    }

    const reimport = await app.imports.importJstFile({
      filePath: orderFile,
      kind: 'order',
      period: '2026-11',
      jstAccountId: jst.id,
      mapping: MAPPING
    })
    expect(reimport.inserted).toBe(1)
    expect(queryParseStatuses()).toEqual(['done'])
  })

  it('marks the raw file failed when parsing throws and rethrows', async () => {
    const app = openApp()
    const jst = await app.accounts.create({ type: 'jst', name: '聚水潭主账号' })
    const badFile = join(inputDir, 'broken.xlsx')
    writeFileSync(badFile, 'this is not an xlsx file')

    await expect(
      app.imports.importJstFile({
        filePath: badFile,
        kind: 'order',
        period: '2026-11',
        jstAccountId: jst.id,
        mapping: MAPPING
      })
    ).rejects.toThrow()

    expect(queryParseStatuses()).toEqual(['failed'])
  })
})

describe('ipc bridge', () => {
  let base: string
  let dataDir: string
  let defaultRoot: string
  let apps: WorkbenchApp[]

  const openApp = (): WorkbenchApp => {
    const app = createWorkbenchApp({
      dataDir,
      defaultProfileRoot: defaultRoot,
      ego: fakeEgo(),
      now: () => new Date('2026-12-17T08:00:00.000Z'),
      newId: (() => {
        let seq = 0
        return () => `ipc-${++seq}`
      })()
    })
    apps.push(app)
    return app
  }

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'wb-ipc-'))
    dataDir = join(base, 'data')
    defaultRoot = join(base, 'ego-default')
    apps = []
  })

  afterEach(() => {
    for (const app of apps) {
      try {
        app.close()
      } catch {
        // ignore
      }
    }
    rmSync(base, { recursive: true, force: true })
  })

  it('registers exactly the shared channels and forwards calls to the app and extras', async () => {
    const app = openApp()
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    const ipcMain: Pick<IpcMain, 'handle'> = {
      handle(channel, listener) {
        handlers.set(channel, listener as unknown as (event: unknown, ...args: unknown[]) => unknown)
      }
    }
    const opened: string[] = []
    registerIpc(ipcMain, app, {
      openPath: async (p) => {
        opened.push(p)
      },
      pickFile: async () => 'picked.xlsx'
    })

    const allChannels = Object.values(CHANNELS).flatMap((domain) => Object.values(domain))
    expect(new Set(allChannels).size).toBe(allChannels.length)
    for (const channel of allChannels) expect(channel.startsWith('wb:')).toBe(true)
    expect([...handlers.keys()].sort()).toEqual([...allChannels].sort())

    const call = (channel: string, ...args: unknown[]): unknown => {
      const handler = handlers.get(channel)
      if (!handler) throw new Error(`no handler registered for ${channel}`)
      return handler({}, ...args)
    }

    const acc = (await call(CHANNELS.accounts.create, { type: 'jst', name: 'JST One' })) as Account
    expect(acc.type).toBe('jst')
    expect(await call(CHANNELS.accountTypes.list)).toHaveLength(3)

    const newRoot = join(base, 'ipc-root')
    await call(CHANNELS.settings.setProfileRoot, newRoot)
    expect(await call(CHANNELS.settings.getProfileRoot)).toBe(resolve(newRoot))

    await call(CHANNELS.accounts.openEnv, acc.id)
    expect(opened).toEqual([join(resolve(newRoot), acc.profileDir)])

    expect(await call(CHANNELS.imports.pickFile)).toBe('picked.xlsx')
    expect(call(CHANNELS.reconciliations.list)).toEqual([
      { id: 'store-sales-expense', name: '每店月度销售额与支出' }
    ])
    expect(call(CHANNELS.reconciliations.latest, 'store-sales-expense', '2026-11')).toBeNull()
  })
})
