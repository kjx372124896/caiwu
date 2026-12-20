import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IngestRawFileInput, ServerApiClient } from '../shared/serverApi'
import { createServerApiClient } from './server/client'
import { createWorkbenchApp, type WorkbenchApp } from './app'
import type { StatResult } from './statistics/types'
import type { ProcurementReconciliationResult } from './statistics/procurementReconciliation'
import type { TokenStore } from './settings/localConfig'

function makeStatResult(storeId: string): StatResult {
  return {
    metrics: [
      { storeId, key: 'sales_cents', label: '销售额', valueCents: 10000 },
      { storeId, key: 'expense_cents', label: '支出', valueCents: 1000 },
      { storeId, key: 'net_cents', label: '净额', valueCents: 9000 },
    ],
    details: [
      {
        storeId,
        storeName: '联调店',
        orderCount: 1,
        orderSalesCents: 10000,
        refundCount: 0,
        refundCents: 0,
        expenseCents: 1000,
        salesCents: 10000,
        netCents: 9000,
      },
    ],
    exceptions: [
      {
        type: 'invalid_amount',
        storeId,
        refKey: `${storeId}:A1`,
        amountCents: null,
        message: '金额无法解析',
      },
    ],
  }
}

function emptyProcurementResult(period: string): ProcurementReconciliationResult {
  return {
    period,
    sources: {
      procurementAlipay: { tableFound: false, rowCount: 0, missingColumns: [] },
      alibabaOrders: { tableFound: false, rowCount: 0, missingColumns: [] },
      purchaseRegistration: { tableFound: false, rowCount: 0, missingColumns: [] },
    },
    warnings: [],
    accounts: [],
    summary: {
      alipayPaymentCount: 0,
      alipayPaymentCents: 0,
      alipayRefundCount: 0,
      alipayRefundCents: 0,
      alipayNetCents: 0,
      allocatedPaymentCents: 0,
      unallocatedPaymentCents: 0,
      allocatedRefundCents: 0,
      unallocatedRefundCents: 0,
      alibabaOrderCount: 0,
      alibabaPaidOrderCount: 0,
      alibabaPaidCents: 0,
      alibabaDiffCents: 0,
      registeredNetCents: 0,
      registeredOrderCount: 0,
      registeredNetDiffCents: 0,
      abnormalOrderCount: 0,
      issueCounts: {
        missing_registration: 0,
        purchase_diff: 0,
        refund_diff: 0,
        alibaba_missing: 0,
        alibaba_diff: 0,
        alipay_payment_unmatched: 0,
        registration_pending: 0,
        multi_account_payment: 0,
        multi_store_registration: 0,
      },
      pendingRegistrationCount: 0,
      pendingRegistrationPurchaseCents: 0,
      pendingRegistrationRefundCents: 0,
    },
    orders: [],
    storeSummaries: [],
    unregisteredSummary: { missingOrderCount: 0, alipayNetCents: 0 },
    pendingRegistrations: [],
    unmatchedPayments: [],
    unmatchedIncomes: [],
    transfers: [],
  }
}

function fakeClient(overrides: Partial<ServerApiClient> = {}): ServerApiClient {
  return {
    health: vi.fn().mockResolvedValue({ ok: true, version: '1' }),
    login: vi.fn(),
    logout: vi.fn().mockResolvedValue(undefined),
    me: vi.fn().mockResolvedValue({ id: 'u1', username: 'admin', displayName: '管理员' }),
    ingestRawFile: vi.fn().mockImplementation(async (input: IngestRawFileInput) => ({
      rawFile: {
        id: 'rf-1',
        path: `raw/${input.fileName}`,
        sha256: 'h',
        source: input.itemId,
        period: input.period,
        ownerType: 'account',
        ownerId: input.accountId,
        ownerName: input.accountName,
        batchId: 'b',
        isCurrent: true,
        parseStatus: 'done',
        importedAt: '2026-11-01T00:00:00.000Z',
      },
      parseStatus: 'done',
      rowCount: 0,
      parseErrors: [],
      failure: null,
      tableName: '聚水潭订单明细',
      columnCount: 0,
    })),
    downloadRawFile: vi.fn(),
    datasets: vi.fn().mockResolvedValue([]),
    queryDataset: vi.fn(),
    listRawFiles: vi.fn().mockResolvedValue([]),
    hasAccountData: vi.fn().mockResolvedValue(false),
    computeStatistic: vi.fn(),
    procurementReconciliation: vi.fn().mockImplementation(async (period: string) => ({
      ...emptyProcurementResult(period),
    })),
    ...overrides,
  } as unknown as ServerApiClient
}

const defaultParams = {
  storeColumn: '店铺名称',
  orderNoColumn: '内部订单号',
  salesColumn: '卖家实收',
  expenseColumn: '',
}

