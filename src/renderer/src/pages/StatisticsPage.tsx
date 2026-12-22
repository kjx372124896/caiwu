import { useEffect, useMemo, useState, type JSX } from 'react'
import type { JstReconciliationResult } from '../../../core/statistics/jstReconciliation'
import type { AlipayReconciliationResult } from '../../../core/statistics/alipayReconciliation'
import type {
  AlipayMatchRow,
  ProcurementReconciliationResult,
  RegistrationMatchRow,
} from '../../../core/statistics/procurementReconciliation'
import AlipayMatchView from '../components/procurement/AlipayMatchView'
import MatchDrawer, { type MatchDrawerCandidate } from '../components/procurement/MatchDrawer'
import OrderAlipayView from '../components/procurement/OrderAlipayView'
import OrderRegistrationView from '../components/procurement/OrderRegistrationView'
import RegistrationMatchView from '../components/procurement/RegistrationMatchView'
import { errorMessage } from '../components/procurement/format'
import AlipayReconciliationView from '../components/statistics/AlipayReconciliationView'
import JstReconciliationView from '../components/statistics/JstReconciliationView'
import MonthPicker from '../components/MonthPicker'
import { lastMonth } from '../utils'

type FinanceTabKey = 'procurement' | 'alipay' | 'jst' | 'ledger'

const FINANCE_TABS: Array<{ key: FinanceTabKey; label: string }> = [
  { key: 'procurement', label: '采购对账' },
  { key: 'alipay', label: '支付宝对账' },
  { key: 'jst', label: '聚水潭对账' },
  { key: 'ledger', label: '总账' },
]

type ProcurementViewKey = 'alipay' | 'orderAlipay' | 'registration' | 'orderRegistration'

const VIEW_TABS: Array<{ key: ProcurementViewKey; label: string }> = [
  { key: 'alipay', label: '支付宝匹配 1688 订单' },
  { key: 'orderAlipay', label: '1688 匹配支付宝' },
  { key: 'registration', label: '采购登记匹配 1688' },
  { key: 'orderRegistration', label: '1688 匹配采购登记' },
]

type DrawerState =
  | { kind: 'alipay'; row: AlipayMatchRow }
  | { kind: 'registration'; row: RegistrationMatchRow }

function drawerTitle(drawer: DrawerState): string {
  if (drawer.kind === 'alipay') {
    return drawer.row.status === 'manual' ? '修改支付宝手工匹配' : '支付宝支出匹配 1688 订单'
  }
  return drawer.row.status === 'manual' ? '修改采购登记手工匹配' : '采购登记匹配 1688 订单'
}

