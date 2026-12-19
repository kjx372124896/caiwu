import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer } from './app'
import { createAuthService } from './auth/auth'
import { createTestPgDb } from './db/testDb'

let ctx: Awaited<ReturnType<typeof createTestPgDb>>
let dataDir: string

beforeAll(async () => {
  ctx = await createTestPgDb()
  dataDir = mkdtempSync(join(tmpdir(), 'wb-server-auth-'))
  const auth = createAuthService(ctx.db)
  await auth.ensureAdmin('admin', 'secret-pass')
})

afterAll(async () => {
  rmSync(dataDir, { recursive: true, force: true })
  await ctx.cleanup()
})

function makeApp() {
  return createServer({ db: ctx.db, dataDir })
}

describe('auth routes', () => {
  it('logs in, reads me with token, hashes stored token and logs out', async () => {
    const app = makeApp()
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'admin', password: 'secret-pass' },
      })
      expect(res.statusCode).toBe(200)
      const body = res.json() as {
        result: { token: string; expiresAt: string; user: { username: string } }
      }
      expect(body.result.token).toBeTruthy()
      expect(body.result.user.username).toBe('admin')

      const rows = await ctx.db.queryRows<{ 令牌哈希: string }>(`SELECT "令牌哈希" FROM "登录会话"`)
      const expected = createHash('sha256').update(body.result.token).digest('hex')
      expect(rows.map((r) => r.令牌哈希)).toEqual([expected])
      expect(rows[0].令牌哈希).not.toBe(body.result.token)

      const me = await app.inject({
        method: 'GET',
        url: '/api/auth/me',
        headers: { authorization: `Bearer ${body.result.token}` },
      })
      expect(me.statusCode).toBe(200)
      expect((me.json() as { result: { username: string } }).result.username).toBe('admin')

      const unauthorized = await app.inject({ method: 'GET', url: '/api/auth/me' })
      expect(unauthorized.statusCode).toBe(401)
      const fake = await app.inject({
        method: 'GET',
        url: '/api/auth/me',
        headers: { authorization: 'Bearer nope' },
      })
      expect(fake.statusCode).toBe(401)

      const logout = await app.inject({
        method: 'POST',
        url: '/api/auth/logout',
        headers: { authorization: `Bearer ${body.result.token}` },
      })
      expect(logout.statusCode).toBe(200)

      const afterLogout = await app.inject({
        method: 'GET',
        url: '/api/auth/me',
        headers: { authorization: `Bearer ${body.result.token}` },
      })
      expect(afterLogout.statusCode).toBe(401)
    } finally {
      await app.close()
    }
  })

  it('rejects wrong password and disabled users with 401', async () => {
    const app = makeApp()
    try {
      const wrong = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'admin', password: 'wrong' },
      })
      expect(wrong.statusCode).toBe(401)
      expect((wrong.json() as { error: { message: string } }).error.message).toBe('用户名或密码错误')

      await ctx.db.query(`UPDATE "用户" SET "是否停用" = true WHERE "用户名" = 'admin'`)
      const disabled = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'admin', password: 'secret-pass' },
      })
      expect(disabled.statusCode).toBe(401)
      await ctx.db.query(`UPDATE "用户" SET "是否停用" = false WHERE "用户名" = 'admin'`)
    } finally {
      await app.close()
    }
  })

  it('reports health without authentication', async () => {
    const app = makeApp()
    try {
      const res = await app.inject({ method: 'GET', url: '/api/health' })
      expect(res.statusCode).toBe(200)
      expect(res.json()).toMatchObject({ ok: true })
    } finally {
      await app.close()
    }
  })
})
