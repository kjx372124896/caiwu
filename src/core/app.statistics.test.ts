import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createWorkbenchApp, type WorkbenchApp } from './app'
import type { CollectionItem, ScriptContext, ScriptResult } from './collection/types'
import { writeCollectionRows } from './data/tables'
import { openDatabase, type Db } from './db/database'
import { registrationRowKey } from './statistics/procurementReconciliation'

const PERIOD = '2026-11'
const NOW = '2026-12-22T00:00:00.000Z'
const O1 = '5127000000000000001'
const O2 = '5127000000000000002'

describe('workbench statistics on local sqlite', () => {
  let base: string
  let dataDir: string
  let defaultRoot: string
  let apps: WorkbenchApp[]

  function openApp(opts: {
    runScript?: (item: CollectionItem, ctx: ScriptContext) => Promise<ScriptResult>
  } = {}): WorkbenchApp {
    const app = createWorkbenchApp({
      dataDir,
      defaultProfileRoot: defaultRoot,
      ego: { listProfiles: async () => [] },
      profileBrowser: {
        openProfile: async () => {},
        removeProfile: async (root, dir) => {
          rmSync(join(root, dir), { recursive: true, force: true })
        },
      },
      now: () => new Date(NOW),
      runScript: opts.runScript,
    })
    apps.push(app)
    return app
  }

  function withDb<T>(fn: (db: Db) => T): T {
    const db = openDatabase(join(dataDir, 'data.db'))
    try {
      return fn(db)
    } finally {
      db.close()
    }
  }

  function seedRawFile(
    db: Db,
    input: {
      id: string
      source: string
      ownerId: string
      ownerName?: string
      period?: string
      current?: boolean
      importedAt?: string
    },
  ): void {
    const period = input.period ?? PERIOD
    db.prepare(
      `INSERT INTO "原始文件"
         ("编号","存储路径","原始文件名","哈希","来源","账期","所属类型","所属编号","所属名称",
          "版本批次编号","是否当前","解析状态","采集时间","上传用户编号")
       VALUES (?,?,?,?,?,?,'account',?,?,?,?,'done',?,NULL)`,
    ).run(
      input.id,
      `raw/${period}/${input.source}/account-${input.ownerId}/${input.id}.json`,
      `${input.id}.json`,
      `sha-${input.id}`,
      input.source,
      period,
      input.ownerId,
      input.ownerName ?? input.ownerId,
      `batch-${input.id}`,
      input.current === false ? 0 : 1,
      input.importedAt ?? NOW,
    )
  }

  function seedRows(
    db: Db,
    input: {
      itemId: string
      tableName: string
      rawFileId: string
      accountId: string
      period?: string
      rows: Record<string, unknown>[]
      fixedColumns?: string[]
    },
  ): void {
    writeCollectionRows(db, {
      itemId: input.itemId,
      tableName: input.tableName,
      title: input.tableName,
      rawFileId: input.rawFileId,
      accountId: input.accountId,
      period: input.period ?? PERIOD,
      rows: input.rows,
      fixedColumns: input.fixedColumns,
      now: NOW,
    })
  }

  function jsonRunScript(rows: Record<string, unknown>[]) {
    return async (_item: CollectionItem, ctx: ScriptContext): Promise<ScriptResult> => {
      const file = join(ctx.outDir, 'orders.json')
      writeFileSync(file, JSON.stringify(rows), 'utf8')
      return { status: 'ok', downloads: [{ path: file, name: 'orders.json' }] }
    }
  }

  function metric(run: NonNullable<ReturnType<WorkbenchApp['statistics']['latest']>>, storeId: string, key: string): number | undefined {
    return run.metrics.find((m) => m.key === key && m.storeId === storeId)?.valueCents
  }

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'wb-app-stats-'))
    dataDir = join(base, 'data')
    defaultRoot = join(base, 'ego-default')
    apps = []
  })

  afterEach(() => {
    for (const app of apps) {
      try {
        app.close()
      } catch {
        // already closed
      }
    }
    rmSync(base, { recursive: true, force: true })
  })

  it('computes enabled bindings locally and writes runs, results and exceptions', async () => {
    const app = openApp({
      runScript: jsonRunScript([
        { 店铺名称: '联调店', 内部订单号: 'A1', 卖家实收: 100, 支出: 10 },
        { 店铺名称: '联调店', 内部订单号: 'BAD1', 卖家实收: 'oops', 支出: 0 },
      ]),
    })
    const categories = app.categories.list()
    const storeCat = categories.find((c) => c.name === '店铺账号')!
    const jstCat = categories.find((c) => c.name === '聚水潭')!
    const storeA = await app.accounts.create({ categoryId: storeCat.id, name: '联调店' })
    const storeB = await app.accounts.create({ categoryId: storeCat.id, name: '二号店' })
    const jstAccount = await app.accounts.create({ categoryId: jstCat.id, name: '采集账号' })

    expect(app.statistics.items().map((i) => i.id)).toEqual(['store-sales-expense'])
    expect(app.statistics.bindings()).toHaveLength(1)
    expect(() =>
      app.statistics.saveBinding('store-sales-expense', {
        storeCategoryId: 'missing',
        enabled: true,
        params: { storeColumn: '店铺名称', orderNoColumn: '内部订单号', salesColumn: '卖家实收', expenseColumn: '' },
      }),
    ).toThrow('分类不存在：missing')
    const savedStat = app.statistics.saveBinding('store-sales-expense', {
      storeCategoryId: storeCat.id,
      enabled: true,
      params: { storeColumn: '店铺名称', orderNoColumn: '内部订单号', salesColumn: '卖家实收', expenseColumn: '支出' },
    })
    expect(savedStat.storeCategoryId).toBe(storeCat.id)

    await expect(app.statistics.run({ period: '2026-13' })).rejects.toThrow('无效的账期：2026-13')
    expect(app.statistics.latest('store-sales-expense', '2026-13')).toBeNull()

    const jstDefaults = app.collection.bindings().find((b) => b.itemId === 'jst-orders')!.params
    app.collection.saveBinding('jst-orders', {
      categoryId: jstCat.id,
      accountIds: [jstAccount.id],
      params: jstDefaults,
      enabled: true,
    })
    const collect = await app.collection.runItem('jst-orders', { period: PERIOD })
    await app.collection.whenIdle()
    expect(app.collection.getBatch(collect.batchId).runs[0].status).toBe('success')

    const statRun = await app.statistics.run({ period: PERIOD })
    expect(statRun.runIds).toEqual({ 'store-sales-expense': expect.any(String) })
    let latest = app.statistics.latest('store-sales-expense', PERIOD)!
    expect(latest).not.toBeNull()
    expect(latest.status).toBe('success')
    expect(metric(latest, storeA.id, 'sales_cents')).toBe(10000)
    expect(metric(latest, storeA.id, 'expense_cents')).toBe(1000)
    expect(metric(latest, storeA.id, 'net_cents')).toBe(9000)
    expect(metric(latest, storeB.id, 'sales_cents')).toBe(0)
    expect(metric(latest, storeB.id, 'net_cents')).toBe(0)
    expect(latest.details.find((d) => d.storeId === storeA.id)).toMatchObject({
      storeName: '联调店',
      orderCount: 1,
      salesCents: 10000,
      expenseCents: 1000,
      netCents: 9000,
    })
    expect(latest.exceptions).toHaveLength(1)
    const exception = latest.exceptions[0]
    expect(exception).toMatchObject({
      itemId: 'store-sales-expense',
      period: PERIOD,
      type: 'invalid_amount',
      storeId: storeA.id,
      amountCents: null,
      message: '金额格式错误：卖家实收 = oops',
      disposition: 'pending',
    })
    expect(exception.refKey).toMatch(/^\d+$/)

    withDb((db) => {
      const runCount = db
        .prepare(
          `SELECT COUNT(*) AS n FROM statistics_runs
            WHERE item_id = 'store-sales-expense' AND period = ? AND status = 'success'`,
        )
        .get(PERIOD) as { n: number }
      expect(Number(runCount.n)).toBe(1)
      const resultCount = db
        .prepare(`SELECT COUNT(*) AS n FROM statistics_results WHERE run_id = ?`)
        .get(latest.runId) as { n: number }
      expect(Number(resultCount.n)).toBe(6)
      const exceptionCount = db
        .prepare(
          `SELECT COUNT(*) AS n FROM statistics_exceptions
            WHERE item_id = 'store-sales-expense' AND period = ?`,
        )
        .get(PERIOD) as { n: number }
      expect(Number(exceptionCount.n)).toBe(1)
    })

    app.exceptions.setDisposition(exception.id, {
      disposition: 'handled',
      note: '已核对',
      handledBy: '财务',
    })
    latest = app.statistics.latest('store-sales-expense', PERIOD)!
    const updated = latest.exceptions.find((e) => e.id === exception.id)!
    expect(updated).toMatchObject({
      disposition: 'handled',
      note: '已核对',
      handledBy: '财务',
    })
    expect(updated.handledAt).not.toBeNull()
    expect(() => app.exceptions.setDisposition(999999, { disposition: 'ignored' })).toThrow(
      '异常记录不存在：999999',
    )
  })

  it('records a failed run locally and keeps going when local compute throws', async () => {
    const app = openApp()
    const storeCat = app.categories.list().find((c) => c.name === '店铺账号')!
    await app.accounts.create({ categoryId: storeCat.id, name: '联调店' })
    app.statistics.saveBinding('store-sales-expense', {
      storeCategoryId: storeCat.id,
      enabled: true,
      params: { storeColumn: '店铺名称', orderNoColumn: '内部订单号', salesColumn: '卖家实收', expenseColumn: '' },
    })

    await expect(app.statistics.run({ period: PERIOD })).resolves.toEqual({ runIds: {} })
    expect(app.statistics.latest('store-sales-expense', PERIOD)).toBeNull()
    withDb((db) => {
      const failed = db
        .prepare(
          `SELECT status, error FROM statistics_runs
            WHERE item_id = 'store-sales-expense' AND period = ?`,
        )
        .get(PERIOD) as { status: string; error: string }
      expect(failed).toEqual({
        status: 'failed',
        error: '数据表「聚水潭订单明细」尚未创建，请先采集聚水潭订单明细',
      })
    })
  })

  it('records a failed run without computing when stored binding params are invalid', async () => {
    const app = openApp()
    const storeCat = app.categories.list().find((c) => c.name === '店铺账号')!
    await app.accounts.create({ categoryId: storeCat.id, name: '联调店' })
    app.statistics.saveBinding('store-sales-expense', {
      storeCategoryId: storeCat.id,
      enabled: true,
      params: { storeColumn: '店铺名称', orderNoColumn: '内部订单号', salesColumn: '卖家实收', expenseColumn: '' },
    })
    withDb((db) => {
      db.prepare("UPDATE stat_bindings SET params_json = ? WHERE stat_item_id = 'store-sales-expense'").run(
        '{"storeColumn":123}',
      )
    })

    await expect(app.statistics.run({ period: PERIOD })).resolves.toEqual({ runIds: {} })
    expect(app.statistics.latest('store-sales-expense', PERIOD)).toBeNull()
    withDb((db) => {
      const failed = db
        .prepare(
          `SELECT status, error, params_json, details_json FROM statistics_runs
            WHERE item_id = 'store-sales-expense' AND period = ?`,
        )
        .get(PERIOD) as {
        status: string
        error: string | null
        params_json: string
        details_json: string
      }
      expect(failed.status).toBe('failed')
      expect(failed.error).toBeTruthy()
      expect(failed.params_json).toBe('{}')
      expect(failed.details_json).toBe('[]')
    })
  })

  it('skips disabled bindings and rejects invalid periods without recording runs', async () => {
    const app = openApp()
    const storeCat = app.categories.list().find((c) => c.name === '店铺账号')!
    await app.accounts.create({ categoryId: storeCat.id, name: '联调店' })
    app.statistics.saveBinding('store-sales-expense', {
      storeCategoryId: storeCat.id,
      enabled: false,
      params: { storeColumn: '店铺名称', orderNoColumn: '内部订单号', salesColumn: '卖家实收', expenseColumn: '' },
    })

    await expect(app.statistics.run({ period: PERIOD })).resolves.toEqual({ runIds: {} })
    await expect(app.statistics.run({ period: '2026-13' })).rejects.toThrow('无效的账期：2026-13')

    app.statistics.saveBinding('store-sales-expense', {
      storeCategoryId: null,
      enabled: true,
      params: { storeColumn: '店铺名称', orderNoColumn: '内部订单号', salesColumn: '卖家实收', expenseColumn: '' },
    })
    await expect(app.statistics.run({ period: PERIOD })).resolves.toEqual({ runIds: {} })

    withDb((db) => {
      const runs = db.prepare(`SELECT COUNT(*) AS n FROM statistics_runs`).get() as { n: number }
      expect(Number(runs.n)).toBe(0)
    })
  })

  it('runs procurement reconciliation and manual matches against local sqlite stores', async () => {
    const app = openApp()
    const badRow = {
      店铺: '店铺C',
      日期: '2026-11-01',
      子订单编号: 'manual-row',
      采购单号: 'abc',
      登记采购金额: '88',
      登记退款金额: '',
    }
    const badKey = registrationRowKey({
      storeName: '店铺C',
      date: '2026-11-01',
      subOrderNo: 'manual-row',
      rawPurchaseNo: 'abc',
      rawPurchaseAmount: '88',
      rawRefundAmount: '',
    })
    const alipayRow = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
      账号名称: '采购一',
      账务流水号: null,
      业务流水号: null,
      商户订单号: null,
      商品名称: null,
      发生时间: '2026-11-01 10:00:00',
      '收入金额（+元）': '0.00',
      '支出金额（-元）': '0.00',
      '账户余额（元）': '900.00',
      业务类型: '其它',
      备注: null,
      ...overrides,
    })
    withDb((db) => {
      seedRawFile(db, { id: 'rf-ali', source: 'alibaba-orders', ownerId: 'ali-acc' })
      seedRows(db, {
        itemId: 'alibaba-orders',
        tableName: '阿里巴巴订单明细',
        rawFileId: 'rf-ali',
        accountId: 'ali-acc',
        rows: [
          {
            订单编号: O1,
            '实付款(元)': '30',
            订单状态: '交易成功',
            订单付款时间: '2026-11-01 10:00:02',
            货品标题: '商品甲',
          },
          {
            订单编号: O2,
            '实付款(元)': '20',
            订单状态: '交易成功',
            订单付款时间: '2026-11-01 11:00:02',
            货品标题: '商品乙',
          },
        ],
      })
      seedRawFile(db, { id: 'rf-bill', source: 'procurement-alipay-bill', ownerId: 'acc-1' })
      seedRows(db, {
        itemId: 'procurement-alipay-bill',
        tableName: '采购支付宝账单',
        rawFileId: 'rf-bill',
        accountId: 'acc-1',
        fixedColumns: [
          '账号名称',
          '账务流水号',
          '业务流水号',
          '商户订单号',
          '商品名称',
          '发生时间',
          '收入金额（+元）',
          '支出金额（-元）',
          '账户余额（元）',
          '交易渠道',
          '业务类型',
          '备注',
        ],
        rows: [
          alipayRow({
            账务流水号: 'f-m',
            商品名称: '目标流水',
            '支出金额（-元）': '-50.00',
            发生时间: '2026-11-05 10:00:00',
          }),
          alipayRow({
            账务流水号: 'f-m2',
            商品名称: '另一笔',
            '支出金额（-元）': '-20.00',
            发生时间: '2026-11-06 10:00:00',
          }),
        ],
      })
      seedRawFile(db, { id: 'rf-wps', source: 'wps-purchase-registration', ownerId: 'acc-wps' })
      seedRows(db, {
        itemId: 'wps-purchase-registration',
        tableName: '采购登记明细',
        rawFileId: 'rf-wps',
        accountId: 'acc-wps',
        rows: [
          {
            店铺: '店铺A',
            日期: '2026-11-01',
            子订单编号: 'sub-1',
            采购单号: O1,
            登记采购金额: '30',
            登记退款金额: '',
          },
          badRow,
        ],
      })
    })

    const procurement = await app.statistics.procurementReconciliation(PERIOD)
    expect(procurement.period).toBe(PERIOD)
    expect(procurement.alipayRows).toHaveLength(2)
    expect(procurement.orderRegistrationRows.find((r) => r.orderNo === O1)).toMatchObject({
      status: 'matched',
      stores: ['店铺A'],
    })
    expect(procurement.orderRegistrationRows.find((r) => r.orderNo === O2)?.status).toBe(
      'unregistered',
    )
    await expect(app.statistics.procurementReconciliation('2026-13')).rejects.toThrow(/无效的账期/)

    const savedAlipay = await app.statistics.saveAlipayManualMatch({
      period: PERIOD,
      accountId: 'acc-1',
      transactionNo: 'f-m',
      orderNos: [O2, O1],
      differenceReason: '',
    })
    expect(savedAlipay.alipayRows.find((r) => r.transactionNo === 'f-m')).toMatchObject({
      status: 'manual',
      matchedOrderNos: [O1, O2],
      differenceReason: null,
    })
    await expect(
      app.statistics.saveAlipayManualMatch({
        period: PERIOD,
        accountId: 'acc-1',
        transactionNo: 'f-m2',
        orderNos: [O2],
        differenceReason: '',
      }),
    ).rejects.toThrow(`订单 ${O2} 不可选（已匹配或无需匹配）`)
    const removedAlipay = await app.statistics.removeAlipayManualMatch({
      period: PERIOD,
      accountId: 'acc-1',
      transactionNo: 'f-m',
    })
    expect(removedAlipay.alipayRows.find((r) => r.transactionNo === 'f-m')?.status).toBe(
      'unmatched',
    )

    const savedRegistration = await app.statistics.saveRegistrationManualMatch({
      period: PERIOD,
      registrationKey: badKey,
      orderNos: [O2],
    })
    expect(savedRegistration.registrationRows.find((r) => r.key === badKey)).toMatchObject({
      status: 'manual',
      matchSource: 'manual',
      matchedOrderNos: [O2],
    })
    expect(savedRegistration.orderRegistrationRows.find((r) => r.orderNo === O2)).toMatchObject({
      status: 'manual',
      matchSource: 'manual',
      stores: ['店铺C'],
    })
    const removedRegistration = await app.statistics.removeRegistrationManualMatch({
      period: PERIOD,
      registrationKey: badKey,
    })
    expect(removedRegistration.registrationRows.find((r) => r.key === badKey)).toMatchObject({
      status: 'unmatched',
      unmatchedReason: '无有效采购单号',
    })
    expect(removedRegistration.orderRegistrationRows.find((r) => r.orderNo === O2)?.status).toBe(
      'unregistered',
    )
  })

  it('runs alipay reconciliation across the two local bill tables', async () => {
    const app = openApp()
    withDb((db) => {
      seedRawFile(db, { id: 'rf-store', source: 'store-alipay-bill', ownerId: '2088001' })
      seedRows(db, {
        itemId: 'store-alipay-bill',
        tableName: '店铺支付宝账单',
        rawFileId: 'rf-store',
        accountId: '2088001',
        rows: [
          {
            发生时间: '2026-11-01 08:00:00',
            '收入金额（+元）': '0.00',
            '支出金额（-元）': '-100.00',
            '账户余额（元）': '900.00',
          },
        ],
      })
      seedRawFile(db, { id: 'rf-proc', source: 'procurement-alipay-bill', ownerId: '2088002' })
      seedRows(db, {
        itemId: 'procurement-alipay-bill',
        tableName: '采购支付宝账单',
        rawFileId: 'rf-proc',
        accountId: '2088002',
        rows: [
          {
            发生时间: '2026-11-01 08:00:00',
            '收入金额（+元）': '10.00',
            '支出金额（-元）': '0.00',
            '账户余额（元）': '710.00',
          },
        ],
      })
    })

    const result = await app.statistics.alipayReconciliation(PERIOD)
    expect(result.period).toBe(PERIOD)
    expect(result.store.tableFound).toBe(true)
    expect(result.store.rowCount).toBe(1)
    expect(result.store.accounts[0]).toMatchObject({
      accountId: '2088001',
      accountName: '账号 2088001',
      totalExpenseCents: 10000,
      closingBalanceCents: 90000,
      balanceDifferenceCents: 0,
      rowCount: 1,
    })
    expect(result.procurement.tableFound).toBe(true)
    expect(result.procurement.accounts[0]).toMatchObject({
      accountId: '2088002',
      totalIncomeCents: 1000,
      closingBalanceCents: 71000,
      rowCount: 1,
    })
    await expect(app.statistics.alipayReconciliation('bad')).rejects.toThrow(/无效的账期/)
  })

  it('runs jst reconciliation from local jst-orders rows', async () => {
    const app = openApp()
    withDb((db) => {
      seedRawFile(db, { id: 'rf-jst', source: 'jst-orders', ownerId: 'acc-jst' })
      seedRows(db, {
        itemId: 'jst-orders',
        tableName: '聚水潭订单明细',
        rawFileId: 'rf-jst',
        accountId: 'acc-jst',
        rows: [
          {
            店铺名称: '店铺A',
            付款日期: '2026-11-01 10:00:00',
            店铺状态: '交易成功',
            退款状态: '未申请退款',
            卖家实收: '100',
            订单退款金额: '0',
          },
        ],
      })
    })

    const result = await app.statistics.jstReconciliation()
    expect(result.source).toEqual({ tableFound: true, rowCount: 1, missingColumns: [] })
    expect(result.storeStatuses).toEqual(['交易成功'])
    expect(result.refundStatuses).toEqual(['未申请退款'])
    expect(result.rows).toEqual([
      {
        storeName: '店铺A',
        month: PERIOD,
        sellerReceiptByStoreStatusCents: { 交易成功: 10000 },
        orderRefundByRefundStatusCents: { 未申请退款: 0 },
      },
    ])
  })

  it('blocks deleting accounts that still have local raw files', async () => {
    const app = openApp()
    const cat = app.categories.list().find((c) => c.name === '聚水潭')!
    const account = await app.accounts.create({ categoryId: cat.id, name: '有数据店' })
    withDb((db) => {
      seedRawFile(db, { id: 'rf-account-data', source: 'jst-orders', ownerId: account.id })
    })
    await expect(app.accounts.remove(account.id)).rejects.toThrow('账号已有采集数据，不能删除')
    expect(app.accounts.get(account.id).id).toBe(account.id)
  })
})
