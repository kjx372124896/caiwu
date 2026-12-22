import { useMemo, useState, type JSX } from 'react'
import type { JstReconciliationResult } from '../../../../core/statistics/jstReconciliation'
import { matchesKeyword, money } from '../procurement/format'

export interface JstReconciliationViewProps {
  result: JstReconciliationResult
  onRefresh: () => void
}

export default function JstReconciliationView(props: JstReconciliationViewProps): JSX.Element {
  const { result, onRefresh } = props
  const [keyword, setKeyword] = useState('')

  const filteredRows = useMemo(
    () =>
      result.rows.filter((row) => matchesKeyword(keyword, [row.storeName, row.month])),
    [result.rows, keyword],
  )
  const columnCount = 2 + result.storeStatuses.length + result.refundStatuses.length

  return (
    <section className="card pr-view" aria-label="聚水潭对账列表">
      <div className="pr-filters">
        <div className="pr-field pr-search-field">
          <label htmlFor="jst-reconciliation-search">搜索</label>
          <input
            id="jst-reconciliation-search"
            value={keyword}
            placeholder="店铺 / 月份"
            onChange={(event) => setKeyword(event.target.value)}
          />
        </div>
        <button type="button" className="pr-refresh" onClick={onRefresh}>
          刷新
        </button>
      </div>

      {result.warnings.length > 0 && (
        <div className="pr-warnings" role="status">
          <ul>
            {result.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="pr-table-wrap">
        <table className="pr-table">
          <thead>
            <tr>
              <th>店铺名称</th>
              <th>月份</th>
              {result.storeStatuses.map((status) => (
                <th key={`store:${status}`} className="num">
                  卖家实收 · {status}
                </th>
              ))}
              {result.refundStatuses.map((status) => (
                <th key={`refund:${status}`} className="num">
                  订单退款金额 · {status}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filteredRows.length === 0 ? (
              <tr>
                <td colSpan={columnCount} className="empty-hint">
                  暂无数据
                </td>
              </tr>
            ) : (
              filteredRows.map((row) => (
                <tr key={`${row.storeName}:${row.month}`}>
                  <td>{row.storeName}</td>
                  <td>{row.month}</td>
                  {result.storeStatuses.map((status) => (
                    <td key={`store:${status}`} className="num">
                      {money(row.sellerReceiptByStoreStatusCents[status] ?? 0)}
                    </td>
                  ))}
                  {result.refundStatuses.map((status) => (
                    <td key={`refund:${status}`} className="num">
                      {money(row.orderRefundByRefundStatusCents[status] ?? 0)}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  )
}
