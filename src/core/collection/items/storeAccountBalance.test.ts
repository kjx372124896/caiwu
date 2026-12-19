import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseResultMarker } from '../runtime'
import type { ScriptContext } from '../types'
import {
  lookbackStartDate,
  normalizeMoney,
  parseTableDateTime,
  selectLatestBalance,
  selectSettlementBalance,
} from './storeAccountBalancePure'
import { buildStoreAccountBalanceScript } from './storeAccountBalanceScript'
import { storeAccountBalanceItem } from './storeAccountBalance'
import { createCollectionRegistry } from '../registry'
import { BUILTIN_COLLECTION_ITEMS, alibabaOrdersItem, jstOrdersItem, wpsPurchaseRegistrationItem } from './index'

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
  ...args: string[]
) => (...values: unknown[]) => Promise<void>

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function makeCtx(overrides: Partial<ScriptContext> = {}): ScriptContext {
  const outDir = mkdtempSync(join(tmpdir(), 'store-balance-script-'))
  tempDirs.push(outDir)
  const params = { period: '2026-11', ...(overrides.params ?? {}) }
  return {
    itemId: 'store-account-balance',
    runId: 'run-1',
    accountId: 'acc-1',
    accountName: '测试店',
    profileDirName: '店铺账号测试店',
    fields: {},
    links: [],
    outDir: outDir.replace(/\\/g, '/'),
    taskSpaceName: 'wb-store-account-balance-run-1',
    ...overrides,
    params,
  }
}

describe('normalizeMoney', () => {
  it('strips currency symbols, thousands separators and trailing labels', () => {
    expect(normalizeMoney('4639.95')).toBe('4639.95')
    expect(normalizeMoney('￥10,433.15')).toBe('10433.15')
    expect(normalizeMoney('¥ 1,234.50')).toBe('1234.50')
    expect(normalizeMoney('500.00明细')).toBe('500.00')
    expect(normalizeMoney(' 0.00 ')).toBe('0.00')
    expect(normalizeMoney('-165.10')).toBe('-165.10')
  })

  it('returns null when no valid amount is present', () => {
    expect(normalizeMoney('-')).toBeNull()
    expect(normalizeMoney('--')).toBeNull()
    expect(normalizeMoney('')).toBeNull()
    expect(normalizeMoney(null)).toBeNull()
    expect(normalizeMoney('暂无数据')).toBeNull()
    expect(normalizeMoney('12.3.4')).toBeNull()
  })
})

describe('parseTableDateTime', () => {
  it('parses date and date-time strings as UTC milliseconds', () => {
    expect(parseTableDateTime('2026-11-30')).toBe(Date.UTC(2026, 10, 30))
    expect(parseTableDateTime('2026-12-01 03:12:44')).toBe(Date.UTC(2026, 11, 1, 3, 12, 44))
  })

  it('returns null for invalid values', () => {
    expect(parseTableDateTime('2026-13-01')).toBeNull()
    expect(parseTableDateTime('没有数据')).toBeNull()
    expect(parseTableDateTime(null)).toBeNull()
  })
})

describe('lookbackStartDate', () => {
  it('goes back 364 days so the range stays within one year', () => {
    expect(lookbackStartDate('2026-11-30')).toBe('2025-12-01')
    expect(lookbackStartDate('2024-03-01')).toBe('2023-03-03')
  })

  it('rejects invalid dates', () => {
    expect(() => lookbackStartDate('2026-11')).toThrow()
  })
})

describe('selectSettlementBalance', () => {
  const headers = [
    '日期',
    '明细笔数',
    '收入金额（元）',
    '收入笔数',
    '支出金额（元）',
    '支出笔数',
    '期末余额（元）',
    '操作',
  ]

  it('returns the closing balance of the matching month row', () => {
    const result = selectSettlementBalance(
      headers,
      [['202611', '24', '1,629.37', '8', '13,460.40', '16', '4639.95', '下载明细']],
      '2026-11',
    )
    expect(result).toEqual({ ok: true, balance: '4639.95', error: '' })
  })

  it('ignores rows of other months and fails when the month row is missing', () => {
    const result = selectSettlementBalance(
      headers,
      [['202610', '20', '1.00', '1', '2.00', '1', '100.00', '下载明细']],
      '2026-11',
    )
    expect(result.ok).toBe(false)
    expect(result.balance).toBeNull()
    expect(result.error).toContain('未找到账期 2026-11 的月汇总记录')
  })

  it('treats a dash balance as not yet available', () => {
    const result = selectSettlementBalance(
      headers,
      [['202501', '20', '1.00', '1', '2.00', '1', '-', '下载明细']],
      '2025-01',
    )
    expect(result.ok).toBe(false)
    expect(result.error).toContain('暂未提供')
  })

  it('fails when headers or balance format are invalid', () => {
    expect(selectSettlementBalance(['日期', '操作'], [], '2026-11').error).toContain('缺少')
    const bad = selectSettlementBalance(
      headers,
      [['202611', '24', '1', '1', '1', '1', '不是金额', '']],
      '2026-11',
    )
    expect(bad.ok).toBe(false)
    expect(bad.error).toContain('无法识别')
  })
})

