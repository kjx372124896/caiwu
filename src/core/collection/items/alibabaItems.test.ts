import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createCollectionRegistry } from '../registry'
import { parseResultMarker } from '../runtime'
import type { ScriptContext } from '../types'
import { alibabaOrdersItem } from './alibabaOrders'
import { BUILTIN_COLLECTION_ITEMS, jstOrdersItem, storeAccountBalanceItem, wpsPurchaseRegistrationItem } from './index'

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
  ...args: string[]
) => (...values: unknown[]) => Promise<void>

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function makeCtx(overrides: Partial<ScriptContext> = {}): ScriptContext {
  const outDir = mkdtempSync(join(tmpdir(), 'alibaba-script-'))
  tempDirs.push(outDir)
  const params = { period: '2026-11', exportRecordPollIntervalMs: 1, ...(overrides.params ?? {}) }
  return {
    itemId: 'alibaba-orders',
    runId: 'run-1',
    accountId: 'acc-1',
    accountName: '日发万单',
    profileDirName: '阿里巴巴日发万单',
    fields: {},
    links: [],
    outDir: outDir.replace(/\\/g, '/'),
    taskSpaceName: 'wb-alibaba-orders-run-1',
    ...overrides,
    params,
  }
}

type StepArg = Record<string, unknown>
type StepHandler = (arg: StepArg) => unknown | Promise<unknown>

interface FakeFetchOptions {
  ok?: boolean
  status?: number
  bytes?: Uint8Array
  reject?: Error
}

function makeFakeFetch(options: FakeFetchOptions = {}) {
  const calls: string[] = []
  const bytes = options.bytes ?? new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x01, 0x02])
  const fetch = async (url: string) => {
    calls.push(String(url))
    if (options.reject) throw options.reject
    return {
      ok: options.ok ?? true,
      status: options.status ?? 200,
      arrayBuffer: async () => bytes.slice().buffer,
    }
  }
  return { fetch, calls, bytes }
}

async function executeScript(
  script: string,
  createTaskSpace: (name: string, opts: unknown) => unknown,
  fetchImpl: (url: string) => Promise<unknown>,
) {
  const lines: string[] = []
  const fn = new AsyncFunction('createTaskSpace', 'console', 'importModule', 'fetch', script)
  await fn(
    createTaskSpace,
    { log: (line: string) => lines.push(line) },
    (name: string) => import(name),
    fetchImpl,
  )
  return { result: parseResultMarker(lines.join('\n')), lines }
}

function makeFakePage(
  handlers: Record<string, StepHandler>,
  pageOverrides: Record<string, unknown> = {},
) {
  const calls = {
    visited: [] as string[],
    evaluate: [] as { step: string; arg: StepArg }[],
  }
  const page = {
    goto: async (url: string) => {
      calls.visited.push(url)
    },
    url: async () => 'https://air.1688.com/app/ctf-page/trade-order-list/buyer-order-list.html',
    title: async () => '已买到的货品',
    evaluate: async (_fn: unknown, arg: StepArg) => {
      const step = String(arg.step)
      calls.evaluate.push({ step, arg })
      const handler = handlers[step]
      if (!handler) throw new Error('unexpected step: ' + step)
      return await handler(arg)
    },
    ...pageOverrides,
  }
  return { page, calls }
}

function fakeTask(page: unknown) {
  const calls = {
    created: [] as { name: string; opts: unknown }[],
    finished: 0,
  }
  const task = {
    page(label: string) {
      expect(label).toBe('p1')
      return page
    },
    async finish() {
      calls.finished += 1
    },
  }
  const createTaskSpace = async (name: string, opts: unknown) => {
    calls.created.push({ name, opts })
    return task
  }
  return { calls, createTaskSpace }
}

const successExportResponse = (stamp = '1797659787740') =>
  JSON.stringify({
    api: 'mtop.1688.trading.dataline.service',
    data: { data: stamp },
    ret: ['SUCCESS::调用成功'],
  })

