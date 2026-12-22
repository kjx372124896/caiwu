import { monthPeriodRange } from './periodRange'

/** 加入「订单退款金额」「退款状态」之前的默认导出字段（迁移 v10 用于识别旧默认配置）。 */
export const LEGACY_JST_EXPORT_FIELDS: readonly string[] = [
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

export const DEFAULT_JST_EXPORT_FIELDS: readonly string[] = [
  ...LEGACY_JST_EXPORT_FIELDS,
  '订单退款金额',
  '退款状态',
  '店铺状态',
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
  const range = monthPeriodRange(period)
  return { start: range.startDateTime, end: range.endDateTime }
}
