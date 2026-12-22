import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  registrationRowKey,
  type ReconciliationRawRow,
} from './procurementReconciliation'
import { writeCollectionRows } from '../data/tables'
import type { Db } from '../db/database'
import { createTestDb } from '../db/testDb'
import {
  loadProcurementReconciliation,
  removeAlipayManualMatch,
  removeRegistrationManualMatch,
  saveAlipayManualMatch,
  saveRegistrationManualMatch,
} from './procurementReconciliationStore'

const O1 = '5127000000000000001'
const O2 = '5127000000000000002'
const PERIOD = '2026-11'
const NOW = '2026-12-22T00:00:00.000Z'

let ctx: { db: Db; close(): void }

beforeEach(() => {
  ctx = createTestDb()
})

afterEach(() => {
  ctx.close()
})

function addRawFile(
  db: Db,
  input: { id: string; source: string; ownerId: string; current?: boolean },
): void {
  db.prepare(
    `INSERT INTO "原始文件"
       ("编号","存储路径","原始文件名","哈希","来源","账期","所属类型","所属编号","所属名称",
        "版本批次编号","是否当前","解析状态","采集时间","上传用户编号")
     VALUES (?,?,?,?,?,?,'account',?,?,?,?,'done',?,NULL)`,
  ).run(
    input.id,
    `raw/${input.id}`,
    `${input.id}.bin`,
    input.id,
    input.source,
    PERIOD,
    input.ownerId,
    input.ownerId,
    input.id,
    input.current === false ? 0 : 1,
    NOW,
  )
}

function alipayRow(overrides: Partial<ReconciliationRawRow> = {}): ReconciliationRawRow {
  return {
    账号名称: '采购一',
    账务流水号: null,
    业务流水号: null,
    商户订单号: null,
    商品名称: null,
    发生时间: '2026-11-01 10:00:00',
    '收入金额（+元）': '0.00',
    '支出金额（-元）': '0.00',
    业务类型: '其它',
    备注: null,
    ...overrides,
  }
}

function seedSources(parts: {
  alipay?: ReconciliationRawRow[]
  alibaba?: ReconciliationRawRow[]
  registration?: ReconciliationRawRow[]
} = {}): void {
  if (parts.alibaba) {
    addRawFile(ctx.db, { id: 'rf-ali', source: 'alibaba-orders', ownerId: 'ali-acc' })
    writeCollectionRows(ctx.db, {
      itemId: 'alibaba-orders',
      tableName: '阿里巴巴订单明细',
      title: '阿里巴巴订单明细',
      rawFileId: 'rf-ali',
      accountId: 'ali-acc',
      period: PERIOD,
      now: NOW,
      rows: parts.alibaba,
    })
  }
  if (parts.alipay) {
    addRawFile(ctx.db, { id: 'rf-bill', source: 'procurement-alipay-bill', ownerId: 'acc-1' })
    writeCollectionRows(ctx.db, {
      itemId: 'procurement-alipay-bill',
      tableName: '采购支付宝账单',
      title: '采购支付宝账单',
      rawFileId: 'rf-bill',
      accountId: 'acc-1',
      period: PERIOD,
      now: NOW,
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
      rows: parts.alipay,
    })
  }
  if (parts.registration) {
    addRawFile(ctx.db, { id: 'rf-wps', source: 'wps-purchase-registration', ownerId: 'acc-wps' })
    writeCollectionRows(ctx.db, {
      itemId: 'wps-purchase-registration',
      tableName: '采购登记明细',
      title: '采购登记明细',
      rawFileId: 'rf-wps',
      accountId: 'acc-wps',
      period: PERIOD,
      now: NOW,
      rows: parts.registration,
    })
  }
}

const BASE_ORDERS: ReconciliationRawRow[] = [
  { 订单编号: O1, '实付款(元)': '30', 订单状态: '交易成功', 订单付款时间: '2026-11-01 10:00:02', 货品标题: '商品甲' },
  { 订单编号: O2, '实付款(元)': '20', 订单状态: '交易成功', 订单付款时间: '2026-11-01 11:00:02', 货品标题: '商品乙' },
]

