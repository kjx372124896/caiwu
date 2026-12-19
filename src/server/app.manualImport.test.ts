import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ALIPAY_BILL_HEADERS } from '../core/imports/alipayBill'
import { createServer } from './app'
import { createAuthService } from './auth/auth'
import { createTestPgDb } from './db/testDb'

let ctx: Awaited<ReturnType<typeof createTestPgDb>>
let dataDir: string
let token: string

const HEADER_LINE = ALIPAY_BILL_HEADERS.join(',')

function billCsv(account: string, period: string, rows: string[]): string {
  const [year, month] = period.split('-')
  return [
    '#支付宝账务明细查询',
    `#账号：[${account}]`,
    `#起始日期：[${year}年${month}月01日 00:00:00]   终止日期：[2026年12月01日 00:00:00]`,
    '#-----------------------------------------账务明细列表----------------------------------------',
    HEADER_LINE,
    ...rows,
    '#-----------------------------------------账务明细列表结束------------------------------------',
    '',
  ].join('\r\n')
}

function multipartCell(
  fields: Record<string, string>,
  file: { name: string; content: string },
): { payload: Buffer; contentType: string } {
  const boundary = '----wbManualImportBoundary'
  const chunks: Buffer[] = []
  for (const [name, value] of Object.entries(fields)) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
        'utf8',
      ),
    )
  }
  chunks.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: text/csv\r\n\r\n`,
      'utf8',
    ),
  )
  chunks.push(Buffer.from(file.content, 'utf8'))
  chunks.push(Buffer.from('\r\n', 'utf8'))
  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'))
  return { payload: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` }
}

async function postJson(
  app: ReturnType<typeof createServer>,
  url: string,
  payload: Record<string, unknown>,
): Promise<{ statusCode: number; body: any }> {
  const res = await app.inject({
    method: 'POST',
    url,
    headers: { authorization: `Bearer ${token}` },
    payload,
  })
  return { statusCode: res.statusCode, body: res.json() }
}

async function uploadBill(
  app: ReturnType<typeof createServer>,
  datasetId: string,
  fileName: string,
  content: string,
): Promise<{ statusCode: number; body: any }> {
  const body = multipartCell({ datasetId, fileName }, { name: fileName, content })
  const res = await app.inject({
    method: 'POST',
    url: '/api/manual-imports',
    headers: { authorization: `Bearer ${token}`, 'content-type': body.contentType },
    payload: body.payload,
  })
  return { statusCode: res.statusCode, body: res.json() }
}

async function saveMapping(
  app: ReturnType<typeof createServer>,
  datasetId: string,
  accountId: string,
  accountName: string,
): Promise<{ statusCode: number; body: any }> {
  return postJson(app, '/api/data/saveBillAccountMapping', {
    datasetId,
    accountId,
    accountName,
  })
}

beforeAll(async () => {
  ctx = await createTestPgDb()
  dataDir = mkdtempSync(join(tmpdir(), 'wb-manual-import-'))
  await createAuthService(ctx.db).ensureAdmin('admin', 'pw')
  const app = createServer({ db: ctx.db, dataDir })
  try {
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: 'pw' },
    })
    token = (login.json() as { result: { token: string } }).result.token
  } finally {
    await app.close()
  }
})

afterAll(async () => {
  rmSync(dataDir, { recursive: true, force: true })
  await ctx.cleanup()
})

