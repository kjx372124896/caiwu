import { createWriteStream, mkdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type {
  DatasetDef,
  DatasetQueryInput,
  DatasetQueryResult,
  RawFileInfo,
} from '../../core/data/datasets'
import type { BillAccountMapping } from '../../core/imports/accountMappings'
import type { StatResult } from '../../core/statistics/types'
import type { ProcurementReconciliationResult } from '../../core/statistics/procurementReconciliation'
import type {
  AuthUser,
  IngestRawFileInput,
  IngestRawFileResult,
  LoginResult,
  ServerApiClient,
} from '../../shared/serverApi'

export class ServerApiError extends Error {
  readonly code: string
  readonly status: number

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'ServerApiError'
    this.status = status
    this.code = code
  }
}

export interface ServerApiClientOptions {
  baseUrl: string
  token?: string | null
  fetchImpl?: typeof fetch
  onUnauthorized?: () => void
}

interface Envelope<T> {
  result?: T
  error?: { code?: string; message?: string }
}

function parseDownloadFileName(header: string | null, fallback: string): string {
  if (!header) return fallback
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(header)
  if (utf8) {
    try {
      return decodeURIComponent(utf8[1].trim())
    } catch {
      // Fall through to the plain filename form.
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(header)
  if (plain) return plain[1].trim()
  return fallback
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function safeDownloadFileName(name: string, fallback: string): string {
  const normalized = String(name ?? '').replace(/\\/g, '/')
  const base = normalized.slice(normalized.lastIndexOf('/') + 1)
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"|?*]/g, '_')
    .trim()
  if (!cleaned || /^\.+$/.test(cleaned)) return fallback
  return cleaned
}

export function createServerApiClient(opts: ServerApiClientOptions): ServerApiClient {
  const baseUrl = opts.baseUrl.replace(/\/+$/, '')
  const token = opts.token ?? null
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch
  const onUnauthorized = opts.onUnauthorized

  function url(path: string): string {
    return baseUrl + path
  }

  async function fetchOrThrow(input: string, init?: RequestInit): Promise<Response> {
    try {
      return await fetchImpl(input, init)
    } catch (err) {
      if (err instanceof ServerApiError) throw err
      throw new ServerApiError(0, 'NETWORK', `无法连接服务端：${errorMessage(err)}`)
    }
  }

  function authHeaders(): Record<string, string> {
    return token ? { Authorization: `Bearer ${token}` } : {}
  }

  async function parseEnvelope<T>(res: Response): Promise<T> {
    if (res.status === 401) onUnauthorized?.()
    let body: Envelope<T> | null = null
    try {
      body = (await res.json()) as Envelope<T>
    } catch {
      body = null
    }
    if (!res.ok || body?.error) {
      const err = body?.error ?? {}
      throw new ServerApiError(
        res.status,
        err.code ?? (res.status === 401 ? 'UNAUTHORIZED' : 'ERROR'),
        err.message ?? `请求失败（${res.status}）`,
      )
    }
    return body?.result as T
  }

  async function requestJson<T>(
    path: string,
    options: { method?: string; body?: unknown; auth?: boolean } = {},
  ): Promise<T> {
    const headers: Record<string, string> = {}
    if (options.auth !== false) Object.assign(headers, authHeaders())
    let body: string | undefined
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json'
      body = JSON.stringify(options.body)
    }
    const res = await fetchOrThrow(url(path), {
      method: options.method ?? (options.body !== undefined ? 'POST' : 'GET'),
      headers,
      body,
    })
    return parseEnvelope<T>(res)
  }

  return {
    async health() {
      const res = await fetchOrThrow(url('/api/health'))
      if (!res.ok) throw new ServerApiError(res.status, 'ERROR', `请求失败（${res.status}）`)
      return (await res.json()) as { ok: boolean; version: string }
    },
    login(input) {
      return requestJson<LoginResult>('/api/auth/login', { body: input, auth: false })
    },
    async logout() {
      await requestJson<null>('/api/auth/logout', { body: {} })
    },
    me() {
      return requestJson<AuthUser>('/api/auth/me')
    },
    async ingestRawFile(input: IngestRawFileInput): Promise<IngestRawFileResult> {
      const bytes = await readFile(input.filePath)
      const form = new FormData()
      form.append('file', new Blob([new Uint8Array(bytes)]), input.fileName)
      form.append('itemId', input.itemId)
      form.append('period', input.period)
      form.append('accountId', input.accountId)
      form.append('accountName', input.accountName)
      form.append('params', JSON.stringify(input.params))
      form.append('fileName', input.fileName)
      const res = await fetchOrThrow(url('/api/raw-files'), {
        method: 'POST',
        headers: authHeaders(),
        body: form,
      })
      return parseEnvelope<IngestRawFileResult>(res)
    },
    async importManualBill(input): Promise<IngestRawFileResult> {
      const bytes = await readFile(input.filePath)
      const form = new FormData()
      form.append('file', new Blob([new Uint8Array(bytes)]), input.fileName)
      form.append('datasetId', input.datasetId)
      form.append('fileName', input.fileName)
      const res = await fetchOrThrow(url('/api/manual-imports'), {
        method: 'POST',
        headers: authHeaders(),
        body: form,
      })
      return parseEnvelope<IngestRawFileResult>(res)
    },
    listBillAccountMappings(datasetId) {
      return requestJson<BillAccountMapping[]>('/api/data/listBillAccountMappings', {
        body: { datasetId },
      })
    },
    saveBillAccountMapping(input) {
      return requestJson<BillAccountMapping>('/api/data/saveBillAccountMapping', {
        body: input,
      })
    },
    async removeBillAccountMapping(input) {
      await requestJson<null>('/api/data/removeBillAccountMapping', { body: input })
    },
    async downloadRawFile(id: string, destDir: string): Promise<string> {
      const res = await fetchOrThrow(url(`/api/raw-files/${encodeURIComponent(id)}/download`), {
        headers: authHeaders(),
      })
      if (res.status === 401) onUnauthorized?.()
      if (!res.ok) {
        let message = `下载失败（${res.status}）`
        let code = 'ERROR'
        try {
          const body = (await res.json()) as Envelope<unknown>
          if (body.error?.message) message = body.error.message
          if (body.error?.code) code = body.error.code
        } catch {
          // Keep default message.
        }
        throw new ServerApiError(res.status, code, message)
      }
      if (!res.body) throw new ServerApiError(500, 'EMPTY_BODY', '下载内容为空')
      const fileName = safeDownloadFileName(
        parseDownloadFileName(res.headers.get('content-disposition'), `${id}.bin`),
        `${id}.bin`,
      )
      mkdirSync(destDir, { recursive: true })
      const destPath = resolve(destDir, fileName)
      await pipeline(Readable.fromWeb(res.body as never), createWriteStream(destPath))
      return destPath
    },
    datasets() {
      return requestJson<DatasetDef[]>('/api/data/datasets', { body: {} })
    },
    queryDataset(input) {
      return requestJson<DatasetQueryResult>('/api/data/queryDataset', { body: input })
    },
    listRawFiles(filter) {
      return requestJson<RawFileInfo[]>('/api/data/listRawFiles', { body: filter ?? {} })
    },
    async hasAccountData(accountId) {
      const result = await requestJson<{ hasData: boolean }>('/api/data/hasAccountData', {
        body: { accountId },
      })
      return result.hasData
    },
    computeStatistic(input) {
      return requestJson<StatResult>('/api/statistics/compute', { body: input })
    },
    procurementReconciliation(period) {
      return requestJson<ProcurementReconciliationResult>(
        '/api/statistics/procurement-reconciliation',
        { body: { period } },
      )
    },
  }
}

export type { DatasetDef, DatasetQueryInput, DatasetQueryResult, RawFileInfo, StatResult }