const BASE_FLOWS: ReconciliationRawRow[] = [
  alipayRow({
    账务流水号: 'f-m',
    商品名称: '目标流水',
    支出金额: undefined,
    '支出金额（-元）': '-50.00',
    发生时间: '2026-11-05 10:00:00',
  }),
  alipayRow({
    账务流水号: 'f-m2',
    商品名称: '另一笔',
    '支出金额（-元）': '-20.00',
    发生时间: '2026-11-06 10:00:00',
  }),
]

function withoutUndefined(row: ReconciliationRawRow): ReconciliationRawRow {
  const copy: ReconciliationRawRow = {}
  for (const [key, value] of Object.entries(row)) {
    if (value !== undefined) copy[key] = value
  }
  return copy
}

describe('loadProcurementReconciliation', () => {
  it('returns the four views with warnings when tables are missing', async () => {
    const result = await loadProcurementReconciliation(ctx.db, PERIOD)
    expect(result.warnings).toHaveLength(3)
    expect(result.alipayRows).toEqual([])
    expect(result.orderAlipayRows).toEqual([])
    expect(result.registrationRows).toEqual([])
    expect(result.orderRegistrationRows).toEqual([])
    expect(result.staleManualMatches).toBe(0)
  })

  it('loads current rows only and builds all four views', async () => {
    addRawFile(ctx.db, {
      id: 'rf-ali-old',
      source: 'alibaba-orders',
      ownerId: 'ali-acc',
      current: false,
    })
    seedSources({
      alibaba: BASE_ORDERS,
      alipay: [
        alipayRow({
          账务流水号: 'f-direct',
          商户订单号: `T50060NP${O1}`,
          '支出金额（-元）': '-30.00',
          发生时间: '2026-11-01 10:00:03',
        }),
      ],
      registration: [
        {
          店铺: '店铺A',
          日期: '2026-11-01',
          子订单编号: 'sub-1',
          采购单号: O1,
          登记采购金额: '30',
          登记退款金额: '',
        },
      ],
    })
    writeCollectionRows(ctx.db, {
      itemId: 'alibaba-orders',
      tableName: '阿里巴巴订单明细',
      title: '阿里巴巴订单明细',
      rawFileId: 'rf-ali-old',
      accountId: 'ali-acc',
      period: PERIOD,
      now: NOW,
      rows: [
        {
          订单编号: '5127000000000000009',
          '实付款(元)': '99',
          订单状态: '交易成功',
          订单付款时间: '2026-11-01 10:00:02',
          货品标题: '旧文件',
        },
      ],
    })

    const result = await loadProcurementReconciliation(ctx.db, PERIOD)
    expect(result.alipayRows).toHaveLength(1)
    expect(result.alipayRows[0]).toMatchObject({ status: 'matched', stores: ['店铺A'] })
    expect(result.orderAlipayRows.map((r) => r.orderNo)).not.toContain('5127000000000000009')
    expect(result.orderRegistrationRows.find((r) => r.orderNo === O1)).toMatchObject({
      status: 'matched',
      stores: ['店铺A'],
    })
    expect(result.orderRegistrationRows.find((r) => r.orderNo === O2)?.status).toBe('unregistered')
  })

  it('rejects an invalid period', async () => {
    await expect(loadProcurementReconciliation(ctx.db, '2026-13')).rejects.toThrow(/无效的账期/)
  })
})

