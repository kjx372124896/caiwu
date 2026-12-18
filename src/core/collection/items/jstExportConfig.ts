export const DEFAULT_JST_EXPORT_FIELDS: readonly string[] = [
  '内部订单号',
  '线上订单号',
  '店铺编号',
  '店铺名称',
  '平台站点',
  '付款日期',
  '状态',
  '快递公司',
  '快递单号',
  '省份',
  '城市',
  '区县',
  '买家留言',
  '订单备注',
  '旗帜',
  '确认收货时间',
  '买家实付金额',
  '卖家实收金额',
  '子订单编号',
  '线上子订单编号',
  '商品编码',
  '商品名称',
  '颜色及规格',
  '数量',
  '子订单状态',
  '店铺款式编码',
  '店铺商品编码',
  '买家实付',
  '卖家实收',
]

export const DEFAULT_JST_EXPORT_FIELDS_TEXT: string = DEFAULT_JST_EXPORT_FIELDS.join(',')

export function parseExportFields(raw: string | null | undefined): string[] {
  const fields: string[] = []
  const seen = new Set<string>()
  for (const part of (raw ?? '').split(/[,，;；\n]+/)) {
    const field = part.trim()
    if (field === '' || seen.has(field)) continue
    seen.add(field)
    fields.push(field)
  }
  return fields.length > 0 ? fields : [...DEFAULT_JST_EXPORT_FIELDS]
}

export function paymentPeriodRange(period: string): { start: string; end: string } {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
    throw new Error('无效的账期：' + period)
  }
  const [year, month] = period.split('-').map(Number)
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const endDay = String(lastDay).padStart(2, '0')
  return {
    start: `${period}-01 00:00:00`,
    end: `${period}-${endDay} 23:59:59`,
  }
}
