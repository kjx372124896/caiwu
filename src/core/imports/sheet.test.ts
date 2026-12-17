import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readSheetRows } from './sheet'

describe('readSheetRows', () => {
  let dir: string
  let file: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sheet-reader-'))
    file = join(dir, 'orders.xlsx')
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  async function writeWorkbook(build: (wb: ExcelJS.Workbook) => void): Promise<void> {
    const wb = new ExcelJS.Workbook()
    build(wb)
    await wb.xlsx.writeFile(file)
  }

  it('reads the header row as keys and returns data rows', async () => {
    await writeWorkbook((wb) => {
      const ws = wb.addWorksheet('订单')
      ws.addRow(['店铺', '订单编号', '金额'])
      ws.addRow(['联调店', 'TB001', 123.45])
    })

    expect(await readSheetRows(file)).toEqual([{ 店铺: '联调店', 订单编号: 'TB001', 金额: 123.45 }])
  })

  it('selects the named worksheet and throws when it does not exist', async () => {
    await writeWorkbook((wb) => {
      const orders = wb.addWorksheet('订单')
      orders.addRow(['店铺'])
      orders.addRow(['联调店'])
      const refunds = wb.addWorksheet('售后')
      refunds.addRow(['订单编号', '退款金额'])
      refunds.addRow(['TB001', 8])
    })

    expect(await readSheetRows(file, '售后')).toEqual([{ 订单编号: 'TB001', 退款金额: 8 }])
    await expect(readSheetRows(file, '不存在')).rejects.toThrow(/sheet/i)
  })

  it('trims headers and strings, skips empty header columns and keeps blank rows as null-filled records', async () => {
    await writeWorkbook((wb) => {
      const ws = wb.addWorksheet('订单')
      ws.addRow([' 店铺 ', '订单编号', '', '  备注  '])
      ws.addRow(['  联调店  ', '  TB001  ', 'ignored', '  hello  '])
      ws.addRow(['', '   ', null, ''])
      ws.addRow(['联调店', 'TB002', null, null])
    })

    expect(await readSheetRows(file)).toEqual([
      { 店铺: '联调店', 订单编号: 'TB001', 备注: 'hello' },
      { 店铺: null, 订单编号: null, 备注: null },
      { 店铺: '联调店', 订单编号: 'TB002', 备注: null },
    ])
  })

  it('converts date, boolean, formula and rich text cells', async () => {
    // Excel serial 46329 = 2026-11-03; + 21.5/24 = wall clock 21:30:00.
    const dateSerial = 46329 + 21.5 / 24
    await writeWorkbook((wb) => {
      const ws = wb.addWorksheet('订单')
      ws.addRow(['店铺', '时间', '启用', '公式', '富文本'])
      ws.addRow([
        '联调店',
        dateSerial,
        true,
        { formula: 'A2&"!"', result: '联调店!' },
        { richText: [{ text: '富' }, { text: '文本' }] },
      ])
      ws.getCell('B2').numFmt = 'yyyy-mm-dd hh:mm:ss'
    })

    // Must reflect the Excel wall-clock time independent of the machine timezone.
    expect(await readSheetRows(file)).toEqual([
      { 店铺: '联调店', 时间: '2026-11-03 21:30:00', 启用: 'TRUE', 公式: '联调店!', 富文本: '富文本' },
    ])
  })
})
