import { useState, type FormEvent, type JSX } from 'react'
import type { AuthUser } from '../../../shared/serverApi'

export interface LoginScreenProps {
  initialServerUrl: string
  onLogin(input: { serverUrl?: string; username: string; password: string }): Promise<AuthUser>
}

export function LoginScreen({ initialServerUrl, onLogin }: LoginScreenProps): JSX.Element {
  const [serverUrl, setServerUrl] = useState(initialServerUrl)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (submitting) return
    setSubmitting(true)
    setError(null)
    try {
      await onLogin({ serverUrl: serverUrl.trim(), username: username.trim(), password })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="login-screen">
      <section className="card login-card">
        <h1>连接工作台服务端</h1>
        <form className="login-form" onSubmit={(e) => void handleSubmit(e)}>
          <label htmlFor="login-server-url">服务端地址</label>
          <input
            id="login-server-url"
            type="text"
            value={serverUrl}
            onChange={(e) => setServerUrl(e.target.value)}
            placeholder="http://服务器地址:4321"
            autoComplete="url"
          />
          <label htmlFor="login-username">用户名</label>
          <input
            id="login-username"
            type="text"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
          />
          <label htmlFor="login-password">密码</label>
          <input
            id="login-password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
          />
          {error && (
            <div className="error-banner" role="alert">
              {error}
            </div>
          )}
          <button type="submit" className="primary-button" disabled={submitting}>
            {submitting ? '连接中…' : '连接'}
          </button>
        </form>
      </section>
    </div>
  )
}

export default LoginScreen
