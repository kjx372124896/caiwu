import { afterEach, describe, expect, it } from 'vitest'
import type { ScriptContext } from '../types'
import {
  buildWpsInspectSpreadsheetScript,
  buildWpsPurchaseRegistrationScript,
  classifyWpsScriptError,
  kdocsPageStep,
} from './wpsPurchaseRegistrationScript'

const CTX: ScriptContext = {
  itemId: 'wps-purchase-registration',
  runId: 'run-1',
  accountId: 'store-1',
  accountName: '店铺一号',
  profileDirName: 'WPS',
  params: {
    period: '2026-11',
    url: 'https://www.kdocs.cn/l/abc',
    sheetName: '采购登记',
    headerRow: 2,
    columns: {
      date: '日期',
      subOrderNo: '子订单号',
      purchaseNo: '采购单号',
      purchaseAmount: '采购金额',
      refundAmount: '退款金额',
    },
    storeName: '店铺一号',
  },
  fields: {},
  links: [],
  outDir: 'C:/tmp/run-1',
  taskSpaceName: 'wb-wps',
}

describe('WPS purchase registration scripts', () => {
  it('generates the collection script with config, profile and pure helpers', () => {
    const script = buildWpsPurchaseRegistrationScript(CTX)
    expect(script).toContain('"profileDirName":"WPS"')
    expect(script).toContain('"url":"https://www.kdocs.cn/l/abc"')
    expect(script).toContain('"sheetName":"采购登记"')
    expect(script).toContain('"headerRow":2')
    expect(script).toContain('"storeName":"店铺一号"')
    expect(script).toContain('"period":"2026-11"')
    expect(script).toContain('子订单号')
    expect(script).toContain('__WB_RESULT__')
    expect(script).toContain('WPS 登录已失效')
    expect(script).toContain('createTaskSpace(CFG.taskSpaceName, { profileId: CFG.profileDirName })')
    expect(script).toContain('parseWpsDate')
    expect(script).toContain('resolveHeaderColumns')
    expect(script).toContain('buildWpsPurchaseRows')
    expect(script).toContain('task.finish({ keep: [] })')
  })

  it('generates the sheet list inspection script', () => {
    const script = buildWpsInspectSpreadsheetScript({
      taskSpaceName: 'wb-inspect',
      profileDirName: 'WPS',
      url: 'https://www.kdocs.cn/l/abc',
    })
    expect(script).toContain('"profileDirName":"WPS"')
    expect(script).toContain('"sheetName":""')
    expect(script).toContain('sheets')
    expect(script).toContain('__WB_RESULT__')
    expect(script).toContain('createTaskSpace(CFG.taskSpaceName, { profileId: CFG.profileDirName })')
  })

  it('generates the header inspection script with sheet and header row', () => {
    const script = buildWpsInspectSpreadsheetScript({
      taskSpaceName: 'wb-inspect',
      profileDirName: 'WPS',
      url: 'https://www.kdocs.cn/l/abc',
      sheetName: '采购登记',
      headerRow: 3,
    })
    expect(script).toContain('"sheetName":"采购登记"')
    expect(script).toContain('"headerRow":3')
    expect(script).toContain('columns')
  })
})

describe('generated script helpers', () => {
  it('can execute embedded helpers and convert a non-empty row', () => {
    const script = buildWpsPurchaseRegistrationScript(CTX)
    const helpers = script.slice(0, script.indexOf('const CFG ='))
    const build = new Function(helpers + '\nreturn buildWpsPurchaseRows;')() as typeof import('./wpsPurchasePure').buildWpsPurchaseRows
    const result = build({
      headerRow: ['日期', '子订单号', '采购单号', '采购金额', '退款金额'],
      dataRows: [['2026-11-02', 'SO-1', 'PO-1', '10', '0']],
      mapping: CTX.params.columns as any,
      period: '2026-11',
      storeName: '店铺一号',
    })
    expect(result).toEqual({
      ok: true,
      rows: [{ 店铺: '店铺一号', 日期: '2026-11-02', 子订单编号: 'SO-1', 采购单号: 'PO-1', 登记采购金额: '10', 登记退款金额: '0' }],
      skippedInvalidDate: 0,
      skippedOtherMonth: 0,
    })
  })
})

describe('kdocsPageStep adapter failures', () => {
  const originalWindow = (globalThis as any).window
  const originalDocument = (globalThis as any).document
  const originalLocation = (globalThis as any).location

  function setGlobals(win: any, doc: any = { title: '', querySelector: () => null }, loc: any = { href: 'https://www.kdocs.cn/l/abc' }): void {
    ;(globalThis as any).window = win
    ;(globalThis as any).document = doc
    ;(globalThis as any).location = loc
  }

  afterEach(() => {
    ;(globalThis as any).window = originalWindow
    ;(globalThis as any).document = originalDocument
    ;(globalThis as any).location = originalLocation
  })

  it('fails clearly when the configured sub-sheet is not found instead of using the active sheet', async () => {
    const sheetA = { Name: '其他', UsedRange: { Row: 1, Column: 1, Value2: [['h']] } }
    const sheetB = { Name: '采购登记', UsedRange: { Row: 1, Column: 1, Value2: [['日期']] } }
    const Sheets = { Count: 2, Item: (i: number) => (i === 1 ? sheetA : sheetB) }
    setGlobals({ Application: { ActiveWorkbook: { Sheets, ActiveSheet: sheetA } } })
    const result = await kdocsPageStep({ step: 'read', sheetName: '采购登记' })
    // Found sheet B, so this succeeds:
    expect(result.ok).toBe(true)
    const missing = await kdocsPageStep({ step: 'read', sheetName: '不存在' })
    expect(missing).toEqual({ ok: false, error: '找不到子表：不存在' })
  })

  it('returns pending instead of terminal error while the page API is not ready', async () => {
    setGlobals({})
    expect(await kdocsPageStep({ step: 'read', sheetName: '采购登记' })).toEqual({ pending: true })
    expect(await kdocsPageStep({ step: 'read', sheetName: '' })).toEqual({ pending: true })
  })

  it('shifts UsedRange values so header row indexes are absolute from row/column 1', async () => {
    const sheet = {
      Name: '采购登记',
      UsedRange: { Row: 3, Column: 2, Value2: [['A', 'B'], ['C', 'D']] },
    }
    const Sheets = { Count: 1, Item: () => sheet }
    setGlobals({ Application: { ActiveWorkbook: { Sheets } } })
    expect(await kdocsPageStep({ step: 'read', sheetName: '采购登记' })).toEqual({
      ok: true,
      values: [[], [], ['', 'A', 'B'], ['', 'C', 'D']],
    })
  })
})

describe('classifyWpsScriptError', () => {
  it('maps a missing EGO profile to login_required guidance', () => {
    expect(classifyWpsScriptError('createTaskSpace: Profile not found')).toEqual({
      status: 'login_required',
      message: 'WPS 环境尚未初始化，请先打开 WPS 环境登录',
      downloads: [],
    })
  })

  it('keeps other script failures prefixed', () => {
    const result = classifyWpsScriptError('boom')
    expect(result.status).toBe('failed')
    expect(result.message).toContain('WPS 采购登记采集失败：boom')
  })
})
