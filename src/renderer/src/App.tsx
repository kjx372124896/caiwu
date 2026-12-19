import { useEffect, useState, type JSX } from 'react'
import { APP_INFO } from '../../core/info'
import type { AuthUser } from '../../shared/serverApi'
import LoginScreen from './components/LoginScreen'
import AccountsPage from './pages/AccountsPage'
import CollectionPage from './pages/CollectionPage'
import DataPage from './pages/DataPage'
import StatisticsPage from './pages/StatisticsPage'

type NavKey = 'accounts' | 'collection' | 'data' | 'statistics'

type AuthState =
  | { status: 'loading' }
  | { status: 'loggedOut'; serverUrl: string }
  | { status: 'loggedIn'; serverUrl: string; user: AuthUser }

const NAV_ITEMS: ReadonlyArray<{ key: NavKey; label: string }> = [
  { key: 'accounts', label: '账号管理' },
  { key: 'collection', label: '采集管理' },
  { key: 'data', label: '数据管理' },
  { key: 'statistics', label: '财务统计' },
]

export function App(): JSX.Element {
  const [active, setActive] = useState<NavKey>('accounts')
  const [profileRoot, setProfileRoot] = useState<string | null>(null)
  const [authState, setAuthState] = useState<AuthState>({ status: 'loading' })

  useEffect(() => {
    let cancelled = false
    window.workbench.auth
      .status()
      .then((status) => {
        if (cancelled) return
        if (status.loggedIn && status.user) {
          setAuthState({ status: 'loggedIn', serverUrl: status.serverUrl, user: status.user })
        } else {
          setAuthState({ status: 'loggedOut', serverUrl: status.serverUrl })
        }
      })
      .catch(() => {
        if (!cancelled) setAuthState({ status: 'loggedOut', serverUrl: '' })
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const unsubscribe = window.workbench.events.onUnauthorized(() => {
      setAuthState((prev) => ({
        status: 'loggedOut',
        serverUrl: prev.status === 'loading' ? '' : prev.serverUrl,
      }))
    })
    return unsubscribe
  }, [])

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

  if (authState.status === 'loading') {
    return (
      <div className="app-shell">
        <main className="app-main">加载中…</main>
      </div>
    )
  }

  if (authState.status === 'loggedOut') {
    return (
      <LoginScreen
        initialServerUrl={authState.serverUrl}
        onLogin={async (input) => {
          const user = await window.workbench.auth.login(input)
          setAuthState({
            status: 'loggedIn',
            serverUrl: input.serverUrl?.trim().replace(/\/+$/, '') ?? authState.serverUrl,
            user,
          })
          return user
        }}
      />
    )
  }

  const currentUser = authState.user

  async function handleLogout(): Promise<void> {
    await window.workbench.auth.logout()
    try {
      const status = await window.workbench.auth.status()
      if (status.loggedIn && status.user) {
        setAuthState({ status: 'loggedIn', serverUrl: status.serverUrl, user: status.user })
      } else {
        setAuthState({ status: 'loggedOut', serverUrl: status.serverUrl })
      }
    } catch {
      setAuthState({
        status: 'loggedOut',
        serverUrl: authState.status === 'loading' ? '' : authState.serverUrl,
      })
    }
  }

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
          <div className="sidebar-user">
            <span>{`当前用户：${currentUser.displayName || currentUser.username}`}</span>
            <button type="button" className="logout-button" onClick={() => void handleLogout()}>
              退出登录
            </button>
          </div>
          <div>{`环境根目录：${profileRoot ?? '加载中…'}`}</div>
        </div>
      </nav>
      <main className="app-main">
        {active === 'accounts' && <AccountsPage />}
        {active === 'collection' && <CollectionPage />}
        {active === 'data' && <DataPage />}
        {active === 'statistics' && <StatisticsPage />}
      </main>
    </div>
  )
}
