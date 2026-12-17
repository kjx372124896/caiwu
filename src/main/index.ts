import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { join } from 'node:path'
import { createWorkbenchApp, type WorkbenchApp } from '../core/app'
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

  workbenchApp = createWorkbenchApp({ dataDir, defaultProfileRoot })
  registerIpc(ipcMain, workbenchApp, {
    openPath: async (p) => {
      const error = await shell.openPath(p)
      if (error) throw new Error(error)
    },
    pickFile: async () => {
      const result = await dialog.showOpenDialog({
        properties: ['openFile'],
        filters: [{ name: 'Excel', extensions: ['xlsx'] }]
      })
      return result.canceled || !result.filePaths[0] ? null : result.filePaths[0]
    }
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