describe('manual Alipay matches', () => {
  it('saves, updates, reloads and removes a manual match with cascade delete', async () => {
    seedSources({ alibaba: BASE_ORDERS, alipay: BASE_FLOWS.map(withoutUndefined) })

    const saved = await saveAlipayManualMatch(ctx.db, {
      period: PERIOD,
      accountId: 'acc-1',
      transactionNo: 'f-m',
      orderNos: [O2, O1],
      differenceReason: '',
    })
    const flow = saved.alipayRows.find((r) => r.transactionNo === 'f-m')!
    expect(flow).toMatchObject({
      status: 'manual',
      matchedOrderNos: [O1, O2],
      differenceReason: null,
    })
    const rows = ctx.db
      .prepare(
        `SELECT "差额原因","创建人编号","创建时间" FROM "手工支付宝匹配" WHERE "账务流水号" = 'f-m'`,
      )
      .all() as { 差额原因: string; 创建人编号: string | null; 创建时间: string }[]
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ 差额原因: '', 创建人编号: null })
    expect(rows[0].创建人编号).toBeNull()
    expect(Number.isNaN(Date.parse(rows[0].创建时间))).toBe(false)

    const updated = await saveAlipayManualMatch(ctx.db, {
      period: PERIOD,
      accountId: 'acc-1',
      transactionNo: 'f-m',
      orderNos: [O1],
      differenceReason: ' 运费 ',
    })
    expect(updated.alipayRows.find((r) => r.transactionNo === 'f-m')).toMatchObject({
      status: 'manual',
      matchedOrderNos: [O1],
      differenceReason: '运费',
    })
    const items = ctx.db
      .prepare(`SELECT "订单编号" FROM "手工支付宝匹配订单"`)
      .all() as { 订单编号: string }[]
    expect(items).toEqual([{ 订单编号: O1 }])

    const reloaded = await loadProcurementReconciliation(ctx.db, PERIOD)
    expect(reloaded.alipayRows.find((r) => r.transactionNo === 'f-m')?.status).toBe('manual')
    expect(reloaded.staleManualMatches).toBe(0)

    const removed = await removeAlipayManualMatch(ctx.db, {
      period: PERIOD,
      accountId: 'acc-1',
      transactionNo: 'f-m',
    })
    expect(removed.alipayRows.find((r) => r.transactionNo === 'f-m')?.status).toBe('unmatched')
    expect(ctx.db.prepare(`SELECT * FROM "手工支付宝匹配"`).all()).toEqual([])
    expect(ctx.db.prepare(`SELECT * FROM "手工支付宝匹配订单"`).all()).toEqual([])
  })

  it('keeps the previous match when an update is rejected', async () => {
    seedSources({ alibaba: BASE_ORDERS, alipay: BASE_FLOWS.map(withoutUndefined) })

    await saveAlipayManualMatch(ctx.db, {
      period: PERIOD,
      accountId: 'acc-1',
      transactionNo: 'f-m',
      orderNos: [O1],
      differenceReason: 'orig',
    })

    await expect(
      saveAlipayManualMatch(ctx.db, {
        period: PERIOD,
        accountId: 'acc-1',
        transactionNo: 'f-m',
        orderNos: [O1],
        differenceReason: '',
      }),
    ).rejects.toThrow('勾选订单合计与流水金额不一致，请填写差额原因')

    const reloaded = await loadProcurementReconciliation(ctx.db, PERIOD)
    expect(reloaded.alipayRows.find((r) => r.transactionNo === 'f-m')).toMatchObject({
      status: 'manual',
      matchedOrderNos: [O1],
      differenceReason: 'orig',
    })
  })

  it('requires a difference reason when sums differ and validates availability', async () => {
    seedSources({ alibaba: BASE_ORDERS, alipay: BASE_FLOWS.map(withoutUndefined) })

    await expect(
      saveAlipayManualMatch(ctx.db, {
        period: PERIOD,
        accountId: 'acc-1',
        transactionNo: 'f-m',
        orderNos: [O1],
        differenceReason: '',
      }),
    ).rejects.toThrow('勾选订单合计与流水金额不一致，请填写差额原因')

    await expect(
      saveAlipayManualMatch(ctx.db, {
        period: PERIOD,
        accountId: 'acc-1',
        transactionNo: 'f-m',
        orderNos: [O1],
        differenceReason: 'x',
      }),
    ).resolves.toBeDefined()

    // Re-selecting the same manual match's orders must stay possible.
    await expect(
      saveAlipayManualMatch(ctx.db, {
        period: PERIOD,
        accountId: 'acc-1',
        transactionNo: 'f-m',
        orderNos: [O2],
        differenceReason: 'y',
      }),
    ).resolves.toBeDefined()

    // Another flow cannot claim an order already manually matched.
    await expect(
      saveAlipayManualMatch(ctx.db, {
        period: PERIOD,
        accountId: 'acc-1',
        transactionNo: 'f-m2',
        orderNos: [O2],
        differenceReason: '',
      }),
    ).rejects.toThrow(`订单 ${O2} 不可选（已匹配或无需匹配）`)

    await expect(
      saveAlipayManualMatch(ctx.db, {
        period: PERIOD,
        accountId: 'acc-1',
        transactionNo: 'missing',
        orderNos: [O1],
      }),
    ).rejects.toThrow('该支付宝流水当前不可匹配')

    await expect(
      saveAlipayManualMatch(ctx.db, {
        period: 'bad',
        accountId: 'acc-1',
        transactionNo: 'f-m',
        orderNos: [O1],
      }),
    ).rejects.toThrow(/无效的账期/)

    await expect(
      saveAlipayManualMatch(ctx.db, {
        period: PERIOD,
        accountId: ' ',
        transactionNo: 'f-m',
        orderNos: [O1],
      }),
    ).rejects.toThrow('缺少支付宝流水标识')

    await expect(
      saveAlipayManualMatch(ctx.db, {
        period: PERIOD,
        accountId: 'acc-1',
        transactionNo: '',
        orderNos: [O1],
      }),
    ).rejects.toThrow('缺少支付宝流水标识')
  })
})

