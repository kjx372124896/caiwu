import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer } from './app'
import { createAuthService } from './auth/auth'
import { BUILTIN_COLLECTION_ITEMS } from '../core/collection/items/index'
import { createCollectionRegistry } from '../core/collection/registry'
import { importRawFileAndIngest } from './data/rawFiles'
import { createTestPgDb } from './db/testDb'

let ctx: Awaited<ReturnType<typeof createTestPgDb>>
let dataDir: string
let workDir: string
let token: string

beforeAll(async () => {
  ctx = await createTestPgDb()
  dataDir = mkdtempSync(join(tmpdir(), 'wb-dataquery-data-'))
  workDir = mkdtempSync(join(tmpdir(), 'wb-dataquery-work-'))
  await createAuthService(ctx.db).ensureAdmin('admin', 'pw')
  const dir = join(workDir, 'one')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'data.json')
  writeFileSync(file, JSON.stringify([{ 内部订单号: 42, 店铺名称: '路由店', SKU: 'R1' }]), 'utf8')
  const registry = createCollectionRegistry()
  for (const item of BUILTIN_COLLECTION_ITEMS) registry.register(item)
  await importRawFileAndIngest(
    ctx.db,
    registry,
    {
      sourceFile: file,
      fileName: 'data.json',
      source: 'jst-orders',
      period: '2026-11',
      ownerType: 'account',
      ownerId: 'acc-1',
      ownerName: '二组',
      uploadUserId: null,
      params: {},
    },
    { dataDir },
  )
})

afterAll(async () => {
  rmSync(dataDir, { recursive: true, force: true })
  rmSync(workDir, { recursive: true, force: true })
  await ctx.cleanup()
})

describe('data query routes', () => {
  it('serves datasets, query and raw files with auth', async () => {
    const app = createServer({ db: ctx.db, dataDir })
    try {
      const login = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'admin', password: 'pw' },
      })
      token = (login.json() as { result: { token: string } }).result.token
      const headers = { authorization: `Bearer ${token}` }

      const datasets = await app.inject({ method: 'POST', url: '/api/data/datasets', headers, payload: {} })
      expect(datasets.statusCode).toBe(200)
      const datasetList = (datasets.json() as { result: Array<{ id: string; manualImport?: boolean }> }).result
      expect(datasetList.map((d) => [d.id, Boolean(d.manualImport)])).toEqual([
        ['jst-orders', false],
        ['store-alipay-bill', true],
        ['procurement-alipay-bill', true],
      ])

      const query = await app.inject({
        method: 'POST',
        url: '/api/data/queryDataset',
        headers,
        payload: { datasetId: 'jst-orders', period: '2026-11' },
      })
      expect(query.statusCode).toBe(200)
      const queryResult = (query.json() as { result: { total: number; rows: Record<string, unknown>[] } }).result
      expect(queryResult.total).toBe(1)
      expect(queryResult.rows[0]).toMatchObject({ 内部订单号: '42', SKU: 'R1' })

      const rawFiles = await app.inject({
        method: 'POST',
        url: '/api/data/listRawFiles',
        headers,
        payload: { period: '2026-11' },
      })
      expect(rawFiles.statusCode).toBe(200)
      const list = (rawFiles.json() as { result: Array<{ ownerName: string }> }).result
      expect(list).toHaveLength(1)
      expect(list[0].ownerName).toBe('二组')

      const unauth = await app.inject({
        method: 'POST',
        url: '/api/data/datasets',
        payload: {},
      })
      expect(unauth.statusCode).toBe(401)
    } finally {
      await app.close()
    }
  })
})
