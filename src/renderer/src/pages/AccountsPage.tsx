import { useEffect, useMemo, useState, type FormEvent, type JSX } from 'react'
import type { AccountTypeDef } from '../../../core/accounts/registry'
import type { Account, LoginStatus } from '../../../core/accounts/service'

const LOGIN_STATUS_LABELS: Record<LoginStatus, string> = {
  pending_login: '待登录',
  ready: '已就绪',
  expired: '登录失效'
}

function loginStatusLabel(status: string): string {
  return LOGIN_STATUS_LABELS[status as LoginStatus] ?? status
}

export default function AccountsPage(): JSX.Element {
  const [profileRoot, setProfileRoot] = useState<string | null>(null)
  const [accountTypes, setAccountTypes] = useState<AccountTypeDef[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])
  const [type, setType] = useState('')
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    let cancelled = false
    const load = async (): Promise<void> => {
      try {
        const [root, types, list] = await Promise.all([
          window.workbench.settings.getProfileRoot(),
          window.workbench.accountTypes.list(),
          window.workbench.accounts.list(true)
        ])
        if (cancelled) return
        setProfileRoot(root)
        setAccountTypes(types)
        setType((current) => current || (types[0]?.type ?? ''))
        setAccounts(list)
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e))
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [])

  const groups = useMemo(() => {
    const byType = new Map<string, Account[]>()
    for (const account of accounts) {
      const existing = byType.get(account.type)
      if (existing) existing.push(account)
      else byType.set(account.type, [account])
    }
    const ordered: { type: string; label: string; items: Account[] }[] = []
    const seen = new Set<string>()
    for (const def of accountTypes) {
      seen.add(def.type)
      const items = byType.get(def.type)
      if (items) ordered.push({ type: def.type, label: def.label, items })
    }
    for (const [groupType, items] of byType) {
      if (!seen.has(groupType)) ordered.push({ type: groupType, label: groupType, items })
    }
    return ordered
  }, [accounts, accountTypes])

  const onOpenEnv = async (id: string): Promise<void> => {
    setError(null)
    try {
      await window.workbench.accounts.openEnv(id)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const onSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const trimmed = name.trim()
    if (!type || !trimmed || submitting) return
    setSubmitting(true)
    setError(null)
    try {
      await window.workbench.accounts.create({ type, name: trimmed, fields: {} })
      const updated = await window.workbench.accounts.list(true)
      setAccounts(updated)
      setName('')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <section className="accounts-page">
      <div className="env-root">
        <span className="env-root-label">环境根目录</span>
        <span className="env-root-path">{profileRoot ?? '加载中…'}</span>
      </div>

      <form className="account-form" onSubmit={(e) => void onSubmit(e)}>
        <label>
          账号类型
          <select value={type} onChange={(e) => setType(e.target.value)}>
            {accountTypes.map((def) => (
              <option key={def.type} value={def.type}>
                {def.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          名称
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="如：聚水潭一号" />
        </label>
        <button type="submit" disabled={submitting}>
          新增
        </button>
      </form>

      {error && <div className="error-banner">{error}</div>}

      {groups.length === 0 && profileRoot !== null && <div className="empty-hint">暂无账号</div>}

      {groups.map((group) => (
        <div className="account-group" key={group.type}>
          <h2>{group.label}</h2>
          <ul>
            {group.items.map((account) => (
              <li className="account-row" key={account.id}>
                <span className="account-name">{account.name}</span>
                <span className="account-dir">{account.profileDir}</span>
                <span className={`account-status status-${account.loginStatus}`}>
                  {loginStatusLabel(account.loginStatus)}
                </span>
                <button type="button" onClick={() => void onOpenEnv(account.id)}>
                  打开环境
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  )
}
