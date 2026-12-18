import { useEffect, useState, type JSX } from 'react'
import { APP_INFO } from '../../core/info'
import AccountsPage from './pages/AccountsPage'

type NavKey = 'accounts' | 'collection' | 'data' | 'statistics'

const NAV_ITEMS: ReadonlyArray<{ key: NavKey; label: string }> = [
  { key: 'accounts', label: '账号管理' },
  { key: 'collection', label: '采集管理' },
  { key: 'data', label: '数据管理' },
  { key: 'statistics', label: '财务统计' },
]

export function App(): JSX.Element {
  const [active, setActive] = useState<NavKey>('accounts')
  const [profileRoot, setProfileRoot] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    window.workbench.settings
      .getProfileRoot()
      .then((root) => {
        if (!cancelled) setProfileRoot(root)
      })
      .catch(() => {
        if (!cancelled) setProfileRoot(null)
      })
    return () => {
      cancelled = true
    }
  }, [])

  return (
    <div className="app-shell sidebar-layout">
      <nav className="sidebar" aria-label="主导航">
        <div className="sidebar-title">{APP_INFO.name}</div>
        {NAV_ITEMS.map((item) => {
          const isActive = active === item.key
          return (
            <button
              key={item.key}
              type="button"
              className={isActive ? 'nav-item active' : 'nav-item'}
              aria-current={isActive ? 'page' : undefined}
              onClick={() => setActive(item.key)}
            >
              {item.label}
            </button>
          )
        })}
        <div className="sidebar-footer">
          {`环境根目录：${profileRoot ?? '加载中…'}`}
        </div>
      </nav>
      <main className="app-main">
        {active === 'accounts' && <AccountsPage />}
        {active === 'collection' && (
          <div className="placeholder">
            <h2>采集管理</h2>
            <p>开发中</p>
          </div>
        )}
        {active === 'data' && (
          <div className="placeholder">
            <h2>数据管理</h2>
            <p>开发中</p>
          </div>
        )}
        {active === 'statistics' && (
          <div className="placeholder">
            <h2>财务统计</h2>
            <p>开发中</p>
          </div>
        )}
      </main>
    </div>
  )
}
