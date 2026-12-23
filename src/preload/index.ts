import { contextBridge, ipcRenderer } from 'electron'
import type { LoginCheckProgress } from '../core/accounts/loginService'
import type { WorkbenchApi } from '../shared/api'
import { ACCOUNTS_LOGIN_PROGRESS_CHANNEL, CHANNELS } from '../shared/channels'

const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> =>
  ipcRenderer.invoke(channel, ...args) as Promise<T>

const api: WorkbenchApi = {
  settings: {
    getProfileRoot: () => invoke(CHANNELS.settings.getProfileRoot),
    setProfileRoot: (p) => invoke(CHANNELS.settings.setProfileRoot, p)
  },
  categories: {
    list: () => invoke(CHANNELS.categories.list),
    create: (input) => invoke(CHANNELS.categories.create, input),
    rename: (id, name) => invoke(CHANNELS.categories.rename, id, name),
    updateProfilePrefix: (id, prefix) => invoke(CHANNELS.categories.updateProfilePrefix, id, prefix),
    remove: (id) => invoke(CHANNELS.categories.remove, id)
  },
  categoryFields: {
    listByCategory: (categoryId) => invoke(CHANNELS.categoryFields.listByCategory, categoryId),
    create: (categoryId, input) => invoke(CHANNELS.categoryFields.create, categoryId, input),
    update: (id, input) => invoke(CHANNELS.categoryFields.update, id, input),
    remove: (id) => invoke(CHANNELS.categoryFields.remove, id)
  },
  relations: {
    list: () => invoke(CHANNELS.relations.list),
    create: (input) => invoke(CHANNELS.relations.create, input),
    update: (id, input) => invoke(CHANNELS.relations.update, id, input),
    remove: (id) => invoke(CHANNELS.relations.remove, id)
  },
  accounts: {
    list: (filter) =>
      filter === undefined ? invoke(CHANNELS.accounts.list) : invoke(CHANNELS.accounts.list, filter),
    create: (input) => invoke(CHANNELS.accounts.create, input),
    rename: (id, name) => invoke(CHANNELS.accounts.rename, id, name),
    setDefaultLoginUrl: (id, url) => invoke(CHANNELS.accounts.setDefaultLoginUrl, id, url),
    updateFields: (id, fields) => invoke(CHANNELS.accounts.updateFields, id, fields),
    setLinks: (accountId, relationId, toAccountIds) =>
      invoke(CHANNELS.accounts.setLinks, accountId, relationId, toAccountIds),
    checkLoginStatus: (id) => invoke(CHANNELS.accounts.checkLoginStatus, id),
    checkAllLoginStatus: () => invoke(CHANNELS.accounts.checkAllLoginStatus),
    onLoginCheckProgress: (listener) => {
      const wrapped = (_event: unknown, progress: LoginCheckProgress): void => listener(progress)
      ipcRenderer.on(ACCOUNTS_LOGIN_PROGRESS_CHANNEL, wrapped)
      return () => {
        ipcRenderer.removeListener(ACCOUNTS_LOGIN_PROGRESS_CHANNEL, wrapped)
      }
    },
    remove: (id) => invoke(CHANNELS.accounts.remove, id),
    openEnv: (id) => invoke(CHANNELS.accounts.openEnv, id)
  },
  collection: {
    items: () => invoke(CHANNELS.collection.items),
    bindings: () => invoke(CHANNELS.collection.bindings),
    saveBinding: (itemId, input) => invoke(CHANNELS.collection.saveBinding, itemId, input),
    run: (input) => invoke(CHANNELS.collection.run, input),
    runItem: (itemId, input) => invoke(CHANNELS.collection.runItem, itemId, input),
    latestRuns: () => invoke(CHANNELS.collection.latestRuns),
    getBatch: (batchId) => invoke(CHANNELS.collection.getBatch, batchId),
    listBatches: (limit) =>
      limit === undefined
        ? invoke(CHANNELS.collection.listBatches)
        : invoke(CHANNELS.collection.listBatches, limit),
    retryRun: (runId) => invoke(CHANNELS.collection.retryRun, runId),
    cancelBatch: (batchId) => invoke(CHANNELS.collection.cancelBatch, batchId),
    inspectWpsSpreadsheet: (input) => invoke(CHANNELS.collection.inspectWpsSpreadsheet, input)
  },
  wpsSpreadsheets: {
    list: (filter) =>
      filter === undefined ? invoke(CHANNELS.wpsSpreadsheets.list) : invoke(CHANNELS.wpsSpreadsheets.list, filter),
    replaceForAccount: (accountId, entries) =>
      invoke(CHANNELS.wpsSpreadsheets.replaceForAccount, accountId, entries)
  },
  data: {
    datasets: () => invoke(CHANNELS.data.datasets),
    queryDataset: (input) => invoke(CHANNELS.data.queryDataset, input),
    listRawFiles: (filter) =>
      filter === undefined
        ? invoke(CHANNELS.data.listRawFiles)
        : invoke(CHANNELS.data.listRawFiles, filter),
    revealRawFile: (id) => invoke(CHANNELS.data.revealRawFile, id),
    importManualBill: (input) => invoke(CHANNELS.data.importManualBill, input),
    listBillAccountMappings: (datasetId) =>
      invoke(CHANNELS.data.listBillAccountMappings, datasetId),
    saveBillAccountMapping: (input) => invoke(CHANNELS.data.saveBillAccountMapping, input),
    removeBillAccountMapping: (input) => invoke(CHANNELS.data.removeBillAccountMapping, input),
    exportDataset: (input) => invoke(CHANNELS.data.exportDataset, input),
    exportTable: (input) => invoke(CHANNELS.data.exportTable, input)
  },
  updates: {
    getState: () => invoke(CHANNELS.updates.getState),
    check: () => invoke(CHANNELS.updates.check),
    download: () => invoke(CHANNELS.updates.download),
    install: () => invoke(CHANNELS.updates.install)
  }
}

contextBridge.exposeInMainWorld('workbench', api)
