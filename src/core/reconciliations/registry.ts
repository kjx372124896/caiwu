import type { ReconciliationItem } from './types'

export interface ReconciliationRegistry {
  register(item: ReconciliationItem<any>): void
  get(id: string): ReconciliationItem<any>
  list(): { id: string; name: string }[]
}

export function createReconciliationRegistry(): ReconciliationRegistry {
  const items = new Map<string, ReconciliationItem<any>>()
  return {
    register(item) {
      if (items.has(item.id)) throw new Error(`Reconciliation item already registered: ${item.id}`)
      items.set(item.id, item)
    },
    get(id) {
      const item = items.get(id)
      if (!item) throw new Error(`未注册的对账项：${id}`)
      return item
    },
    list() {
      return [...items.values()].map((item) => ({ id: item.id, name: item.name }))
    },
  }
}
