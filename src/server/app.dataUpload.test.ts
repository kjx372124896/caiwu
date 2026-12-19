import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer } from './app'
import { createAuthService } from './auth/auth'
import { createTestPgDb } from './db/testDb'

let ctx: Awaited<ReturnType<typeof createTestPgDb>>
let dataDir: string
let token: string

beforeAll(async () => {
  ctx = await createTestPgDb()
  dataDir = mkdtempSync(join(tmpdir(), 'wb-upload-route-'))
  await createAuthService(ctx.db).ensureAdmin('admin', 'pw')
})

afterAll(async () => {
  rmSync(dataDir, { recursive: true, force: true })
  await ctx.cleanup()
})

function multipart(
  fields: Record<string, string>,
  file?: { name: string; content: string },
): { payload: Buffer; contentType: string } {
  const boundary = '----wbTestBoundary123456'
  const chunks: Buffer[] = []
  for (const [name, value] of Object.entries(fields)) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
        'utf8',
      ),
    )
  }
  if (file) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: application/json\r\n\r\n`,
        'utf8',
      ),
    )
    chunks.push(Buffer.from(file.content, 'utf8'))
    chunks.push(Buffer.from('\r\n', 'utf8'))
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'))
  return { payload: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` }
}

describe('data upload and download routes', () => {
  it('uploads, checks account data and downloads with UTF-8 filename header', async () => {
    const app = createServer({ db: ctx.db, dataDir })
    try {
      const login = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'admin', password: 'pw' },
      })
      token = (login.json() as { result: { token: string } }).result.token

      const content = JSON.stringify([
        { 内部订单号: 7001, 店铺名称: '路由店', 卖家实收: 9.9, SKU: 'R1' },
      ])
      const body = multipart(
        {
          itemId: 'jst-orders',
          period: '2026-11',
          accountId: 'acc-route',
          accountName: '路由账号',
          params: '{}',
          fileName: '订单报表.json',
        },
        { name: '订单报表.json', content },
      )
      const upload = await app.inject({
        method: 'POST',
        url: '/api/raw-files',
        headers: { authorization: `Bearer ${token}`, 'content-type': body.contentType },
        payload: body.payload,
      })
      expect(upload.statusCode).toBe(200)
      const result = (upload.json() as { result: { rawFile: { id: string; ownerName: string }; parseStatus: string; rowCount: number } }).result
      expect(result.parseStatus).toBe('done')
      expect(result.rowCount).toBe(1)
      expect(result.rawFile.ownerName).toBe('路由账号')

      const hasData = await app.inject({
        method: 'POST',
        url: '/api/data/hasAccountData',
        headers: { authorization: `Bearer ${token}` },
        payload: { accountId: 'acc-route' },
      })
      expect(hasData.statusCode).toBe(200)
      expect((hasData.json() as { result: { hasData: boolean } }).result).toEqual({ hasData: true })

      const download = await app.inject({
        method: 'GET',
        url: `/api/raw-files/${result.rawFile.id}/download`,
        headers: { authorization: `Bearer ${token}` },
      })
      expect(download.statusCode, download.body).toBe(200)
      expect(download.body).toBe(content)
      expect(download.headers['content-disposition']).toContain(
        `filename*=UTF-8''${encodeURIComponent('订单报表.json')}`,
      )

      const unauthBody = multipart(
        {
          itemId: 'jst-orders',
          period: '2026-11',
          accountId: 'acc-x',
          accountName: 'x',
          params: '{}',
          fileName: 'a.json',
        },
        { name: 'a.json', content: '[]' },
      )
      const unauth = await app.inject({
        method: 'POST',
        url: '/api/raw-files',
        headers: { 'content-type': unauthBody.contentType },
        payload: unauthBody.payload,
      })
      expect(unauth.statusCode).toBe(401)
    } finally {
      await app.close()
    }
  })

  it('returns 400 for upload validation and business errors instead of 500', async () => {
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
      const cases: Array<{ name: string; fields: Record<string, string>; message: RegExp }> = [
        {
          name: 'unknown item',
          fields: { itemId: 'nope' },
          message: /未注册的采集项/,
        },
        {
          name: 'invalid period',
          fields: { period: '2026-13' },
          message: /Invalid period/,
        },
        {
          name: 'ownerId traversal',
          fields: { accountId: '../escape' },
          message: /Invalid ownerId/,
        },
        {
          name: 'malformed params',
          fields: { params: '{bad' },
          message: /参数格式错误/,
        },
      ]
      for (const testCase of cases) {
        const body = multipart(
          {
            itemId: 'jst-orders',
            period: '2026-11',
            accountId: 'acc-route',
            accountName: '路由账号',
            params: '{}',
            fileName: 'a.json',
            ...testCase.fields,
          },
          { name: 'a.json', content: '[]' },
        )
        const res = await app.inject({
          method: 'POST',
          url: '/api/raw-files',
          headers: { ...headers, 'content-type': body.contentType },
          payload: body.payload,
        })
        expect(res.statusCode, testCase.name).toBe(400)
        const error = (res.json() as { error: { message: string } }).error
        expect(error.message, testCase.name).toMatch(testCase.message)
        expect(error.message, testCase.name).not.toContain('服务器内部错误')
      }
    } finally {
      await app.close()
    }
  })
})
