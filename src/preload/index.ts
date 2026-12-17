import { contextBridge, ipcRenderer } from 'electron'
import type { WorkbenchApi } from '../shared/api'
import { CHANNELS } from '../shared/channels'

const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> =>
  ipcRenderer.invoke(channel, ...args) as Promise<T>

const api: WorkbenchApi = {
  settings: {
    getProfileRoot: () => invoke(CHANNELS.settings.getProfileRoot),
    setProfileRoot: (p) => invoke(CHANNELS.settings.setProfileRoot, p)
  },
  accountTypes: {
    list: () => invoke(CHANNELS.accountTypes.list)
  },
  accounts: {
    list: (includeArchived) =>
      includeArchived === undefined
        ? invoke(CHANNELS.accounts.list)
        : invoke(CHANNELS.accounts.list, includeArchived),
    create: (input) => invoke(CHANNELS.accounts.create, input),
    rename: (id, name) => invoke(CHANNELS.accounts.rename, id, name),
    archive: (id) => invoke(CHANNELS.accounts.archive, id),
    remove: (id, opts) =>
      opts === undefined ? invoke(CHANNELS.accounts.remove, id) : invoke(CHANNELS.accounts.remove, id, opts),
    openEnv: (id) => invoke(CHANNELS.accounts.openEnv, id)
  },
  records: {
    listStores: () => invoke(CHANNELS.records.listStores),
    createStore: (input) => invoke(CHANNELS.records.createStore, input),
    createStoreAlipay: (input) => invoke(CHANNELS.records.createStoreAlipay, input),
    listProcurementAlipays: () => invoke(CHANNELS.records.listProcurementAlipays),
    createProcurement: (input) => invoke(CHANNELS.records.createProcurement, input),
    listOperators: () => invoke(CHANNELS.records.listOperators),
    createOperator: (name) => invoke(CHANNELS.records.createOperator, name)
  },
  imports: {
    pickFile: () => invoke(CHANNELS.imports.pickFile),
    importJstFile: (input) => invoke(CHANNELS.imports.importJstFile, input)
  },
  reconciliations: {
    list: () => invoke(CHANNELS.reconciliations.list),
    run: (input) => invoke(CHANNELS.reconciliations.run, input),
    latest: (itemId, period) => invoke(CHANNELS.reconciliations.latest, itemId, period)
  },
  exceptions: {
    setDisposition: (id, input) => invoke(CHANNELS.exceptions.setDisposition, id, input)
  }
}

contextBridge.exposeInMainWorld('workbench', api)
