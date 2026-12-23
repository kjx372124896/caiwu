export type AutomationOwner =
  | 'collection'
  | 'login-check'
  | 'wps-inspect'
  | 'account-remove'
  | 'open-env'

const COLLECTION_GENERIC_MESSAGE = '当前有采集任务正在运行，请等待结束后再操作'

/** User-facing message explaining why an automation operation cannot start right now. */
export function automationBusyMessage(attempted: AutomationOwner, current: AutomationOwner): string {
  switch (current) {
    case 'collection':
      return attempted === 'login-check'
        ? '当前有采集任务正在运行，请等待结束后再检测登录状态'
        : COLLECTION_GENERIC_MESSAGE
    case 'login-check':
      return '正在检测登录状态，请等待完成后再操作'
    case 'wps-inspect':
      return '正在读取 WPS 在线表格，请等待完成后再操作'
    case 'account-remove':
      return '账号正在删除，请等待完成后再操作'
    case 'open-env':
      return '正在打开环境，请等待完成后再操作'
  }
}

export interface AutomationLock {
  acquire(owner: AutomationOwner): () => void
}

/**
 * App-wide mutex for operations that drive an EGO profile.
 * Acquire is synchronous; the returned release function is idempotent.
 */
export function createAutomationLock(): AutomationLock {
  let owner: AutomationOwner | null = null

  return {
    acquire(next: AutomationOwner): () => void {
      if (owner !== null) throw new Error(automationBusyMessage(next, owner))
      owner = next
      let released = false
      return () => {
        if (released) return
        released = true
        if (owner === next) owner = null
      }
    },
  }
}
