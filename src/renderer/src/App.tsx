import type { JSX } from 'react'
import { APP_INFO } from '../../core/info'

export function App(): JSX.Element {
  return (
    <main>
      <h1>{APP_INFO.name}</h1>
    </main>
  )
}
