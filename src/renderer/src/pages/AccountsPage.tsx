import { Fragment, useEffect, useRef, useState, type FormEvent, type JSX } from 'react'
import type { Account, LoginStatus } from '../../../core/accounts/accounts'
import type { Category } from '../../../core/accounts/categories'
import type {
  LoginBatchResult,
  LoginCheckOutcome,
  LoginCheckProgress,
  LoginCheckResult,
} from '../../../core/accounts/loginService'
import { WPS_ACCOUNT_ID, WPS_CATEGORY_ID } from '../../../core/accounts/wpsConstants'
import Modal from '../components/Modal'

const LOGIN_STATUS_LABELS: Record<LoginStatus, string> = {
  pending_login: '待登录',
  ready: '已就绪',
  expired: '登录失效',
}

const LOGIN_CHECK_OUTCOME_LABELS: Record<LoginCheckOutcome, string> = {
  already_logged_in: '在线',
  auto_login_success: '自动重登成功',
  manual_login_required: '需人工登录',
  profile_missing: '环境未初始化',
  not_configured: '未配置登录页',
}

const LOGIN_CHECK_OUTCOME_ORDER: LoginCheckOutcome[] = [
  'already_logged_in',
  'auto_login_success',
  'manual_login_required',
  'profile_missing',
  'not_configured',
]

function formatBatchNotice(batch: LoginBatchResult, accounts: Account[]): string[] {
  const counts = new Map<LoginCheckOutcome, number>()
  for (const result of batch.results) {
    counts.set(result.outcome, (counts.get(result.outcome) ?? 0) + 1)
  }
  const parts: string[] = []
  for (const outcome of LOGIN_CHECK_OUTCOME_ORDER) {
    const count = counts.get(outcome) ?? 0
    if (count > 0) parts.push(`${count} 个${LOGIN_CHECK_OUTCOME_LABELS[outcome]}`)
  }
  if (batch.errors.length > 0) parts.push(`${batch.errors.length} 个检测失败`)

  const accountNameById = new Map(accounts.map((account) => [account.id, account.name]))
  const issues: string[] = []
  for (const result of batch.results) {
    if (result.outcome === 'already_logged_in' || result.outcome === 'auto_login_success') continue
    const accountName = accountNameById.get(result.accountId) ?? result.accountId
    issues.push(`${accountName}：${result.message || LOGIN_CHECK_OUTCOME_LABELS[result.outcome]}`)
  }
  for (const error of batch.errors) {
    issues.push(`${error.accountName}：检测失败：${error.message}`)
  }
  return [`检测完成：${parts.join('，')}`, ...issues]
}

function formatSingleNotice(account: Account, result: LoginCheckResult): string {
  const label = LOGIN_CHECK_OUTCOME_LABELS[result.outcome]
  return `${account.name}：${label}${result.message ? `（${result.message}）` : ''}`
}

type AccountModal =
  | { kind: 'add-category' }
  | { kind: 'delete-category'; category: Category }
  | { kind: 'create-account'; categoryName: string }
  | { kind: 'edit-account'; account: Account }
  | { kind: 'wps-spreadsheets'; account: Account }

interface WpsSpreadsheetDraft {
  id?: string
  storeAccountId: string
  url: string
  remark: string
}

