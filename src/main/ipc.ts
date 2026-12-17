import { join } from 'node:path'
import type { IpcMain } from 'electron'
import type { WorkbenchApp } from '../core/app'
import { CHANNELS } from '../shared/channels'

export interface IpcExtras {
  openPath(p: string): Promise<void>
  pickFile(): Promise<string | null>
}

export function registerIpc(
  ipcMain: Pick<IpcMain, 'handle'>,
  app: WorkbenchApp,
  extras: IpcExtras
): void {
  const handle = <A extends unknown[], R>(channel: string, fn: (...args: A) => R): void => {
    ipcMain.handle(channel, (_event, ...args: unknown[]) => fn(...(args as A)))
  }

  handle(CHANNELS.settings.getProfileRoot, () => app.settings.getProfileRoot())
  handle(CHANNELS.settings.setProfileRoot, (p: string) => app.settings.setProfileRoot(p))

  handle(CHANNELS.accountTypes.list, () => app.accountTypes.list())

  handle(CHANNELS.accounts.list, (includeArchived?: boolean) =>
    app.accounts.list({ includeArchived: includeArchived ?? false })
  )
  handle(CHANNELS.accounts.create, (input: Parameters<WorkbenchApp['accounts']['create']>[0]) =>
    app.accounts.create(input)
  )
  handle(CHANNELS.accounts.rename, (id: string, name: string) => app.accounts.rename(id, name))
  handle(CHANNELS.accounts.archive, (id: string) => app.accounts.archive(id))
  handle(CHANNELS.accounts.remove, (id: string, opts?: Parameters<WorkbenchApp['accounts']['remove']>[1]) =>
    app.accounts.remove(id, opts)
  )
  handle(CHANNELS.accounts.openEnv, async (id: string) => {
    const acc = app.accounts.get(id)
    await extras.openPath(join(app.settings.getProfileRoot(), acc.profileDir))
  })

  handle(CHANNELS.records.listStores, () => app.records.listStores())
  handle(CHANNELS.records.createStore, (input: Parameters<WorkbenchApp['records']['createStore']>[0]) =>
    app.records.createStore(input)
  )
  handle(CHANNELS.records.createStoreAlipay, (input: { storeId: string; name: string }) =>
    app.records.createStoreAlipay(input)
  )
  handle(CHANNELS.records.listProcurementAlipays, () => app.records.listProcurementAlipays())
  handle(
    CHANNELS.records.createProcurement,
    (input: Parameters<WorkbenchApp['records']['createProcurement']>[0]) =>
      app.records.createProcurement(input)
  )
  handle(CHANNELS.records.listOperators, () => app.records.listOperators())
  handle(CHANNELS.records.createOperator, (name: string) => app.records.createOperator(name))

  handle(CHANNELS.imports.pickFile, () => extras.pickFile())
  handle(CHANNELS.imports.importJstFile, (input: Parameters<WorkbenchApp['imports']['importJstFile']>[0]) =>
    app.imports.importJstFile(input)
  )

  handle(CHANNELS.reconciliations.list, () => app.reconciliations.list())
  handle(CHANNELS.reconciliations.run, (input: Parameters<WorkbenchApp['reconciliations']['run']>[0]) =>
    app.reconciliations.run(input)
  )
  handle(CHANNELS.reconciliations.latest, (itemId: string, period: string) =>
    app.reconciliations.latest(itemId, period)
  )

  handle(
    CHANNELS.exceptions.setDisposition,
    (id: number, input: Parameters<WorkbenchApp['exceptions']['setDisposition']>[1]) =>
      app.exceptions.setDisposition(id, input)
  )
}
