import type { JSX } from 'react'
import { APP_INFO } from '../../core/info'

export function App(): JSX.Element {
  return (
    <div className="app-shell">
      <h1>{APP_INFO.name}</h1>
      <p>M2 改版中</p>
    </div>
  )
}
