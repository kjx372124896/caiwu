import { useEffect, useMemo, useState, type FormEvent, type JSX } from 'react'
import type { Account } from '../../../core/accounts/service'
import type { ProcurementLink, Store } from '../../../core/records/service'

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export default function RecordsPage(): JSX.Element {
  const [accounts, setAccounts] = useState<Account[]>([])
  const [stores, setStores] = useState<Store[]>([])
  const [procurements, setProcurements] = useState<ProcurementLink[]>([])
  const [operators, setOperators] = useState<{ id: string; name: string }[]>([])
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const [storeName, setStoreName] = useState('')
  const [storeAccountId, setStoreAccountId] = useState('')
  const [storeJstAccountId, setStoreJstAccountId] = useState('')
  const [submittingStore, setSubmittingStore] = useState(false)

  const [storeAlipayNames, setStoreAlipayNames] = useState<Record<string, string>>({})
  const [alipayBusyId, setAlipayBusyId] = useState<string | null>(null)

  const [procAccountId, setProcAccountId] = useState('')
  const [procAlipayName, setProcAlipayName] = useState('')
  const [procAccount1688Name, setProcAccount1688Name] = useState('')
  const [procStoreIds, setProcStoreIds] = useState<string[]>([])
  const [submittingProcurement, setSubmittingProcurement] = useState(false)

  const [operatorName, setOperatorName] = useState('')
  const [submittingOperator, setSubmittingOperator] = useState(false)

  useEffect(() => {
    let cancelled = false
    const load = async (): Promise<void> => {
      try {
        const [accountList, storeList, procurementList, operatorList] = await Promise.all([
          window.workbench.accounts.list(),
          window.workbench.records.listStores(),
          window.workbench.records.listProcurementAlipays(),
          window.workbench.records.listOperators()
        ])
        if (cancelled) return
        setAccounts(accountList)
        setStores(storeList)
        setProcurements(procurementList)
        setOperators(operatorList)
      } catch (e) {
        if (!cancelled) setError(errorMessage(e))
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [])

  const storeAccounts = useMemo(() => accounts.filter((a) => a.type === 'store'), [accounts])
  const jstAccounts = useMemo(() => accounts.filter((a) => a.type === 'jst'), [accounts])
  const procurementAccounts = useMemo(
    () => accounts.filter((a) => a.type === 'procurement'),
    [accounts]
  )
  const accountNames = useMemo(() => new Map(accounts.map((a) => [a.id, a.name])), [accounts])
  const storeNames = useMemo(() => new Map(stores.map((s) => [s.id, s.name])), [stores])

  const accountLabel = (id: string): string => accountNames.get(id) ?? id
  const storeLabel = (id: string): string => storeNames.get(id) ?? id

  const onCreateStore = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (submittingStore) return
    setSubmittingStore(true)
    setError(null)
    setNotice(null)
    try {
      await window.workbench.records.createStore({
        name: storeName.trim(),
        storeAccountId,
        jstAccountId: storeJstAccountId || null
      })
      const updated = await window.workbench.records.listStores()
      setStores(updated)
      setStoreName('')
      setStoreAccountId('')
      setStoreJstAccountId('')
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setSubmittingStore(false)
    }
  }

  const onCreateStoreAlipay = async (store: Store): Promise<void> => {
    if (alipayBusyId) return
    const name = (storeAlipayNames[store.id] ?? '').trim()
    setAlipayBusyId(store.id)
    setError(null)
    setNotice(null)
    try {
      await window.workbench.records.createStoreAlipay({ storeId: store.id, name })
      const updated = await window.workbench.records.listStores()
      setStores(updated)
      setStoreAlipayNames((prev) => ({ ...prev, [store.id]: '' }))
      setNotice(`已为店铺「${store.name}」创建支付宝：${name}`)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setAlipayBusyId(null)
    }
  }

  const toggleProcStore = (storeId: string): void => {
    setProcStoreIds((prev) =>
      prev.includes(storeId) ? prev.filter((id) => id !== storeId) : [...prev, storeId]
    )
  }

  const onCreateProcurement = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (submittingProcurement) return
    setSubmittingProcurement(true)
    setError(null)
    setNotice(null)
    try {
      await window.workbench.records.createProcurement({
        accountId: procAccountId,
        alipayName: procAlipayName.trim(),
        account1688Name: procAccount1688Name.trim(),
        storeIds: procStoreIds
      })
      const updated = await window.workbench.records.listProcurementAlipays()
      setProcurements(updated)
      setProcAccountId('')
      setProcAlipayName('')
      setProcAccount1688Name('')
      setProcStoreIds([])
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setSubmittingProcurement(false)
    }
  }

  const onCreateOperator = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (submittingOperator) return
    setSubmittingOperator(true)
    setError(null)
    setNotice(null)
    try {
      await window.workbench.records.createOperator(operatorName.trim())
      const updated = await window.workbench.records.listOperators()
      setOperators(updated)
      setOperatorName('')
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setSubmittingOperator(false)
    }
  }

  return (
    <section className="records-page page">
      {error && <div className="error-banner">{error}</div>}
      {notice && <div className="notice-banner">{notice}</div>}

      <div className="panel">
        <h2>店铺</h2>
        {stores.length === 0 ? (
          <div className="empty-hint">暂无店铺</div>
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <th>店铺名称</th>
                <th>店铺账号</th>
                <th>所属聚水潭账号</th>
                <th>店铺支付宝</th>
              </tr>
            </thead>
            <tbody>
              {stores.map((store) => (
                <tr key={store.id}>
                  <td>{store.name}</td>
                  <td>{accountLabel(store.storeAccountId)}</td>
                  <td>{store.jstAccountId ? accountLabel(store.jstAccountId) : '不指定'}</td>
                  <td className="inline-actions">
                    <input
                      aria-label={`${store.name} 的店铺支付宝名称`}
                      placeholder="店铺支付宝名称"
                      value={storeAlipayNames[store.id] ?? ''}
                      onChange={(e) =>
                        setStoreAlipayNames((prev) => ({ ...prev, [store.id]: e.target.value }))
                      }
                    />
                    <button
                      type="button"
                      disabled={alipayBusyId === store.id}
                      onClick={() => void onCreateStoreAlipay(store)}
                    >
                      创建店铺支付宝
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <form className="account-form" onSubmit={(e) => void onCreateStore(e)}>
          <label>
            名称
            <input
              value={storeName}
              onChange={(e) => setStoreName(e.target.value)}
              placeholder="如：联调店"
            />
          </label>
          <label>
            店铺账号
            <select value={storeAccountId} onChange={(e) => setStoreAccountId(e.target.value)}>
              <option value="">请选择店铺账号</option>
              {storeAccounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            所属聚水潭账号
            <select
              value={storeJstAccountId}
              onChange={(e) => setStoreJstAccountId(e.target.value)}
            >
              <option value="">不指定</option>
              {jstAccounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" disabled={submittingStore}>
            新建店铺
          </button>
        </form>
      </div>

      <div className="panel">
        <h2>采购</h2>
        {procurements.length === 0 ? (
          <div className="empty-hint">暂无采购支付宝</div>
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <th>采购支付宝名称</th>
                <th>1688 账号名</th>
                <th>共用店铺</th>
              </tr>
            </thead>
            <tbody>
              {procurements.map((procurement) => (
                <tr key={procurement.alipayAccountId}>
                  <td>{procurement.alipayName}</td>
                  <td>{procurement.account1688.name}</td>
                  <td>
                    {procurement.storeIds.length === 0
                      ? '—'
                      : procurement.storeIds.map(storeLabel).join('、')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <form className="account-form wrap" onSubmit={(e) => void onCreateProcurement(e)}>
          <label>
            采购账号
            <select value={procAccountId} onChange={(e) => setProcAccountId(e.target.value)}>
              <option value="">请选择采购账号</option>
              {procurementAccounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            采购支付宝名称
            <input value={procAlipayName} onChange={(e) => setProcAlipayName(e.target.value)} />
          </label>
          <label>
            1688 账号名
            <input
              value={procAccount1688Name}
              onChange={(e) => setProcAccount1688Name(e.target.value)}
            />
          </label>
          <div className="checkbox-group">
            <span className="checkbox-group-label">共用店铺</span>
            {stores.length === 0 && <span className="empty-hint">暂无店铺</span>}
            {stores.map((store) => (
              <label className="checkbox-label" key={store.id}>
                <input
                  type="checkbox"
                  checked={procStoreIds.includes(store.id)}
                  onChange={() => toggleProcStore(store.id)}
                />
                {store.name}
              </label>
            ))}
          </div>
          <button type="submit" disabled={submittingProcurement}>
            新建采购支付宝
          </button>
        </form>
      </div>

      <div className="panel">
        <h2>运营</h2>
        {operators.length === 0 ? (
          <div className="empty-hint">暂无运营</div>
        ) : (
          <ul className="plain-list">
            {operators.map((operator) => (
              <li key={operator.id}>{operator.name}</li>
            ))}
          </ul>
        )}
        <form className="account-form" onSubmit={(e) => void onCreateOperator(e)}>
          <label>
            运营名称
            <input
              value={operatorName}
              onChange={(e) => setOperatorName(e.target.value)}
              placeholder="如：小王"
            />
          </label>
          <button type="submit" disabled={submittingOperator}>
            新增
          </button>
        </form>
      </div>
    </section>
  )
}
