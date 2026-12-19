import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify'
import type { CollectionItem } from '../core/collection/types'
import { createAuthService, type AuthUser } from './auth/auth'
import type { PgDb } from './db/pgDb'
import { HttpError } from './httpError'

declare module 'fastify' {
  interface FastifyRequest {
    user: AuthUser | null
  }
}

export interface CreateServerOptions {
  db: PgDb
  dataDir: string
  items?: CollectionItem[]
  now?: () => Date
  newId?: () => string
  sessionTtlDays?: number
}

function tokenFrom(request: FastifyRequest): string | null {
  const header = request.headers.authorization
  if (!header) return null
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  return match ? match[1].trim() : null
}

export function createServer(opts: CreateServerOptions): FastifyInstance {
  const app = Fastify({ logger: false })
  app.decorateRequest('user', null)
  const auth = createAuthService(opts.db, {
    now: opts.now,
    newId: opts.newId,
    sessionTtlDays: opts.sessionTtlDays,
  })

  const guard = async (request: FastifyRequest): Promise<void> => {
    const token = tokenFrom(request)
    if (!token) throw new HttpError(401, 'UNAUTHORIZED', '未登录或登录已过期')
    request.user = await auth.authenticate(token)
  }

  app.setErrorHandler((error, _request, reply) => {
    const err = error as { statusCode?: number; code?: string; message?: string }
    const status =
      typeof err.statusCode === 'number' && err.statusCode >= 400 ? err.statusCode : 500
    if (status >= 500) console.error(error)
    const code =
      status === 401
        ? err.code ?? 'UNAUTHORIZED'
        : status === 400
          ? err.code ?? 'BAD_REQUEST'
          : status === 404
            ? 'NOT_FOUND'
            : status === 409
              ? err.code ?? 'CONFLICT'
              : status >= 500
                ? 'INTERNAL'
                : err.code ?? 'ERROR'
    void reply.status(status).send({
      error: { code, message: status >= 500 ? '服务器内部错误' : (err.message ?? '请求失败') },
    })
  })

  app.get('/api/health', async () => ({ ok: true, version: '1.0.0' }))

  app.post('/api/auth/login', async (request) => {
    const body = request.body as { username?: unknown; password?: unknown } | undefined
    if (typeof body?.username !== 'string' || typeof body?.password !== 'string') {
      throw new HttpError(400, 'BAD_REQUEST', '请输入用户名和密码')
    }
    return { result: await auth.login(body.username, body.password) }
  })

  app.post('/api/auth/logout', { preHandler: guard }, async (request) => {
    const token = tokenFrom(request)
    if (token) await auth.logout(token)
    return { result: null }
  })

  app.get('/api/auth/me', { preHandler: guard }, async (request) => {
    return { result: request.user }
  })

  return app
}
