import { app, BrowserWindow, ipcMain, safeStorage, shell } from 'electron'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createWorkbenchApp, type WorkbenchApp } from '../core/app'
import type { TokenStore } from '../core/settings/localConfig'
import { AUTH_UNAUTHORIZED_EVENT } from '../shared/channels'
import { registerIpc } from './ipc'

let workbenchApp: WorkbenchApp | null = null

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  const rendererUrl = process.env.ELECTRON_RENDERER_URL
  if (rendererUrl) {
    void window.loadURL(rendererUrl)
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(() => {
  const dataDir = app.getPath('userData')
  const defaultProfileRoot = join(
    process.env.LOCALAPPDATA ?? app.getPath('appData'),
    'Citro Labs',
    'ego lite',
    'User Data'
  )

  const sessionPath = join(dataDir, 'session.bin')
  const tokenStore: TokenStore = {
    get() {
      try {
        if (!existsSync(sessionPath)) return null
        if (!safeStorage.isEncryptionAvailable()) return null
        return safeStorage.decryptString(readFileSync(sessionPath))
      } catch {
        return null
      }
    },
    set(token) {
      if (token === null) {
        rmSync(sessionPath, { force: true })
        return
      }
      if (!safeStorage.isEncryptionAvailable()) {
        throw new Error('当前系统不支持安全存储，无法保存登录状态')
      }
      writeFileSync(sessionPath, safeStorage.encryptString(token))
    }
  }

  workbenchApp = createWorkbenchApp({ dataDir, defaultProfileRoot, tokenStore })
  workbenchApp.auth.onUnauthorized(() => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send(AUTH_UNAUTHORIZED_EVENT)
    }
  })
  registerIpc(ipcMain, workbenchApp, {
    showItemInFolder: (p) => shell.showItemInFolder(p)
  })

  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('will-quit', () => {
  workbenchApp?.close()
  workbenchApp = null
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
