import { useEffect, useMemo, useState, type FormEvent, type JSX } from 'react'
import type { Account } from '../../../core/accounts/service'
import { lastMonth } from '../utils'

type ImportKind = 'order' | 'refund'

interface ImportResult {
  inserted: number
  errors: { rowNumber: number; message: string }[]
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export default function ImportPage(): JSX.Element {
  const [accounts, setAccounts] = useState<Account[]>([])
  const [jstAccountId, setJstAccountId] = useState('')
  const [kind, setKind] = useState<ImportKind>('order')
  const [period, setPeriod] = useState(() => lastMonth())
  const [filePath, setFilePath] = useState('')
  const [storeColumn, setStoreColumn] = useState('')
  const [orderNoColumn, setOrderNoColumn] = useState('')
  const [dateColumn, setDateColumn] = useState('')
  const [amountColumn, setAmountColumn] = useState('')
  const [expenseColumn, setExpenseColumn] = useState('')
  const [importing, setImporting] = useState(false)
  const [picking, setPicking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<ImportResult | null>(null)

  useEffect(() => {
    let cancelled = false
    const load = async (): Promise<void> => {
      try {
        const list = await window.workbench.accounts.list()
        if (cancelled) return
        setAccounts(list)
        const firstJst = list.find((account) => account.type === 'jst')
        setJstAccountId((current) => current || (firstJst?.id ?? ''))
      } catch (e) {
        if (!cancelled) setError(errorMessage(e))
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [])

  const jstAccounts = useMemo(() => accounts.filter((a) => a.type === 'jst'), [accounts])

  const onPickFile = async (): Promise<void> => {
    if (picking) return
    setPicking(true)
    setError(null)
    try {
      const picked = await window.workbench.imports.pickFile()
      if (picked !== null) setFilePath(picked)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setPicking(false)
    }
  }

  const onImport = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (importing) return
    const trimmedMapping = {
      storeColumn: storeColumn.trim(),
      orderNoColumn: orderNoColumn.trim(),
      dateColumn: dateColumn.trim(),
      amountColumn: amountColumn.trim(),
      expenseColumn: expenseColumn.trim()
    }
    if (
      !trimmedMapping.storeColumn ||
      !trimmedMapping.orderNoColumn ||
      !trimmedMapping.dateColumn ||
      !trimmedMapping.amountColumn
    ) {
      setError('请填写所有必填的列映射（店铺列、订单号列、日期列、金额列）')
      setResult(null)
      return
    }
    setImporting(true)
    setError(null)
    setResult(null)
    try {
      const { expenseColumn: trimmedExpense, ...requiredMapping } = trimmedMapping
      const imported = await window.workbench.imports.importJstFile({
        filePath: filePath.trim(),
        kind,
        period: period.trim(),
        jstAccountId,
        mapping: {
          ...requiredMapping,
          ...(kind === 'order' && trimmedExpense ? { expenseColumn: trimmedExpense } : {})
        }
      })
      setResult({ inserted: imported.inserted, errors: imported.errors })
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setImporting(false)
    }
  }

  return (
    <section className="import-page page">
      {error && <div className="error-banner">{error}</div>}

      <form className="panel import-form" onSubmit={(e) => void onImport(e)}>
        <h2>导入聚水潭报表</h2>
        <div className="account-form wrap">
          <label>
            聚水潭账号
            <select value={jstAccountId} onChange={(e) => setJstAccountId(e.target.value)}>
              <option value="">请选择聚水潭账号</option>
              {jstAccounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            报表类型
            <select value={kind} onChange={(e) => setKind(e.target.value as ImportKind)}>
              <option value="order">订单明细</option>
              <option value="refund">售后明细</option>
            </select>
          </label>
          <label>
            账期
            <input
              value={period}
              onChange={(e) => setPeriod(e.target.value)}
              placeholder="YYYY-MM"
            />
          </label>
          <label className="grow">
            文件路径
            <input
              value={filePath}
              onChange={(e) => setFilePath(e.target.value)}
              placeholder="选择或粘贴 Excel 文件路径"
            />
          </label>
          <button type="button" disabled={picking} onClick={() => void onPickFile()}>
            选择文件
          </button>
        </div>

        <h3>列映射</h3>
        <div className="account-form wrap">
          <label>
            店铺列
            <input value={storeColumn} onChange={(e) => setStoreColumn(e.target.value)} />
          </label>
          <label>
            订单号列
            <input value={orderNoColumn} onChange={(e) => setOrderNoColumn(e.target.value)} />
          </label>
          <label>
            日期列
            <input value={dateColumn} onChange={(e) => setDateColumn(e.target.value)} />
          </label>
          <label>
            金额列
            <input value={amountColumn} onChange={(e) => setAmountColumn(e.target.value)} />
          </label>
          <label>
            支出列（可空）
            <input value={expenseColumn} onChange={(e) => setExpenseColumn(e.target.value)} />
          </label>
          <button type="submit" disabled={importing}>
            {importing ? '导入中…' : '导入并解析'}
          </button>
        </div>
      </form>

      {result && (
        <div className="panel">
          <h2>导入结果</h2>
          <p className="result-summary">{`成功导入 ${result.inserted} 条`}</p>
          {result.errors.length > 0 && (
            <ul className="error-list">
              {result.errors.map((item, index) => (
                <li key={index}>{`第 ${item.rowNumber} 行：${item.message}`}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  )
}