describe('selectLatestBalance', () => {
  const wanxiangtaiHeaders = [
    '记账时间',
    '交易日期',
    '收支类型',
    '交易类型',
    '操作金额',
    '操作后余额',
    '备注',
    '操作',
  ]
  const wanxiangtaiSpec = {
    dateHeader: '交易日期',
    timeHeader: '记账时间',
    balanceHeader: '操作后余额',
    dateIndex: 1,
    timeIndex: 0,
    balanceIndex: 5,
  }

  it('picks the newest row within the period by record time', () => {
    const rows = [
      ['2026-12-01 03:12:44', '2026-11-30', '支出', '扣款', '￥280.79', '￥10,433.15', '', ''],
      ['2026-11-30 17:11:43', '2026-11-30', '收入', '充值', '￥10,000.00', '￥10,713.94', '', '详情'],
      ['2026-11-30 03:06:50', '2026-11-29', '支出', '扣款', '￥262.90', '￥713.94', '', ''],
    ]
    const result = selectLatestBalance(
      wanxiangtaiHeaders,
      rows,
      wanxiangtaiSpec,
      '2026-11-01',
      '2026-11-30',
    )
    expect(result).toEqual({ ok: true, balance: '10433.15', matched: 3, total: 3, error: '' })
  })

  it('filters out rows outside the period and sorts by record time not trade date', () => {
    const rows = [
      ['2026-10-31 20:00:00', '2026-10-31', '支出', '扣款', '￥1.00', '￥99.00', '', ''],
      ['2026-12-01 04:00:00', '2026-11-30', '收入', '充值', '￥1.00', '￥200.00', '', ''],
      ['2026-12-01 03:00:00', '2026-11-30', '支出', '扣款', '￥1.00', '￥150.00', '', ''],
      ['2026-11-01 02:00:00', '2026-11-01', '收入', '充值', '￥1.00', '￥100.00', '', ''],
    ]
    const result = selectLatestBalance(
      wanxiangtaiHeaders,
      rows,
      wanxiangtaiSpec,
      '2026-11-01',
      '2026-11-30',
    )
    expect(result.ok).toBe(true)
    expect(result.balance).toBe('200.00')
    expect(result.matched).toBe(3)
    expect(result.total).toBe(4)
  })

  it('reports empty and out-of-range tables distinctly', () => {
    const empty = selectLatestBalance(wanxiangtaiHeaders, [], wanxiangtaiSpec, '2026-11-01', '2026-11-30')
    expect(empty).toEqual({ ok: false, balance: null, matched: 0, total: 0, error: '' })
    const outOfRange = selectLatestBalance(
      wanxiangtaiHeaders,
      [['2026-10-31 20:00:00', '2026-10-31', '支出', '扣款', '￥1.00', '￥99.00', '', '']],
      wanxiangtaiSpec,
      '2026-11-01',
      '2026-11-30',
    )
    expect(outOfRange.ok).toBe(false)
    expect(outOfRange.matched).toBe(0)
    expect(outOfRange.total).toBe(1)
    expect(outOfRange.error).toContain('不在账期')
  })

  it('works for deposit rows with a combined completion time and trailing 明细 text', () => {
    const depositHeaders = [
      '完成时间',
      '原因',
      '操作类型',
      '收支金额（元）',
      '现金总余额（元）',
      '币种',
      '来源账户/去向账户',
      '出资类型',
      '业务描述',
      '业务编号/订单编号',
    ]
    const depositSpec = {
      dateHeader: '完成时间',
      timeHeader: '完成时间',
      balanceHeader: '现金总余额',
      dateIndex: 0,
      timeIndex: 0,
      balanceIndex: 4,
    }
    const rows = [
      ['2026-11-20 21:27:56', '交易售后', '出账', '165.10', '500.00明细', 'CNY'],
      ['2026-11-19 16:48:29', '充值', '充值', '165.10', '665.10明细', 'CNY'],
      ['2026-12-17 23:05:05', '交易售后', '出账', '227.00', '809.86明细', 'CNY'],
    ]
    const result = selectLatestBalance(
      depositHeaders,
      rows,
      depositSpec,
      '2026-11-01',
      '2026-11-30',
    )
    expect(result.ok).toBe(true)
    expect(result.balance).toBe('500.00')
    expect(result.matched).toBe(2)
    expect(result.total).toBe(3)
  })

  it('falls back to default column indexes when headers are missing', () => {
    const rows = [
      ['2026-11-20 21:27:56', '交易售后', '出账', '165.10', '500.00明细', 'CNY'],
    ]
    const result = selectLatestBalance(
      [],
      rows,
      {
        dateHeader: '完成时间',
        timeHeader: '完成时间',
        balanceHeader: '现金总余额',
        dateIndex: 0,
        timeIndex: 0,
        balanceIndex: 4,
      },
      '2026-11-01',
      '2026-11-30',
    )
    expect(result.ok).toBe(true)
    expect(result.balance).toBe('500.00')
  })

  it('fails when the balance cell is not a number', () => {
    const rows = [
      ['2026-12-01 03:12:44', '2026-11-30', '支出', '扣款', '￥280.79', '--', '', ''],
    ]
    const result = selectLatestBalance(
      wanxiangtaiHeaders,
      rows,
      wanxiangtaiSpec,
      '2026-11-01',
      '2026-11-30',
    )
    expect(result.ok).toBe(false)
    expect(result.error).toContain('无法识别')
  })
})

