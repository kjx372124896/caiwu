import { useMemo, useState, type JSX } from 'react'
import type { OrderAlipayMatchRow } from '../../../../core/statistics/procurementReconciliation'
import {
  ORDER_ALIPAY_STATUS_LABELS,
  matchesKeyword,
  money,
  statusClass,
} from './format'

export interface OrderAlipayViewProps {
  rows: OrderAlipayMatchRow[]
}

type StatusFilter = 'all' | 'unmatched' | 'matched' | 'no_payment'

const STATUS_OPTIONS: Array<{ value: StatusFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'unmatched', label: '未匹配' },
  { value: 'matched', label: '已匹配' },
  { value: 'no_payment', label: '无需匹配' },
]

export default function OrderAlipayView(props: OrderAlipayViewProps): JSX.Element {
  const { rows } = props
  const [status, setStatus] = useState<StatusFilter>('all')
  const [keyword, setKeyword] = useState('')

  const filtered = useMemo(
    () =>
      rows.filter((row) => {
        if (status === 'matched') {
          if (row.status !== 'matched' && row.status !== 'manual') return false
        } else if (status !== 'all' && row.status !== status) {
          return false
        }
        return matchesKeyword(keyword, [row.orderNo, row.title, ...row.stores])
      }),
    [rows, status, keyword],
  )

  return (
    <section className="card pr-view" aria-label="1688 匹配支付宝列表">
      <div className="pr-filters">
        <div className="pr-field">
          <label htmlFor="pr-order-alipay-status">状态</label>
          <select
            id="pr-order-alipay-status"
            value={status}
            onChange={(event) => setStatus(event.target.value as StatusFilter)}
          >
            {STATUS_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <div className="pr-field pr-search-field">
          <label htmlFor="pr-order-alipay-search">搜索</label>
          <input
            id="pr-order-alipay-search"
            value={keyword}
            placeholder="订单号 / 标题 / 店铺"
            onChange={(event) => setKeyword(event.target.value)}
          />
        </div>
      </div>
      <div className="pr-table-wrap">
        <table className="pr-table">
          <thead>
            <tr>
              <th>订单编号</th>
              <th>货品标题</th>
              <th>订单付款时间</th>
              <th className="num">实付款(元)</th>
              <th>匹配状态</th>
              <th>匹配到的支付宝流水</th>
              <th>店铺</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={7} className="empty-hint">
                  暂无数据
                </td>
              </tr>
            ) : (
              filtered.map((row) => (
                <tr key={row.orderNo}>
                  <td>
                    <span className="mono">{row.orderNo}</span>
                    {!row.inAlibaba && <span className="pr-badge">1688导出缺失</span>}
                  </td>
                  <td>{row.title || '—'}</td>
                  <td>{row.paidTime ?? '—'}</td>
                  <td className="num">{money(row.amountCents)}</td>
                  <td>
                    <span className={statusClass(row.status)}>
                      {ORDER_ALIPAY_STATUS_LABELS[row.status]}
                    </span>
                  </td>
                  <td>
                    {row.flows.length === 0
                      ? '—'
                      : row.flows.map((flow) => (
                          <div key={`${flow.flowKey}:${flow.direction}`}>
                            {flow.occurredAt} {flow.accountName}{' '}
                            {flow.direction === 'expense' ? '支出' : '收入'}{' '}
                            {money(flow.amountCents)}
                          </div>
                        ))}
                  </td>
                  <td>{row.stores.join('、') || '—'}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  )
}