describe('manual Alipay bill import', () => {
  it('lists the two builtin manual datasets and queries them empty before import', async () => {
    const app = createServer({ db: ctx.db, dataDir })
    try {
      const datasets = await postJson(app, '/api/data/datasets', {})
      expect(datasets.statusCode).toBe(200)
      const list = datasets.body.result as Array<{
        id: string
        title: string
        table: string
        manualImport?: boolean
        columns: Array<{ key: string }>
      }>
      const manual = list.filter((item) => item.manualImport)
      expect(manual.map((item) => [item.id, item.title, item.table])).toEqual([
        ['store-alipay-bill', '店铺支付宝账单', '店铺支付宝账单'],
        ['procurement-alipay-bill', '采购支付宝账单', '采购支付宝账单'],
      ])
      for (const item of manual) {
        expect(item.columns.map((c) => c.key)).toEqual(['账号名称', ...ALIPAY_BILL_HEADERS])
      }

      const query = await postJson(app, '/api/data/queryDataset', {
        datasetId: 'store-alipay-bill',
        limit: 50,
        offset: 0,
      })
      expect(query.statusCode).toBe(200)
      expect(query.body.result.total).toBe(0)
      expect(query.body.result.columns.map((c: { key: string }) => c.key)).toEqual([
        '账号名称',
        ...ALIPAY_BILL_HEADERS,
      ])
    } finally {
      await app.close()
    }
  })

  it('rejects imports for unmapped bill accounts without writing files or rows', async () => {
    const app = createServer({ db: ctx.db, dataDir })
    try {
      const account = '20880000000000000009'
      const content = billCsv(account, '2026-09', [
        '1570854945065821200\t,BIZ-U\t,ORDER-U\t,商品U\t,2026-09-01 10:00:00,对方U\t,10.00,0.00,10.00,支付宝,交易付款,备注U\t',
      ])
      const uploaded = await uploadBill(
        app,
        'store-alipay-bill',
        `${account}_202609_账务明细_1.csv`,
        content,
      )
      expect(uploaded.statusCode).toBe(400)
      expect(uploaded.body.error.message).toContain(account)
      expect(uploaded.body.error.message).toContain(
        '未配置账号映射，请先点击「账号映射」配置后再导入',
      )

      const rawFiles = await postJson(app, '/api/data/listRawFiles', {
        source: 'store-alipay-bill',
        period: '2026-09',
      })
      expect(rawFiles.body.result).toEqual([])
      const query = await postJson(app, '/api/data/queryDataset', {
        datasetId: 'store-alipay-bill',
        period: '2026-09',
        limit: 50,
        offset: 0,
      })
      expect(query.body.result.total).toBe(0)
    } finally {
      await app.close()
    }
  })

  it('manages per-dataset account mappings through the API', async () => {
    const app = createServer({ db: ctx.db, dataDir })
    try {
      const account = '20880000000000000010'
      const unknown = await saveMapping(app, 'missing', account, '名称')
      expect(unknown.statusCode).toBe(400)
      expect(unknown.body.error.message).toContain('未知的手动导入数据表')

      const storeSaved = await saveMapping(app, 'store-alipay-bill', account, '店铺映射')
      expect(storeSaved.statusCode, JSON.stringify(storeSaved.body)).toBe(200)
      expect(storeSaved.body.result).toMatchObject({
        datasetId: 'store-alipay-bill',
        accountId: account,
        accountName: '店铺映射',
      })
      const procurementSaved = await saveMapping(
        app,
        'procurement-alipay-bill',
        account,
        '采购映射',
      )
      expect(procurementSaved.statusCode).toBe(200)

      const storeList = await postJson(app, '/api/data/listBillAccountMappings', {
        datasetId: 'store-alipay-bill',
      })
      expect(storeList.statusCode).toBe(200)
      expect(storeList.body.result).toEqual([
        expect.objectContaining({ datasetId: 'store-alipay-bill', accountId: account, accountName: '店铺映射' }),
      ])
      const procurementList = await postJson(app, '/api/data/listBillAccountMappings', {
        datasetId: 'procurement-alipay-bill',
      })
      expect(procurementList.body.result).toEqual([
        expect.objectContaining({ datasetId: 'procurement-alipay-bill', accountId: account, accountName: '采购映射' }),
      ])

      const removed = await postJson(app, '/api/data/removeBillAccountMapping', {
        datasetId: 'store-alipay-bill',
        accountId: account,
      })
      expect(removed.statusCode).toBe(200)
      expect(removed.body.result).toBeNull()
      const afterRemove = await postJson(app, '/api/data/listBillAccountMappings', {
        datasetId: 'store-alipay-bill',
      })
      expect(afterRemove.body.result).toEqual([])
      const listUnknown = await postJson(app, '/api/data/listBillAccountMappings', {
        datasetId: 'missing',
      })
      expect(listUnknown.statusCode).toBe(400)
    } finally {
      await app.close()
    }
  })

  it('imports, deduplicates and versions bills for both manual tables', async () => {
    const app = createServer({ db: ctx.db, dataDir })
    try {
      const storeAccount = '20886427316302000156'
      const storeName = '店铺A'
      const storeFile = `${storeAccount}_202611_账务明细_1.csv`
      const rowA =
        '1570854945065821200\t,20261101020070011540200042199857\t,T200P1\t,商品A\t,2026-11-01 12:00:42,对方公司\t,100.00,0.00,6357.66,支付宝,交易付款,备注A\t'
      const rowB =
        '1570855798455620200\t,P20261101091206a3947dd0828d\t,\t,\t,2026-11-01 13:00:00,2088************0156\t,0.00,-200.00,6157.66,支付宝,在线支付,\t'
      const content = billCsv(storeAccount, '2026-11', [rowA, rowB])

      const saved = await saveMapping(app, 'store-alipay-bill', storeAccount, storeName)
      expect(saved.statusCode, JSON.stringify(saved.body)).toBe(200)

      const uploaded = await uploadBill(app, 'store-alipay-bill', storeFile, content)
      expect(uploaded.statusCode, JSON.stringify(uploaded.body)).toBe(200)
      const result = uploaded.body.result
      expect(result.parseStatus).toBe('done')
      expect(result.rowCount).toBe(2)
      expect(result.tableName).toBe('店铺支付宝账单')
      expect(result.columnCount).toBe(13)
      expect(result.rawFile).toMatchObject({
        source: 'store-alipay-bill',
        period: '2026-11',
        ownerId: storeAccount,
        ownerName: storeName,
        isCurrent: true,
      })

      const datasets = await postJson(app, '/api/data/datasets', {})
      const storeDef = (datasets.body.result as Array<{ id: string; manualImport?: boolean; columns: Array<{ key: string }> }>).find(
        (item) => item.id === 'store-alipay-bill',
      )
      expect(storeDef?.manualImport).toBe(true)
      expect(storeDef?.columns.map((c) => c.key)).toEqual(['账号名称', ...ALIPAY_BILL_HEADERS])

      const query = await postJson(app, '/api/data/queryDataset', {
        datasetId: 'store-alipay-bill',
        period: '2026-11',
        limit: 50,
        offset: 0,
      })
      expect(query.body.result.total).toBe(2)
      expect(query.body.result.rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            账号名称: storeName,
            账务流水号: '1570854945065821200',
            商品名称: '商品A',
            对方账号: '对方公司',
            '收入金额（+元）': '100.00',
            '支出金额（-元）': '0.00',
            '账户余额（元）': '6357.66',
            备注: '备注A',
          }),
          expect.objectContaining({
            账号名称: storeName,
            账务流水号: '1570855798455620200',
            商户订单号: null,
            商品名称: null,
            '支出金额（-元）': '-200.00',
            备注: null,
          }),
        ]),
      )

      const keyword = await postJson(app, '/api/data/queryDataset', {
        datasetId: 'store-alipay-bill',
        keyword: '商品A',
        limit: 50,
        offset: 0,
      })
      expect(keyword.body.result.total).toBe(1)

      // Same content again: idempotent, no extra raw file or rows.
      const again = await uploadBill(app, 'store-alipay-bill', storeFile, content)
      expect(again.statusCode).toBe(200)
      expect(again.body.result.rowCount).toBe(2)
      let rawFiles = await postJson(app, '/api/data/listRawFiles', { source: 'store-alipay-bill' })
      expect(rawFiles.body.result).toHaveLength(1)
      let afterAgain = await postJson(app, '/api/data/queryDataset', {
        datasetId: 'store-alipay-bill',
        period: '2026-11',
        limit: 50,
        offset: 0,
      })
      expect(afterAgain.body.result.total).toBe(2)

      // New content for the same period becomes the current version.
      const changed = billCsv(storeAccount, '2026-11', [
        '1570999999999999999\t,BIZ2\t,ORDER2\t,商品B\t,2026-11-02 09:00:00,对方B\t,50.00,0.00,10.00,支付宝,交易付款,备注B\t',
      ])
      const newer = await uploadBill(app, 'store-alipay-bill', storeFile, changed)
      expect(newer.statusCode).toBe(200)
      expect(newer.body.result.rowCount).toBe(1)
      rawFiles = await postJson(app, '/api/data/listRawFiles', { source: 'store-alipay-bill' })
      const files = rawFiles.body.result as Array<{ isCurrent: boolean; period: string }>
      expect(files).toHaveLength(2)
      expect(files.filter((f) => f.isCurrent)).toHaveLength(1)
      const latest = await postJson(app, '/api/data/queryDataset', {
        datasetId: 'store-alipay-bill',
        period: '2026-11',
        limit: 50,
        offset: 0,
      })
      expect(latest.body.result.total).toBe(1)
      expect(latest.body.result.rows[0].商品名称).toBe('商品B')

      // Second manual table works independently: store mapping does not authorize procurement imports.
      const procurementAccount = '20889805834192210156'
      const procurementCsv = billCsv(procurementAccount, '2026-11', [
        '1570882784876919220\t,P20261101091206a3947dd0828d01239043000149221\t,\t,\t,2026-11-01 09:12:12,2088************0156\t,0.00,-102.62,603.89,支付宝,在线支付,\t',
      ])
      const blockedProcurement = await uploadBill(
        app,
        'procurement-alipay-bill',
        `${procurementAccount}_202611_账务明细_1.csv`,
        procurementCsv,
      )
      expect(blockedProcurement.statusCode).toBe(400)
      expect(blockedProcurement.body.error.message).toContain('未配置账号映射')

      const procurementName = '采购A'
      const savedProcurement = await saveMapping(
        app,
        'procurement-alipay-bill',
        procurementAccount,
        procurementName,
      )
      expect(savedProcurement.statusCode).toBe(200)
      const procurement = await uploadBill(
        app,
        'procurement-alipay-bill',
        `${procurementAccount}_202611_账务明细_1.csv`,
        procurementCsv,
      )
      expect(procurement.statusCode, JSON.stringify(procurement.body)).toBe(200)
      expect(procurement.body.result.tableName).toBe('采购支付宝账单')
      expect(procurement.body.result.columnCount).toBe(13)
      expect(procurement.body.result.rawFile).toMatchObject({
        source: 'procurement-alipay-bill',
        period: '2026-11',
        ownerId: procurementAccount,
        ownerName: procurementName,
      })
      const procurementQuery = await postJson(app, '/api/data/queryDataset', {
        datasetId: 'procurement-alipay-bill',
        limit: 50,
        offset: 0,
      })
      expect(procurementQuery.body.result.total).toBe(1)
      expect(procurementQuery.body.result.rows[0].账号名称).toBe(procurementName)
      expect(procurementQuery.body.result.rows[0].业务流水号).toBe(
        'P20261101091206a3947dd0828d01239043000149221',
      )
    } finally {
      await app.close()
    }
  })

  it('returns 400 for unknown datasets and invalid bills, and 401 without auth', async () => {
    const app = createServer({ db: ctx.db, dataDir })
    try {
      const unknown = await uploadBill(app, 'missing-dataset', 'a.csv', 'x')
      expect(unknown.statusCode).toBe(400)
      expect(unknown.body.error.message).toContain('未知的手动导入数据表')

      const invalid = await uploadBill(app, 'store-alipay-bill', 'bad.csv', '不是账单\n1,2,3')
      expect(invalid.statusCode).toBe(400)
      expect(invalid.body.error.message).toContain('不是有效的支付宝账务明细 CSV')

      const noAuth = await app.inject({
        method: 'POST',
        url: '/api/manual-imports',
        payload: {},
      })
      expect(noAuth.statusCode).toBe(401)
    } finally {
      await app.close()
    }
  })
})
