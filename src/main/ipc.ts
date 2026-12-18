import type { IpcMain } from 'electron'
import type { WorkbenchApp } from '../core/app'
import { CHANNELS } from '../shared/channels'

export interface IpcExtras {
  openPath(p: string): Promise<void>
}

export function registerIpc(
  ipcMain: Pick<IpcMain, 'handle'>,
  app: WorkbenchApp,
  extras: IpcExtras
): void {
  void extras
  const handle =<A extends unknown[], R>(channel: string, fn: (...args: A) => R): void => {
    ipcMain.handle(channel, (_event, ...args: unknown[]) => fn(...(args as A)))
  }

  handle(CHANNELS.settings.getProfileRoot, () => app.settings.getProfileRoot())
  handle(CHANNELS.settings.setProfileRoot, (p: string) => app.settings.setProfileRoot(p))
}
