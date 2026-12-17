import { useState, type JSX } from 'react'
import { APP_INFO } from '../../core/info'
import AccountsPage from './pages/AccountsPage'
import ImportPage from './pages/ImportPage'
import ReconciliationPage from './pages/ReconciliationPage'
import RecordsPage from './pages/RecordsPage'

const TABS = [
  { id: 'accounts', label: '账号与环境' },
  { id: 'records', label: '档案' },
  { id: 'imports', label: '导入' },
  { id: 'reconciliations', label: '对账' }
] as const

type TabId = (typeof TABS)[number]['id']

export function App(): JSX.Element {
  const [activeTab, setActiveTab] = useState<TabId>('accounts')

  return (
    <div className="app-shell">
      <header className="app-header">
        <h1>{APP_INFO.name}</h1>
        <nav className="app-tabs" aria-label="主导航">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={activeTab === tab.id ? 'tab active' : 'tab'}
              aria-pressed={activeTab === tab.id}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </nav>
      </header>
      <main className="app-main">
        {activeTab === 'accounts' && <AccountsPage />}
        {activeTab === 'records' && <RecordsPage />}
        {activeTab === 'imports' && <ImportPage />}
        {activeTab === 'reconciliations' && <ReconciliationPage />}
      </main>
    </div>
  )
}