export default function AccountsPage(): JSX.Element {
  const [categories, setCategories] = useState<Category[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])
  const [activeCategoryId, setActiveCategoryId] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [modal, setModal] = useState<AccountModal | null>(null)
  const [newCategoryName, setNewCategoryName] = useState('')
  const [name, setName] = useState('')
  const [editName, setEditName] = useState('')
  const [editDefaultLoginUrl, setEditDefaultLoginUrl] = useState('')
  const [wpsRows, setWpsRows] = useState<WpsSpreadsheetDraft[]>([])
  const [wpsLoading, setWpsLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [checkProgress, setCheckProgress] = useState<LoginCheckProgress | null>(null)
  const [noticeLines, setNoticeLines] = useState<string[]>([])
  const busyRef = useRef(false)
  const mountedRef = useRef(true)
  const batchRunningRef = useRef(false)

  const reload = async (preferredCategoryId?: string): Promise<void> => {
    const [cats, accts] = await Promise.all([
      window.workbench.categories.list(),
      window.workbench.accounts.list(),
    ])
    if (!mountedRef.current) return
    setCategories(cats)
    setAccounts(accts)
    setActiveCategoryId((current) => {
      const candidate = preferredCategoryId ?? current
      return candidate && cats.some((category) => category.id === candidate)
        ? candidate
        : (cats[0]?.id ?? '')
    })
  }

  const runAction = async (action: () => Promise<void>): Promise<void> => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (err) {
      if (mountedRef.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      busyRef.current = false
      if (mountedRef.current) setBusy(false)
    }
  }

  useEffect(() => {
    mountedRef.current = true
    void reload().catch((err: unknown) => {
      if (mountedRef.current) setError(err instanceof Error ? err.message : String(err))
    })
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    const unsubscribe = window.workbench.accounts.onLoginCheckProgress((progress) => {
      if (mountedRef.current && batchRunningRef.current) setCheckProgress(progress)
    })
    return () => { unsubscribe?.() }
  }, [])

  const openModal = (next: AccountModal): void => {
    setError(null)
    setModal(next)
  }

  const closeModal = (): void => {
    if (busyRef.current) return
    setModal(null)
    setError(null)
    setNewCategoryName('')
    setName('')
  }

  const selectCategory = (id: string): void => {
    setActiveCategoryId(id)
    setError(null)
  }

  const handleAddCategory = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const cleanName = newCategoryName.trim()
    if (!cleanName) return
    await runAction(async () => {
      const created = await window.workbench.categories.create({ name: cleanName })
      if (!mountedRef.current) return
      setModal(null)
      setNewCategoryName('')
      await reload(created.id)
    })
  }

  const handleDeleteCategory = async (category: Category): Promise<void> => {
    await runAction(async () => {
      await window.workbench.categories.remove(category.id)
      if (!mountedRef.current) return
      setModal(null)
      await reload(activeCategoryId)
    })
  }

  const handleCreate = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const cleanName = name.trim()
    const categoryId = activeCategoryId
    if (!cleanName || !categoryId) return
    await runAction(async () => {
      await window.workbench.accounts.create({ categoryId, name: cleanName })
      if (!mountedRef.current) return
      setModal(null)
      setName('')
      await reload(categoryId)
    })
  }

  const handleSaveEdit = async (event: FormEvent<HTMLFormElement>, account: Account): Promise<void> => {
    event.preventDefault()
    const cleanName = editName.trim()
    const cleanUrl = editDefaultLoginUrl.trim()
    if (!cleanName) return
    const category = categories.find((item) => item.id === account.categoryId)
    await runAction(async () => {
      if (cleanName !== account.name) await window.workbench.accounts.rename(account.id, cleanName)
      if (!category?.isBuiltin && cleanUrl !== account.defaultLoginUrl) {
        await window.workbench.accounts.setDefaultLoginUrl(account.id, cleanUrl)
      }
      if (!mountedRef.current) return
      setModal(null)
      await reload(activeCategoryId)
    })
  }

  const handleRemove = async (account: Account): Promise<void> => {
    if (!window.confirm(`确定删除账号「${account.name}」及其 EGO profile 吗？\n该 profile 的窗口将关闭，其浏览数据将被删除。`)) return
    await runAction(async () => {
      await window.workbench.accounts.remove(account.id)
      if (!mountedRef.current) return
      await reload(activeCategoryId)
    })
  }

  const handleCheckAll = async (): Promise<void> => {
    setNoticeLines([])
    batchRunningRef.current = true
    setCheckProgress({ index: 0, total: accounts.length, accountId: '', accountName: '' })
    try {
      const batch = await window.workbench.accounts.checkAllLoginStatus()
      if (!mountedRef.current) return
      const statusById = new Map(batch.results.map((result) => [result.accountId, result.status]))
      setAccounts((current) =>
        current.map((account) => {
          const nextStatus = statusById.get(account.id)
          return nextStatus ? { ...account, loginStatus: nextStatus } : account
        }),
      )
      await reload(activeCategoryId)
      if (!mountedRef.current) return
      setNoticeLines(formatBatchNotice(batch, accounts))
    } finally {
      batchRunningRef.current = false
      if (mountedRef.current) setCheckProgress(null)
    }
  }

  const handleCheckOne = async (account: Account): Promise<void> => {
    setCheckProgress(null)
    setNoticeLines([])
    const result = await window.workbench.accounts.checkLoginStatus(account.id)
    await reload(activeCategoryId)
    if (!mountedRef.current) return
    setNoticeLines([formatSingleNotice(account, result)])
  }

  const openWpsModal = async (account: Account): Promise<void> => {
    setError(null)
    setWpsRows([])
    setModal({ kind: 'wps-spreadsheets', account })
    setWpsLoading(true)
    try {
      const rows = await window.workbench.wpsSpreadsheets.list({ accountId: account.id })
      if (!mountedRef.current) return
      setWpsRows(rows.map((row) => ({ id: row.id, storeAccountId: row.storeAccountId, url: row.url, remark: row.remark ?? '' })))
    } catch (err) {
      if (mountedRef.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (mountedRef.current) setWpsLoading(false)
    }
  }

  const handleSaveWps = async (event: FormEvent<HTMLFormElement>, account: Account): Promise<void> => {
    event.preventDefault()
    await runAction(async () => {
      await window.workbench.wpsSpreadsheets.replaceForAccount(
        account.id,
        wpsRows.map((row) => ({
          ...(row.id ? { id: row.id } : {}),
          storeAccountId: row.storeAccountId,
          url: row.url,
          remark: row.remark,
        })),
      )
      if (!mountedRef.current) return
      setModal(null)
      setWpsRows([])
      await reload(activeCategoryId)
    })
  }

  const activeCategory = categories.find((category) => category.id === activeCategoryId)
  const isWpsCategory =
    activeCategory?.id === WPS_CATEGORY_ID || activeCategory?.name === 'WPS'
  const filteredAccounts = accounts.filter((account) => account.categoryId === activeCategoryId)
  const storeCategory = categories.find(
    (category) => category.id === 'builtin-category-store' || category.name === '店铺账号',
  )
  const storeAccounts = storeCategory
    ? accounts.filter((account) => account.categoryId === storeCategory.id)
    : []
  const editCategory =
    modal?.kind === 'edit-account'
      ? categories.find((category) => category.id === modal.account.categoryId)
      : undefined
  const editIsBuiltinCategory = editCategory?.isBuiltin === true

  return (
    <section className="accounts-page">
      {error && !modal && <div className="error-banner" role="alert">{error}</div>}
      {noticeLines.length > 0 && (
        <div className="notice-banner" role="status">
          <p>{noticeLines[0]}</p>
          {noticeLines.length > 1 && (
            <ul>
              {noticeLines.slice(1).map((line, index) => (
                <li key={`${index}-${line}`}>{line}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      <nav className="category-nav" aria-label="账号分类">
        <div className="category-tabs">
          {categories.map((category) => {
            const isActive = category.id === activeCategoryId
            return (
              <div className="category-tab-wrap" key={category.id}>
                <button
                  type="button"
                  className={isActive ? 'category-tab active' : 'category-tab'}
                  aria-current={isActive ? 'page' : undefined}
                  disabled={busy}
                  onClick={() => selectCategory(category.id)}
                >
                  {category.name}
                </button>
                {!category.isBuiltin && (
                  <button
                    type="button"
                    className="category-delete-button"
                    aria-label={`删除分类 ${category.name}`}
                    title="删除自建分类"
                    disabled={busy}
                    onClick={() => openModal({ kind: 'delete-category', category })}
                  >×</button>
                )}
              </div>
            )
          })}
        </div>
        <button
          type="button"
          className="category-add-button"
          disabled={busy}
          onClick={() => {
            setNewCategoryName('')
            openModal({ kind: 'add-category' })
          }}
        >＋ 新增分类</button>
      </nav>

      <section className="card">
        <div className="accounts-header">
          <div className="account-heading">
            <h2>账号列表</h2>
            {activeCategory && <span className="current-category">当前分类：{activeCategory.name}</span>}
          </div>
          <div className="toolbar">
            {checkProgress && (
              <span className="login-check-progress" aria-live="polite">
                {checkProgress.index > 0
                  ? `正在检测 ${checkProgress.index}/${checkProgress.total}：${checkProgress.accountName}`
                  : '正在检测…'}
              </span>
            )}
            <button
              type="button"
              className="check-all-login-button"
              disabled={busy || accounts.length === 0}
              onClick={() => void runAction(handleCheckAll)}
            >{checkProgress ? '检测中…' : '一键检测状态'}</button>
            {!isWpsCategory && (
              <button
                type="button"
                className="primary-button"
                disabled={busy || !activeCategory}
                onClick={() => {
                  setName('')
                  openModal({ kind: 'create-account', categoryName: activeCategory?.name ?? '' })
                }}
              >新增账号</button>
            )}
          </div>
        </div>

        {categories.length === 0 && (
          <p className="empty-hint">暂无分类，请先点击顶部“新增分类”。</p>
        )}

        {activeCategory && (
          <>
            <div className="table-scroll">
              <table className="data-table accounts-table">
                <thead>
                  <tr><th>名称</th><th>分类</th><th>默认登录页</th><th>登录状态</th><th>环境目录名</th><th>操作</th></tr>
                </thead>
                <tbody>
                  {filteredAccounts.map((account) => (
                    <Fragment key={account.id}>
                      <tr>
                        <td>{account.name}</td>
                        <td>{activeCategory.name}</td>
                        <td className={account.defaultLoginUrl ? 'login-url-cell' : 'login-url-cell unset'} title={account.defaultLoginUrl || undefined}>
                          {account.defaultLoginUrl || '未设置'}
                        </td>
                        <td><span className={`badge status-${account.loginStatus}`}>{LOGIN_STATUS_LABELS[account.loginStatus] ?? account.loginStatus}</span></td>
                        <td><code>{account.profileDirName}</code></td>
                        <td className="row-actions">
                          {account.id !== WPS_ACCOUNT_ID && (
                            <button type="button" disabled={busy} onClick={() => {
                              setEditName(account.name)
                              setEditDefaultLoginUrl(account.defaultLoginUrl)
                              openModal({ kind: 'edit-account', account })
                            }}>编辑</button>
                          )}
                          <button type="button" disabled={busy} onClick={() => void runAction(() => window.workbench.accounts.openEnv(account.id))}>打开环境</button>
                          <button type="button" disabled={busy} onClick={() => void runAction(() => handleCheckOne(account))}>检测状态</button>
                          {account.id === WPS_ACCOUNT_ID && (
                            <button type="button" disabled={busy} onClick={() => void openWpsModal(account)}>管理在线表格</button>
                          )}
                          {account.id !== WPS_ACCOUNT_ID && (
                            <button type="button" disabled={busy} onClick={() => void handleRemove(account)}>删除</button>
                          )}
                        </td>
                      </tr>
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
            {filteredAccounts.length === 0 && <p className="empty-hint">暂无账号</p>}
          </>
        )}
      </section>

      {modal?.kind === 'add-category' && (
        <Modal title="新增分类" onClose={closeModal} closeDisabled={busy}>
          {error && <div className="error-banner" role="alert">{error}</div>}
          <form className="modal-form" aria-label="新增分类" onSubmit={(e) => void handleAddCategory(e)}>
            <div className="form-row">
              <label htmlFor="new-category-name">分类名称</label>
              <input
                id="new-category-name"
                autoFocus
                required
                disabled={busy}
                placeholder="输入分类名称"
                value={newCategoryName}
                onChange={(e) => setNewCategoryName(e.target.value)}
              />
            </div>
            <div className="modal-actions">
              <button type="button" disabled={busy} onClick={closeModal}>取消</button>
              <button type="submit" disabled={busy || !newCategoryName.trim()}>{busy ? '添加中…' : '添加'}</button>
            </div>
          </form>
        </Modal>
      )}

      {modal?.kind === 'delete-category' && (
        <Modal title="删除分类" onClose={closeModal} closeDisabled={busy}>
          {error && <div className="error-banner" role="alert">{error}</div>}
          <p className="confirm-message">确定删除分类「{modal.category.name}」吗？</p>
          <p className="form-hint">删除后无法恢复；不会影响其他分类及其账号。若该分类仍有账号、关联或绑定，将拒绝删除。</p>
          <div className="modal-actions">
            <button type="button" disabled={busy} onClick={closeModal}>取消</button>
            <button type="button" className="danger-action" disabled={busy} onClick={() => void handleDeleteCategory(modal.category)}>
              {busy ? '删除中…' : '删除'}
            </button>
          </div>
        </Modal>
      )}

      {modal?.kind === 'create-account' && activeCategory && (
        <Modal title={`新增账号 · ${modal.categoryName}`} onClose={closeModal} closeDisabled={busy}>
          {error && <div className="error-banner" role="alert">{error}</div>}
          <form className="modal-form" aria-label="新增账号" onSubmit={(e) => void handleCreate(e)}>
            <div className="form-row">
              <label htmlFor="new-account-name">名称</label>
              <input id="new-account-name" autoFocus required disabled={busy} value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <p className="form-hint">账号将创建在当前分类“{activeCategory.name}”下。</p>
            <div className="modal-actions">
              <button type="button" disabled={busy} onClick={closeModal}>取消</button>
              <button type="submit" disabled={busy || !name.trim()}>{busy ? '保存中…' : '保存'}</button>
            </div>
          </form>
        </Modal>
      )}

      {modal?.kind === 'wps-spreadsheets' && (
        <Modal
          title="WPS 在线表格"
          className="wps-spreadsheet-modal-dialog"
          onClose={closeModal}
          closeDisabled={busy || wpsLoading}
        >
          {error && <div className="error-banner" role="alert">{error}</div>}
          <form
            className="modal-form wps-spreadsheet-form"
            aria-label="WPS 在线表格"
            onSubmit={(e) => void handleSaveWps(e, modal.account)}
          >
            <div className="wps-spreadsheet-body">
              <p className="form-hint">所有在线表格共用内置 WPS 环境的登录状态，每份表格对应一个店铺账号。</p>
              {storeAccounts.length === 0 && (
                <p className="form-hint">请先在店铺账号分类中创建店铺账号</p>
              )}
              {wpsLoading ? (
                <p className="empty-hint">加载中…</p>
              ) : (
                <>
                  {wpsRows.length > 0 && (
                    <div className="wps-spreadsheet-row-header" aria-hidden="true">
                      <span>在线表格链接</span>
                      <span>对应店铺</span>
                      <span>备注</span>
                      <span>操作</span>
                    </div>
                  )}
                  {wpsRows.map((row, index) => (
                    <div className="wps-spreadsheet-row" key={row.id ?? `new-${index}`}>
                      <input
                        aria-label={`在线表格链接 ${index + 1}`}
                        type="text"
                        inputMode="url"
                        placeholder="https://www.kdocs.cn/l/…"
                        disabled={busy}
                        value={row.url}
                        onChange={(event) =>
                          setWpsRows((current) =>
                            current.map((item, i) => (i === index ? { ...item, url: event.target.value } : item)),
                          )
                        }
                      />
                      <select
                        aria-label={`对应店铺 ${index + 1}`}
                        disabled={busy}
                        value={row.storeAccountId}
                        onChange={(event) =>
                          setWpsRows((current) =>
                            current.map((item, i) =>
                              i === index ? { ...item, storeAccountId: event.target.value } : item,
                            ),
                          )
                        }
                      >
                        <option value="">选择店铺</option>
                        {storeAccounts.map((store) => (
                          <option key={store.id} value={store.id}>{store.name}</option>
                        ))}
                      </select>
                      <input
                        aria-label={`备注 ${index + 1}`}
                        type="text"
                        placeholder="可选备注"
                        disabled={busy}
                        value={row.remark}
                        onChange={(event) =>
                          setWpsRows((current) =>
                            current.map((item, i) => (i === index ? { ...item, remark: event.target.value } : item)),
                          )
                        }
                      />
                      <button
                        type="button"
                        aria-label={`删除在线表格 ${index + 1}`}
                        disabled={busy}
                        onClick={() => setWpsRows((current) => current.filter((_, i) => i !== index))}
                      >删除</button>
                    </div>
                  ))}
                  {wpsRows.length === 0 && <p className="empty-hint">暂未绑定在线表格</p>}
                </>
              )}
            </div>
            <div className="wps-spreadsheet-footer">
              <button
                type="button"
                disabled={busy || wpsLoading || storeAccounts.length === 0}
                onClick={() => setWpsRows((current) => [...current, { storeAccountId: '', url: '', remark: '' }])}
              >＋ 新增在线表格</button>
              <div className="wps-spreadsheet-footer-actions">
                <button type="button" disabled={busy} onClick={closeModal}>取消</button>
                <button type="submit" disabled={busy || wpsLoading}>保存</button>
              </div>
            </div>
          </form>
        </Modal>
      )}

      {modal?.kind === 'edit-account' && (
        <Modal title="编辑账号" onClose={closeModal} closeDisabled={busy}>
          {error && <div className="error-banner" role="alert">{error}</div>}
          <form className="modal-form" aria-label="编辑账号" onSubmit={(e) => void handleSaveEdit(e, modal.account)}>
            <div className="form-row">
              <label htmlFor={`edit-account-name-${modal.account.id}`}>名称</label>
              <input
                id={`edit-account-name-${modal.account.id}`}
                autoFocus
                required
                disabled={busy}
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
              />
            </div>
            {editIsBuiltinCategory ? (
              <p className="form-hint">默认登录页（内置）：{modal.account.defaultLoginUrl || '未设置'}</p>
            ) : (
              <>
                <div className="form-row login-url-input">
                  <label htmlFor={`edit-account-url-${modal.account.id}`}>默认登录页</label>
                  <input
                    id={`edit-account-url-${modal.account.id}`}
                    type="text"
                    inputMode="url"
                    placeholder="https://…（留空则打开空白页）"
                    disabled={busy}
                    value={editDefaultLoginUrl}
                    onChange={(e) => setEditDefaultLoginUrl(e.target.value)}
                  />
                </div>
                <p className="form-hint">点击“打开环境”时优先打开此登录页，仅支持 http:// 或 https:// 地址。</p>
              </>
            )}
            <p className="form-hint">自动登录使用 EGO 内置密码管理工具，请确保每个环境只保存该账号在本站点的密码。</p>
            <div className="modal-actions">
              <button type="button" disabled={busy} onClick={closeModal}>取消</button>
              <button type="submit" disabled={busy || !editName.trim()}>保存</button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  )
}
