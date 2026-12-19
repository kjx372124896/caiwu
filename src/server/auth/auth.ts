import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { PgDb } from '../db/pgDb'
import { hashPassword, verifyPassword } from './password'

export interface AuthUser {
  id: string
  username: string
  displayName: string
}

export interface LoginResult {
  token: string
  expiresAt: string
  user: AuthUser
}

export class AuthError extends Error {
  readonly statusCode = 401
  readonly code = 'UNAUTHORIZED'

  constructor(message = '未登录或登录已过期') {
    super(message)
    this.name = 'AuthError'
  }
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

interface UserRow {
  编号: string
  用户名: string
  显示名称: string
  密码哈希: string
  是否停用: boolean
}

export interface AuthService {
  login(username: string, password: string): Promise<LoginResult>
  logout(token: string): Promise<void>
  authenticate(token: string): Promise<AuthUser>
  ensureAdmin(username: string, password: string): Promise<void>
}

export function createAuthService(
  db: PgDb,
  opts: { now?: () => Date; newId?: () => string; sessionTtlDays?: number } = {},
): AuthService {
  const now = opts.now ?? (() => new Date())
  const newId = opts.newId ?? randomUUID
  const ttlDays = opts.sessionTtlDays ?? 7

  async function login(username: string, password: string): Promise<LoginResult> {
    const rows = await db.queryRows<UserRow>(
      `SELECT "编号","用户名","显示名称","密码哈希","是否停用"
         FROM "用户" WHERE "用户名" = $1`,
      [username],
    )
    const row = rows[0]
    if (!row || row.是否停用) throw new AuthError('用户名或密码错误')
    if (!(await verifyPassword(password, row.密码哈希))) {
      throw new AuthError('用户名或密码错误')
    }
    const token = randomBytes(32).toString('base64url')
    const tokenHash = sha256Hex(token)
    const created = now()
    const expires = new Date(created.getTime() + ttlDays * 86_400_000)
    await db.query(
      `INSERT INTO "登录会话" ("令牌哈希","用户编号","创建时间","过期时间") VALUES ($1,$2,$3,$4)`,
      [tokenHash, row.编号, created.toISOString(), expires.toISOString()],
    )
    return {
      token,
      expiresAt: expires.toISOString(),
      user: { id: row.编号, username: row.用户名, displayName: row.显示名称 },
    }
  }

  async function authenticate(token: string): Promise<AuthUser> {
    if (!token) throw new AuthError()
    const rows = await db.queryRows<{ id: string; username: string; displayName: string }>(
      `SELECT u."编号" AS id, u."用户名" AS username, u."显示名称" AS "displayName"
         FROM "登录会话" s
         JOIN "用户" u ON u."编号" = s."用户编号"
        WHERE s."令牌哈希" = $1 AND s."过期时间" > $2 AND u."是否停用" = false`,
      [sha256Hex(token), now().toISOString()],
    )
    const row = rows[0]
    if (!row) throw new AuthError()
    return { id: row.id, username: row.username, displayName: row.displayName }
  }

  async function logout(token: string): Promise<void> {
    if (!token) return
    await db.query(`DELETE FROM "登录会话" WHERE "令牌哈希" = $1`, [sha256Hex(token)])
  }

  async function ensureAdmin(username: string, password: string): Promise<void> {
    const rows = await db.queryRows<{ n: string | number }>(`SELECT COUNT(*) AS n FROM "用户"`)
    if (Number(rows[0]?.n ?? 0) > 0) return
    const ts = now().toISOString()
    await db.query(
      `INSERT INTO "用户" ("编号","用户名","显示名称","密码哈希","是否停用","创建时间","更新时间")
       VALUES ($1,$2,$3,$4,false,$5,$5)`,
      [newId(), username, '管理员', await hashPassword(password), ts],
    )
  }

  return { login, logout, authenticate, ensureAdmin }
}
