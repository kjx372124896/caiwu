import { useEffect, useMemo, useState, type JSX } from 'react'
import { formatCents } from '../../../core/money'
import type {
  AlipayFlowRow,
  OrderIssueCode,
  OrderReconciliationRow,
  PendingRegistrationRow,
  ProcurementReconciliationResult,
  UnmatchedPaymentFlow,
} from '../../../core/statistics/procurementReconciliation'
import {
  buildProcurementView,
  type ProcurementStatusFilter,
} from '../../../core/statistics/procurementReconciliationView'
import MonthPicker from '../components/MonthPicker'
import { lastMonth } from '../utils'

const PAGE_SIZE = 50

const ISSUE_LABELS: Record<OrderIssueCode, string> = {
  missing_registration: '少登记',
  purchase_diff: '采购金额差异',
  refund_diff: '退款差异',
  alibaba_missing: '1688漏单',
  alibaba_diff: '1688金额不一致',
  alipay_payment_unmatched: '未匹配支付宝',
  registration_pending: '登记待确认',
  multi_account_payment: '多账号付款',
  multi_store_registration: '多店铺登记',
}

const STATUS_OPTIONS: ReadonlyArray<{ value: ProcurementStatusFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'abnormal', label: '有异常' },
  { value: 'missing_registration', label: '少登记' },
  { value: 'amount_diff', label: '金额差异' },
  { value: 'refund_diff', label: '退款差异' },
  { value: 'alibaba_missing', label: '1688漏单' },
  { value: 'alipay_payment_unmatched', label: '未匹配支付宝' },
  { value: 'registration_pending', label: '登记待确认' },
  { value: 'consistent', label: '一致' },
  { value: 'unpaid', label: '未付款/0元' },
]

const PENDING_REASON_LABELS: Record<PendingRegistrationRow['reason'], string> = {
  missing_order_no: '缺少采购单号',
  invalid_amount: '金额格式错误',
  multi_order_unresolved: '多单号无法唯一归属',
}