type StepArg = Record<string, any>
type StepHandler = (arg: StepArg) => unknown | Promise<unknown>

function makeFakePage(handlers: Record<string, StepHandler>) {
  const calls = {
    visited: [] as string[],
    evaluate: [] as { step: string; arg: StepArg }[],
  }
  const page = {
    goto: async (url: string) => {
      calls.visited.push(url)
    },
    url: async () => calls.visited[calls.visited.length - 1] || '',
    title: async () => '',
    evaluate: async (_fn: unknown, arg: StepArg) => {
      const step = String(arg.step)
      calls.evaluate.push({ step, arg })
      const handler = handlers[step]
      if (!handler) throw new Error('unexpected step: ' + step)
      return await handler(arg)
    },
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

async function executeScript(
  script: string,
  createTaskSpace: (name: string, opts: unknown) => unknown,
) {
  const lines: string[] = []
  const fn = new AsyncFunction('createTaskSpace', 'console', 'importModule', script)
  await fn(createTaskSpace, { log: (line: string) => lines.push(line) }, (name: string) => import(name))
  return { result: parseResultMarker(lines.join('\n')), lines }
}

const SETTLEMENT_HEADERS = [
  '日期',
  '明细笔数',
  '收入金额（元）',
  '收入笔数',
  '支出金额（元）',
  '支出笔数',
  '期末余额（元）',
  '操作',
]
const WANXIANGTAI_HEADERS = [
  '记账时间',
  '交易日期',
  '收支类型',
  '交易类型',
  '操作金额',
  '操作后余额',
  '备注',
  '操作',
]
const DEPOSIT_HEADERS = [
  '完成时间',
  '原因',
  '操作类型',
  '收支金额（元）',
  '现金总余额（元）',
  '币种',
  '来源账户/去向账户',
  '出资类型',
  '业务描述',
  '业务编号/订单编号',
]

function settlementRow(period: string, balance: string) {
  return [
    period.replace('-', ''),
    '24',
    '1,629.37',
    '8',
    '13,460.40',
    '16',
    balance,
    '下载明细',
  ]
}

function wanxiangtaiRows(balance = '￥10,433.15') {
  return [
    ['2026-12-01 03:12:44', '2026-11-30', '支出', '扣款', '￥280.79', balance, '', ''],
    ['2026-11-30 17:11:43', '2026-11-30', '收入', '充值', '￥10,000.00', '￥10,713.94', '', '详情'],
  ]
}

function depositRows(balance = '500.00明细') {
  return [
    ['2026-11-20 21:27:56', '交易售后', '出账', '165.10', balance, 'CNY'],
    ['2026-11-19 16:48:29', '充值', '充值', '165.10', '665.10明细', 'CNY'],
  ]
}

function defaultHandlers(
  overrides: Partial<Record<string, StepHandler>> = {},
): Record<string, StepHandler> {
  return {
    probeSettlement: () => ({ loginRequired: false, ready: true }),
    pickSettlementMonth: (arg) => ({ ok: true, start: arg.period, end: arg.period }),
    searchSettlement: () => ({ ok: true }),
    readSettlement: (arg) => ({
      loginRequired: false,
      ready: true,
      headers: SETTLEMENT_HEADERS,
      rows: [settlementRow(String(arg.period), '4639.95')],
    }),
    readWanxiangtai: () => ({
      loginRequired: false,
      ready: true,
      headers: WANXIANGTAI_HEADERS,
      rows: wanxiangtaiRows(),
    }),
    probeDeposit: () => ({ loginRequired: false, ready: true }),
    pickDepositRange: (arg) => ({ ok: true, start: arg.startDate, end: arg.endDate }),
    searchDeposit: () => ({ ok: true }),
    readDeposit: () => ({
      loginRequired: false,
      ready: true,
      headers: DEPOSIT_HEADERS,
      rows: depositRows(),
    }),
    ...overrides,
  }
}

describe('buildStoreAccountBalanceScript', () => {
  it('contains the three target pages and step names and parses as a script', () => {
    const script = buildStoreAccountBalanceScript(makeCtx())
    for (const needle of [
      'https://myseller.taobao.com/home.htm/whale-accountant/pay/capital/home?active=fund_month',
      'https://one.alimama.com/index.html',
      'cashStart=2026-11-01',
      'cashEnd=2026-11-30',
      'https://jibu.taobao.com/?onlybill=true&nolayout=true#/home',
      'probeSettlement',
      'pickSettlementMonth',
      'searchSettlement',
      'readSettlement',
      'readWanxiangtai',
      'probeDeposit',
      'pickDepositRange',
      'searchDeposit',
      'readDeposit',
      '__WB_RESULT__',
    ]) {
      expect(script).toContain(needle)
    }
    expect(() => new AsyncFunction(script)).not.toThrow()
  })

  it('collects all three balances and writes the JSON row file', async () => {
    const { page, calls } = makeFakePage(defaultHandlers())
    const { calls: taskCalls, createTaskSpace } = fakeTask(page)
    const ctx = makeCtx()

    const { result } = await executeScript(
      buildStoreAccountBalanceScript(ctx),
      createTaskSpace,
    )

    expect(result?.status).toBe('ok')
    expect(result?.downloads).toHaveLength(1)
    const download = result!.downloads[0]
    expect(download.name).toBe('store-account-balance-2026-11.json')
    expect(download.path).toBe(`${ctx.outDir}/store-account-balance-2026-11.json`)
    const rows = JSON.parse(readFileSync(download.path, 'utf8'))
    expect(rows).toEqual([
      {
        店铺账号: '测试店',
        月份: '2026-11',
        聚合结算账户期末余额: '4639.95',
        万相台期末余额: '10433.15',
        保证金期末余额: '500.00',
      },
    ])
    expect(calls.evaluate.map((entry) => entry.step)).toEqual([
      'probeSettlement',
      'pickSettlementMonth',
      'searchSettlement',
      'readSettlement',
      'readWanxiangtai',
      'probeDeposit',
      'pickDepositRange',
      'searchDeposit',
      'readDeposit',
    ])
    expect(calls.evaluate[1].arg.period).toBe('2026-11')
    expect(calls.evaluate[6].arg).toMatchObject({ startDate: '2026-11-01', endDate: '2026-11-30' })
    expect(calls.visited[0]).toBe(
      'https://myseller.taobao.com/home.htm/whale-accountant/pay/capital/home?active=fund_month',
    )
    expect(calls.visited[1]).toContain('cashStart=2026-11-01')
    expect(calls.visited[1]).toContain('cashEnd=2026-11-30')
    expect(calls.visited[2]).toBe('https://jibu.taobao.com/?onlybill=true&nolayout=true#/home')
    expect(taskCalls.created[0]).toEqual({
      name: 'wb-store-account-balance-run-1',
      opts: { profileId: '店铺账号测试店' },
    })
    expect(taskCalls.finished).toBe(1)
  })

  it('returns login_required when any page reports a lost session', async () => {
    const scenarios: [string, Partial<Record<string, StepHandler>>][] = [
      ['settlement probe', { probeSettlement: () => ({ loginRequired: true, ready: false }) }],
      [
        'wanxiangtai read',
        {
          readWanxiangtai: () => ({
            loginRequired: true,
            ready: false,
            headers: [],
            rows: [],
          }),
        },
      ],
      ['deposit probe', { probeDeposit: () => ({ loginRequired: true, ready: false }) }],
    ]
    for (const [label, overrides] of scenarios) {
      const { page } = makeFakePage(defaultHandlers(overrides))
      const { calls: taskCalls, createTaskSpace } = fakeTask(page)
      const ctx = makeCtx()
      const { result } = await executeScript(
        buildStoreAccountBalanceScript(ctx),
        createTaskSpace,
      )
      expect(result?.status, label).toBe('login_required')
      expect(result?.message, label).toBe('店铺账号登录已失效，请在环境中重新登录')
      expect(existsSync(join(ctx.outDir, 'store-account-balance-2026-11.json')), label).toBe(
        false,
      )
      expect(taskCalls.finished, label).toBe(1)
    }
  })

  it('fails clearly when the settlement monthly row is missing or not available', async () => {
    const empty = makeFakePage(
      defaultHandlers({
        readSettlement: () => ({
          loginRequired: false,
          ready: true,
          headers: SETTLEMENT_HEADERS,
          rows: [],
        }),
      }),
    )
    const emptyRun = await executeScript(
      buildStoreAccountBalanceScript(makeCtx()),
      fakeTask(empty.page).createTaskSpace,
    )
    expect(emptyRun.result?.status).toBe('failed')
    expect(emptyRun.result?.message).toContain('聚合结算账户')
    expect(emptyRun.result?.message).toContain('未找到账期 2026-11 的月汇总记录')
    expect(emptyRun.result?.downloads).toEqual([])

    const dash = makeFakePage(
      defaultHandlers({
        readSettlement: (arg) => ({
          loginRequired: false,
          ready: true,
          headers: SETTLEMENT_HEADERS,
          rows: [settlementRow(String(arg.period), '-')],
        }),
      }),
    )
    const dashRun = await executeScript(
      buildStoreAccountBalanceScript(makeCtx()),
      fakeTask(dash.page).createTaskSpace,
    )
    expect(dashRun.result?.status).toBe('failed')
    expect(dashRun.result?.message).toContain('暂未提供')
  })

  it('falls back to the one-year lookback range when the wanxiangtai period is empty', async () => {
    const { page, calls } = makeFakePage(
      defaultHandlers({
        readWanxiangtai: (arg) => ({
          loginRequired: false,
          ready: true,
          headers: WANXIANGTAI_HEADERS,
          rows: arg.startDate === '2025-12-01' ? wanxiangtaiRows('￥1,000.00') : [],
        }),
      }),
    )
    const { createTaskSpace } = fakeTask(page)
    const { result } = await executeScript(
      buildStoreAccountBalanceScript(makeCtx()),
      createTaskSpace,
    )
    expect(result?.status).toBe('ok')
    const rows = JSON.parse(readFileSync(result!.downloads[0].path, 'utf8'))
    expect(rows[0].万相台期末余额).toBe('1000.00')
    const wanReads = calls.evaluate.filter((entry) => entry.step === 'readWanxiangtai')
    expect(wanReads.map((entry) => entry.arg.startDate)).toEqual(['2026-11-01', '2025-12-01'])
    expect(calls.visited.filter((url) => url.includes('one.alimama.com'))).toHaveLength(2)
    expect(calls.visited[2]).toContain('cashStart=2025-12-01')
    expect(calls.visited[2]).toContain('cashEnd=2026-11-30')
    expect(lookbackStartDate('2026-11-30')).toBe('2025-12-01')
  })

  it('fails when wanxiangtai has no rows even after the lookback', async () => {
    const { page } = makeFakePage(
      defaultHandlers({
        readWanxiangtai: () => ({
          loginRequired: false,
          ready: true,
          headers: [],
          rows: [],
        }),
      }),
    )
    const { calls: taskCalls, createTaskSpace } = fakeTask(page)
    const ctx = makeCtx()
    const { result } = await executeScript(
      buildStoreAccountBalanceScript(ctx),
      createTaskSpace,
    )
    expect(result?.status).toBe('failed')
    expect(result?.message).toContain('万相台')
    expect(result?.message).toContain('未找到')
    expect(existsSync(join(ctx.outDir, 'store-account-balance-2026-11.json'))).toBe(false)
    expect(taskCalls.finished).toBe(1)
  })

  it('fails when wanxiangtai rows are outside the requested period', async () => {
    const { page } = makeFakePage(
      defaultHandlers({
        readWanxiangtai: () => ({
          loginRequired: false,
          ready: true,
          headers: WANXIANGTAI_HEADERS,
          rows: [['2026-10-31 20:00:00', '2026-10-31', '支出', '扣款', '￥1.00', '￥99.00', '', '']],
        }),
      }),
    )
    const { result } = await executeScript(
      buildStoreAccountBalanceScript(makeCtx()),
      fakeTask(page).createTaskSpace,
    )
    expect(result?.status).toBe('failed')
    expect(result?.message).toContain('万相台')
    expect(result?.message).toContain('不在账期')
  })

  it('re-picks and re-searches a one-year range when the deposit period is empty', async () => {
    const { page, calls } = makeFakePage(
      defaultHandlers({
        readDeposit: (arg) => ({
          loginRequired: false,
          ready: true,
          headers: DEPOSIT_HEADERS,
          rows: arg.startDate === '2025-12-01' ? depositRows() : [],
        }),
      }),
    )
    const { createTaskSpace } = fakeTask(page)
    const { result } = await executeScript(
      buildStoreAccountBalanceScript(makeCtx()),
      createTaskSpace,
    )
    expect(result?.status).toBe('ok')
    const picks = calls.evaluate.filter((entry) => entry.step === 'pickDepositRange')
    expect(picks.map((entry) => [entry.arg.startDate, entry.arg.endDate])).toEqual([
      ['2026-11-01', '2026-11-30'],
      ['2025-12-01', '2026-11-30'],
    ])
    const rows = JSON.parse(readFileSync(result!.downloads[0].path, 'utf8'))
    expect(rows[0].保证金期末余额).toBe('500.00')
  })

  it('fails when deposit has no rows even after the lookback', async () => {
    const { page } = makeFakePage(
      defaultHandlers({
        readDeposit: () => ({
          loginRequired: false,
          ready: true,
          headers: DEPOSIT_HEADERS,
          rows: [],
        }),
      }),
    )
    const { result } = await executeScript(
      buildStoreAccountBalanceScript(makeCtx()),
      fakeTask(page).createTaskSpace,
    )
    expect(result?.status).toBe('failed')
    expect(result?.message).toContain('保证金')
    expect(result?.message).toContain('未找到')
  })

  it('fails when a page never becomes ready before the wait limit', async () => {
    const { page } = makeFakePage(
      defaultHandlers({
        probeSettlement: () => ({ loginRequired: false, ready: false }),
      }),
    )
    const ctx = makeCtx({ params: { period: '2026-11', pollIntervalMs: 1, pageWaitLimitMs: 20 } })
    const { result } = await executeScript(
      buildStoreAccountBalanceScript(ctx),
      fakeTask(page).createTaskSpace,
    )
    expect(result?.status).toBe('failed')
    expect(result?.message).toContain('聚合结算账户')
    expect(result?.message).toContain('超时')
  })
})

describe('storeAccountBalanceItem metadata', () => {
  it('declares the store account balance collection item and dynamic table', () => {
    expect(storeAccountBalanceItem.id).toBe('store-account-balance')
    expect(storeAccountBalanceItem.name).toBe('店铺账号-账户余额')
    expect(storeAccountBalanceItem.categoryHint).toBe('店铺账号')
    expect(storeAccountBalanceItem.description).toContain('期末余额')
    expect(storeAccountBalanceItem.tableName).toBe('店铺账号余额')
    expect(storeAccountBalanceItem.tableTitle).toBe('店铺账号余额')
    expect(storeAccountBalanceItem.paramFields).toEqual([])
    expect(storeAccountBalanceItem.paramsSchema.parse({})).toEqual({})
  })

  it('is registered third among the builtin collection items', () => {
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
  })
})
