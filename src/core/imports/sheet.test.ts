import { mkdtempSync, rmSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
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

  async function rewriteZipEntry(entryName: string, transform: (xml: string) => string): Promise<void> {
    const zip = await JSZip.loadAsync(await readFile(file))
    const entry = zip.file(entryName)
    if (!entry) throw new Error(`missing entry ${entryName}`)
    zip.file(entryName, transform(await entry.async('string')))
    await writeFile(file, await zip.generateAsync({ type: 'nodebuffer' }))
  }

  it('reads strings stored as CDATA in sharedStrings.xml', async () => {
    await writeWorkbook((wb) => {
      const ws = wb.addWorksheet('订单')
      ws.addRow(['内部订单号', '店铺', '金额', '备注'])
      ws.addRow(['TB001', '联调店', 12.5, 'A&B<C>D'])
    })
    // Wrap every shared string in CDATA, decoding the XML entities ExcelJS wrote
    // so the CDATA holds the raw text (as 聚水潭's exporter does).
    await rewriteZipEntry('xl/sharedStrings.xml', (xml) =>
      xml.replace(/<t([^>]*)>([\s\S]*?)<\/t>/g, (_match, attrs: string, text: string) => {
        const raw = text
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/&apos;/g, "'")
          .replace(/&amp;/g, '&')
        return `<t${attrs}><![CDATA[${raw}]]></t>`
      }),
    )

    expect(await readSheetRows(file)).toEqual([{ 内部订单号: 'TB001', 店铺: '联调店', 金额: 12.5, 备注: 'A&B<C>D' }])
  })

  it('reads inlineStr cells whose text is wrapped in CDATA', async () => {
    await writeWorkbook((wb) => {
      const ws = wb.addWorksheet('订单')
      ws.addRow(['placeholder'])
      ws.addRow(['placeholder'])
    })
    const sheetData =
      '<sheetData>' +
      '<row r="1">' +
      '<c r="A1" t="inlineStr"><is><t><![CDATA[内部订单号]]></t></is></c>' +
      '<c r="B1" t="inlineStr"><is><t><![CDATA[店铺]]></t></is></c>' +
      '<c r="C1" t="inlineStr"><is><t><![CDATA[备注]]></t></is></c>' +
      '</row>' +
      '<row r="2">' +
      '<c r="A2" t="inlineStr"><is><t><![CDATA[TB&001]]></t></is></c>' +
      '<c r="B2" t="inlineStr"><is><t><![CDATA[联调店旗舰店]]></t></is></c>' +
      '<c r="C2" t="inlineStr"><is><t><![CDATA[A&B<C>D]]></t></is></c>' +
      '</row>' +
      '</sheetData>'
    await rewriteZipEntry('xl/worksheets/sheet1.xml', (xml) =>
      xml.replace(/<sheetData>[\s\S]*?<\/sheetData>/, sheetData),
    )

    expect(await readSheetRows(file)).toEqual([
      { 内部订单号: 'TB&001', 店铺: '联调店旗舰店', 备注: 'A&B<C>D' },
    ])
  })
})
