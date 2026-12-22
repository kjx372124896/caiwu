import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createCollectionRegistry } from '../registry'
import { parseResultMarker } from '../runtime'
import type { ScriptContext } from '../types'
import { BUILTIN_COLLECTION_ITEMS, jstOrdersItem, wpsPurchaseRegistrationItem } from './index'
import {
  DEFAULT_JST_EXPORT_FIELDS,
  DEFAULT_JST_EXPORT_FIELDS_TEXT,
} from './jstExportConfig'
import {
  checkFldMaps,
  classifyExportStatus,
  compareFieldSelection,
  fieldOrderMismatch,
  formatLocalDateTime,
  isOrderExportRecord,
  namesFromFldMaps,
  parseExportLogGridRows,
  parseLocalDateTime,
  recordFromExportLogJsonRow,
  selectExportRecord,
} from './jstOrdersPure'

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
  ...args: string[]
) => (...values: unknown[]) => Promise<void>

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function makeCtx(overrides: Partial<ScriptContext> = {}): ScriptContext {
  const outDir = mkdtempSync(join(tmpdir(), 'jst-script-'))
  tempDirs.push(outDir)
  return {
    itemId: 'jst-orders',
    runId: 'run-1',
    accountId: 'acc-1',
    accountName: '二组',
    profileDirName: 'acct-acct-522273',
    params: { period: '2026-11' },
    fields: {},
    links: [],
    outDir: outDir.replace(/\\/g, '/'),
    taskSpaceName: 'wb-jst-orders-run-1',
    ...overrides,
  }
}

async function executeScript(script: string, createTaskSpace: (name: string, opts: unknown) => unknown) {
  const lines: string[] = []
  const fn = new AsyncFunction('createTaskSpace', 'console', 'importModule', script)
  await fn(
    createTaskSpace,
    { log: (line: string) => lines.push(line) },
    (name: string) => import(name),
  )
  return { result: parseResultMarker(lines.join('\n')), lines }
}

type StepArg = Record<string, unknown>
type StepHandler = (arg: StepArg) => unknown | Promise<unknown>

interface FakeDownload {
  suggestedFilename(): string
  saveAs(path: string): Promise<void>
}

