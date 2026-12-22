import { useMemo, useState, type JSX } from 'react'
import { money, signedMoney } from './format'

export interface MatchDrawerCandidate {
  orderNo: string
  title: string
  paidTime: string | null
  amountCents: number | null
  storeLabels: string[]
}

export interface MatchDrawerProps {
  title: string
  flowAmountCents?: number
  requireReasonOnDiff: boolean
  candidates: MatchDrawerCandidate[]
  initialSelectedOrderNos: string[]
  initialReason?: string
  busy: boolean
  error?: string | null
  onConfirm: (input: { orderNos: string[]; differenceReason: string }) => void
  onClose: () => void
}

export default function MatchDrawer(props: MatchDrawerProps): JSX.Element {
  const {
    title,
    flowAmountCents,
    requireReasonOnDiff,
    candidates,
    initialSelectedOrderNos,
    initialReason = '',
    busy,
    error,
    onConfirm,
    onClose,
  } = props
  const [selected, setSelected] = useState<string[]>(() => [...initialSelectedOrderNos])
  const [keyword, setKeyword] = useState('')
  const [reason, setReason] = useState(initialReason)

  const filtered = useMemo(() => {
    const query = keyword.trim().toLowerCase()
    if (!query) return candidates
    return candidates.filter((candidate) =>
      [candidate.orderNo, candidate.title, candidate.storeLabels.join(' ')]
        .join(' ')
        .toLowerCase()
        .includes(query),
    )
  }, [candidates, keyword])

  const selectedSet = new Set(selected)
  const selectedTotalCents = candidates
    .filter((candidate) => selectedSet.has(candidate.orderNo))
    .reduce((sum, candidate) => sum + (candidate.amountCents ?? 0), 0)
  const differenceCents =
    flowAmountCents === undefined ? null : selectedTotalCents - flowAmountCents
  const showReason = requireReasonOnDiff && differenceCents !== null && differenceCents !== 0
  const reasonMissing = showReason && reason.trim() === ''
  const disabled = busy || selected.length === 0 || reasonMissing

  const toggle = (orderNo: string): void => {
    setSelected((previous) =>
      previous.includes(orderNo)
        ? previous.filter((item) => item !== orderNo)
        : [...previous, orderNo],
    )
  }

  const confirm = (): void => {
    if (disabled) return
    const orderNos = [...selected].sort((a, b) => a.localeCompare(b))
    const differenceReason = showReason ? reason.trim() : ''
    onConfirm({ orderNos, differenceReason })
  }

  return (
    <div className="pr-drawer-backdrop" onClick={onClose}>
      <aside
        className="pr-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="pr-drawer-head">
          <h3>{title}</h3>
          <button type="button" aria-label="关闭" onClick={onClose}>
            ×
          </button>
        </header>
        <div className="pr-drawer-body">
          <input
            className="pr-candidate-search"
            aria-label="搜索候选订单"
            placeholder="搜索订单号 / 标题 / 店铺"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
          />
          <div className="pr-candidate-list">
            {filtered.length === 0 ? (
              <p className="empty-hint">暂无候选订单</p>
            ) : (
              filtered.map((candidate) => (
                <label key={candidate.orderNo} className="pr-candidate">
                  <input
                    type="checkbox"
                    checked={selectedSet.has(candidate.orderNo)}
                    onChange={() => toggle(candidate.orderNo)}
                  />
                  <span className="mono">{candidate.orderNo}</span>
                  <span className="pr-candidate-title">{candidate.title || '—'}</span>
                  <span>{candidate.paidTime ?? '—'}</span>
                  <span className="num">{money(candidate.amountCents)}</span>
                  <span>{candidate.storeLabels.join('、') || '—'}</span>
                </label>
              ))
            )}
          </div>
          {flowAmountCents !== undefined && differenceCents !== null && (
            <div className="pr-drawer-summary">
              <p>
                勾选合计 <strong>{money(selectedTotalCents)}</strong>
              </p>
              <p>
                流水金额 <strong>{money(flowAmountCents)}</strong>
              </p>
              <p>
                差额{' '}
                <strong className={differenceCents !== 0 ? 'pr-diff' : ''}>
                  {signedMoney(differenceCents)}
                </strong>
              </p>
            </div>
          )}
          {showReason && (
            <label className="pr-field pr-reason-field">
              差额原因
              <textarea
                aria-label="差额原因"
                rows={2}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            </label>
          )}
          {error && (
            <p className="pr-drawer-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <footer className="pr-drawer-foot">
          <button type="button" onClick={onClose}>
            取消
          </button>
          <button type="button" className="pr-primary" disabled={disabled} onClick={confirm}>
            确认匹配
          </button>
        </footer>
      </aside>
    </div>
  )
}
