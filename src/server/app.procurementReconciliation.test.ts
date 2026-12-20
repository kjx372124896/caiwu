import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createServer } from './app'
import { createAuthService } from './auth/auth'
import { writeCollectionRows } from './data/tables'
import { createTestPgDb } from './db/testDb'
import type { PgDb } from './db/pgDb'

interface TestContext {
  ctx: Awaited<ReturnType<typeof createTestPgDb>>
  dataDir: string
  app: FastifyInstance
}

let current: TestContext

beforeEach(async () => {
  const ctx = await createTestPgDb()
  const dataDir = mkdtempSync(join(tmpdir(), 'wb-proc-rec-'))
  await createAuthService(ctx.db).ensureAdmin('admin', 'pw')
  const app = createServer({ db: ctx.db, dataDir })
  current = { ctx, dataDir, app }
})

afterEach(async () => {
  await current.app.close()
  rmSync(current.dataDir, { recursive: true, force: true })
  await current.ctx.cleanup()
})

function ord(n: number): string {
  return '5127' + String(n).padStart(15, '0')
}

async function authHeaders(app: FastifyInstance): Promise<Record<string, string>> {
  const login = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { username: 'admin', password: 'pw' },
  })
  const token = (login.json() as { result: { token: string } }).result.token
  return { authorization: `Bearer ${token}` }
}

async function addRawFile(
  db: PgDb,
  input: {
    id: string
    source: string
    period: string
    ownerId: string
    ownerName: string
    current: boolean
  },
): Promise<void> {
  await db.query(
    `INSERT INTO "原始文件"
       ("编号","存储路径","原始文件名","哈希","来源","账期","所属类型","所属编号","所属名称",
        "版本批次编号","是否当前","解析状态","采集时间","上传用户编号")
     VALUES ($1,$2,$3,$4,$5,$6,'account',$7,$8,$9,$10,'done',now(),NULL)`,
    [
      input.id,
      `raw/${input.id}`,
      `${input.id}.bin`,
      input.id,
      input.source,
      input.period,
      input.ownerId,
      input.ownerName,
      input.id,
      input.current,
    ],
  )
}

function alipayRow(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    账号名称: '采购一',
    账务流水号: null,
    业务流水号: null,
    商户订单号: null,
    商品名称: null,
    发生时间: '2026-11-01 10:00:00',
    '收入金额（+元）': '0.00',
    '支出金额（-元）': '0.00',
    交易渠道: '支付宝',
    业务类型: '其它',
    备注: null,
    ...overrides,
  }
}

