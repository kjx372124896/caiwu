import { describe, expect, it } from 'vitest'
import {
  WPS_PURCHASE_ITEM_ID,
  WPS_PURCHASE_TABLE_NAME,
  parseWpsPurchaseParams,
  wpsPurchaseParamsSchema,
  wpsPurchaseRegistrationItem,
} from './wpsPurchaseRegistration'

const VALID = {
  tables: [
    {
      spreadsheetId: 'ws-1',
      sheetName: '采购登记',
      headerRow: 1,
      columns: {
        date: '日期',
        subOrderNo: '子订单号',
        purchaseNo: '采购单号',
        purchaseAmount: '采购金额',
        refundAmount: '退款金额',
      },
    },
  ],
}

describe('WPS purchase registration item', () => {
  it('declares the expected metadata and fixed columns', () => {
    expect(wpsPurchaseRegistrationItem.id).toBe('wps-purchase-registration')
    expect(wpsPurchaseRegistrationItem.id).toBe(WPS_PURCHASE_ITEM_ID)
    expect(wpsPurchaseRegistrationItem.name).toBe('WPS-采购登记')
    expect(wpsPurchaseRegistrationItem.categoryHint).toBe('WPS')
    expect(wpsPurchaseRegistrationItem.tableName).toBe('采购登记明细')
    expect(wpsPurchaseRegistrationItem.tableName).toBe(WPS_PURCHASE_TABLE_NAME)
    expect(wpsPurchaseRegistrationItem.tableTitle).toBe('采购登记明细')
    expect(wpsPurchaseRegistrationItem.fixedColumns).toEqual([
      '店铺', '日期', '子订单编号', '采购单号', '登记采购金额', '登记退款金额',
    ])
  })

  it('validates mapping params', () => {
    expect(wpsPurchaseParamsSchema.parse(VALID)).toEqual(VALID)
    expect(parseWpsPurchaseParams(VALID)).toEqual(VALID)
    expect(() => wpsPurchaseParamsSchema.parse({ tables: [] })).toThrow()
    expect(() =>
      wpsPurchaseParamsSchema.parse({ tables: [{ ...VALID.tables[0], headerRow: 0 }] }),
    ).toThrow()
    expect(() =>
      wpsPurchaseParamsSchema.parse({ tables: [{ ...VALID.tables[0], headerRow: 1.5 }] }),
    ).toThrow()
    expect(() =>
      wpsPurchaseParamsSchema.parse({
        tables: [{ ...VALID.tables[0], columns: { ...VALID.tables[0].columns, date: '  ' } }],
      }),
    ).toThrow()
    expect(() =>
      wpsPurchaseParamsSchema.parse({
        tables: [VALID.tables[0], { ...VALID.tables[0], sheetName: '其他' }],
      }),
    ).toThrow(/重复/)
  })
})
