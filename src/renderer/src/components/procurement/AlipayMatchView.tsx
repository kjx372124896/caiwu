import { useMemo, useState, type JSX } from 'react'
import type { AlipayMatchRow } from '../../../../core/statistics/procurementReconciliation'
import {
  ALIPAY_STATUS_LABELS,
  matchesKeyword,
  money,
  statusClass,
} from './format'

export interface AlipayMatchViewProps {
  rows: AlipayMatchRow[]
  onOpenMatch: (row: AlipayMatchRow) => void
  onRemoveManualMatch: (row: AlipayMatchRow) => void
}

type StatusFilter = 'all' | 'unmatched' | 'matched' | 'cross_month_refund' | 'excluded'

const STATUS_OPTIONS: Array<{ value: StatusFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'unmatched', label: '未匹配' },
  { value: 'matched', label: '已匹配' },
  { value: 'cross_month_refund', label: '跨月退款' },
  { value: 'excluded', label: '不计入采购' },
]

export default function AlipayMatchView(props: AlipayMatchViewProps): JSX.Element {
  const { rows, onOpenMatch, onRemoveManualMatch } = props
  const [status, setStatus] = useState<StatusFilter>('all')
  const [accountId, setAccountId] = useState('')
  const [keyword, setKeyword] = useState('')

  const accounts = useMemo(() => {
    const map = new Map<string, string>()
    for (const row of rows) map.set(row.accountId, row.accountName)
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [rows])

  const filtered = useMemo(
    () =>
      rows.filter((row) => {
        if (accountId && row.accountId !== accountId) return false
        if (status === 'matched') {
          if (row.status !== 'matched' && row.status !== 'manual') return false
        } else if (status !== 'all' && row.status !== status) {
          return false
        }
        return matchesKeyword(keyword, [
          row.transactionNo,
          row.merchantOrderNo,
          row.productName,
          row.remark,
          row.accountName,
          ...row.matchedOrderNos,
          ...row.stores,
        ])
      }),
    [rows, status, accountId, keyword],
  )

  return (
    <section className="card pr-view" aria-label="支付宝匹配 1688 订单列表">
      <div className="pr-filters">
        <div className="pr-field">
          <label htmlFor="pr-alipay-status">状态</label>
          <select
            id="pr-alipay-status"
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
        <div className="pr-field">
          <label htmlFor="pr-alipay-account">采购支付宝</label>
          <select
            id="pr-alipay-account"
            value={accountId}
            onChange={(event) => setAccountId(event.target.value)}
          >
            <option value="">全部</option>
            {accounts.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </div>
        <div className="pr-field pr-search-field">
          <label htmlFor="pr-alipay-search">搜索</label>
          <input
            id="pr-alipay-search"
            value={keyword}
            placeholder="流水号 / 订单号 / 商品 / 店铺"
            onChange={(event) => setKeyword(event.target.value)}
          />
        </div>
      </div>
      <div className="pr-table-wrap">
        <table className="pr-table">
          <thead>
            <tr>
              <th>发生时间</th>
              <th>采购支付宝</th>
              <th className="num">收支</th>
              <th>商品名称 / 备注</th>
              <th>商户订单号</th>
              <th>账务流水号</th>
              <th>匹配状态</th>
              <th>匹配到的 1688 订单</th>
              <th>店铺</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={10} className="empty-hint">
                  暂无数据
                </td>
              </tr>
            ) : (
              filtered.map((row) => (
                <tr key={row.flowKey}>
                  <td>{row.occurredAt}</td>
                  <td>{row.accountName}</td>
                  <td className="num">
                    {row.direction === 'expense' ? '支出' : '收入'} {money(row.amountCents)}
                  </td>
                  <td>{[row.productName, row.remark].filter(Boolean).join(' / ') || '—'}</td>
                  <td className="mono">{row.merchantOrderNo ?? '—'}</td>
                  <td className="mono">{row.transactionNo ?? '—'}</td>
                  <td>
                    <span className={statusClass(row.status)}>
                      {ALIPAY_STATUS_LABELS[row.status]}
                    </span>
                    {row.differenceReason && (
                      <div className="pr-reason">差额原因：{row.differenceReason}</div>
                    )}
                  </td>
                  <td className="mono">{row.matchedOrderNos.join('、') || '—'}</td>
                  <td>{row.stores.join('、') || '—'}</td>
                  <td className="pr-actions">
                    {row.status === 'unmatched' && row.direction === 'expense' && row.transactionNo && (
                      <button type="button" onClick={() => onOpenMatch(row)}>
                        匹配
                      </button>
                    )}
                    {row.status === 'manual' && row.transactionNo && (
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
