import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer } from './app'
import { createAuthService } from './auth/auth'
import { writeCollectionRows } from './data/tables'
import { createTestPgDb } from './db/testDb'

let ctx: Awaited<ReturnType<typeof createTestPgDb>>
let dataDir: string

beforeAll(async () => {
  ctx = await createTestPgDb()
  dataDir = mkdtempSync(join(tmpdir(), 'wb-stat-route-'))
  await createAuthService(ctx.db).ensureAdmin('admin', 'pw')
})

afterAll(async () => {
  rmSync(dataDir, { recursive: true, force: true })
  await ctx.cleanup()
})

describe('statistics compute route', () => {
  it('returns result, handles missing table/item errors and requires auth', async () => {
    const app = createServer({ db: ctx.db, dataDir })
    try {
      const login = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'admin', password: 'pw' },
      })
      const headers = {
        authorization: `Bearer ${(login.json() as { result: { token: string } }).result.token}`,
      }

      const missingTable = await app.inject({
        method: 'POST',
        url: '/api/statistics/compute',
        headers,
        payload: {
          itemId: 'store-sales-expense',
          period: '2026-11',
          params: {},
          stores: [{ id: 's1', name: '联调店' }],
        },
      })
      expect(missingTable.statusCode).toBe(400)
      expect((missingTable.json() as { error: { message: string } }).error.message).toContain(
        '尚未创建',
      )

      await ctx.db.query(
        `INSERT INTO "原始文件"
           ("编号","存储路径","原始文件名","哈希","来源","账期","所属类型","所属编号","所属名称",
            "版本批次编号","是否当前","解析状态","采集时间","上传用户编号")
         VALUES ('rf-1','raw/rf-1.json','rf-1.json','h1','jst-orders','2026-11','account','acc-1','二组','b1',true,'done',now(),NULL)`,
      )
      await writeCollectionRows(ctx.db, {
        itemId: 'jst-orders',
        tableName: '聚水潭订单明细',
        title: '聚水潭订单明细',
        rawFileId: 'rf-1',
        accountId: 'acc-1',
        period: '2026-11',
        rows: [{ 店铺名称: '联调店', 内部订单号: 'A1', 卖家实收: 100 }],
        now: new Date().toISOString(),
      })

      const ok = await app.inject({
        method: 'POST',
        url: '/api/statistics/compute',
        headers,
        payload: {
          itemId: 'store-sales-expense',
          period: '2026-11',
          params: {},
          stores: [{ id: 's1', name: '联调店' }],
        },
      })
      expect(ok.statusCode).toBe(200)
      const result = (ok.json() as { result: { metrics: Array<{ key: string; valueCents: number }> } }).result
      expect(result.metrics.find((m) => m.key === 'sales_cents')?.valueCents).toBe(10000)

      const unknownItem = await app.inject({
        method: 'POST',
        url: '/api/statistics/compute',
        headers,
        payload: { itemId: 'nope', period: '2026-11', params: {}, stores: [] },
      })
      expect(unknownItem.statusCode).toBe(404)

      const unauth = await app.inject({
        method: 'POST',
        url: '/api/statistics/compute',
        payload: { itemId: 'store-sales-expense', period: '2026-11', params: {}, stores: [] },
      })
      expect(unauth.statusCode).toBe(401)
    } finally {
      await app.close()
    }
  })
})
