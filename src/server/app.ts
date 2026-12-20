import { randomUUID } from 'node:crypto'
import { createReadStream, mkdirSync, rmSync } from 'node:fs'
import { createWriteStream } from 'node:fs'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import multipart from '@fastify/multipart'
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify'
import { BUILTIN_COLLECTION_ITEMS } from '../core/collection/items/index'
import { createCollectionRegistry, type CollectionRegistry } from '../core/collection/registry'
import type { CollectionItem } from '../core/collection/types'
import { BUILTIN_STAT_ITEMS } from '../core/statistics/items/index'
import { createAuthService, type AuthUser } from './auth/auth'
import { computeStatisticItem } from './statistics/compute'
import { loadProcurementReconciliation } from './statistics/procurementReconciliation'
import {
  getRawFileDownload,
  hasAccountData,
  importManualBillAndIngest,
  importRawFileAndIngest,
} from './data/rawFiles'
import {
  listBillAccountMappings,
  removeBillAccountMapping,
  saveBillAccountMapping,
} from './data/accountMappings'
import { listServerDatasets, listServerRawFiles, queryServerDataset } from './data/datasets'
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

function toServiceHttpError(err: unknown): unknown {
  if (err instanceof HttpError) return err
  const withStatus = err as { statusCode?: unknown }
  if (typeof withStatus?.statusCode === 'number') return err
  return err
}

