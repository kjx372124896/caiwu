import type { WorkbenchApi } from './api'

type IpcApi = WorkbenchApi

type ChannelTree = {
  [Domain in keyof IpcApi]: {
    [Method in keyof IpcApi[Domain]]: `wb:${string}:${string}`
  }
}

// Single source of truth for IPC channel names, shared by main/ipc.ts and preload/index.ts.
// The mapped type makes the compiler reject any missing/renamed domain or method.
export const CHANNELS = {
  settings: {
    getProfileRoot: 'wb:settings:getProfileRoot',
    setProfileRoot: 'wb:settings:setProfileRoot'
  },
  categories: {
    list: 'wb:categories:list',
    create: 'wb:categories:create',
    rename: 'wb:categories:rename',
    updateProfilePrefix: 'wb:categories:updateProfilePrefix',
    remove: 'wb:categories:remove'
  },
  categoryFields: {
    listByCategory: 'wb:categoryFields:listByCategory',
    create: 'wb:categoryFields:create',
    update: 'wb:categoryFields:update',
    remove: 'wb:categoryFields:remove'
  },
  relations: {
    list: 'wb:relations:list',
    create: 'wb:relations:create',
    update: 'wb:relations:update',
    remove: 'wb:relations:remove'
  },
  accounts: {
    list: 'wb:accounts:list',
    create: 'wb:accounts:create',
    rename: 'wb:accounts:rename',
    setDefaultLoginUrl: 'wb:accounts:setDefaultLoginUrl',
    updateFields: 'wb:accounts:updateFields',
    setLinks: 'wb:accounts:setLinks',
    refreshLoginStatus: 'wb:accounts:refreshLoginStatus',
    remove: 'wb:accounts:remove',
    openEnv: 'wb:accounts:openEnv'
  },
  collection: {
    items: 'wb:collection:items',
    bindings: 'wb:collection:bindings',
    saveBinding: 'wb:collection:saveBinding',
    run: 'wb:collection:run',
    runItem: 'wb:collection:runItem',
    latestRuns: 'wb:collection:latestRuns',
    getBatch: 'wb:collection:getBatch',
    listBatches: 'wb:collection:listBatches',
    retryRun: 'wb:collection:retryRun',
    cancelBatch: 'wb:collection:cancelBatch',
    inspectWpsSpreadsheet: 'wb:collection:inspectWpsSpreadsheet'
  },
  wpsSpreadsheets: {
    list: 'wb:wpsSpreadsheets:list',
    replaceForAccount: 'wb:wpsSpreadsheets:replaceForAccount'
  },
  data: {
    datasets: 'wb:data:datasets',
    queryDataset: 'wb:data:queryDataset',
    listRawFiles: 'wb:data:listRawFiles',
    revealRawFile: 'wb:data:revealRawFile',
    importManualBill: 'wb:data:importManualBill',
    listBillAccountMappings: 'wb:data:listBillAccountMappings',
    saveBillAccountMapping: 'wb:data:saveBillAccountMapping',
    removeBillAccountMapping: 'wb:data:removeBillAccountMapping'
  },
  statistics: {
    items: 'wb:statistics:items',
    bindings: 'wb:statistics:bindings',
    saveBinding: 'wb:statistics:saveBinding',
    run: 'wb:statistics:run',
    latest: 'wb:statistics:latest',
    procurementReconciliation: 'wb:statistics:procurementReconciliation',
    alipayReconciliation: 'wb:statistics:alipayReconciliation',
    jstReconciliation: 'wb:statistics:jstReconciliation',
    saveAlipayManualMatch: 'wb:statistics:saveAlipayManualMatch',
    removeAlipayManualMatch: 'wb:statistics:removeAlipayManualMatch',
    saveRegistrationManualMatch: 'wb:statistics:saveRegistrationManualMatch',
    removeRegistrationManualMatch: 'wb:statistics:removeRegistrationManualMatch'
  },
  exceptions: {
    setDisposition: 'wb:exceptions:setDisposition'
  }
} as const satisfies ChannelTree
