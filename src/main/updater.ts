import { app } from 'electron'
import electronUpdater, { type AppUpdater } from 'electron-updater'
import type { UpdateState } from '../shared/updates'

// electron-updater 是 CommonJS 包；打包后的主进程为 ESM，必须通过默认导入再解构。
const { autoUpdater } = electronUpdater

export interface UpdateService {
  getState(): UpdateState
  check(): Promise<UpdateState>
  download(): Promise<UpdateState>
  install(): Promise<void>
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function formatReleaseNotes(notes: unknown): string | undefined {
  if (typeof notes === 'string') return notes.trim() || undefined
  if (!Array.isArray(notes)) return undefined
  const parts: string[] = []
  for (const entry of notes) {
    if (typeof entry === 'string') {
      if (entry.trim()) parts.push(entry.trim())
      continue
    }
    if (entry && typeof entry === 'object' && 'note' in entry) {
      const note = (entry as { note?: unknown }).note
      if (typeof note === 'string' && note.trim()) parts.push(note.trim())
    }
  }
  return parts.length > 0 ? parts.join('\n') : undefined
}

export function createUpdateService(
  options: {
    updater?: AppUpdater
    isPackaged?: boolean
    currentVersion?: string
  } = {},
): UpdateService {
  const updater = options.updater ?? autoUpdater
  const packaged = options.isPackaged ?? app.isPackaged
  const currentVersion = options.currentVersion ?? app.getVersion()
  let state: UpdateState = {
    status: packaged ? 'idle' : 'unsupported',
    currentVersion,
  }

  const setState = (patch: Partial<UpdateState>): void => {
    state = { ...state, ...patch }
  }

  if (packaged) {
    updater.autoDownload = false
    updater.autoInstallOnAppQuit = true

    updater.on('update-available', (info) => {
      setState({
        status: 'available',
        latestVersion: info.version,
        releaseName: info.releaseName ?? undefined,
        releaseNotes: formatReleaseNotes(info.releaseNotes),
        progress: undefined,
        error: undefined,
      })
    })
    updater.on('update-not-available', (info) => {
      if (state.status === 'downloaded') return
      setState({
        status: 'not-available',
        latestVersion: info.version,
        error: undefined,
        progress: undefined,
      })
    })
    updater.on('download-progress', (progress) => {
      const percent = Number.isFinite(progress.percent)
        ? Math.max(0, Math.min(100, Math.round(progress.percent)))
        : 0
      setState({ status: 'downloading', progress: percent, error: undefined })
    })
    updater.on('update-downloaded', (info) => {
      setState({
        status: 'downloaded',
        latestVersion: info.version,
        progress: 100,
        error: undefined,
      })
    })
    updater.on('error', (error) => {
      setState({ status: 'error', error: errorMessage(error) })
    })
  }

  const unsupported = (): UpdateState => {
    setState({
      status: 'unsupported',
      error: '开发模式不支持自动更新，请安装正式版本后使用',
    })
    return { ...state }
  }

  return {
    getState: () => ({ ...state }),

    check: async () => {
      if (!packaged) return unsupported()
      if (state.status === 'checking' || state.status === 'downloading') return { ...state }
      setState({ status: 'checking', error: undefined, progress: undefined })
      try {
        await updater.checkForUpdates()
        if ((state as UpdateState).status === 'checking') {
          setState({ status: 'not-available', latestVersion: undefined })
        }
      } catch (err) {
        setState({ status: 'error', error: errorMessage(err) })
      }
      return { ...state }
    },

    download: async () => {
      if (!packaged) return unsupported()
      if (state.status === 'downloading' || state.status === 'downloaded') return { ...state }
      if (state.status !== 'available') {
        throw new Error('当前没有可下载的更新，请先检查更新')
      }
      setState({ status: 'downloading', progress: 0, error: undefined })
      void updater
        .downloadUpdate()
        .then(() => {
          if (state.status === 'downloading') {
            setState({ status: 'downloaded', progress: 100 })
          }
        })
        .catch((err: unknown) => {
          setState({ status: 'error', error: errorMessage(err) })
        })
      return { ...state }
    },

    install: async () => {
      if (!packaged) throw new Error('开发模式不支持自动更新，请安装正式版本后使用')
      if (state.status !== 'downloaded') throw new Error('更新尚未下载完成')
      updater.quitAndInstall(false, true)
    },
  }
}