const TRANSACTION_KIND_LABELS: Record<string, string> = {
  payment: '直接付款',
  refund: '退款',
  batch_payment: '批量付款分摊',
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function money(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return '—'
  return `¥${formatCents(cents)}`
}

function signedMoney(cents: number): string {
  if (cents === 0) return '¥0.00'
  return `${cents > 0 ? '+' : '-'}¥${formatCents(Math.abs(cents))}`
}

function orderStatusLabel(row: OrderReconciliationRow): string {
  if (row.status === 'consistent') return '一致'
  if (row.status === 'unpaid') return '未付款'
  if (row.status === 'zero_paid') return '0 元订单'
  return '异常'
}

function statusClass(row: OrderReconciliationRow): string {
  if (row.status === 'consistent') return 'badge badge-success'
  if (row.status === 'abnormal') return 'badge badge-danger'
  return 'badge'
}

function MetricCard(props: { label: string; value: string; sub?: string }): JSX.Element {
  return (
    <section className="metric-card" role="group" aria-label={props.label}>
      <div className="metric-label">{props.label}</div>
      <div className="metric-value">{props.value}</div>
      {props.sub && <div className="metric-sub">{props.sub}</div>}
    </section>
  )
}

function alipayFlowDescription(flow: AlipayFlowRow): string {
  return flow.productName || flow.remark || flow.businessType || '—'
}

function UnmatchedPaymentRow({ row }: { row: UnmatchedPaymentFlow }): JSX.Element {
  return (
    <tr>
      <td>{row.flow.accountName}</td>
      <td>{row.flow.occurredAt}</td>
      <td>{row.flow.flowNo ?? '—'}</td>
      <td className="num">{money(row.flow.expenseCents)}</td>
      <td>{row.reasonText}</td>
      <td>
        {row.candidateOrders.length === 0 ? (
          '—'
        ) : (
          <ul className="recon-candidate-list">
            {row.candidateOrders.map((candidate) => (
              <li key={candidate.orderNo}>
                <span>{candidate.orderNo}</span>{' '}
                <span>{money(candidate.amountCents)}</span>{' '}
                <span>{candidate.paidTime ?? '—'}</span>
              </li>
            ))}
          </ul>
        )}
      </td>
    </tr>
  )
}

function OrderDetail(props: {
  order: OrderReconciliationRow
}): JSX.Element {
  const { order } = props
  return (
    <div className="recon-expanded">
      <div>
        <h4>支付宝流水</h4>
        {order.transactions.length === 0 ? (
          <p className="empty-hint">暂无支付宝流水</p>
        ) : (
          <table className="data-table" aria-label={`订单 ${order.orderNo} 支付宝流水`}>
            <thead>
              <tr>
                <th>账号</th>
                <th>时间</th>
                <th>流水号</th>
                <th>类型</th>
                <th>金额</th>
                <th>说明</th>
              </tr>
            </thead>
            <tbody>
              {order.transactions.map((transaction) => (
                <tr key={`${transaction.flowKey}:${transaction.kind}:${transaction.amountCents}`}>
                  <td>{transaction.accountName}</td>
                  <td>{transaction.occurredAt}</td>
                  <td>{transaction.flowNo ?? '—'}</td>
                  <td>{TRANSACTION_KIND_LABELS[transaction.kind] ?? transaction.kind}</td>
                  <td className="num">
                    {transaction.kind === 'batch_payment'
                      ? `整笔 ${money(transaction.wholeAmountCents)}，归属本单 ${money(transaction.amountCents)}`
                      : money(transaction.amountCents)}
                  </td>
                  <td>
                    {transaction.productName || transaction.remark || transaction.businessType || '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div>
        <h4>采购登记明细</h4>
        {order.registrationRows.length === 0 ? (
          <p className="empty-hint">暂无采购登记明细</p>
        ) : (
          <table className="data-table" aria-label={`订单 ${order.orderNo} 采购登记明细`}>
            <thead>
              <tr>
                <th>店铺</th>
                <th>日期</th>
                <th>子订单编号</th>
                <th>原始采购单号</th>
                <th>采购金额</th>
                <th>退款金额</th>
              </tr>
            </thead>
            <tbody>
              {order.registrationRows.map((row, index) => (
                <tr key={`${row.storeName}:${row.subOrderNo}:${index}`}>
                  <td>{row.storeName || '—'}</td>
                  <td>{row.date || '—'}</td>
                  <td>{row.subOrderNo || '—'}</td>
                  <td>
                    {row.rawPurchaseNo || '—'}
                    {row.assignment === 'multi_order_unique' && (
                      <span className="metric-note">（多单号唯一映射）</span>
                    )}
                  </td>
                  <td className="num">{money(row.purchaseAmountCents)}</td>
                  <td className="num">{money(row.refundAmountCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}

export default function StatisticsPage(): JSX.Element {
  const [activeTab, setActiveTab] = useState<'procurement' | 'ledger'>('procurement')
  const [period, setPeriod] = useState<string>(() => lastMonth())
  const [result, setResult] = useState<ProcurementReconciliationResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)

  const [accountId, setAccountId] = useState('')
  const [storeName, setStoreName] = useState('')
  const [status, setStatus] = useState<ProcurementStatusFilter>('all')
  const [keyword, setKeyword] = useState('')
  const [page, setPage] = useState(1)
  const [expandedOrderNo, setExpandedOrderNo] = useState<string | null>(null)
  const [transfersOpen, setTransfersOpen] = useState(false)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    setResult(null)
    setPage(1)
    setExpandedOrderNo(null)
    window.workbench.statistics
      .procurementReconciliation(period)
      .then((next) => {
        if (cancelled) return
        setResult(next)
        setLoading(false)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setError(errorMessage(err))
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [period, refreshKey])

  const view = useMemo(() => {
    if (!result) return null
    return buildProcurementView(result, { accountId, storeName, status, keyword })
  }, [result, accountId, storeName, status, keyword])

  const storeOptions = useMemo(() => {
    if (!result) return []
    const names = new Set<string>()
    for (const store of result.storeSummaries) if (store.storeName) names.add(store.storeName)
    for (const order of result.orders) {
      for (const registration of order.registrationRows) {
        if (registration.storeName) names.add(registration.storeName)
      }
    }
    for (const pending of result.pendingRegistrations) {
      if (pending.storeName) names.add(pending.storeName)
    }
    return [...names].sort((a, b) => a.localeCompare(b))
  }, [result])

  const hasAlipayData = Boolean(
    result &&
      result.sources.procurementAlipay.tableFound &&
      result.sources.procurementAlipay.missingColumns.length === 0 &&
      result.sources.procurementAlipay.rowCount > 0,
  )

  const pageCount = view ? Math.max(1, Math.ceil(view.orders.length / PAGE_SIZE)) : 1
  const safePage = Math.min(page, pageCount)
  const pagedOrders = view
    ? view.orders.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE)
    : []

  return (
    <section className="accounts-page recon-page">
      <div className="finance-head">
        <h2>财务统计</h2>
        <div className="finance-tabs" aria-label="财务统计导航">
          <button
            type="button"
            className={activeTab === 'procurement' ? 'finance-tab active' : 'finance-tab'}
            aria-pressed={activeTab === 'procurement'}
            onClick={() => setActiveTab('procurement')}
          >
            采购对账
          </button>
          <button
            type="button"
            className={activeTab === 'ledger' ? 'finance-tab active' : 'finance-tab'}
            aria-pressed={activeTab === 'ledger'}
            onClick={() => setActiveTab('ledger')}
          >
            总账
          </button>
        </div>
      </div>

      {error && (
        <div className="error-banner recon-error" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => setRefreshKey((key) => key + 1)}>
            重试
          </button>
        </div>
      )}

      {activeTab === 'ledger' ? (
        <section className="card recon-placeholder" aria-label="总账">
          <p role="status">总账功能暂未开放</p>
        </section>
      ) : (
        <>
          <section className="card recon-toolbar-card">
            <div className="recon-toolbar">
              <div className="recon-field">
                <label htmlFor="statistics-period">账期</label>
                <MonthPicker id="statistics-period" value={period} onChange={setPeriod} />
              </div>
              <div className="recon-field">
                <label htmlFor="recon-account">采购支付宝</label>
                <select
                  id="recon-account"
                  value={accountId}
                  onChange={(e) => {
                    setAccountId(e.target.value)
                    setPage(1)
                  }}
                >
                  <option value="">全部</option>
                  {(result?.accounts ?? []).map((account) => (
                    <option key={account.accountId} value={account.accountId}>
                      {account.accountName}
                    </option>
                  ))}
                </select>
              </div>
              <div className="recon-field">
                <label htmlFor="recon-store">店铺</label>
                <select
                  id="recon-store"
                  value={storeName}
                  onChange={(e) => {
                    setStoreName(e.target.value)
                    setPage(1)
                  }}
                >
                  <option value="">全部</option>
                  {storeOptions.map((store) => (
                    <option key={store} value={store}>
                      {store}
                    </option>
                  ))}
                </select>
              </div>
              <div className="recon-field">
                <label htmlFor="recon-status">状态</label>
                <select
                  id="recon-status"
                  value={status}
                  onChange={(e) => {
                    setStatus(e.target.value as ProcurementStatusFilter)
                    setPage(1)
                  }}
                >
                  {STATUS_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="recon-field recon-search-field">
                <label htmlFor="recon-search">搜索</label>
                <input
                  id="recon-search"
                  type="search"
                  placeholder="订单号 / 店铺 / 商品"
                  value={keyword}
                  onChange={(e) => {
                    setKeyword(e.target.value)
                    setPage(1)
                  }}
                />
              </div>
              <button
                type="button"
                className="recon-refresh"
                onClick={() => setRefreshKey((key) => key + 1)}
              >
                刷新
              </button>
            </div>
          </section>

          {result && result.warnings.length > 0 && (
            <section className="recon-warnings" role="status" aria-label="数据源提示">
              <ul>
                {result.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </section>
          )}

          {loading && (
            <section className="card recon-section">
              <p className="empty-hint">加载中…</p>
            </section>
          )}

          {!loading && error && (
            <section className="card recon-section">
              <p className="empty-hint">数据加载失败，请点击上方「重试」</p>
            </section>
          )}

          {!loading && !error && result && !hasAlipayData && (
            <section className="card recon-section">
              <p className="empty-hint">暂无采购对账数据</p>
            </section>
          )}

          {!loading && !error && result && hasAlipayData && view && (
            <>
              <section className="metric-grid" aria-label="对账指标">
                <MetricCard
                  label="支付宝付款合计"
                  value={money(view.summary.alipayPaymentCents)}
                  sub={`共 ${view.summary.alipayPaymentCount} 笔`}
                />
                <MetricCard
                  label="支付宝退款合计"
                  value={money(view.summary.alipayRefundCents)}
                  sub={`共 ${view.summary.alipayRefundCount} 笔 · 未归属 ${money(view.summary.unallocatedRefundCents)}`}
                />
                <MetricCard
                  label="支付宝净支出"
                  value={money(view.summary.alipayNetCents)}
                  sub="付款合计 − 退款合计"
                />
                <MetricCard
                  label="1688订单实付"
                  value={money(view.summary.alibabaPaidCents)}
                  sub={`已付款 ${view.summary.alibabaPaidOrderCount} 单 · 与支付宝已归属付款差 ${signedMoney(view.summary.alibabaDiffCents)}`}
                />
                <MetricCard
                  label="采购登记净额"
                  value={money(view.summary.registeredNetCents)}
                  sub={`已登记 ${view.summary.registeredOrderCount} 单 · 与支付宝净额差 ${signedMoney(view.summary.registeredNetDiffCents)}`}
                />
                <MetricCard
                  label="异常订单"
                  value={`${view.summary.abnormalOrderCount} 单`}
                  sub={`少登记 ${view.summary.issueCounts.missing_registration} · 金额差异 ${
                    view.summary.issueCounts.purchase_diff + view.summary.issueCounts.alibaba_diff
                  } · 退款差异 ${view.summary.issueCounts.refund_diff} · 1688漏单 ${
                    view.summary.issueCounts.alibaba_missing
                  } · 未匹配支付宝 ${view.summary.issueCounts.alipay_payment_unmatched}`}
                />
              </section>

              <section className="card recon-section" aria-label="店铺汇总">
                <h3>店铺汇总</h3>
                <div className="table-scroll">
                  <table className="data-table recon-store-table" aria-label="店铺汇总">
                    <thead>
                      <tr>
                        <th>店铺</th>
                        <th>登记订单数</th>
                        <th>支付宝实付</th>
                        <th>支付宝退款</th>
                        <th>支付宝净额</th>
                        <th>登记采购</th>
                        <th>登记退款</th>
                        <th>登记净额</th>
                        <th>净额差异</th>
                        <th>异常订单</th>
                      </tr>
                    </thead>
                    <tbody>
                      {view.storeSummaries.map((store) => (
                        <tr key={store.storeName}>
                          <td>{store.storeName}</td>
                          <td className="num">{store.registeredOrderCount}</td>
                          <td className="num">{money(store.alipayPaidCents)}</td>
                          <td className="num">{money(store.alipayRefundCents)}</td>
                          <td className="num">{money(store.alipayNetCents)}</td>
                          <td className="num">{money(store.registeredPurchaseCents)}</td>
                          <td className="num">{money(store.registeredRefundCents)}</td>
                          <td className="num">{money(store.registeredNetCents)}</td>
                          <td className="num">{signedMoney(store.netDiffCents)}</td>
                          <td className="num">
                            {store.abnormalOrderCount}
                            {store.multiStoreOrderCount > 0
                              ? `（多店铺登记 ${store.multiStoreOrderCount}）`
                              : ''}
                          </td>
                        </tr>
                      ))}
                      {!storeName && (
                        <tr className="recon-unregistered-row">
                          <td>未登记（无店铺归属）</td>
                          <td className="num">{view.unregisteredSummary.missingOrderCount}</td>
                          <td className="num">—</td>
                          <td className="num">—</td>
                          <td className="num">{money(view.unregisteredSummary.alipayNetCents)}</td>
                          <td className="num">—</td>
                          <td className="num">—</td>
                          <td className="num">—</td>
                          <td className="num">—</td>
                          <td className="num">{view.unregisteredSummary.missingOrderCount}</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
                {view.storeSummaries.length === 0 && (
                  <p className="empty-hint">暂无店铺登记数据</p>
                )}
              </section>

              <section className="card recon-section" aria-label="订单对账明细">
                <h3>订单对账明细</h3>
                {pagedOrders.length === 0 ? (
                  <p className="empty-hint">当前筛选条件下没有订单</p>
                ) : (
                  <div className="table-scroll">
                    <table
                      className="data-table recon-order-table"
                      aria-label="订单对账明细"
                    >
                      <thead>
                        <tr>
                          <th>状态</th>
                          <th>1688 订单号</th>
                          <th>店铺</th>
                          <th>付款时间</th>
                          <th>1688 状态</th>
                          <th>支付宝实付</th>
                          <th>支付宝退款</th>
                          <th>支付宝净额</th>
                          <th>1688 实付</th>
                          <th>登记采购</th>
                          <th>登记退款</th>
                          <th>登记净额</th>
                          <th>净额差异</th>
                          <th>操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {pagedOrders.map((order) => {
                          const expanded = expandedOrderNo === order.orderNo
                          return (
                            <FragmentRow
                              key={order.orderNo}
                              order={order}
                              expanded={expanded}
                              onToggle={() =>
                                setExpandedOrderNo((current) =>
                                  current === order.orderNo ? null : order.orderNo,
                                )
                              }
                            />
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
                {view.orders.length > 0 && (
                  <div className="recon-pagination">
                    <button
                      type="button"
                      disabled={safePage <= 1}
                      onClick={() => setPage((current) => Math.max(1, current - 1))}
                    >
                      上一页
                    </button>
                    <span>{`第 ${safePage} / ${pageCount} 页`}</span>
                    <button
                      type="button"
                      disabled={safePage >= pageCount}
                      onClick={() => setPage((current) => Math.min(pageCount, current + 1))}
                    >
                      下一页
                    </button>
                  </div>
                )}
              </section>

              <section className="card recon-section" aria-label="待确认采购登记">
                <h3>待确认采购登记</h3>
                {view.pendingRegistrations.length === 0 ? (
                  <p className="empty-hint">暂无待确认采购登记</p>
                ) : (
                  <div className="table-scroll">
                    <table className="data-table" aria-label="待确认采购登记">
                      <thead>
                        <tr>
                          <th>店铺</th>
                          <th>日期</th>
                          <th>子订单编号</th>
                          <th>原始采购单号</th>
                          <th>原始采购金额</th>
                          <th>原始退款金额</th>
                          <th>原因</th>
                        </tr>
                      </thead>
                      <tbody>
                        {view.pendingRegistrations.map((row, index) => (
                          <tr key={`${row.storeName}:${row.subOrderNo}:${index}`}>
                            <td>{row.storeName || '—'}</td>
                            <td>{row.date || '—'}</td>
                            <td>{row.subOrderNo || '—'}</td>
                            <td>{row.rawPurchaseNo || '—'}</td>
                            <td>{row.rawPurchaseAmount ?? '—'}</td>
                            <td>{row.rawRefundAmount ?? '—'}</td>
                            <td>{PENDING_REASON_LABELS[row.reason]}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <section className="card recon-section" aria-label="未匹配支付宝付款">
                <h3>未匹配支付宝付款</h3>
                {view.unmatchedPayments.length === 0 ? (
                  <p className="empty-hint">无未匹配付款流水</p>
                ) : (
                  <div className="table-scroll">
                    <table className="data-table" aria-label="未匹配支付宝付款">
                      <thead>
                        <tr>
                          <th>账号</th>
                          <th>时间</th>
                          <th>流水号</th>
                          <th>金额</th>
                          <th>原因</th>
                          <th>候选订单</th>
                        </tr>
                      </thead>
                      <tbody>
                        {view.unmatchedPayments.map((row) => (
                          <UnmatchedPaymentRow key={row.flow.flowKey} row={row} />
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <section className="card recon-section" aria-label="未匹配退款/收入">
                <h3>未匹配退款/收入</h3>
                {view.unmatchedIncomes.length === 0 ? (
                  <p className="empty-hint">无未匹配退款或其他收入</p>
                ) : (
                  <div className="table-scroll">
                    <table className="data-table" aria-label="未匹配退款/收入">
                      <thead>
                        <tr>
                          <th>账号</th>
                          <th>时间</th>
                          <th>流水号</th>
                          <th>商户订单号</th>
                          <th>金额</th>
                          <th>说明</th>
                        </tr>
                      </thead>
                      <tbody>
                        {view.unmatchedIncomes.map((row) => (
                          <tr key={row.flow.flowKey}>
                            <td>{row.flow.accountName}</td>
                            <td>{row.flow.occurredAt}</td>
                            <td>{row.flow.flowNo ?? '—'}</td>
                            <td>{row.flow.merchantOrderNo ?? '—'}</td>
                            <td className="num">{money(row.flow.incomeCents)}</td>
                            <td>{row.reasonText}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <details className="card recon-section recon-transfers" open={transfersOpen}>
                <summary
                  onClick={(event) => {
                    event.preventDefault()
                    setTransfersOpen((open) => !open)
                  }}
                >
                  {`不计入采购的流水（${view.transfers.length} 笔）`}
                </summary>
                {view.transfers.length === 0 ? (
                  <p className="empty-hint">无往来转账流水</p>
                ) : (
                  <div className="table-scroll">
                    <table className="data-table" aria-label="不计入采购的流水">
                      <thead>
                        <tr>
                          <th>账号</th>
                          <th>时间</th>
                          <th>流水号</th>
                          <th>金额</th>
                          <th>说明</th>
                        </tr>
                      </thead>
                      <tbody>
                        {view.transfers.map((flow) => (
                          <tr key={flow.flowKey}>
                            <td>{flow.accountName}</td>
                            <td>{flow.occurredAt}</td>
                            <td>{flow.flowNo ?? '—'}</td>
                            <td className="num">{money(flow.incomeCents || flow.expenseCents)}</td>
                            <td>{alipayFlowDescription(flow)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </details>
            </>
          )}
        </>
      )}
    </section>
  )
}

function FragmentRow(props: {
  order: OrderReconciliationRow
  expanded: boolean
  onToggle: () => void
}): JSX.Element {
  const { order, expanded, onToggle } = props
  return (
    <>
      <tr className="recon-order-row">
        <td>
          <div className="recon-status-cell">
            <span className={statusClass(order)}>{orderStatusLabel(order)}</span>
            {order.issues.map((issue) => (
              <span
                key={issue.code}
                className="badge badge-warn"
                title={issue.message}
              >
                {ISSUE_LABELS[issue.code] ?? issue.code}
              </span>
            ))}
          </div>
        </td>
        <td className="mono">{order.orderNo}</td>
        <td>{order.stores.length > 0 ? order.stores.join('、') : '—'}</td>
        <td>{order.paidTime ?? '—'}</td>
        <td>{order.alibabaStatus ?? '—'}</td>
        <td className="num">{money(order.alipayPaidCents)}</td>
        <td className="num">{money(order.alipayRefundCents)}</td>
        <td className="num">{money(order.alipayNetCents)}</td>
        <td className="num">
          {order.alibabaAmountCents === null ? '—' : money(order.alibabaAmountCents)}
        </td>
        <td className="num">{money(order.registeredPurchaseCents)}</td>
        <td className="num">{money(order.registeredRefundCents)}</td>
        <td className="num">{money(order.registeredNetCents)}</td>
        <td className="num">{signedMoney(order.netDiffCents)}</td>
        <td>
          <button
            type="button"
            className="link-button"
            aria-expanded={expanded}
            aria-label={`展开订单 ${order.orderNo}`}
            onClick={onToggle}
          >
            {expanded ? '收起' : '展开'}
          </button>
        </td>
      </tr>
      {expanded && (
        <tr className="recon-expanded-row">
          <td colSpan={14}>
            <OrderDetail order={order} />
          </td>
        </tr>
      )}
    </>
  )
}