export default function StatisticsPage(): JSX.Element {
  const [activeTab, setActiveTab] = useState<FinanceTabKey>('procurement')
  const [period, setPeriod] = useState<string>(() => lastMonth())
  const [result, setResult] = useState<ProcurementReconciliationResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  const [alipayResult, setAlipayResult] = useState<AlipayReconciliationResult | null>(null)
  const [alipayLoading, setAlipayLoading] = useState(false)
  const [alipayError, setAlipayError] = useState<string | null>(null)
  const [alipayRefreshKey, setAlipayRefreshKey] = useState(0)
  const [jstResult, setJstResult] = useState<JstReconciliationResult | null>(null)
  const [jstLoading, setJstLoading] = useState(false)
  const [jstError, setJstError] = useState<string | null>(null)
  const [jstRefreshKey, setJstRefreshKey] = useState(0)
  const [view, setView] = useState<ProcurementViewKey>('alipay')
  const [drawer, setDrawer] = useState<DrawerState | null>(null)
  const [matchingBusy, setMatchingBusy] = useState(false)
  const [drawerError, setDrawerError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    setResult(null)
    setDrawer(null)
    setDrawerError(null)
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

  useEffect(() => {
    if (activeTab !== 'alipay') return
    let cancelled = false
    setAlipayLoading(true)
    setAlipayError(null)
    setAlipayResult(null)
    window.workbench.statistics
      .alipayReconciliation(period)
      .then((next) => {
        if (cancelled) return
        setAlipayResult(next)
        setAlipayLoading(false)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setAlipayError(errorMessage(err))
        setAlipayLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [activeTab, period, alipayRefreshKey])

  useEffect(() => {
    if (activeTab !== 'jst') return
    let cancelled = false
    setJstLoading(true)
    setJstError(null)
    setJstResult(null)
    window.workbench.statistics
      .jstReconciliation()
      .then((next) => {
        if (cancelled) return
        setJstResult(next)
        setJstLoading(false)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setJstError(errorMessage(err))
        setJstLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [activeTab, jstRefreshKey])

  const drawerCandidates = useMemo<MatchDrawerCandidate[]>(() => {
    if (!result || !drawer) return []
    if (drawer.kind === 'alipay') {
      const row = drawer.row
      return result.orderAlipayRows
        .filter(
          (order) =>
            order.inAlibaba &&
            (order.status === 'unmatched' ||
            (row.transactionNo !== null &&
              order.manualMatchKey !== null &&
              order.manualMatchKey.accountId === row.accountId &&
              order.manualMatchKey.transactionNo === row.transactionNo)),
        )
        .map((order) => ({
          orderNo: order.orderNo,
          title: order.title,
          paidTime: order.paidTime,
          amountCents: order.amountCents,
          storeLabels: order.stores,
        }))
    }
    const row = drawer.row
    return result.orderRegistrationRows
      .filter(
        (order) =>
          order.inAlibaba && (order.status === 'unregistered' || order.manualMatchKey === row.key),
      )
      .map((order) => ({
        orderNo: order.orderNo,
        title: order.title,
        paidTime: order.paidTime,
        amountCents: order.amountCents,
        storeLabels: order.stores,
      }))
  }, [result, drawer])

  const openDrawer = (next: DrawerState): void => {
    setDrawerError(null)
    setDrawer(next)
  }

  const handleConfirmMatch = async (input: {
    orderNos: string[]
    differenceReason: string
  }): Promise<void> => {
    if (!drawer || !result) return
    setMatchingBusy(true)
    setDrawerError(null)
    try {
      let next: ProcurementReconciliationResult
      if (drawer.kind === 'alipay') {
        const row = drawer.row
        if (!row.transactionNo) throw new Error('该流水缺少账务流水号，无法手工匹配')
        next = await window.workbench.statistics.saveAlipayManualMatch({
          period: result.period,
          accountId: row.accountId,
          transactionNo: row.transactionNo,
          orderNos: input.orderNos,
          differenceReason: input.differenceReason,
        })
      } else {
        next = await window.workbench.statistics.saveRegistrationManualMatch({
          period: result.period,
          registrationKey: drawer.row.key,
          orderNos: input.orderNos,
        })
      }
      setResult(next)
      setDrawer(null)
      setError(null)
    } catch (err) {
      const message = errorMessage(err)
      setError(message)
      setDrawerError(message)
    } finally {
      setMatchingBusy(false)
    }
  }

  const handleRemoveAlipayMatch = async (row: AlipayMatchRow): Promise<void> => {
    if (!result || !row.transactionNo) return
    try {
      setError(null)
      const next = await window.workbench.statistics.removeAlipayManualMatch({
        period: result.period,
        accountId: row.accountId,
        transactionNo: row.transactionNo,
      })
      setResult(next)
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  const handleRemoveRegistrationMatch = async (row: RegistrationMatchRow): Promise<void> => {
    if (!result) return
    try {
      setError(null)
      const next = await window.workbench.statistics.removeRegistrationManualMatch({
        period: result.period,
        registrationKey: row.key,
      })
      setResult(next)
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  const visibleError =
    activeTab === 'jst'
      ? jstError
      : activeTab === 'alipay'
        ? alipayError
        : activeTab === 'procurement'
          ? error
          : null
  const retryCurrentTab = (): void => {
    if (activeTab === 'jst') setJstRefreshKey((key) => key + 1)
    else if (activeTab === 'alipay') setAlipayRefreshKey((key) => key + 1)
    else setRefreshKey((key) => key + 1)
  }

  return (
    <section className="accounts-page pr-page">
      <div className="finance-head">
        <h2>财务统计</h2>
      </div>
      <nav className="category-nav finance-nav" aria-label="财务统计导航">
        <div className="category-tabs">
          {FINANCE_TABS.map((tab) => {
            const isActive = activeTab === tab.key
            return (
              <button
                key={tab.key}
                type="button"
                className={isActive ? 'category-tab active' : 'category-tab'}
                aria-current={isActive ? 'page' : undefined}
                onClick={() => setActiveTab(tab.key)}
              >
                {tab.label}
              </button>
            )
          })}
        </div>
      </nav>

      {visibleError && (
        <div className="error-banner pr-error" role="alert">
          <span>{visibleError}</span>
          <button type="button" onClick={retryCurrentTab}>
            重试
          </button>
        </div>
      )}

      {activeTab === 'ledger' && (
        <section className="card pr-placeholder" aria-label="总账">
          <p role="status">总账功能暂未开放</p>
        </section>
      )}

      {activeTab === 'alipay' && (
        <>
          <section className="card pr-toolbar-card">
            <div className="pr-toolbar">
              <div className="pr-field">
                <label htmlFor="statistics-period">账期</label>
                <MonthPicker id="statistics-period" value={period} onChange={setPeriod} />
              </div>
              <button
                type="button"
                className="pr-refresh"
                onClick={() => setAlipayRefreshKey((key) => key + 1)}
              >
                刷新
              </button>
            </div>
          </section>
          {alipayLoading && (
            <section className="card pr-placeholder">
              <p role="status">加载中…</p>
            </section>
          )}
          {!alipayLoading && alipayResult && (
            <AlipayReconciliationView result={alipayResult} />
          )}
        </>
      )}

      {activeTab === 'jst' && (
        <>
          {jstLoading && (
            <section className="card pr-placeholder">
              <p role="status">加载中…</p>
            </section>
          )}
          {!jstLoading && jstResult && (
            <JstReconciliationView
              result={jstResult}
              onRefresh={() => setJstRefreshKey((key) => key + 1)}
            />
          )}
        </>
      )}

      {activeTab === 'procurement' && (
        <>
          <section className="card pr-toolbar-card">
            <div className="pr-toolbar">
              <div className="pr-field">
                <label htmlFor="statistics-period">账期</label>
                <MonthPicker id="statistics-period" value={period} onChange={setPeriod} />
              </div>
              <button
                type="button"
                className="pr-refresh"
                onClick={() => setRefreshKey((key) => key + 1)}
              >
                刷新
              </button>
            </div>
            <div className="pr-view-tabs" role="group" aria-label="采购对账视图">
              {VIEW_TABS.map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  className={view === tab.key ? 'pr-view-tab active' : 'pr-view-tab'}
                  aria-pressed={view === tab.key}
                  onClick={() => setView(tab.key)}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </section>

          {result && result.warnings.length > 0 && (
            <div className="pr-warnings" role="status">
              <ul>
                {result.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </div>
          )}

          {result && result.staleManualMatches > 0 && (
            <p className="pr-stale" role="status">
              有 {result.staleManualMatches} 条手工匹配因原始数据变化已失效
            </p>
          )}

          {loading && (
            <section className="card pr-placeholder">
              <p role="status">加载中…</p>
            </section>
          )}

          {!loading && result && view === 'alipay' && (
            <AlipayMatchView
              rows={result.alipayRows}
              onOpenMatch={(row) => openDrawer({ kind: 'alipay', row })}
              onRemoveManualMatch={(row) => void handleRemoveAlipayMatch(row)}
            />
          )}
          {!loading && result && view === 'orderAlipay' && (
            <OrderAlipayView rows={result.orderAlipayRows} />
          )}
          {!loading && result && view === 'registration' && (
            <RegistrationMatchView
              rows={result.registrationRows}
              onOpenMatch={(row) => openDrawer({ kind: 'registration', row })}
              onRemoveManualMatch={(row) => void handleRemoveRegistrationMatch(row)}
            />
          )}
          {!loading && result && view === 'orderRegistration' && (
            <OrderRegistrationView rows={result.orderRegistrationRows} />
          )}
        </>
      )}

      {drawer && (
        <MatchDrawer
          key={`${period}:${drawer.kind}:${
            drawer.kind === 'alipay' ? drawer.row.flowKey : drawer.row.key
          }:${drawer.row.status}`}
          title={drawerTitle(drawer)}
          flowAmountCents={drawer.kind === 'alipay' ? drawer.row.amountCents : undefined}
          requireReasonOnDiff={drawer.kind === 'alipay'}
          candidates={drawerCandidates}
          initialSelectedOrderNos={
            drawer.row.status === 'manual' ? drawer.row.matchedOrderNos : []
          }
          initialReason={
            drawer.kind === 'alipay' ? (drawer.row.differenceReason ?? '') : ''
          }
          busy={matchingBusy}
          error={drawerError}
          onConfirm={(input) => void handleConfirmMatch(input)}
          onClose={() => setDrawer(null)}
        />
      )}
    </section>
  )
}