function defaultHandlers(
  overrides: Partial<Record<string, StepHandler>> = {},
): Record<string, StepHandler> {
  let recordReads = 0
  return {
    probeOrdersPage: () => ({
      ready: true,
      loginRequired: false,
      url: 'https://air.1688.com/app/ctf-page/trade-order-list/buyer-order-list.html',
      title: '已买到的货品',
    }),
    installHooks: () => ({ ok: true }),
    startSearch: () => ({ ok: true }),
    readSearchResult: () => ({ done: true, error: '', total: 391, searched: true }),
    openExportDialog: () => ({ ok: true }),
    clickGenerateExport: () => ({ ok: true }),
    readExportRequest: () => ({
      done: true,
      status: 200,
      responseText: successExportResponse(),
      error: '',
      toast: '',
    }),
    refreshAndReadRecords: () => {
      recordReads += 1
      const oldRow = {
        createdAt: '2026-12-19 13:54:34',
        finishedAt: '2026-12-19 13:54:42',
        status: '导出成功',
        href: 'https://trade.1688.com/tradeorder-1688/old.xlsx?Signature=old',
      }
      const newRow = {
        createdAt: '2026-12-19 13:56:27',
        finishedAt: recordReads === 1 ? '' : '2026-12-19 13:56:34',
        status: recordReads === 1 ? '导出中' : '导出成功',
        href:
          recordReads === 1
            ? ''
            : 'https://trade.1688.com/tradeorder-1688/new.xlsx?Signature=new',
      }
      return { dialogVisible: true, rows: [newRow, oldRow] }
    },
    ...overrides,
  }
}

describe('alibabaOrdersItem metadata', () => {
  it('declares the Alibaba buyer order export item and dynamic table', () => {
    expect(alibabaOrdersItem.id).toBe('alibaba-orders')
    expect(alibabaOrdersItem.name).toBe('阿里巴巴-订单明细')
    expect(alibabaOrdersItem.categoryHint).toBe('阿里巴巴')
    expect(alibabaOrdersItem.description).toContain('下单时间')
    expect(alibabaOrdersItem.description).toContain('导出当前条件')
    expect(alibabaOrdersItem.tableName).toBe('阿里巴巴订单明细')
    expect(alibabaOrdersItem.tableTitle).toBe('阿里巴巴订单明细')
    expect(alibabaOrdersItem.paramFields).toEqual([])
    expect(alibabaOrdersItem.paramsSchema.parse({})).toEqual({})
  })

  it('builds a parseable script for the 1688 order list export flow', () => {
    expect(BUILTIN_COLLECTION_ITEMS).toEqual([
      jstOrdersItem,
      alibabaOrdersItem,
      storeAccountBalanceItem,
      wpsPurchaseRegistrationItem,
    ])
    const items = createCollectionRegistry()
    for (const item of BUILTIN_COLLECTION_ITEMS) items.register(item)
    expect(items.list().map((item) => item.id)).toEqual([
      'jst-orders',
      'alibaba-orders',
      'store-account-balance',
      'wps-purchase-registration',
    ])
    expect(items.listInfo().map((info) => info.tableName)).toEqual([
      '聚水潭订单明细',
      '阿里巴巴订单明细',
      '店铺账号余额',
      '采购登记明细',
    ])

    const script = alibabaOrdersItem.buildScript(makeCtx())
    for (const needle of [
      'https://air.1688.com/app/ctf-page/trade-order-list/buyer-order-list.html',
      '2026-11-01',
      '2026-11-30',
      'OrderExportDataLineService.buyerExportOrder',
      'probeOrdersPage',
      'installHooks',
      'startSearch',
      'readSearchResult',
      'openExportDialog',
      'clickGenerateExport',
      'readExportRequest',
      'refreshAndReadRecords',
      '__WB_RESULT__',
    ]) {
      expect(script).toContain(needle)
    }
    expect(script).not.toContain('detail_order.aspx')
    expect(() => new AsyncFunction(script)).not.toThrow()
  })
})

