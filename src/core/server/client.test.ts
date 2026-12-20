import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServerApiClient, ServerApiError } from './client'

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('ServerApiClient', () => {
  it('posts JSON with auth and unwraps result', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse({ result: { columns: [], rows: [], total: 0 } }),
    )
    const client = createServerApiClient({
      baseUrl: 'http://srv/',
      token: 't',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    const input = { datasetId: 'jst-orders', period: '2026-11' }
    await expect(client.queryDataset(input)).resolves.toEqual({ columns: [], rows: [], total: 0 })

    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('http://srv/api/data/queryDataset')
    expect(init.method).toBe('POST')
    expect(init.headers).toMatchObject({
      Authorization: 'Bearer t',
      'Content-Type': 'application/json',
    })
    expect(JSON.parse(String(init.body))).toEqual(input)
  })

  it('throws ServerApiError for error responses and invokes onUnauthorized on 401', async () => {
    const onUnauthorized = vi.fn()
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: { code: 'BAD', message: '坏了' } }, 400))
      .mockResolvedValueOnce(jsonResponse({ error: { code: 'UNAUTHORIZED', message: '未登录' } }, 401))
    const client = createServerApiClient({
      baseUrl: 'http://srv',
      token: 't',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      onUnauthorized,
    })
    await expect(client.datasets()).rejects.toMatchObject({
      name: 'ServerApiError',
      message: '坏了',
      code: 'BAD',
      status: 400,
    })
    try {
      await client.datasets()
      expect.unreachable()
    } catch (err) {
      expect(err).toBeInstanceOf(ServerApiError)
    }
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
  })

  it('computes procurement reconciliation through the statistics endpoint', async () => {
    const payload = { period: '2026-11', orders: [], summary: { alipayPaymentCents: 0 } }
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ result: payload }))
    const client = createServerApiClient({
      baseUrl: 'http://srv/',
      token: 't',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    await expect(client.procurementReconciliation('2026-11')).resolves.toEqual(payload)
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('http://srv/api/statistics/procurement-reconciliation')
    expect(init.method).toBe('POST')
    expect(init.headers).toMatchObject({
      Authorization: 'Bearer t',
      'Content-Type': 'application/json',
    })
    expect(JSON.parse(String(init.body))).toEqual({ period: '2026-11' })
  })

  it('logs in without an Authorization header', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse({
        result: {
          token: 'tok',
          expiresAt: '2026-12-26T00:00:00.000Z',
          user: { id: 'u1', username: 'admin', displayName: '管理员' },
        },
      }),
    )
    const client = createServerApiClient({
      baseUrl: 'http://srv',
      token: 'existing',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    const result = await client.login({ username: 'admin', password: 'pw' })
    expect(result.token).toBe('tok')
    const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit]
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined()
  })

  it('uploads raw files as multipart FormData', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wb-client-'))
    tempDirs.push(dir)
    const filePath = join(dir, 'data.json')
    writeFileSync(filePath, '[{"内部订单号":1}]', 'utf8')
    const bodyResult = {
      rawFile: {
        id: 'rf-1', path: 'raw/a.json', sha256: 'h', source: 'jst-orders', period: '2026-11',
        ownerType: 'account', ownerId: 'acc-1', ownerName: '二组', batchId: 'b1',
        isCurrent: true, parseStatus: 'done', importedAt: '2026-12-19T00:00:00.000Z',
      },
      parseStatus: 'done',
      rowCount: 1,
      parseErrors: [],
      failure: null,
      tableName: '聚水潭订单明细',
      columnCount: 3,
    }
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ result: bodyResult }))
    const client = createServerApiClient({
      baseUrl: 'http://srv',
      token: 't',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    const params = { exportFields: '店铺名称,内部订单号' }
    const result = await client.ingestRawFile({
      itemId: 'jst-orders',
      period: '2026-11',
      accountId: 'acc-1',
      accountName: '二组',
      params,
      filePath,
      fileName: 'data.json',
    })
    expect(result).toEqual(bodyResult)
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('http://srv/api/raw-files')
    expect(init.method).toBe('POST')
    expect(init.body).toBeInstanceOf(FormData)
    const form = init.body as FormData
    expect(form.get('itemId')).toBe('jst-orders')
    expect(form.get('period')).toBe('2026-11')
    expect(form.get('accountId')).toBe('acc-1')
    expect(form.get('accountName')).toBe('二组')
    expect(form.get('fileName')).toBe('data.json')
    expect(form.get('params')).toBe(JSON.stringify(params))
    expect(form.get('file')).toBeInstanceOf(Blob)
  })

  it('wraps fetch network failures in a Chinese ServerApiError', async () => {
    const client = createServerApiClient({
      baseUrl: 'http://srv',
      token: 't',
      fetchImpl: (async () => {
        throw new TypeError('fetch failed')
      }) as unknown as typeof fetch,
    })
    await expect(client.datasets()).rejects.toMatchObject({
      name: 'ServerApiError',
      status: 0,
      code: 'NETWORK',
      message: expect.stringContaining('无法连接服务端'),
    })
  })

  it('keeps downloaded filenames inside the destination directory', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wb-client-dl-safe-'))
    tempDirs.push(dir)
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(new Uint8Array([1]), {
        status: 200,
        headers: {
          'content-disposition': "attachment; filename*=UTF-8''..%2F..%2Fevil%3A.txt",
        },
      }),
    )
    const client = createServerApiClient({
      baseUrl: 'http://srv',
      token: 't',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    const destDir = join(dir, 'cache')
    const downloaded = await client.downloadRawFile('rf-safe', destDir)
    expect(resolve(downloaded)).toBe(resolve(destDir, 'evil_.txt'))
    expect(existsSync(join(dir, 'evil_.txt'))).toBe(false)
  })

  it('downloads raw files using UTF-8 filename from content-disposition', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wb-client-dl-'))
    tempDirs.push(dir)
    const fetchImpl = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/rf-1/')) {
        return new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: {
            'content-disposition': "attachment; filename*=UTF-8''%E8%AE%A2%E5%8D%95.json",
          },
        })
      }
      return new Response(new Uint8Array([4]), { status: 200 })
    })
    const client = createServerApiClient({
      baseUrl: 'http://srv',
      token: 't',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    const path1 = await client.downloadRawFile('rf-1', join(dir, 'one'))
    expect(path1).toBe(resolve(join(dir, 'one', '订单.json')))
    expect(existsSync(path1)).toBe(true)
    expect(Array.from(readFileSync(path1))).toEqual([1, 2, 3])

    const path2 = await client.downloadRawFile('rf-2', join(dir, 'two'))
    expect(path2).toBe(resolve(join(dir, 'two', 'rf-2.bin')))
    expect(existsSync(path2)).toBe(true)
  })

  it('uploads manual bill imports as multipart FormData', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wb-client-manual-'))
    tempDirs.push(dir)
    const filePath = join(dir, 'bill.csv')
    writeFileSync(filePath, 'a,b', 'utf8')
    const bodyResult = {
      rawFile: {
        id: 'rf-2', path: 'raw/2026-11/store-alipay-bill/account-2088/x.csv', sha256: 'h',
        source: 'store-alipay-bill', period: '2026-11', ownerType: 'account',
        ownerId: '20886427316302000156', ownerName: '20886427316302000156', batchId: 'b2',
        isCurrent: true, parseStatus: 'done', importedAt: '2026-12-19T00:00:00.000Z',
      },
      parseStatus: 'done', rowCount: 2, parseErrors: [], failure: null,
      tableName: '店铺支付宝账单', columnCount: 12,
    }
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ result: bodyResult }))
    const client = createServerApiClient({
      baseUrl: 'http://srv',
      token: 't',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    const result = await client.importManualBill({
      datasetId: 'store-alipay-bill',
      filePath,
      fileName: '20886427316302000156_202611_账务明细_1.csv',
    })
    expect(result).toEqual(bodyResult)
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('http://srv/api/manual-imports')
    expect(init.method).toBe('POST')
    expect(init.headers).toMatchObject({ Authorization: 'Bearer t' })
    const form = init.body as FormData
    expect(form.get('datasetId')).toBe('store-alipay-bill')
    expect(form.get('fileName')).toBe('20886427316302000156_202611_账务明细_1.csv')
    expect(form.get('file')).toBeInstanceOf(Blob)
  })

  it('manages bill account mappings through JSON routes', async () => {
    const mapping = {
      datasetId: 'store-alipay-bill',
      accountId: '20886427316302000156',
      accountName: '一号店',
      updatedAt: '2026-12-19T00:00:00.000Z',
    }
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ result: [mapping] }))
      .mockResolvedValueOnce(jsonResponse({ result: mapping }))
      .mockResolvedValueOnce(jsonResponse({ result: null }))
    const client = createServerApiClient({
      baseUrl: 'http://srv',
      token: 't',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    await expect(client.listBillAccountMappings('store-alipay-bill')).resolves.toEqual([mapping])
    const saveInput = {
      datasetId: 'store-alipay-bill',
      accountId: '20886427316302000156',
      accountName: '一号店',
    }
    await expect(client.saveBillAccountMapping(saveInput)).resolves.toEqual(mapping)
    const removeInput = { datasetId: 'store-alipay-bill', accountId: '20886427316302000156' }
    await expect(client.removeBillAccountMapping(removeInput)).resolves.toBeUndefined()

    const calls = fetchImpl.mock.calls as Array<[string, RequestInit]>
    expect(calls.map(([url]) => url)).toEqual([
      'http://srv/api/data/listBillAccountMappings',
      'http://srv/api/data/saveBillAccountMapping',
      'http://srv/api/data/removeBillAccountMapping',
    ])
    expect(calls.every(([, init]) => init.method === 'POST')).toBe(true)
    expect(
      calls.every(
        ([, init]) =>
          (init.headers as Record<string, string>).Authorization === 'Bearer t',
      ),
    ).toBe(true)
    expect(JSON.parse(String(calls[0][1].body))).toEqual({ datasetId: 'store-alipay-bill' })
    expect(JSON.parse(String(calls[1][1].body))).toEqual(saveInput)
    expect(JSON.parse(String(calls[2][1].body))).toEqual(removeInput)
  })
})