describe('workbench statistics with server compute', () => {
  let base: string
  let dataDir: string
  let defaultRoot: string
  let apps: WorkbenchApp[]

  function openApp(opts: {
    client?: ServerApiClient
    token?: string | null
    clientFactory?: (opts: {
      baseUrl: string
      token: string | null
      onUnauthorized: () => void
    }) => ServerApiClient
  } = {}): WorkbenchApp {
    mkdirSync(dataDir, { recursive: true })
    writeFileSync(
      join(dataDir, 'config.json'),
      JSON.stringify({ serverUrl: opts.token === null ? '' : 'http://srv', profileRoot: defaultRoot }),
      'utf8',
    )
    const tokenStore: TokenStore = {
      get: () => opts.token ?? 'tok',
      set: () => {},
    }
    const app = createWorkbenchApp({
      dataDir,
      defaultProfileRoot: defaultRoot,
      ego: { listProfiles: async () => [] },
      profileBrowser: {
        openProfile: async () => {},
        removeProfile: async (root, dir) => {
          rmSync(join(root, dir), { recursive: true, force: true })
        },
      },
      tokenStore,
      serverClientFactory: opts.clientFactory ?? (() => opts.client ?? fakeClient()),
    })
    apps.push(app)
    return app
  }

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'wb-app-stats-'))
    dataDir = join(base, 'data')
    defaultRoot = join(base, 'ego-default')
    apps = []
  })

  afterEach(() => {
    for (const app of apps) {
      try {
        app.close()
      } catch {
        // already closed
      }
    }
    rmSync(base, { recursive: true, force: true })
  })

  it('computes enabled bindings on the server with local stores and stores results locally', async () => {
    const computeStatistic = vi.fn(async (input: { stores: { id: string }[] }) =>
      makeStatResult(input.stores[0]?.id ?? ''),
    )
    const client = fakeClient({ computeStatistic: computeStatistic as never })
    const app = openApp({ client })
    const storeCat = app.categories.list().find((c) => c.name === '店铺账号')!
    await app.accounts.create({ categoryId: storeCat.id, name: '联调店' })
    await app.accounts.create({ categoryId: storeCat.id, name: '二号店' })

    app.statistics.saveBinding('store-sales-expense', {
      storeCategoryId: storeCat.id,
      enabled: true,
      params: defaultParams,
    })

    const { runIds } = await app.statistics.run({ period: '2026-11' })
    expect(runIds).toEqual({ 'store-sales-expense': expect.any(String) })
    expect(computeStatistic).toHaveBeenCalledTimes(1)
    const call = computeStatistic.mock.calls[0][0]
    expect(call).toEqual({
      itemId: 'store-sales-expense',
      period: '2026-11',
      params: defaultParams,
      stores: expect.arrayContaining([
        expect.objectContaining({ name: '联调店' }),
        expect.objectContaining({ name: '二号店' }),
      ]),
    })
    expect(call.stores).toHaveLength(2)
    const firstStoreId = call.stores[0].id
    const latest = app.statistics.latest('store-sales-expense', '2026-11')!
    expect(latest).not.toBeNull()
    expect(latest.status).toBe('success')
    expect(latest.metrics).toEqual(makeStatResult(firstStoreId).metrics)
    expect(latest.details).toEqual(makeStatResult(firstStoreId).details)
    expect(latest.exceptions).toHaveLength(1)
    expect(latest.exceptions[0]).toMatchObject({
      type: 'invalid_amount',
      refKey: `${firstStoreId}:A1`,
      message: '金额无法解析',
      disposition: 'pending',
    })
  })

  it('forwards procurement reconciliation to the server client', async () => {
    const result = emptyProcurementResult('2026-11')
    result.summary.alipayPaymentCents = 123
    const procurementReconciliation = vi.fn().mockResolvedValue(result)
    const app = openApp({
      client: fakeClient({ procurementReconciliation: procurementReconciliation as never }),
    })
    await expect(app.statistics.procurementReconciliation('2026-11')).resolves.toBe(result)
    expect(procurementReconciliation).toHaveBeenCalledWith('2026-11')
  })

  it('records a failed run locally and keeps going when compute throws', async () => {
    const computeStatistic = vi
      .fn()
      .mockRejectedValue(new Error('数据表「聚水潭订单明细」缺少列：卖家实收'))
    const app = openApp({ client: fakeClient({ computeStatistic }) })
    const storeCat = app.categories.list().find((c) => c.name === '店铺账号')!
    await app.accounts.create({ categoryId: storeCat.id, name: '联调店' })
    app.statistics.saveBinding('store-sales-expense', {
      storeCategoryId: storeCat.id,
      enabled: true,
      params: defaultParams,
    })

    await expect(app.statistics.run({ period: '2026-11' })).resolves.toEqual({ runIds: {} })
    expect(app.statistics.latest('store-sales-expense', '2026-11')).toBeNull()
    const { openDatabase } = await import('./db/database')
    const db = openDatabase(join(dataDir, 'data.db'))
    const failed = db
      .prepare(
        `SELECT status, error FROM statistics_runs
          WHERE item_id = 'store-sales-expense' AND period = '2026-11'`,
      )
      .get() as { status: string; error: string }
    expect(failed).toEqual({
      status: 'failed',
      error: '数据表「聚水潭订单明细」缺少列：卖家实收',
    })
    db.close()
  })

  it('records a failed run without calling compute when stored binding params are invalid', async () => {
    const storeCatClient = fakeClient({ computeStatistic: vi.fn() })
    const app = openApp({ client: storeCatClient })
    const storeCat = app.categories.list().find((c) => c.name === '店铺账号')!
    await app.accounts.create({ categoryId: storeCat.id, name: '联调店' })
    app.statistics.saveBinding('store-sales-expense', {
      storeCategoryId: storeCat.id,
      enabled: true,
      params: defaultParams,
    })
    const { openDatabase } = await import('./db/database')
    const rawDb = openDatabase(join(dataDir, 'data.db'))
    rawDb
      .prepare("UPDATE stat_bindings SET params_json = ? WHERE stat_item_id = 'store-sales-expense'")
      .run('{"storeColumn":123}')
    rawDb.close()

    await expect(app.statistics.run({ period: '2026-11' })).resolves.toEqual({ runIds: {} })
    expect(storeCatClient.computeStatistic).not.toHaveBeenCalled()
    expect(app.statistics.latest('store-sales-expense', '2026-11')).toBeNull()

    const checkDb = openDatabase(join(dataDir, 'data.db'))
    const failed = checkDb
      .prepare(
        `SELECT status, error, params_json, details_json FROM statistics_runs
          WHERE item_id = 'store-sales-expense' AND period = '2026-11'`,
      )
      .get() as {
      status: string
      error: string | null
      params_json: string
      details_json: string
    }
    expect(failed.status).toBe('failed')
    expect(failed.error).toBeTruthy()
    expect(failed.params_json).toBe('{}')
    expect(failed.details_json).toBe('[]')
    checkDb.close()
  })

  it('records a failed run containing 未登录 when not logged in', async () => {
    const app = openApp({ client: fakeClient(), token: null })
    const storeCat = app.categories.list().find((c) => c.name === '店铺账号')!
    await app.accounts.create({ categoryId: storeCat.id, name: '联调店' })
    app.statistics.saveBinding('store-sales-expense', {
      storeCategoryId: storeCat.id,
      enabled: true,
      params: defaultParams,
    })

    await expect(app.statistics.run({ period: '2026-11' })).resolves.toEqual({ runIds: {} })
    const { openDatabase } = await import('./db/database')
    const db = openDatabase(join(dataDir, 'data.db'))
    const failed = db
      .prepare(
        `SELECT status, error FROM statistics_runs
          WHERE item_id = 'store-sales-expense' AND period = '2026-11'`,
      )
      .get() as { status: string; error: string }
    expect(failed.status).toBe('failed')
    expect(failed.error).toContain('未登录')
    db.close()
  })

  it('records a Chinese network error when the server is unreachable', async () => {
    const app = openApp({
      clientFactory: (opts) =>
        createServerApiClient({
          ...opts,
          fetchImpl: (async () => {
            throw new TypeError('fetch failed')
          }) as unknown as typeof fetch,
        }),
    })
    const storeCat = app.categories.list().find((c) => c.name === '店铺账号')!
    await app.accounts.create({ categoryId: storeCat.id, name: '联调店' })
    app.statistics.saveBinding('store-sales-expense', {
      storeCategoryId: storeCat.id,
      enabled: true,
      params: defaultParams,
    })

    await expect(app.statistics.run({ period: '2026-11' })).resolves.toEqual({ runIds: {} })
    const { openDatabase } = await import('./db/database')
    const db = openDatabase(join(dataDir, 'data.db'))
    const failed = db
      .prepare(
        `SELECT status, error FROM statistics_runs
          WHERE item_id = 'store-sales-expense' AND period = '2026-11'`,
      )
      .get() as { status: string; error: string }
    expect(failed.status).toBe('failed')
    expect(failed.error).toContain('无法连接服务端')
    db.close()
  })

  it('skips disabled bindings and rejects invalid periods without calling compute', async () => {
    const computeStatistic = vi.fn()
    const app = openApp({ client: fakeClient({ computeStatistic: computeStatistic as never }) })
    const storeCat = app.categories.list().find((c) => c.name === '店铺账号')!
    await app.accounts.create({ categoryId: storeCat.id, name: '联调店' })
    app.statistics.saveBinding('store-sales-expense', {
      storeCategoryId: storeCat.id,
      enabled: false,
      params: defaultParams,
    })

    await expect(app.statistics.run({ period: '2026-11' })).resolves.toEqual({ runIds: {} })
    await expect(app.statistics.run({ period: '2026-13' })).rejects.toThrow('无效的账期：2026-13')
    expect(computeStatistic).not.toHaveBeenCalled()

    app.statistics.saveBinding('store-sales-expense', {
      storeCategoryId: null,
      enabled: true,
      params: defaultParams,
    })
    await expect(app.statistics.run({ period: '2026-11' })).resolves.toEqual({ runIds: {} })
    expect(computeStatistic).not.toHaveBeenCalled()
  })
})
