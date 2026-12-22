import { useMemo, useState, type JSX } from 'react'
import type { RegistrationMatchRow } from '../../../../core/statistics/procurementReconciliation'
import {
  REGISTRATION_ROW_STATUS_LABELS,
  matchesKeyword,
  money,
  statusClass,
} from './format'

export interface RegistrationMatchViewProps {
  rows: RegistrationMatchRow[]
  onOpenMatch: (row: RegistrationMatchRow) => void
  onRemoveManualMatch: (row: RegistrationMatchRow) => void
}

type StatusFilter = 'all' | 'unmatched' | 'matched'

const STATUS_OPTIONS: Array<{ value: StatusFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'unmatched', label: '未匹配' },
  { value: 'matched', label: '已匹配' },
]

function amountText(
  cents: number,
  raw: string | null,
  unmatchedReason: string | null,
): string {
  if (unmatchedReason === '登记金额无法解析' && raw) return `原值：${raw}`
  return money(cents)
}

export default function RegistrationMatchView(props: RegistrationMatchViewProps): JSX.Element {
  const { rows, onOpenMatch, onRemoveManualMatch } = props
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
        return matchesKeyword(keyword, [
          row.storeName,
          row.subOrderNo,
          row.rawPurchaseNo,
          ...row.purchaseOrderNos,
          ...row.matchedOrderNos,
        ])
      }),
    [rows, status, keyword],
  )

  return (
    <section className="card pr-view" aria-label="采购登记匹配 1688 列表">
      <div className="pr-filters">
        <div className="pr-field">
          <label htmlFor="pr-reg-status">状态</label>
          <select
            id="pr-reg-status"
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
          <label htmlFor="pr-reg-search">搜索</label>
          <input
            id="pr-reg-search"
            value={keyword}
            placeholder="店铺 / 子订单编号 / 采购单号 / 订单号"
            onChange={(event) => setKeyword(event.target.value)}
          />
        </div>
      </div>
      <div className="pr-table-wrap">
        <table className="pr-table">
          <thead>
            <tr>
              <th>店铺</th>
              <th>日期</th>
              <th>子订单编号</th>
              <th>采购单号</th>
              <th className="num">登记采购金额</th>
              <th className="num">登记退款金额</th>
              <th>匹配状态</th>
              <th>匹配到的 1688 订单</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={9} className="empty-hint">
                  暂无数据
                </td>
              </tr>
            ) : (
              filtered.map((row) => (
                <tr key={row.key}>
                  <td>{row.storeName || '—'}</td>
                  <td>{row.date || '—'}</td>
                  <td className="mono">{row.subOrderNo || '—'}</td>
                  <td>
                    <div className="mono">{row.rawPurchaseNo || '—'}</div>
                    {row.purchaseOrderNos.length > 0 && (
                      <div className="pr-sub">拆分：{row.purchaseOrderNos.join('、')}</div>
                    )}
                  </td>
                  <td className="num">
                    {amountText(row.purchaseAmountCents, row.rawPurchaseAmount, row.unmatchedReason)}
                  </td>
                  <td className="num">
                    {amountText(row.refundAmountCents, row.rawRefundAmount, row.unmatchedReason)}
                  </td>
                  <td>
                    <span className={statusClass(row.status)}>
                      {REGISTRATION_ROW_STATUS_LABELS[row.status]}
                    </span>
                    {row.status === 'unmatched' && row.unmatchedReason && (
                      <div className="pr-reason">{row.unmatchedReason}</div>
                    )}
                  </td>
                  <td className="mono">{row.matchedOrderNos.join('、') || '—'}</td>
                  <td className="pr-actions">
                    {row.status === 'unmatched' && (
                      <button type="button" onClick={() => onOpenMatch(row)}>
                        匹配
                      </button>
                    )}
                    {row.status === 'manual' && (
                      <>
                        <button type="button" onClick={() => onOpenMatch(row)}>
                          修改匹配
                        </button>
                        <button type="button" onClick={() => onRemoveManualMatch(row)}>
                          取消匹配
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  )
}
