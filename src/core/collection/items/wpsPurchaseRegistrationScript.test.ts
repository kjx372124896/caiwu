import { describe, expect, it } from 'vitest'
import type { ScriptContext } from '../types'
import {
  buildWpsInspectSpreadsheetScript,
  buildWpsPurchaseRegistrationScript,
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
