import { useEffect, useState, type JSX } from 'react'
import type { UpdateState } from '../../../shared/updates'

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export default function UpdateChecker(): JSX.Element {
  const [state, setState] = useState<UpdateState>({ status: 'idle', currentVersion: '' })
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    window.workbench.updates
      .getState()
      .then((next) => {
        if (!cancelled) setState(next)
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorMessage(err))
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (state.status !== 'checking' && state.status !== 'downloading') return
    let cancelled = false
    const timer = setInterval(() => {
      window.workbench.updates
        .getState()
        .then((next) => {
          if (!cancelled) setState(next)
        })
        .catch(() => {})
    }, 500)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [state.status])

  const handleCheck = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      setState(await window.workbench.updates.check())
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const handleDownload = async (): Promise<void> => {
    setError(null)
    try {
      setState(await window.workbench.updates.download())
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  const handleInstall = async (): Promise<void> => {
    setError(null)
    try {
      await window.workbench.updates.install()
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  const statusText = ((): string | null => {
    switch (state.status) {
      case 'checking':
        return '正在检查更新…'
      case 'available':
        return `发现新版本 v${state.latestVersion ?? ''}`
      case 'not-available':
        return '已是最新版本'
      case 'downloading':
        return `正在下载更新 ${state.progress ?? 0}%`
      case 'downloaded':
        return `新版本 v${state.latestVersion ?? ''} 已下载`
      case 'unsupported':
        return '开发模式不检查更新'
      case 'error':
        return state.error ?? '检查更新失败'
      default:
        return null
    }
  })()

  const canCheck =
    state.status === 'idle' || state.status === 'not-available' || state.status === 'error'

  return (
    <div className="update-panel" aria-label="软件更新">
      <div className="update-version">{`当前版本 v${state.currentVersion || '…'}`}</div>
      {statusText && (
        <div
          className={state.status === 'error' ? 'update-error' : 'update-status'}
          role="status"
        >
          {statusText}
        </div>
      )}
      {error && <div className="update-error">{error}</div>}
      {canCheck && (
        <button
          type="button"
          className="update-button"
          disabled={busy}
          onClick={() => void handleCheck()}
        >
          {busy ? '检查中…' : '检查更新'}
        </button>
      )}
      {state.status === 'available' && (
        <button type="button" className="update-button primary" onClick={() => void handleDownload()}>
          下载更新
        </button>
      )}
      {state.status === 'downloaded' && (
        <button type="button" className="update-button primary" onClick={() => void handleInstall()}>
          重启并安装
        </button>
      )}
    </div>
  )
}