describe('POST /api/statistics/procurement-reconciliation', () => {
  it('requires auth and rejects invalid periods', async () => {
    const app = current.app
    const unauth = await app.inject({
      method: 'POST',
      url: '/api/statistics/procurement-reconciliation',
      payload: { period: '2026-11' },
    })
    expect(unauth.statusCode).toBe(401)

    const headers = await authHeaders(app)
    const bad = await app.inject({
      method: 'POST',
      url: '/api/statistics/procurement-reconciliation',
      headers,
      payload: { period: '2026-13' },
    })
    expect(bad.statusCode).toBe(400)

    const empty = await app.inject({
      method: 'POST',
      url: '/api/statistics/procurement-reconciliation',
      headers,
      payload: { period: '' },
    })
    expect(empty.statusCode).toBe(400)

    const missing = await app.inject({
      method: 'POST',
      url: '/api/statistics/procurement-reconciliation',
      headers,
      payload: {},
    })
    expect(missing.statusCode).toBe(400)
  })

  it('returns warnings instead of 500 when all three tables are missing', async () => {
    const headers = await authHeaders(current.app)
    const res = await current.app.inject({
      method: 'POST',
      url: '/api/statistics/procurement-reconciliation',
      headers,
      payload: { period: '2026-11' },
    })
    expect(res.statusCode).toBe(200)
    const result = (res.json() as { result: Record<string, any> }).result
    expect(result.sources.procurementAlipay.tableFound).toBe(false)
    expect(result.sources.alibabaOrders.tableFound).toBe(false)
    expect(result.sources.purchaseRegistration.tableFound).toBe(false)
    expect(result.warnings.length).toBeGreaterThanOrEqual(3)
    expect(result.summary.alipayPaymentCents).toBe(0)
    expect(result.orders).toEqual([])
  })

  it('loads current rows, dedupes Alibaba SKU rows, isolates accounts and ignores old raw file versions', async () => {
    const db = current.ctx.db
    const now = new Date().toISOString()
    const X1 = ord(1)
    const Y1 = ord(2)
    const G1 = ord(3)
    const G2 = ord(4)

    await addRawFile(db, {
      id: 'rf-ali',
      source: 'alibaba-orders',
      period: '2026-11',
      ownerId: 'ali-acc',
      ownerName: '阿里账号',
      current: true,
    })
    await writeCollectionRows(db, {
      itemId: 'alibaba-orders',
      tableName: '阿里巴巴订单明细',
      title: '阿里巴巴订单明细',
      rawFileId: 'rf-ali',
      accountId: 'ali-acc',
      period: '2026-11',
      now,
      rows: [
        { 订单编号: X1, '实付款(元)': '30', 订单状态: '交易成功', 订单付款时间: '2026-11-01 10:00:02', 货品标题: '商品甲' },
        { 订单编号: X1, '实付款(元)': '30', 订单状态: '交易成功', 订单付款时间: '2026-11-01 10:00:02', 货品标题: '商品乙' },
        { 订单编号: Y1, '实付款(元)': '15', 订单状态: '交易成功', 订单付款时间: '2026-11-01 11:00:02', 货品标题: '商品丙' },
        { 订单编号: G1, '实付款(元)': '66.8', 订单状态: '交易成功', 订单付款时间: '2026-11-01 12:00:02', 货品标题: '商品丁' },
        { 订单编号: G2, '实付款(元)': '26', 订单状态: '交易成功', 订单付款时间: '2026-11-01 13:00:02', 货品标题: '商品戊' },
      ],
    })

    await addRawFile(db, {
      id: 'rf-bill-1',
      source: 'procurement-alipay-bill',
      period: '2026-11',
      ownerId: 'acc-1',
      ownerName: '采购一',
      current: true,
    })
    await writeCollectionRows(db, {
      itemId: 'procurement-alipay-bill',
      tableName: '采购支付宝账单',
      title: '采购支付宝账单',
      rawFileId: 'rf-bill-1',
      accountId: 'acc-1',
      period: '2026-11',
      now,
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
          账号名称: '采购一',
          账务流水号: 'f-x1',
          业务类型: '在线支付',
          '支出金额（-元）': '-30.00',
          发生时间: '2026-11-01 10:00:00',
        }),
        alipayRow({
          账号名称: '采购一',
          账务流水号: 'f-g1',
          商户订单号: `T50060NP${G1}`,
          '支出金额（-元）': '-66.80',
          发生时间: '2026-11-01 12:00:04',
        }),
        alipayRow({
          账号名称: '采购一',
          账务流水号: 'f-g2',
          商户订单号: `T50060NP${G2}`,
          '支出金额（-元）': '-26.00',
          发生时间: '2026-11-01 13:00:04',
        }),
      ],
    })

    await addRawFile(db, {
      id: 'rf-bill-2',
      source: 'procurement-alipay-bill',
      period: '2026-11',
      ownerId: 'acc-2',
      ownerName: '采购二',
      current: true,
    })
    await writeCollectionRows(db, {
      itemId: 'procurement-alipay-bill',
      tableName: '采购支付宝账单',
      title: '采购支付宝账单',
      rawFileId: 'rf-bill-2',
      accountId: 'acc-2',
      period: '2026-11',
      now,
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
          账号名称: '采购二',
          账务流水号: 'f-y1',
          商户订单号: `T50060NP${Y1}`,
          '支出金额（-元）': '-15.00',
          发生时间: '2026-11-01 11:00:04',
        }),
      ],
    })

    // Old version must be ignored: if read, it would make totals 99.99 higher.
    await addRawFile(db, {
      id: 'rf-bill-old',
      source: 'procurement-alipay-bill',
      period: '2026-11',
      ownerId: 'acc-1',
      ownerName: '采购一',
      current: false,
    })
    await writeCollectionRows(db, {
      itemId: 'procurement-alipay-bill',
      tableName: '采购支付宝账单',
      title: '采购支付宝账单',
      rawFileId: 'rf-bill-old',
      accountId: 'acc-1',
      period: '2026-11',
      now,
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
          账号名称: '采购一',
          账务流水号: 'f-old',
          业务类型: '在线支付',
          '支出金额（-元）': '-99.99',
          发生时间: '2026-11-01 10:00:00',
        }),
      ],
    })

    await addRawFile(db, {
      id: 'rf-wps',
      source: 'wps-purchase-registration',
      period: '2026-11',
      ownerId: 'store-1',
      ownerName: '店1',
      current: true,
    })
    await writeCollectionRows(db, {
      itemId: 'wps-purchase-registration',
      tableName: '采购登记明细',
      title: '采购登记明细',
      rawFileId: 'rf-wps',
      accountId: 'store-1',
      period: '2026-11',
      now,
      fixedColumns: ['店铺', '日期', '子订单编号', '采购单号', '登记采购金额', '登记退款金额'],
      rows: [
        { 店铺: '店1', 日期: '2026-11-01', 子订单编号: 's-x1', 采购单号: X1, 登记采购金额: '30', 登记退款金额: '' },
        { 店铺: '店1', 日期: '2026-11-01', 子订单编号: 's-g1', 采购单号: `${G1} // ${G2}`, 登记采购金额: '66.8', 登记退款金额: '' },
        { 店铺: '店1', 日期: '2026-11-01', 子订单编号: 's-g2', 采购单号: `${G1} // ${G2}`, 登记采购金额: '26', 登记退款金额: '' },
      ],
    })

    const headers = await authHeaders(current.app)
    const res = await current.app.inject({
      method: 'POST',
      url: '/api/statistics/procurement-reconciliation',
      headers,
      payload: { period: '2026-11' },
    })
    expect(res.statusCode).toBe(200)
    const result = (res.json() as { result: Record<string, any> }).result
    expect(result.orders).toHaveLength(4)
    const x1 = result.orders.find((row: any) => row.orderNo === X1)
    expect(x1.alipayPaidCents).toBe(3000)
    expect(x1.paymentAccountIds).toEqual(['acc-1'])
    expect(x1.status).toBe('consistent')
    const y1 = result.orders.find((row: any) => row.orderNo === Y1)
    expect(y1.paymentAccountIds).toEqual(['acc-2'])
    expect(y1.issues.map((i: any) => i.code)).toContain('missing_registration')
    const g1 = result.orders.find((row: any) => row.orderNo === G1)
    const g2 = result.orders.find((row: any) => row.orderNo === G2)
    expect(g1.registrationRows[0].assignment).toBe('multi_order_unique')
    expect(g2.registrationRows[0].assignment).toBe('multi_order_unique')
    expect(g1.status).toBe('consistent')
    expect(result.summary.alipayPaymentCents).toBe(13780)
    expect(result.accounts).toHaveLength(2)
    const acc1 = result.accounts.find((a: any) => a.accountId === 'acc-1')
    const acc2 = result.accounts.find((a: any) => a.accountId === 'acc-2')
    expect(acc1.paymentCents).toBe(12280)
    expect(acc2.paymentCents).toBe(1500)
  })

  it('reads columns through physical-name metadata mapping', async () => {
    const db = current.ctx.db
    const now = new Date().toISOString()
    const H1 = ord(5)
    await addRawFile(db, {
      id: 'rf-wps-map',
      source: 'wps-purchase-registration',
      period: '2026-10',
      ownerId: 'store-1',
      ownerName: '店1',
      current: true,
    })
    await writeCollectionRows(db, {
      itemId: 'wps-purchase-registration',
      tableName: '采购登记明细',
      title: '采购登记明细',
      rawFileId: 'rf-wps-map',
      accountId: 'store-1',
      period: '2026-10',
      now,
      rows: [
        { 店铺: '店1', 日期: '2026-10-01', 子订单编号: 's-h1', 采购单号: H1, 登记采购金额: '172', 登记退款金额: '' },
      ],
    })
    await db.query(
      `ALTER TABLE "采购登记明细" RENAME COLUMN "登记采购金额" TO "列1"`,
    )
    await db.query(
      `UPDATE "采集数据表列" SET "物理列名" = '列1'
        WHERE "采集项编号" = 'wps-purchase-registration' AND "原始表头" = '登记采购金额'`,
    )

    const headers = await authHeaders(current.app)
    const res = await current.app.inject({
      method: 'POST',
      url: '/api/statistics/procurement-reconciliation',
      headers,
      payload: { period: '2026-10' },
    })
    expect(res.statusCode).toBe(200)
    const result = (res.json() as { result: Record<string, any> }).result
    expect(result.orders).toHaveLength(1)
    expect(result.orders[0].orderNo).toBe(H1)
    expect(result.orders[0].registeredNetCents).toBe(17200)
  })

  it('reports missing required columns without failing', async () => {
    const db = current.ctx.db
    const now = new Date().toISOString()
    const X1 = ord(6)
    await addRawFile(db, {
      id: 'rf-bill-missing',
      source: 'procurement-alipay-bill',
      period: '2026-09',
      ownerId: 'acc-1',
      ownerName: '采购一',
      current: true,
    })
    await writeCollectionRows(db, {
      itemId: 'procurement-alipay-bill',
      tableName: '采购支付宝账单',
      title: '采购支付宝账单',
      rawFileId: 'rf-bill-missing',
      accountId: 'acc-1',
      period: '2026-09',
      now,
      rows: [
        alipayRow({
          账号名称: '采购一',
          商户订单号: `T50060NP${X1}`,
          '支出金额（-元）': '-10.00',
        }),
      ],
    })
    await db.query(
      `DELETE FROM "采集数据表列"
        WHERE "采集项编号" = 'procurement-alipay-bill' AND "原始表头" = '商户订单号'`,
    )

    const headers = await authHeaders(current.app)
    const res = await current.app.inject({
      method: 'POST',
      url: '/api/statistics/procurement-reconciliation',
      headers,
      payload: { period: '2026-09' },
    })
    expect(res.statusCode).toBe(200)
    const result = (res.json() as { result: Record<string, any> }).result
    expect(result.sources.procurementAlipay.missingColumns).toContain('商户订单号')
    expect(result.warnings.join('\n')).toContain('商户订单号')
  })

  it('falls back to account id display when 账号名称 column does not exist', async () => {
    const db = current.ctx.db
    const now = new Date().toISOString()
    await addRawFile(db, {
      id: 'rf-bill-noname',
      source: 'procurement-alipay-bill',
      period: '2026-08',
      ownerId: 'acc-x',
      ownerName: 'acc-x',
      current: true,
    })
    await writeCollectionRows(db, {
      itemId: 'procurement-alipay-bill',
      tableName: '采购支付宝账单',
      title: '采购支付宝账单',
      rawFileId: 'rf-bill-noname',
      accountId: 'acc-x',
      period: '2026-08',
      now,
      rows: [
        {
          账务流水号: 'f-1',
          业务流水号: null,
          商户订单号: null,
          商品名称: null,
          发生时间: '2026-08-01 10:00:00',
          '收入金额（+元）': '0.00',
          '支出金额（-元）': '-10.00',
          交易渠道: '支付宝',
          业务类型: '其它',
          备注: '其他支出',
        },
      ],
    })

    const headers = await authHeaders(current.app)
    const res = await current.app.inject({
      method: 'POST',
      url: '/api/statistics/procurement-reconciliation',
      headers,
      payload: { period: '2026-08' },
    })
    expect(res.statusCode).toBe(200)
    const result = (res.json() as { result: Record<string, any> }).result
    expect(result.accounts).toHaveLength(1)
    expect(result.accounts[0].accountName).toBe('账号 acc-x')
  })
})
