import type { CollectionItem, CollectionItemInfo } from './types'

export interface CollectionRegistry {
  register(item: CollectionItem): void
  get(id: string): CollectionItem
  list(): CollectionItem[]
  listInfo(): CollectionItemInfo[]
}

export function createCollectionRegistry(): CollectionRegistry {
  const items = new Map<string, CollectionItem>()
  return {
    register(item) {
      if (items.has(item.id)) throw new Error(`采集项重复注册：${item.id}`)
      items.set(item.id, item)
    },
    get(id) {
      const item = items.get(id)
      if (!item) throw new Error(`未注册的采集项：${id}`)
      return item
    },
    list() {
      return [...items.values()]
    },
    listInfo() {
      return [...items.values()].map((item) => ({
        id: item.id,
        name: item.name,
        description: item.description,
        categoryHint: item.categoryHint,
        paramFields: item.paramFields,
        tableName: item.tableName,
        tableTitle: item.tableTitle,
      }))
    },
  }
}
