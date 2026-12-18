import type { StatItem, StatItemInfo } from './types'

export interface StatisticsRegistry {
  register(item: StatItem<any>): void
  get(id: string): StatItem<any>
  list(): StatItem<any>[]
  listInfo(): StatItemInfo[]
}

export function createStatisticsRegistry(): StatisticsRegistry {
  const items = new Map<string, StatItem<any>>()
  return {
    register(item) {
      if (items.has(item.id)) throw new Error(`统计项重复注册：${item.id}`)
      items.set(item.id, item)
    },
    get(id) {
      const item = items.get(id)
      if (!item) throw new Error(`未注册的统计项：${id}`)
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
        paramFields: item.paramFields,
      }))
    },
  }
}
