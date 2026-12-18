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
  }
} as const satisfies ChannelTree
