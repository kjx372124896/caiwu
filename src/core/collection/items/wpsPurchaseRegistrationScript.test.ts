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

  it('generates a preview script for reading the first rows of a sheet', () => {
    const script = buildWpsInspectSpreadsheetScript({
      taskSpaceName: 'wb-inspect',
      profileDirName: 'WPS',
      url: 'https://www.kdocs.cn/l/abc',
      sheetName: '采购登记',
      previewRows: 10,
    })
    expect(script).toContain('"sheetName":"采购登记"')
    expect(script).toContain('"previewRows":10')
    expect(script).toContain('CFG.previewRows > 0')
    expect(script).toContain('data: { firstRow: firstRow, rows: previewData }')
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

describe('kdocsPageStep WPSOpenApi adapter', () => {
  const originalWindow = (globalThis as any).window
  const originalDocument = (globalThis as any).document
  const originalLocation = (globalThis as any).location

  function setGlobals(win: any, doc: any = { title: '', querySelector: () => null }, loc: any = { href: 'https://www.kdocs.cn/l/abc' }): void {
    ;(globalThis as any).window = win
    ;(globalThis as any).document = doc
    ;(globalThis as any).location = loc
  }

  function makeNowb(): any {
    return { WPSOpenApi: { Application: { ActiveWorkbook: Promise.resolve(null) } } }
  }

  function makeWorkbook(sheets: any[]): any {
    const sheetsObj = {
      Count: sheets.length,
      Item: (i: number) => Promise.resolve(sheets[i - 1]),
    }
    return { WPSOpenApi: { Application: { ActiveWorkbook: Promise.resolve({ Sheets: Promise.resolve(sheetsObj) }) } } }
  }

  afterEach(() => {
    ;(globalThis as any).window = originalWindow
    ;(globalThis as any).document = originalDocument
    ;(globalThis as any).location = originalLocation
  })

  it('fails clearly when the configured sub-sheet is not found', async () => {
    setGlobals(makeWorkbook([{ Name: '其他' }]))
    const missing = await kdocsPageStep({ step: 'sheetInfo', sheetName: '不存在' })
    expect(missing).toEqual({ ok: false, error: '找不到子表：不存在' })
  })

  it('returns pending while WPSOpenApi or the workbook is not ready', async () => {
    setGlobals({})
    expect(await kdocsPageStep({ step: 'sheetInfo', sheetName: '采购登记' })).toEqual({ pending: true })
    expect(await kdocsPageStep({ step: 'read', sheetName: '' })).toEqual({ pending: true })
    setGlobals(makeNowb())
    expect(await kdocsPageStep({ step: 'sheetInfo', sheetName: '采购登记' })).toEqual({ pending: true })
  })

  it('lists sheet names through WPSOpenApi', async () => {
    setGlobals(makeWorkbook([{ Name: '利润' }, { Name: '采购登记' }]))
    expect(await kdocsPageStep({ step: 'read', sheetName: '' })).toEqual({
      ok: true,
      sheets: ['利润', '采购登记'],
    })
  })

  it('reads used-range info and chunk rows through sheet.Range with A1 addresses', async () => {
    const addresses: string[] = []
    let activated = 0
    const sheet = {
      Name: '采购登记',
      Activate: () => { activated += 1; return Promise.resolve() },
      UsedRange: {
        Row: 3,
        Column: 2,
        Rows: { Count: 4 },
        Columns: { Count: 3 },
      },
      Range: (address: string) => {
        addresses.push(address)
        return {
          Value2: Promise.resolve([
            ['日期', '子订单号', '采购单号'],
            ['2026-11-02', 'SO-1', 'PO-1'],
          ]),
        }
      },
    }
    setGlobals(makeWorkbook([sheet]))
    expect(await kdocsPageStep({ step: 'sheetInfo', sheetName: '采购登记' })).toEqual({
      ok: true,
      info: { firstRow: 3, firstCol: 2, rowCount: 4, colCount: 3 },
    })
    const chunk = await kdocsPageStep({
      step: 'readChunk',
      sheetName: '采购登记',
      startRow: 3,
      endRow: 4,
      firstCol: 2,
      lastCol: 4,
      expectedRows: 2,
      expectedCols: 3,
    })
    expect(chunk).toEqual({
      ok: true,
      rows: [
        ['日期', '子订单号', '采购单号'],
        ['2026-11-02', 'SO-1', 'PO-1'],
      ],
    })
    expect(addresses).toEqual(['B3:D4'])
    expect(activated).toBe(1)
  })

  it('normalizes single-row range values in 1D or 2D shapes', async () => {
    for (const value of [['日期', '子订单号'], [['日期', '子订单号']]]) {
      const sheet = {
        Name: '采购登记',
        UsedRange: { Row: 1, Column: 1, Rows: { Count: 3 }, Columns: { Count: 2 } },
        Range: () => ({ Value2: Promise.resolve(value) }),
      }
      setGlobals(makeWorkbook([sheet]))
      expect(
        await kdocsPageStep({
          step: 'readChunk',
          sheetName: '采购登记',
          startRow: 1,
          endRow: 1,
          firstCol: 1,
          lastCol: 2,
          expectedRows: 1,
          expectedCols: 2,
        }),
      ).toEqual({ ok: true, rows: [['日期', '子订单号']] })
    }
  })
})
