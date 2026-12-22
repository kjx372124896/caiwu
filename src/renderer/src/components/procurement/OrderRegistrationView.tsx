import { useMemo, useState, type JSX } from 'react'
import type { OrderRegistrationMatchRow } from '../../../../core/statistics/procurementReconciliation'
import {
  ORDER_REGISTRATION_STATUS_LABELS,
  matchesKeyword,
  money,
  statusClass,
} from './format'

export interface OrderRegistrationViewProps {
  rows: OrderRegistrationMatchRow[]
}

type StatusFilter = 'all' | 'unregistered' | 'matched' | 'no_payment'

const STATUS_OPTIONS: Array<{ value: StatusFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'unregistered', label: '待补登记' },
  { value: 'matched', label: '已登记' },
  { value: 'no_payment', label: '无需登记' },
]

export const PENDING_REGISTRATION_HINT = '需人工核验后通知补登记，重新采集采购登记再刷新计算'

export default function OrderRegistrationView(props: OrderRegistrationViewProps): JSX.Element {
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
    <section className="card pr-view" aria-label="1688 匹配采购登记列表">
      <div className="pr-filters">
        <div className="pr-field">
          <label htmlFor="pr-order-reg-status">状态</label>
          <select
            id="pr-order-reg-status"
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
          <label htmlFor="pr-order-reg-search">搜索</label>
          <input
            id="pr-order-reg-search"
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
              <th>登记状态</th>
              <th>店铺</th>
              <th className="num">登记采购金额</th>
              <th className="num">登记退款金额</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={8} className="empty-hint">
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
                      {ORDER_REGISTRATION_STATUS_LABELS[row.status]}
                    </span>
                    {row.status === 'unregistered' && (
                      <div className="pr-hint">{PENDING_REGISTRATION_HINT}</div>
                    )}
                  </td>
                  <td>{row.stores.join('、') || '—'}</td>
                  <td className="num">{money(row.registeredPurchaseCents)}</td>
                  <td className="num">{money(row.registeredRefundCents)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  )
}
