import type { WorkbenchApi } from './api'

type ChannelTree = {
  [Domain in keyof WorkbenchApi]: {
    [Method in keyof WorkbenchApi[Domain]]: `wb:${string}:${string}`
  }
}

// Single source of truth for IPC channel names, shared by main/ipc.ts and preload/index.ts.
// The mapped type makes the compiler reject any missing/renamed domain or method.
export const CHANNELS = {
  settings: {
    getProfileRoot: 'wb:settings:getProfileRoot',
    setProfileRoot: 'wb:settings:setProfileRoot'
  },
  accountTypes: {
    list: 'wb:accountTypes:list'
  },
  accounts: {
    list: 'wb:accounts:list',
    create: 'wb:accounts:create',
    rename: 'wb:accounts:rename',
    archive: 'wb:accounts:archive',
    remove: 'wb:accounts:remove',
    openEnv: 'wb:accounts:openEnv'
  },
  records: {
    listStores: 'wb:records:listStores',
    createStore: 'wb:records:createStore',
    createStoreAlipay: 'wb:records:createStoreAlipay',
    listProcurementAlipays: 'wb:records:listProcurementAlipays',
    createProcurement: 'wb:records:createProcurement',
    listOperators: 'wb:records:listOperators',
    createOperator: 'wb:records:createOperator'
  },
  imports: {
    pickFile: 'wb:imports:pickFile',
    importJstFile: 'wb:imports:importJstFile'
  },
  reconciliations: {
    list: 'wb:reconciliations:list',
    run: 'wb:reconciliations:run',
    latest: 'wb:reconciliations:latest'
  },
  exceptions: {
    setDisposition: 'wb:exceptions:setDisposition'
  }
} as const satisfies ChannelTree