function makeFakePage(
  handlers: Record<string, StepHandler>,
  suggested = '订单导出_2026-11.xlsx',
  pageOverrides: Record<string, unknown> = {},
) {
  const calls = {
    visited: [] as string[],
    evaluate: [] as { step: string; arg: StepArg }[],
    fnSources: [] as string[],
    savedPaths: [] as string[],
    waitForEvents: [] as { event: string; options: unknown }[],
  }
  let resolveDownload: ((dl: FakeDownload) => void) | null = null
  const download: FakeDownload = {
    suggestedFilename: () => suggested,
    saveAs: async (path: string) => {
      calls.savedPaths.push(path)
    },
  }
  const page = {
    goto: async (url: string) => {
      calls.visited.push(url)
    },
    url: async () => 'https://gyl.scm121.com/channel/my/exportOrder',
    title: async () => '导出订单',
    evaluate: async (fn: unknown, arg: StepArg) => {
      const step = String(arg.step)
      calls.evaluate.push({ step, arg })
      calls.fnSources.push(typeof fn === 'function' ? fn.toString() : String(fn))
      const handler = handlers[step]
      if (!handler) throw new Error('unexpected step: ' + step)
      const res = await handler(arg)
      if (step === 'startDownload' && resolveDownload && (res as { ok?: boolean } | null)?.ok) {
        const resolve = resolveDownload
        resolveDownload = null
        resolve(download)
      }
      return res
    },
    waitForEvent: (event: string, options?: unknown) => {
      calls.waitForEvents.push({ event, options })
      return new Promise<FakeDownload>((resolve) => {
        resolveDownload = resolve
      })
    },
  }
  Object.assign(page, pageOverrides)
  return { page, calls, download }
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

function defaultHandlers(
  overrides: Partial<Record<string, StepHandler>> = {},
): Record<string, StepHandler> {
  let logReads = 0
  return {
    probeExportOrder: () => ({
      ready: true,
      loginRequired: false,
      url: 'https://gyl.scm121.com/channel/my/exportOrder',
    }),
    applyExportFields: () => ({ ok: true, missing: [], forbidden: [], error: '' }),
    readExportLogs: () => {
      logReads += 1
      if (logReads === 1) {
        return {
          ok: true,
          records: [{ autoId: 'old-1', status: '下载完成', remark: '', exportType: '订单' }],
        }
      }
      return {
        ok: true,
        records: [
          { autoId: 'new-2', status: '下载完成', remark: '', exportType: '订单' },
          { autoId: 'old-1', status: '下载完成', remark: '', exportType: '订单' },
        ],
      }
    },
    applyPayDateFilter: () => ({ ok: true, count: 1 }),
    triggerExport: () => ({ ok: true }),
    startDownload: () => ({ ok: true }),
    ...overrides,
  }
}

describe('jstOrdersItem metadata', () => {
  it('declares its dynamic table and export field config param', () => {
    expect(jstOrdersItem.id).toBe('jst-orders')
    expect(jstOrdersItem.name).toBe('聚水潭-订单明细')
    expect(jstOrdersItem.categoryHint).toBe('聚水潭')
    expect(jstOrdersItem.description).toContain('导出')
    expect(jstOrdersItem.description).toContain('导出订单页面')
    expect(jstOrdersItem.description).toContain('付款时间')
    expect(jstOrdersItem.tableName).toBe('聚水潭订单明细')
    expect(jstOrdersItem.tableTitle).toBe('聚水潭订单明细')
    expect(jstOrdersItem.paramFields).toEqual([
      {
        key: 'exportFields',
        label: '导出字段（逗号分隔）',
        kind: 'text',
        default: DEFAULT_JST_EXPORT_FIELDS_TEXT,
      },
    ])
  })

  it('defaults exportFields to the standard list and trims custom values', () => {
    expect(jstOrdersItem.paramsSchema.parse({})).toEqual({
      exportFields: DEFAULT_JST_EXPORT_FIELDS_TEXT,
    })
    expect(
      jstOrdersItem.paramsSchema.parse({ exportFields: '  内部订单号,店铺名称  ' }),
    ).toEqual({ exportFields: '内部订单号,店铺名称' })
    expect(jstOrdersItem.paramsSchema.parse({ exportFields: '   ' })).toEqual({
      exportFields: DEFAULT_JST_EXPORT_FIELDS_TEXT,
    })
  })
})

describe('jstOrdersScript content', () => {
  it('targets the exportOrder page flow with fields, pay-date range and export log URLs', () => {
    const ctx = makeCtx()
    const script = jstOrdersItem.buildScript(ctx)
    expect(script).toContain('https://gyl.scm121.com/channel/my/exportOrder')
    expect(script).toContain('exportfldmap.aspx')
    expect(script).toContain('export_log.aspx')
    expect(script).toContain('pay_date')
    expect(script).toContain('付款时间')
    expect(script).toContain('2026-11-01 00:00:00')
    expect(script).toContain('2026-11-30 23:59:59')
    expect(script).toContain('jst-orders-2026-11')
    expect(script).toContain('__WB_RESULT__')
    for (const field of DEFAULT_JST_EXPORT_FIELDS) {
      expect(script).toContain(field)
    }
    expect(script).not.toContain('detail_order.aspx')
    expect(script).not.toContain('尚未接入')
    expect(() => new AsyncFunction(script)).not.toThrow()
  })

  it('embeds custom fields and period boundaries', () => {
    const ctx = makeCtx({ params: { period: '2028-02', exportFields: '内部订单号;手机' } })
    const script = jstOrdersItem.buildScript(ctx)
    expect(script).toContain('2028-02-01 00:00:00')
    expect(script).toContain('2028-02-29 23:59:59')
    expect(script).toContain('手机')
    expect(script).toContain('jst-orders-2028-02')
    expect(script).not.toContain('detail_order.aspx')
    expect(() => new AsyncFunction(script)).not.toThrow()
  })
})

describe('jstOrdersScript behavior', () => {
  it('unifies fields, filters by pay date, waits for the new log record and downloads the file', async () => {
    const ctx = makeCtx()
    const { page, calls } = makeFakePage(defaultHandlers(), '订单导出_2026-11.xlsx')
    const { calls: taskCalls, createTaskSpace } = fakeTask(page)

    const { result } = await executeScript(jstOrdersItem.buildScript(ctx), createTaskSpace)

    expect(result?.status, result?.message).toBe('ok')
    const expectedPath = `${ctx.outDir}/jst-orders-2026-11.xlsx`
    expect(result?.downloads).toEqual([
      { path: expectedPath, name: 'jst-orders-2026-11.xlsx' },
    ])
    expect(calls.savedPaths).toEqual([expectedPath])
    expect(taskCalls.created).toEqual([
      { name: 'wb-jst-orders-run-1', opts: { profileId: 'acct-acct-522273' } },
    ])
    expect(taskCalls.finished).toBe(1)
    expect(calls.visited.some((u) => u.includes('/channel/my/exportOrder'))).toBe(true)
    expect(calls.visited.some((u) => u.includes('exportfldmap.aspx'))).toBe(true)
    const logVisits = calls.visited.filter(
      (u) => u === 'https://gyl.scm121.com/app/common/export/export_log.aspx',
    )
    // 基线读取一次 + 轮询等待新记录时每轮重新加载一次
    expect(logVisits).toHaveLength(2)

    // page.evaluate 会序列化回调，回调不能依赖外层闭包里的常量/工具函数
    expect(calls.fnSources.length).toBeGreaterThan(0)
    const forbiddenOuterIdentifiers = [
      'CFG',
      'LOGIN_MESSAGE',
      'parseExportFields',
      'paymentPeriodRange',
      'emit',
      'runFlow',
    ]
    for (const source of calls.fnSources) {
      expect(source).toContain('const LOGIN_RE')
      expect(source).toContain('const sleep')
      for (const identifier of forbiddenOuterIdentifiers) {
        expect(source).not.toMatch(new RegExp(`\\b${identifier}\\b`))
      }
    }

    const fieldCalls = calls.evaluate.filter((c) => c.step === 'applyExportFields')
    expect(fieldCalls.length).toBeGreaterThan(0)
    for (const call of fieldCalls) {
      expect(call.arg.fields).toEqual([...DEFAULT_JST_EXPORT_FIELDS])
    }
    const filterCall = calls.evaluate.find((c) => c.step === 'applyPayDateFilter')
    expect(filterCall?.arg.start).toBe('2026-11-01 00:00:00')
    expect(filterCall?.arg.end).toBe('2026-11-30 23:59:59')

    const logCalls = calls.evaluate.filter((c) => c.step === 'readExportLogs')
    expect(logCalls).toHaveLength(2)
    expect(calls.evaluate.some((c) => c.step === 'startDownload' && c.arg.autoId === 'new-2')).toBe(
      true,
    )
    expect(calls.waitForEvents).toHaveLength(1)
    expect(calls.waitForEvents[0].event).toBe('download')
  })

  it('ignores baseline records and fails when the new export record reports a failure', async () => {
    const ctx = makeCtx()
    let logReads = 0
    const handlers = defaultHandlers({
      readExportLogs: () => {
        logReads += 1
        if (logReads === 1) {
          return {
            ok: true,
            records: [{ autoId: 'old-1', status: '生成文件失败', remark: '旧失败', exportType: '订单' }],
          }
        }
        return {
          ok: true,
          records: [
            {
              autoId: 'old-1',
              status: '生成文件失败',
              remark: '旧失败',
              exportType: '订单',
            },
            {
              autoId: 'new-2',
              status: '生成文件失败',
              remark: '模板错误',
              exportType: '订单',
            },
          ],
        }
      },
    })
    const { page, calls } = makeFakePage(handlers)
    const { calls: taskCalls, createTaskSpace } = fakeTask(page)

    const { result } = await executeScript(jstOrdersItem.buildScript(ctx), createTaskSpace)

    expect(result?.status).toBe('failed')
    expect(result?.message).toMatch(/生成文件失败|导出失败/)
    expect(result?.message).toContain('模板错误')
    expect(result?.downloads).toEqual([])
    expect(calls.evaluate.filter((c) => c.step === 'readExportLogs')).toHaveLength(2)
    expect(calls.evaluate.some((c) => c.step === 'startDownload')).toBe(false)
    expect(calls.savedPaths).toEqual([])
    expect(calls.waitForEvents).toHaveLength(0)
    expect(taskCalls.finished).toBe(1)
  })

  it('fails with the field names when export fields are missing or forbidden', async () => {
    const ctx = makeCtx()
    const handlers = defaultHandlers({
      applyExportFields: () => ({ ok: false, missing: [], forbidden: ['手机'], error: '' }),
    })
    const { page, calls } = makeFakePage(handlers)
    const { calls: taskCalls, createTaskSpace } = fakeTask(page)

    const { result } = await executeScript(jstOrdersItem.buildScript(ctx), createTaskSpace)

    expect(result?.status).toBe('failed')
    expect(result?.message).toContain('手机')
    expect(result?.message).toContain('导出字段')
    expect(calls.visited.some((u) => u.includes('exportfldmap.aspx'))).toBe(true)
    expect(calls.visited.filter((u) => u.includes('/channel/my/exportOrder'))).toHaveLength(1)
    expect(calls.evaluate.some((c) => c.step === 'applyPayDateFilter')).toBe(false)
    expect(calls.evaluate.some((c) => c.step === 'triggerExport')).toBe(false)
    expect(taskCalls.finished).toBe(1)
  })

  it('returns login_required with the fixed message when the profile is logged out', async () => {
    const ctx = makeCtx()
    const handlers = defaultHandlers({
      probeExportOrder: () => ({
        ready: false,
        loginRequired: true,
        url: 'https://passport.scm121.com/login',
      }),
    })
    const { page, calls } = makeFakePage(handlers)
    const { calls: taskCalls, createTaskSpace } = fakeTask(page)

    const { result } = await executeScript(jstOrdersItem.buildScript(ctx), createTaskSpace)

    expect(result).toEqual({
      status: 'login_required',
      message: '聚水潭登录已失效，请在环境中重新登录',
      downloads: [],
    })
    expect(calls.evaluate.every((c) => c.step === 'probeExportOrder')).toBe(true)
    expect(taskCalls.finished).toBe(1)
  })

  it('fails with the step error when the pay-date filter fails', async () => {
    const ctx = makeCtx()
    const handlers = defaultHandlers({
      applyPayDateFilter: () => ({ ok: false, error: '查询超时' }),
    })
    const { page, calls } = makeFakePage(handlers)
    const { calls: taskCalls, createTaskSpace } = fakeTask(page)

    const { result } = await executeScript(jstOrdersItem.buildScript(ctx), createTaskSpace)

    expect(result?.status).toBe('failed')
    expect(result?.message).toContain('查询超时')
    expect(result?.downloads).toEqual([])
    expect(calls.evaluate.some((c) => c.step === 'triggerExport')).toBe(false)
    expect(taskCalls.finished).toBe(1)
  })

  it('fails with the page message when triggering the export fails', async () => {
    const ctx = makeCtx()
    const handlers = defaultHandlers({
      triggerExport: () => ({ ok: false, error: '导出前请设置查询条件！' }),
    })
    const { page, calls } = makeFakePage(handlers)
    const { calls: taskCalls, createTaskSpace } = fakeTask(page)

    const { result } = await executeScript(jstOrdersItem.buildScript(ctx), createTaskSpace)

    expect(result?.status).toBe('failed')
    expect(result?.message).toContain('导出前请设置查询条件！')
    expect(result?.downloads).toEqual([])
    expect(calls.evaluate.some((c) => c.step === 'startDownload')).toBe(false)
    expect(taskCalls.finished).toBe(1)
  })

  it('rethrows a goto timeout when navigation never committed to the target page', async () => {
    const ctx = makeCtx()
    const handlers = defaultHandlers()
    const { page, calls } = makeFakePage(handlers, '订单导出_2026-11.xlsx', {
      goto: async () => {
        throw new Error('page.goto timed out after 15000ms waiting for load')
      },
      // 仍停留在旧页面（路径与目标 exportOrder 不一致）
      url: async () => 'https://gyl.scm121.com/app/common/export/export_log.aspx',
    })
    const { calls: taskCalls, createTaskSpace } = fakeTask(page)

    const { result } = await executeScript(jstOrdersItem.buildScript(ctx), createTaskSpace)

    expect(result?.status).toBe('failed')
    expect(result?.message).toContain('聚水潭订单采集失败')
    expect(result?.message).toMatch(/timed out/)
    expect(result?.message).not.toContain('登录')
    expect(calls.evaluate).toHaveLength(0)
    expect(calls.visited).toHaveLength(0)
    expect(taskCalls.finished).toBe(1)
  })

  it('continues after a goto timeout once navigation committed to the target path', async () => {
    const ctx = makeCtx()
    let firstGoto = true
    const { page, calls } = makeFakePage(defaultHandlers(), '订单导出_2026-11.xlsx', {
      goto: async (url: string) => {
        if (firstGoto) {
          firstGoto = false
          throw new Error(
            `page.goto timed out after 15000ms waiting for load; navigation committed at "${url}" with document.readyState="interactive"`,
          )
        }
        calls.visited.push(url)
      },
    })
    const { calls: taskCalls, createTaskSpace } = fakeTask(page)

    const { result } = await executeScript(jstOrdersItem.buildScript(ctx), createTaskSpace)

    expect(result?.status, result?.message).toBe('ok')
    expect(calls.evaluate.some((c) => c.step === 'probeExportOrder')).toBe(true)
    expect(taskCalls.finished).toBe(1)
  })

  it('passes custom export fields parsed from params to the field step', async () => {
    const ctx = makeCtx({
      params: { period: '2026-11', exportFields: '内部订单号，店铺名称;数量' },
    })
    const { page, calls } = makeFakePage(defaultHandlers())
    const { calls: taskCalls, createTaskSpace } = fakeTask(page)

    const { result } = await executeScript(jstOrdersItem.buildScript(ctx), createTaskSpace)

    expect(result?.status, result?.message).toBe('ok')
    const fieldCalls = calls.evaluate.filter((c) => c.step === 'applyExportFields')
    expect(fieldCalls.length).toBeGreaterThan(0)
    for (const call of fieldCalls) {
      expect(call.arg.fields).toEqual(['内部订单号', '店铺名称', '数量'])
    }
    expect(taskCalls.finished).toBe(1)
  })

  it('ignores unrelated export types and picks the earliest fresh order record', async () => {
    const ctx = makeCtx()
    let logReads = 0
    const handlers = defaultHandlers({
      readExportLogs: () => {
        logReads += 1
        if (logReads === 1) {
          return {
            ok: true,
            records: [{ autoId: '219342081', status: '下载完成', exportType: '订单' }],
          }
        }
        const created = formatLocalDateTime(new Date())
        return {
          ok: true,
          records: [
            // 其他类型的导出记录 autoId 更高，不能误选
            { autoId: '219355999', status: '下载完成', exportType: '退货', created },
            // 触发后并发产生了另一条更新的订单导出记录：应选最早（autoId 最小）的那条
            { autoId: '219355452', status: '下载完成', exportType: '订单', created },
            { autoId: '219355100', status: '下载完成', exportType: '订单导出', created },
            { autoId: '219342081', status: '下载完成', exportType: '订单' },
          ],
        }
      },
    })
    const { page, calls } = makeFakePage(handlers)
    const { createTaskSpace } = fakeTask(page)

    const { result } = await executeScript(jstOrdersItem.buildScript(ctx), createTaskSpace)

    expect(result?.status, result?.message).toBe('ok')
    expect(
      calls.evaluate.some((c) => c.step === 'startDownload' && c.arg.autoId === '219355100'),
    ).toBe(true)
    expect(
      calls.evaluate.some((c) => c.step === 'startDownload' && c.arg.autoId === '219355452'),
    ).toBe(false)
    expect(
      calls.evaluate.some((c) => c.step === 'startDownload' && c.arg.autoId === '219355999'),
    ).toBe(false)
  })

  it('ignores fresh records created before the trigger time beyond the 5s skew', async () => {
    const ctx = makeCtx()
    let logReads = 0
    const handlers = defaultHandlers({
      readExportLogs: () => {
        logReads += 1
        if (logReads === 1) {
          return { ok: true, records: [{ autoId: '0', status: '下载完成', exportType: '订单' }] }
        }
        return {
          ok: true,
          records: [
            // 不在基线里但创建于触发之前 15 秒：忽略
            {
              autoId: '100',
              status: '下载完成',
              exportType: '订单',
              created: formatLocalDateTime(new Date(Date.now() - 15000)),
            },
            // 触发前后 5 秒容差之内：命中
            {
              autoId: '200',
              status: '下载完成',
              exportType: '订单',
              created: formatLocalDateTime(new Date(Date.now() - 1000)),
            },
          ],
        }
      },
    })
    const { page, calls } = makeFakePage(handlers)
    const { createTaskSpace } = fakeTask(page)

    const { result } = await executeScript(jstOrdersItem.buildScript(ctx), createTaskSpace)

    expect(result?.status, result?.message).toBe('ok')
    expect(
      calls.evaluate.some((c) => c.step === 'startDownload' && c.arg.autoId === '200'),
    ).toBe(true)
    expect(calls.evaluate.some((c) => c.step === 'startDownload' && c.arg.autoId === '100')).toBe(
      false,
    )
  })

  it('returns login_required when starting the download reports a login error', async () => {
    const ctx = makeCtx()
    const handlers = defaultHandlers({
      startDownload: () => ({ ok: false, error: '登录已失效' }),
    })
    const { page, calls } = makeFakePage(handlers)
    const { calls: taskCalls, createTaskSpace } = fakeTask(page)

    const { result } = await executeScript(jstOrdersItem.buildScript(ctx), createTaskSpace)

    expect(result).toEqual({
      status: 'login_required',
      message: '聚水潭登录已失效，请在环境中重新登录',
      downloads: [],
    })
    expect(calls.waitForEvents).toHaveLength(1)
    expect(taskCalls.finished).toBe(1)
  })
})

describe('jstOrdersScript embeds shared pure helpers', () => {
  it('embeds the exact helper implementations used by Node unit tests', () => {
    const script = jstOrdersItem.buildScript(makeCtx())
    const helpers = [
      classifyExportStatus,
      isOrderExportRecord,
      parseLocalDateTime,
      formatLocalDateTime,
      selectExportRecord,
      recordFromExportLogJsonRow,
      parseExportLogGridRows,
      namesFromFldMaps,
      compareFieldSelection,
      fieldOrderMismatch,
      checkFldMaps,
    ]
    for (const helper of helpers) {
      expect(script).toContain(helper.toString())
    }
    expect(() => new AsyncFunction(script)).not.toThrow()
  })
})

describe('jstOrdersPure helpers', () => {
  it('classifies export log statuses into failed, ready and pending', () => {
    expect(classifyExportStatus('生成文件失败')).toBe('failed')
    expect(classifyExportStatus('已取消')).toBe('failed')
    expect(classifyExportStatus('失败')).toBe('failed')
    expect(classifyExportStatus('等待下载')).toBe('ready')
    expect(classifyExportStatus('文件已生成，可下载')).toBe('ready')
    expect(classifyExportStatus('下载完成')).toBe('ready')
    expect(classifyExportStatus('已完成')).toBe('ready')
    expect(classifyExportStatus('成功')).toBe('ready')
    expect(classifyExportStatus('正在生成文件')).toBe('pending')
    expect(classifyExportStatus('')).toBe('pending')
    expect(classifyExportStatus(undefined)).toBe('pending')
    expect(classifyExportStatus('生成文件失败，等待下载')).toBe('failed')
  })

  it('recognises order export record types', () => {
    expect(isOrderExportRecord({ exportType: '订单' })).toBe(true)
    expect(isOrderExportRecord({ exportType: '订单导出' })).toBe(true)
    expect(isOrderExportRecord({ exportType: ' 订单 ' })).toBe(true)
    expect(isOrderExportRecord({ exportType: '退货' })).toBe(false)
    expect(isOrderExportRecord({ exportType: '' })).toBe(false)
    expect(isOrderExportRecord({})).toBe(false)
    expect(isOrderExportRecord(null)).toBe(false)
  })

  it('parses and formats local date-time strings', () => {
    const date = new Date(2026, 10, 1, 13, 44, 11)
    expect(formatLocalDateTime(date)).toBe('2026-11-01 13:44:11')
    expect(parseLocalDateTime('2026-11-01 13:44:11')).toBe(date.getTime())
    expect(parseLocalDateTime(formatLocalDateTime(date))).toBe(date.getTime())
    expect(parseLocalDateTime('2026-11-01')).toBe(new Date(2026, 10, 1, 0, 0, 0).getTime())
    expect(parseLocalDateTime('')).toBeNull()
    expect(parseLocalDateTime('not a date')).toBeNull()
    expect(parseLocalDateTime('2026-13-01 00:00:00')).toBeNull()
    expect(parseLocalDateTime(null)).toBeNull()
  })

  it('selects the earliest fresh order record after the trigger time', () => {
    const trigger = '2026-12-18 22:47:00'
    const baseline = new Set(['1000'])
    const records = [
      { autoId: '1000', exportType: '订单', status: '下载完成', created: '2026-12-18 22:46:50' },
      { autoId: '219355999', exportType: '退货', status: '下载完成', created: '2026-12-18 22:47:05' },
      { autoId: '219355452', exportType: '订单', status: '下载完成', created: '2026-12-18 22:47:10' },
      { autoId: '219355100', exportType: '订单', status: '下载完成', created: '2026-12-18 22:47:05' },
    ]
    const picked = selectExportRecord(records, baseline, trigger)
    expect(picked?.autoId).toBe('219355100')
    // 基线里的记录始终忽略
    expect(selectExportRecord([records[0]], baseline, trigger)).toBeNull()
    // 没有订单导出记录时返回 null（继续轮询）
    expect(
      selectExportRecord(
        [{ autoId: '219355999', exportType: '退货', status: '下载完成' }],
        baseline,
        trigger,
      ),
    ).toBeNull()
  })

  it('applies the 5s clock-skew rule to created time when both sides are parseable', () => {
    const trigger = '2026-12-18 22:47:00'
    // 触发前 5 秒（含容差边界）仍可接受
    expect(
      selectExportRecord(
        [{ autoId: '200', exportType: '订单', created: '2026-12-18 22:46:55' }],
        new Set<string>(),
        trigger,
      )?.autoId,
    ).toBe('200')
    // 早于触发前 5 秒：忽略
    expect(
      selectExportRecord(
        [{ autoId: '200', exportType: '订单', created: '2026-12-18 22:46:54' }],
        new Set<string>(),
        trigger,
      ),
    ).toBeNull()
    // 更早的陈旧记录即使 autoId 更小也被忽略
    expect(
      selectExportRecord(
        [
          { autoId: '100', exportType: '订单', created: '2026-12-18 22:40:00' },
          { autoId: '200', exportType: '订单', created: '2026-12-18 22:47:00' },
        ],
        new Set<string>(),
        trigger,
      )?.autoId,
    ).toBe('200')
    // created 不可解析或触发时间未知时放行时间规则，仍按最早 autoId 选择
    expect(
      selectExportRecord(
        [{ autoId: '300', exportType: '订单', created: '' }],
        new Set<string>(),
        trigger,
      )?.autoId,
    ).toBe('300')
    expect(
      selectExportRecord(
        [{ autoId: '300', exportType: '订单', created: '2026-12-18 22:40:00' }],
        new Set<string>(),
        null,
      )?.autoId,
    ).toBe('300')
  })

  it('falls back to list order when autoIds are not numeric', () => {
    expect(
      selectExportRecord(
        [
          { autoId: 'rec-b', exportType: '订单' },
          { autoId: 'rec-a', exportType: '订单' },
        ],
        [],
        null,
      )?.autoId,
    ).toBe('rec-b')
    // 混合列表优先取数值 autoId 最小的一条
    expect(
      selectExportRecord(
        [
          { autoId: 'rec-x', exportType: '订单' },
          { autoId: '20', exportType: '订单' },
          { autoId: '10', exportType: '订单' },
        ],
        [],
        null,
      )?.autoId,
    ).toBe('10')
  })

  it('maps real-shape #_jt_data JSON rows into export log records', () => {
    expect(
      recordFromExportLogJsonRow({
        auto_id: 219355452,
        file_name: '订单_20261218224715',
        created: '2026-12-18 22:47:15',
        export_type: '订单',
        status: '下载完成',
        message: '',
        oper: '  张三  ',
        is_report: '否',
      }),
    ).toEqual({
      autoId: '219355452',
      status: '下载完成',
      remark: '张三',
      exportType: '订单',
      created: '2026-12-18 22:47:15',
    })
    expect(
      recordFromExportLogJsonRow({
        auto_id: '219355453',
        export_type: '订单',
        status: '生成文件失败',
        message: '模板错误',
        oper: '李四',
        created: '2026-12-18 22:48:00',
      }),
    ).toMatchObject({ autoId: '219355453', status: '生成文件失败', remark: '模板错误' })
    expect(recordFromExportLogJsonRow({ status: '下载完成' })).toBeNull()
    expect(recordFromExportLogJsonRow({ auto_id: '  ' })).toBeNull()
    expect(recordFromExportLogJsonRow(null)).toBeNull()
  })

  it('maps real-shape jTable grid rows into export log records', () => {
    const headers = [
      '记录ID',
      '文件名称',
      '导出类型',
      '状态',
      '错误消息',
      '操作人',
      '创建时间',
      '是否报表',
    ]
    const rows = [
      [
        '219355452',
        '订单_20261218224715',
        '订单',
        '下载完成',
        '',
        '张三',
        '2026-12-18 22:47:15',
        '否',
      ],
      ['bad id!', 'x', '订单', '下载完成', '', '', '', ''],
      [],
    ]
    expect(parseExportLogGridRows(headers, rows)).toEqual({
      ok: true,
      records: [
        {
          autoId: '219355452',
          status: '下载完成',
          remark: '',
          exportType: '订单',
          created: '2026-12-18 22:47:15',
        },
      ],
    })
    // 缺少记录ID/状态列时返回 null，调用方继续寻找下一个文档
    expect(parseExportLogGridRows(['文件名称', '导出类型'], rows)).toBeNull()
  })

  it('extracts field names from FldMaps segments', () => {
    const rv = {
      FldMaps: {
        order:
          'order_id 内部订单号;online_order_id 线上订单号;shop_id 店铺编号;flag;multi word 平台站点;',
        orderitem: 'sku_id 商品编码;qty 数量;name 商品名称',
        aftersale: '',
      },
      FldSorts: { 内部订单号: 1, 线上订单号: 2, 店铺编号: 3 },
    }
    expect(namesFromFldMaps(rv)).toEqual([
      '内部订单号',
      '线上订单号',
      '店铺编号',
      'flag',
      '平台站点',
      '商品编码',
      '数量',
      '商品名称',
    ])
    expect(namesFromFldMaps({})).toEqual([])
    expect(namesFromFldMaps(null)).toEqual([])
  })

  it('includes checked special fields from FldMaps boolean flags', () => {
    expect(
      namesFromFldMaps({
        FldMaps: {
          order: 'order_id 内部订单号',
          orderitem: 'oi_id 子订单编号;order1item.refund_status 退款状态',
          refund: true,
          gj_lid: false,
          costprice: false,
        },
      }),
    ).toEqual(['内部订单号', '子订单编号', '退款状态', '订单退款金额'])
    expect(
      namesFromFldMaps({
        FldMaps: { order: 'order_id 内部订单号', refund: false, gj_lid: true },
      }),
    ).toEqual(['内部订单号', '国际物流公司及单号'])
  })

  it('verifies the special order refund amount field through the refund flag', () => {
    const rv = {
      FldMaps: { order: 'order_id 内部订单号', refund: true },
      FldSorts: { 内部订单号: 1, 订单退款金额: 2 },
    }
    expect(checkFldMaps(rv, ['内部订单号', '订单退款金额'])).toMatchObject({
      ok: true,
      error: '',
      notChecked: [],
      extra: [],
    })
    expect(
      checkFldMaps(
        { FldMaps: { order: 'order_id 内部订单号', refund: false }, FldSorts: { 内部订单号: 1 } },
        ['内部订单号', '订单退款金额'],
      ),
    ).toMatchObject({
      ok: false,
      notChecked: ['订单退款金额'],
      error: '未勾选字段：订单退款金额',
    })
  })

  it('compares checked fields and reports missing, extra and out-of-order fields', () => {
    const fields = ['内部订单号', '店铺名称', '数量']
    expect(
      checkFldMaps(
        {
          FldMaps: {
            order: 'order_id 内部订单号;shop_name 店铺名称',
            orderitem: 'qty 数量',
          },
          FldSorts: { 内部订单号: 1, 店铺名称: 2, 数量: 3 },
        },
        fields,
      ),
    ).toMatchObject({ ok: true, error: '', notChecked: [], extra: [], orderMismatch: '' })

    expect(
      checkFldMaps(
        {
          FldMaps: { order: 'order_id 内部订单号;shop_name 店铺名称;buyer_note 买家留言' },
          FldSorts: { 内部订单号: 1, 店铺名称: 2 },
        },
        fields,
      ),
    ).toMatchObject({
      ok: false,
      notChecked: ['数量'],
      extra: ['买家留言'],
      error: '未勾选字段：数量；多余勾选字段：买家留言',
    })

    // 禁用/无权限的多余字段由 isIgnored 排除
    expect(
      compareFieldSelection(
        fields,
        ['内部订单号', '店铺名称', '数量', '买家留言', '买家留言'],
        () => false,
      ),
    ).toEqual({ notChecked: [], extra: ['买家留言'] })
    expect(
      checkFldMaps(
        { FldMaps: { order: 'order_id 内部订单号;shop_name 店铺名称;qty 数量;secret 无权限字段' } },
        fields,
        (name) => name === '无权限字段',
      ),
    ).toMatchObject({ ok: true, error: '' })

    // 顺序不一致
    expect(
      checkFldMaps(
        {
          FldMaps: {
            order: 'order_id 内部订单号;shop_name 店铺名称',
            orderitem: 'qty 数量',
          },
          FldSorts: { 内部订单号: 2, 店铺名称: 1, 数量: 3 },
        },
        fields,
      ),
    ).toMatchObject({
      ok: false,
      orderMismatch: '保存后字段顺序不一致',
      error: '保存后字段顺序不一致',
    })
    // FldSorts 只覆盖部分字段时只比较这些字段；完全缺失时不报乱序
    expect(
      fieldOrderMismatch(fields, { 内部订单号: 1, 店铺名称: 2, 未配置字段: 0 }),
    ).toBe('')
    expect(fieldOrderMismatch(fields, {})).toBe('')
    expect(fieldOrderMismatch(fields, { 内部订单号: '2', 店铺名称: '1' })).toBe(
      '保存后字段顺序不一致',
    )
  })
})

describe('built-in collection items', () => {
  it('exports and registers the built-in collection items', () => {
    expect(BUILTIN_COLLECTION_ITEMS.map((item) => item.id)).toEqual([
      'jst-orders',
      'alibaba-orders',
      'store-account-balance',
      'wps-purchase-registration',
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
    expect(() => items.get('jst-refunds')).toThrow('未注册的采集项：jst-refunds')
  })
})
