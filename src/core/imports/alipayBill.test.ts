import { describe, expect, it } from 'vitest'
import {
  ALIPAY_BILL_HEADERS,
  decodeAlipayBillBytes,
  parseAlipayBillCsv,
} from './alipayBill'
import { BUILTIN_MANUAL_DATASETS, getManualDataset } from './manualDatasets'

const HEADER_LINE = ALIPAY_BILL_HEADERS.join(',')

function sampleCsv(rows: string[], options: { withMeta?: boolean } = {}): string {
  const meta =
    options.withMeta === false
      ? []
      : [
          '#支付宝账务明细查询',
          '#账号：[20886427316302000156]',
          '#起始日期：[2026年11月01日 00:00:00]   终止日期：[2026年12月01日 00:00:00]',
          '#-----------------------------------------账务明细列表----------------------------------------',
        ]
  return [
    ...meta,
    HEADER_LINE,
    ...rows,
    '#-----------------------------------------账务明细列表结束------------------------------------',
    '#支出合计：1笔，共-200.00元',
    '#收入合计：1笔，共100.00元',
    '#导出时间：[2026年12月01日 06:15:28]',
    '',
  ].join('\r\n')
}

const ROW_INCOME =
  '1570854945065821200\t,20261101020070011540200042199857\t,T200P1\t,商品A\t,2026-11-01 12:00:42,对方公司\t,100.00,0.00,6357.66,支付宝,交易付款,备注A\t'
const ROW_EXPENSE =
  '1570855798455620200\t,P20261101091206a3947dd0828d\t,\t,\t,2026-11-01 13:00:00,2088************0156\t,0.00,-200.00,6157.66,支付宝,在线支付,\t'

describe('decodeAlipayBillBytes', () => {
  it('decodes GB18030 bytes when UTF-8 fails', () => {
    const gbk = new Uint8Array([0xd5, 0xcb, 0xce, 0xf1, 0xc1, 0xf7, 0xcb, 0xae, 0xba, 0xc5])
    expect(decodeAlipayBillBytes(gbk)).toBe('账务流水号')
  })

  it('decodes UTF-8 with or without BOM', () => {
    const plain = new TextEncoder().encode('账务流水号')
    expect(decodeAlipayBillBytes(plain)).toBe('账务流水号')
    const withBom = new Uint8Array([0xef, 0xbb, 0xbf, ...plain])
    expect(decodeAlipayBillBytes(withBom)).toBe('账务流水号')
  })
})

describe('parseAlipayBillCsv', () => {
  it('parses metadata, rows, trailing tabs and ignores footer lines', () => {
    const result = parseAlipayBillCsv(
      sampleCsv([ROW_INCOME, ROW_EXPENSE]),
      '20886427316302000156_202611_账务明细_1.csv',
    )
    expect(result.accountId).toBe('20886427316302000156')
    expect(result.period).toBe('2026-11')
    expect(result.parseErrors).toEqual([])
    expect(result.rows).toHaveLength(2)
    expect(result.rows[0]).toEqual({
      账务流水号: '1570854945065821200',
      业务流水号: '20261101020070011540200042199857',
      商户订单号: 'T200P1',
      商品名称: '商品A',
      发生时间: '2026-11-01 12:00:42',
      对方账号: '对方公司',
      '收入金额（+元）': '100.00',
      '支出金额（-元）': '0.00',
      '账户余额（元）': '6357.66',
      交易渠道: '支付宝',
      业务类型: '交易付款',
      备注: '备注A',
    })
    expect(result.rows[1]).toMatchObject({
      商户订单号: null,
      商品名称: null,
      备注: null,
      '支出金额（-元）': '-200.00',
    })
  })

  it('falls back to the file name for account and period when metadata is missing', () => {
    const result = parseAlipayBillCsv(
      sampleCsv([ROW_INCOME], { withMeta: false }),
      '20889805834192210156_202611_账务明细_1.csv',
    )
    expect(result.accountId).toBe('20889805834192210156')
    expect(result.period).toBe('2026-11')
    expect(result.rows).toHaveLength(1)
  })

  it('records column count mismatches as row errors and keeps valid rows', () => {
    const result = parseAlipayBillCsv(
      sampleCsv([ROW_INCOME, 'bad,row,only,four', ROW_EXPENSE]),
      'bill.csv',
    )
    expect(result.rows).toHaveLength(2)
    expect(result.parseErrors).toHaveLength(1)
    expect(result.parseErrors[0].message).toContain('列数不一致')
    expect(result.parseErrors[0].rowNumber).toBe(7)
  })

  it('supports quoted fields containing commas and escaped quotes', () => {
    const quoted =
      '1\t,2\t,3\t,"商品,含逗号 ""引号"""\t,2026-11-01 12:00:00,对方\t,1.00,0.00,1.00,支付宝,交易付款,"备注,含逗号"\t'
    const result = parseAlipayBillCsv(sampleCsv([quoted]), '20886427316302000156_202611_bill.csv')
    expect(result.parseErrors).toEqual([])
    expect(result.rows[0].商品名称).toBe('商品,含逗号 "引号"')
    expect(result.rows[0].备注).toBe('备注,含逗号')
  })

  it('rejects files without the expected header or recognisable period/account', () => {
    expect(() => parseAlipayBillCsv('not,a,bill\n1,2,3\n', 'unknown.csv')).toThrow()
    expect(() =>
      parseAlipayBillCsv(sampleCsv([ROW_INCOME], { withMeta: false }), '账单.csv'),
    ).toThrow('账期')
    expect(() =>
      parseAlipayBillCsv(
        sampleCsv([ROW_INCOME], { withMeta: false }).replace('#账号', '#other'),
        '20886427316302000156_202611_账务明细_1.csv',
      ),
    ).not.toThrow()
  })
})

describe('manual datasets', () => {
  it('defines the store and procurement Alipay bill tables with the CSV headers', () => {
    expect(BUILTIN_MANUAL_DATASETS.map((d) => [d.id, d.title, d.tableName])).toEqual([
      ['store-alipay-bill', '店铺支付宝账单', '店铺支付宝账单'],
      ['procurement-alipay-bill', '采购支付宝账单', '采购支付宝账单'],
    ])
    for (const dataset of BUILTIN_MANUAL_DATASETS) {
      expect(dataset.columns).toEqual(['账号名称', ...ALIPAY_BILL_HEADERS])
    }
    expect(getManualDataset('store-alipay-bill')?.title).toBe('店铺支付宝账单')
    expect(getManualDataset('missing')).toBeNull()
  })
})