describe('manual registration matches', () => {
  const badRow: ReconciliationRawRow = {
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

  it('saves, applies, reloads and removes a manual registration match with cascade delete', async () => {
    seedSources({ alibaba: BASE_ORDERS, registration: [badRow] })

    const saved = await saveRegistrationManualMatch(ctx.db, {
      period: PERIOD,
      registrationKey: badKey,
      orderNos: [O2],
    })
    expect(saved.registrationRows[0]).toMatchObject({
      status: 'manual',
      matchSource: 'manual',
      matchedOrderNos: [O2],
      unmatchedReason: null,
    })
    expect(saved.orderRegistrationRows.find((r) => r.orderNo === O2)).toMatchObject({
      status: 'manual',
      matchSource: 'manual',
      manualMatchKey: badKey,
      stores: ['店铺C'],
      registeredPurchaseCents: 8800,
    })
    const rows = ctx.db
      .prepare(`SELECT "创建人编号" FROM "手工登记匹配" WHERE "登记行标识" = ?`)
      .all(badKey) as { 创建人编号: string | null }[]
    expect(rows).toEqual([{ 创建人编号: null }])

    const reloaded = await loadProcurementReconciliation(ctx.db, PERIOD)
    expect(reloaded.registrationRows[0].status).toBe('manual')
    expect(reloaded.staleManualMatches).toBe(0)

    const removed = await removeRegistrationManualMatch(ctx.db, {
      period: PERIOD,
      registrationKey: badKey,
    })
    expect(removed.registrationRows[0]).toMatchObject({
      status: 'unmatched',
      unmatchedReason: '无有效采购单号',
    })
    expect(removed.orderRegistrationRows.find((r) => r.orderNo === O2)?.status).toBe('unregistered')
    expect(ctx.db.prepare(`SELECT * FROM "手工登记匹配"`).all()).toEqual([])
    expect(ctx.db.prepare(`SELECT * FROM "手工登记匹配订单"`).all()).toEqual([])
  })

  it('rejects unavailable rows and already registered orders', async () => {
    seedSources({
      alibaba: BASE_ORDERS,
      registration: [
        badRow,
        {
          店铺: '店铺A',
          日期: '2026-11-01',
          子订单编号: 'auto-o1',
          采购单号: O1,
          登记采购金额: '30',
          登记退款金额: '',
        },
      ],
    })

    await expect(
      saveRegistrationManualMatch(ctx.db, {
        period: PERIOD,
        registrationKey: badKey,
        orderNos: [],
      }),
    ).rejects.toThrow('请至少选择一张 1688 订单')
    await expect(
      saveRegistrationManualMatch(ctx.db, {
        period: PERIOD,
        registrationKey: 'missing',
        orderNos: [O2],
      }),
    ).rejects.toThrow('该采购登记行当前不可匹配')
    await expect(
      saveRegistrationManualMatch(ctx.db, {
        period: PERIOD,
        registrationKey: badKey,
        orderNos: [O1],
      }),
    ).rejects.toThrow(`订单 ${O1} 不可选（已登记或无需登记）`)
    await expect(
      saveRegistrationManualMatch(ctx.db, {
        period: PERIOD,
        registrationKey: '  ',
        orderNos: [O2],
      }),
    ).rejects.toThrow('缺少采购登记行标识')
    await expect(
      saveRegistrationManualMatch(ctx.db, {
        period: 'bad',
        registrationKey: badKey,
        orderNos: [O2],
      }),
    ).rejects.toThrow(/无效的账期/)
  })
})