describe('alibabaOrdersScript behavior', () => {
  it('searches the month, waits for the export record and downloads the xlsx', async () => {
    const handlers = defaultHandlers()
    const { page, calls } = makeFakePage(handlers)
    const { calls: taskCalls, createTaskSpace } = fakeTask(page)
    const { fetch, calls: fetchCalls, bytes } = makeFakeFetch()

    const { result } = await executeScript(
      alibabaOrdersItem.buildScript(makeCtx()),
      createTaskSpace,
      fetch,
    )

    expect(result?.status).toBe('ok')
    const name = 'alibaba-orders-2026-11.xlsx'
    expect(result?.downloads).toHaveLength(1)
    expect(result?.downloads[0].name).toBe(name)
    expect(result?.downloads[0].path).toMatch(/alibaba-orders-2026-11\.xlsx$/)
    expect(readFileSync(result!.downloads[0].path)).toEqual(Buffer.from(bytes))
    expect(fetchCalls).toEqual([
      'https://trade.1688.com/tradeorder-1688/new.xlsx?Signature=new',
    ])
    expect(calls.visited).toContain(
      'https://air.1688.com/app/ctf-page/trade-order-list/buyer-order-list.html',
    )
    expect(taskCalls.created).toEqual([
      {
        name: 'wb-alibaba-orders-run-1',
        opts: { profileId: '阿里巴巴日发万单' },
      },
    ])
    expect(taskCalls.finished).toBe(1)
    const startSearch = calls.evaluate.find((call) => call.step === 'startSearch')
    expect(startSearch?.arg).toMatchObject({ startDate: '2026-11-01', endDate: '2026-11-30' })
    const recordCalls = calls.evaluate.filter((call) => call.step === 'refreshAndReadRecords')
    expect(recordCalls.length).toBeGreaterThanOrEqual(2)
    expect(calls.evaluate.map((call) => call.step)).toEqual(
      expect.arrayContaining(['probeOrdersPage', 'installHooks', 'clickGenerateExport']),
    )
  })

  it('matches the export record when the record second differs from the response timestamp', async () => {
    const handlers = defaultHandlers({
      readExportRequest: () => ({
        done: true,
        status: 200,
        responseText: successExportResponse('1797661262075'),
        error: '',
        toast: '',
      }),
      refreshAndReadRecords: () => ({
        dialogVisible: true,
        rows: [
          {
            createdAt: '2026-12-19 14:21:01',
            finishedAt: '2026-12-19 14:21:09',
            status: '导出成功',
            href: 'https://trade.1688.com/tradeorder-1688/neighbor.xlsx?Signature=x',
          },
        ],
      }),
    })
    const { page } = makeFakePage(handlers)
    const { createTaskSpace } = fakeTask(page)
    const { result } = await executeScript(
      alibabaOrdersItem.buildScript(makeCtx()),
      createTaskSpace,
      makeFakeFetch().fetch,
    )
    expect(result?.status).toBe('ok')
    expect(result?.downloads[0].name).toBe('alibaba-orders-2026-11.xlsx')
  })

  it('passes the leap-year February end date to the search step', async () => {
    const handlers = defaultHandlers()
    const { page, calls } = makeFakePage(handlers)
    const { createTaskSpace } = fakeTask(page)
    const { fetch } = makeFakeFetch()
    const ctx = makeCtx({ params: { period: '2026-02', exportRecordPollIntervalMs: 1 } })

    const { result } = await executeScript(
      alibabaOrdersItem.buildScript(ctx),
      createTaskSpace,
      fetch,
    )

    expect(result?.status).toBe('ok')
    const startSearch = calls.evaluate.find((call) => call.step === 'startSearch')
    expect(startSearch?.arg).toMatchObject({ startDate: '2026-02-01', endDate: '2026-02-28' })
  })

  it('returns login_required with the fixed message when the probe detects a login page', async () => {
    const handlers = defaultHandlers({
      probeOrdersPage: () => ({
        ready: false,
        loginRequired: true,
        url: 'https://login.1688.com/member/signin.htm',
        title: '登录',
      }),
    })
    const { page, calls } = makeFakePage(handlers)
    const { calls: taskCalls, createTaskSpace } = fakeTask(page)
    const { fetch } = makeFakeFetch()

    const { result } = await executeScript(
      alibabaOrdersItem.buildScript(makeCtx()),
      createTaskSpace,
      fetch,
    )

    expect(result).toEqual({
      status: 'login_required',
      message: '阿里巴巴登录已失效，请在环境中重新登录',
      downloads: [],
    })
    expect(taskCalls.finished).toBe(1)
    expect(calls.evaluate.some((call) => call.step === 'startSearch')).toBe(false)
  })

  it('fails when the orders page never becomes ready', async () => {
    const handlers = defaultHandlers({
      probeOrdersPage: () => ({ ready: false, loginRequired: false, url: 'about:blank', title: '' }),
    })
    const { page } = makeFakePage(handlers)
    const { calls: taskCalls, createTaskSpace } = fakeTask(page)
    const { fetch } = makeFakeFetch()
    const ctx = makeCtx({
      params: { period: '2026-11', probeIntervalMs: 1, probeTimeoutMs: 10 },
    })

    const { result } = await executeScript(
      alibabaOrdersItem.buildScript(ctx),
      createTaskSpace,
      fetch,
    )

    expect(result?.status).toBe('failed')
    expect(result?.message).toContain('加载超时')
    expect(taskCalls.finished).toBe(1)
  })

  it('maps login-related search errors to login_required and other errors to failed', async () => {
    const { page: loginPage } = makeFakePage(
      defaultHandlers({
        readSearchResult: () => ({ done: true, error: 'SESSION_EXPIRED', total: 0, searched: false }),
      }),
    )
    const loginTask = fakeTask(loginPage)
    const loginRun = await executeScript(
      alibabaOrdersItem.buildScript(makeCtx()),
      loginTask.createTaskSpace,
      makeFakeFetch().fetch,
    )
    expect(loginRun.result?.status).toBe('login_required')
    expect(loginTask.calls.finished).toBe(1)

    const { page: failPage } = makeFakePage(
      defaultHandlers({
        readSearchResult: () => ({ done: true, error: '网络开小差了', total: 0, searched: false }),
      }),
    )
    const failTask = fakeTask(failPage)
    const failRun = await executeScript(
      alibabaOrdersItem.buildScript(makeCtx()),
      failTask.createTaskSpace,
      makeFakeFetch().fetch,
    )
    expect(failRun.result?.status).toBe('failed')
    expect(failRun.result?.message).toContain('阿里巴巴订单查询失败')
    expect(failRun.result?.message).toContain('网络开小差了')
    expect(failTask.calls.finished).toBe(1)
  })

  it('fails when the searched period did not take effect', async () => {
    const { page } = makeFakePage(
      defaultHandlers({
        readSearchResult: () => ({ done: true, error: '', total: 391, searched: false }),
      }),
    )
    const { calls: taskCalls, createTaskSpace } = fakeTask(page)
    const { result } = await executeScript(
      alibabaOrdersItem.buildScript(makeCtx()),
      createTaskSpace,
      makeFakeFetch().fetch,
    )
    expect(result?.status).toBe('failed')
    expect(result?.message).toContain('账期条件未生效')
    expect(taskCalls.finished).toBe(1)
  })

  it('fails when the search never finishes in time', async () => {
    const { page } = makeFakePage(
      defaultHandlers({
        readSearchResult: () => ({ done: false, error: '', total: 0, searched: false }),
      }),
    )
    const { createTaskSpace } = fakeTask(page)
    const ctx = makeCtx({
      params: { period: '2026-11', searchPollIntervalMs: 1, searchWaitLimitMs: 10 },
    })

    const { result } = await executeScript(
      alibabaOrdersItem.buildScript(ctx),
      createTaskSpace,
      makeFakeFetch().fetch,
    )

    expect(result?.status).toBe('failed')
    expect(result?.message).toContain('查询超时')
  })

  it('fails when opening the export dialog fails', async () => {
    const { page } = makeFakePage(
      defaultHandlers({
        openExportDialog: () => ({ ok: false, error: '未找到生成新报表按钮' }),
      }),
    )
    const { calls: taskCalls, createTaskSpace } = fakeTask(page)
    const { result } = await executeScript(
      alibabaOrdersItem.buildScript(makeCtx()),
      createTaskSpace,
      makeFakeFetch().fetch,
    )
    expect(result?.status).toBe('failed')
    expect(result?.message).toContain('打开阿里巴巴导出弹窗失败')
    expect(result?.message).toContain('未找到生成新报表按钮')
    expect(taskCalls.finished).toBe(1)
  })

  it('surfaces the mtop failure message or page toast when export creation fails', async () => {
    const failureText = JSON.stringify({
      api: 'mtop.1688.trading.dataline.service',
      data: {},
      ret: ['FAIL_BIZ::两次导出间隔需5分钟以上'],
    })
    const { page: retPage } = makeFakePage(
      defaultHandlers({
        readExportRequest: () => ({
          done: true,
          status: 200,
          responseText: failureText,
          error: '',
          toast: '',
        }),
      }),
    )
    const retTask = fakeTask(retPage)
    const retRun = await executeScript(
      alibabaOrdersItem.buildScript(makeCtx()),
      retTask.createTaskSpace,
      makeFakeFetch().fetch,
    )
    expect(retRun.result?.status).toBe('failed')
    expect(retRun.result?.message).toContain('创建阿里巴巴导出任务失败')
    expect(retRun.result?.message).toContain('两次导出间隔需5分钟以上')
    expect(retTask.calls.finished).toBe(1)

    const { page: toastPage } = makeFakePage(
      defaultHandlers({
        readExportRequest: () => ({
          done: true,
          status: 200,
          responseText: '',
          error: '',
          toast: '导出过于频繁，请稍后再试',
        }),
      }),
    )
    const toastTask = fakeTask(toastPage)
    const toastRun = await executeScript(
      alibabaOrdersItem.buildScript(makeCtx()),
      toastTask.createTaskSpace,
      makeFakeFetch().fetch,
    )
    expect(toastRun.result?.status).toBe('failed')
    expect(toastRun.result?.message).toContain('导出过于频繁，请稍后再试')
    expect(toastTask.calls.finished).toBe(1)
  })

  it('fails when the export request never answers', async () => {
    const { page } = makeFakePage(
      defaultHandlers({
        readExportRequest: () => ({
          done: false,
          status: 0,
          responseText: '',
          error: '',
          toast: '',
        }),
      }),
    )
    const { createTaskSpace } = fakeTask(page)
    const ctx = makeCtx({
      params: {
        period: '2026-11',
        exportRequestPollIntervalMs: 1,
        exportRequestWaitLimitMs: 10,
      },
    })

    const { result } = await executeScript(
      alibabaOrdersItem.buildScript(ctx),
      createTaskSpace,
      makeFakeFetch().fetch,
    )

    expect(result?.status).toBe('failed')
    expect(result?.message).toContain('创建阿里巴巴导出任务超时')
  })

  it('fails when the export record reports a failure status', async () => {
    const { page } = makeFakePage(
      defaultHandlers({
        refreshAndReadRecords: () => ({
          dialogVisible: true,
          rows: [
            {
              createdAt: '2026-12-19 13:56:27',
              finishedAt: '2026-12-19 13:56:34',
              status: '导出失败',
              href: '',
            },
          ],
        }),
      }),
    )
    const { calls: taskCalls, createTaskSpace } = fakeTask(page)
    const { result } = await executeScript(
      alibabaOrdersItem.buildScript(makeCtx()),
      createTaskSpace,
      makeFakeFetch().fetch,
    )
    expect(result?.status).toBe('failed')
    expect(result?.message).toContain('阿里巴巴导出失败')
    expect(result?.message).toContain('导出失败')
    expect(taskCalls.finished).toBe(1)
  })

  it('fails when the export record stays pending until the wait limit', async () => {
    const pending = () => ({
      dialogVisible: true,
      rows: [
        {
          createdAt: '2026-12-19 13:56:27',
          finishedAt: '',
          status: '导出中',
          href: '',
        },
      ],
    })
    const { page } = makeFakePage(defaultHandlers({ refreshAndReadRecords: pending }))
    const { calls: taskCalls, createTaskSpace } = fakeTask(page)
    const ctx = makeCtx({
      params: {
        period: '2026-11',
        exportRecordPollIntervalMs: 1,
        exportRecordWaitLimitMs: 15,
      },
    })

    const { result } = await executeScript(
      alibabaOrdersItem.buildScript(ctx),
      createTaskSpace,
      makeFakeFetch().fetch,
    )

    expect(result?.status).toBe('failed')
    expect(result?.message).toContain('等待阿里巴巴导出任务超时')
    expect(taskCalls.finished).toBe(1)
  })

  it('fails without writing a file when the download is not a valid xlsx', async () => {
    const baseHandlers = defaultHandlers()
    const { page: httpPage } = makeFakePage(baseHandlers)
    const httpTask = fakeTask(httpPage)
    const ctx = makeCtx()
    const httpRun = await executeScript(
      alibabaOrdersItem.buildScript(ctx),
      httpTask.createTaskSpace,
      makeFakeFetch({ ok: false, status: 403 }).fetch,
    )
    expect(httpRun.result?.status).toBe('failed')
    expect(httpRun.result?.message).toContain('下载阿里巴巴导出文件失败')
    expect(existsSync(join(ctx.outDir, 'alibaba-orders-2026-11.xlsx'))).toBe(false)
    expect(httpTask.calls.finished).toBe(1)

    const { page: htmlPage } = makeFakePage(defaultHandlers())
    const htmlTask = fakeTask(htmlPage)
    const ctx2 = makeCtx()
    const htmlRun = await executeScript(
      alibabaOrdersItem.buildScript(ctx2),
      htmlTask.createTaskSpace,
      makeFakeFetch({ bytes: new TextEncoder().encode('<html>login</html>') }).fetch,
    )
    expect(htmlRun.result?.status).toBe('failed')
    expect(htmlRun.result?.message).toContain('不是有效的 Excel')
    expect(existsSync(join(ctx2.outDir, 'alibaba-orders-2026-11.xlsx'))).toBe(false)
    expect(htmlTask.calls.finished).toBe(1)
  })
})