export function createServer(opts: CreateServerOptions): FastifyInstance {
  const app = Fastify({ logger: false })
  app.decorateRequest('user', null)
  const auth = createAuthService(opts.db, {
    now: opts.now,
    newId: opts.newId,
    sessionTtlDays: opts.sessionTtlDays,
  })
  const registry: CollectionRegistry = createCollectionRegistry()
  for (const item of opts.items ?? BUILTIN_COLLECTION_ITEMS) registry.register(item)
  const newId = opts.newId ?? (() => randomUUID())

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
      error: {
        code,
        message:
          status >= 500
            ? '服务器内部错误'
            : status === 413
              ? '文件超过 100 MB 上限'
              : (err.message ?? '请求失败'),
      },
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

  app.register(multipart, { limits: { fileSize: 100 * 1024 * 1024 } })

  app.post('/api/raw-files', { preHandler: guard }, async (request) => {
    const fields: Record<string, string> = {}
    let tempPath: string | null = null
    let uploadedName = ''
    const tmpDir = join(opts.dataDir, 'tmp')
    mkdirSync(tmpDir, { recursive: true })
    try {
      const parts = request.parts()
      for await (const part of parts) {
        if (part.type === 'file') {
          if (tempPath !== null) {
            part.file.resume()
            continue
          }
          uploadedName = part.filename ?? ''
          tempPath = join(tmpDir, newId())
          await pipeline(part.file, createWriteStream(tempPath))
        } else {
          fields[part.fieldname] = String(part.value ?? '')
        }
      }
      if (tempPath === null) throw new HttpError(400, 'BAD_REQUEST', '缺少上传文件')
      const itemId = fields.itemId ?? ''
      const period = fields.period ?? ''
      const accountId = fields.accountId ?? ''
      const accountName = fields.accountName ?? ''
      const fileName = fields.fileName || uploadedName || 'file'
      let params: Record<string, unknown> = {}
      if (fields.params) {
        try {
          params = JSON.parse(fields.params) as Record<string, unknown>
        } catch {
          throw new HttpError(400, 'BAD_REQUEST', '参数格式错误')
        }
      }
      try {
        const result = await importRawFileAndIngest(
          opts.db,
          registry,
          {
            sourceFile: tempPath,
            fileName,
            source: itemId,
            period,
            ownerType: 'account',
            ownerId: accountId,
            ownerName: accountName,
            uploadUserId: request.user?.id ?? null,
            params,
          },
          { dataDir: opts.dataDir, now: opts.now, newId: opts.newId },
        )
        return { result }
      } catch (err) {
        throw toServiceHttpError(err)
      }
    } finally {
      if (tempPath) rmSync(tempPath, { force: true })
    }
  })

  app.post('/api/manual-imports', { preHandler: guard }, async (request) => {
    const fields: Record<string, string> = {}
    let tempPath: string | null = null
    let uploadedName = ''
    const tmpDir = join(opts.dataDir, 'tmp')
    mkdirSync(tmpDir, { recursive: true })
    try {
      const parts = request.parts()
      for await (const part of parts) {
        if (part.type === 'file') {
          if (tempPath !== null) {
            part.file.resume()
            continue
          }
          uploadedName = part.filename ?? ''
          tempPath = join(tmpDir, newId())
          await pipeline(part.file, createWriteStream(tempPath))
        } else {
          fields[part.fieldname] = String(part.value ?? '')
        }
      }
      if (tempPath === null) throw new HttpError(400, 'BAD_REQUEST', '缺少上传文件')
      const datasetId = fields.datasetId ?? ''
      const fileName = fields.fileName || uploadedName || 'bill.csv'
      try {
        const result = await importManualBillAndIngest(
          opts.db,
          {
            sourceFile: tempPath,
            fileName,
            datasetId,
            uploadUserId: request.user?.id ?? null,
          },
          { dataDir: opts.dataDir, now: opts.now, newId: opts.newId },
        )
        return { result }
      } catch (err) {
        throw toServiceHttpError(err)
      }
    } finally {
      if (tempPath) rmSync(tempPath, { force: true })
    }
  })

  app.post('/api/data/hasAccountData', { preHandler: guard }, async (request) => {
    const body = request.body as { accountId?: unknown } | undefined
    if (typeof body?.accountId !== 'string' || !body.accountId) {
      throw new HttpError(400, 'BAD_REQUEST', '缺少账号编号')
    }
    return { result: { hasData: await hasAccountData(opts.db, body.accountId) } }
  })

  app.post('/api/data/listBillAccountMappings', { preHandler: guard }, async (request) => {
    const body = request.body as { datasetId?: unknown } | undefined
    if (typeof body?.datasetId !== 'string' || !body.datasetId) {
      throw new HttpError(400, 'BAD_REQUEST', '缺少数据表编号')
    }
    try {
      return { result: await listBillAccountMappings(opts.db, body.datasetId) }
    } catch (err) {
      throw toServiceHttpError(err)
    }
  })

  app.post('/api/data/saveBillAccountMapping', { preHandler: guard }, async (request) => {
    const body = request.body as
      | { datasetId?: unknown; accountId?: unknown; accountName?: unknown }
      | undefined
    if (
      typeof body?.datasetId !== 'string' ||
      typeof body?.accountId !== 'string' ||
      typeof body?.accountName !== 'string'
    ) {
      throw new HttpError(400, 'BAD_REQUEST', '缺少账号映射参数')
    }
    try {
      return {
        result: await saveBillAccountMapping(
          opts.db,
          {
            datasetId: body.datasetId,
            accountId: body.accountId,
            accountName: body.accountName,
          },
          opts.now ? opts.now() : new Date(),
        ),
      }
    } catch (err) {
      throw toServiceHttpError(err)
    }
  })

  app.post('/api/data/removeBillAccountMapping', { preHandler: guard }, async (request) => {
    const body = request.body as { datasetId?: unknown; accountId?: unknown } | undefined
    if (typeof body?.datasetId !== 'string' || typeof body?.accountId !== 'string') {
      throw new HttpError(400, 'BAD_REQUEST', '缺少账号映射参数')
    }
    try {
      await removeBillAccountMapping(opts.db, {
        datasetId: body.datasetId,
        accountId: body.accountId,
      })
      return { result: null }
    } catch (err) {
      throw toServiceHttpError(err)
    }
  })

  app.post('/api/data/datasets', { preHandler: guard }, async () => {
    return { result: await listServerDatasets(opts.db) }
  })

  app.post('/api/data/queryDataset', { preHandler: guard }, async (request) => {
    const body = request.body as { datasetId?: unknown } | undefined
    if (typeof body?.datasetId !== 'string' || !body.datasetId) {
      throw new HttpError(400, 'BAD_REQUEST', '缺少数据表编号')
    }
    try {
      return {
        result: await queryServerDataset(
          opts.db,
          body as Parameters<typeof queryServerDataset>[1],
        ),
      }
    } catch (err) {
      throw toServiceHttpError(err)
    }
  })

  app.post('/api/data/listRawFiles', { preHandler: guard }, async (request) => {
    const body = (request.body ?? {}) as { period?: string; source?: string }
    return { result: await listServerRawFiles(opts.db, body) }
  })

  app.post('/api/statistics/procurement-reconciliation', { preHandler: guard }, async (request) => {
    const body = request.body as { period?: unknown } | undefined
    if (typeof body?.period !== 'string') {
      throw new HttpError(400, 'BAD_REQUEST', '缺少账期')
    }
    try {
      return { result: await loadProcurementReconciliation(opts.db, body.period) }
    } catch (err) {
      throw toServiceHttpError(err)
    }
  })

  app.post('/api/statistics/compute', { preHandler: guard }, async (request) => {
    const body = request.body as
      | { itemId?: unknown; period?: unknown; params?: unknown; stores?: unknown }
      | undefined
    if (
      typeof body?.itemId !== 'string' ||
      typeof body?.period !== 'string' ||
      !Array.isArray(body?.stores)
    ) {
      throw new HttpError(400, 'BAD_REQUEST', '请求参数不完整')
    }
    const item = BUILTIN_STAT_ITEMS.find((candidate) => candidate.id === body.itemId)
    if (!item) throw new HttpError(404, 'NOT_FOUND', `统计项不存在：${body.itemId}`)
    try {
      const result = await computeStatisticItem(opts.db, item, {
        period: body.period,
        params: body.params ?? {},
        stores: body.stores as Array<{ id: string; name: string }>,
      })
      return { result }
    } catch (err) {
      throw toServiceHttpError(err)
    }
  })

  app.get('/api/raw-files/:id/download', { preHandler: guard }, async (request, reply) => {
    const { id } = request.params as { id: string }
    try {
      const file = await getRawFileDownload(opts.db, opts.dataDir, id)
      reply.header('Content-Type', 'application/octet-stream')
      reply.header(
        'Content-Disposition',
        `attachment; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
      )
      return reply.send(createReadStream(file.absolutePath))
    } catch (err) {
      throw new HttpError(404, 'NOT_FOUND', err instanceof Error ? err.message : String(err))
    }
  })

  return app
}
