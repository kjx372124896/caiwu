import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { DatasetDef } from '../data/datasets'
import { createCollectionRegistry } from './registry'
import type { CollectionItem } from './types'

function makeItem(id: string, name = id): CollectionItem {
  const datasets: DatasetDef[] = [
    {
      id: `${id}-rows`,
      title: `${name} 数据`,
      itemId: id,
      table: 'jst_orders',
      columns: [{ key: 'order_no', label: '订单号', kind: 'text' }],
    },
  ]
  return {
    id,
    name,
    description: `${name} 描述`,
    categoryHint: '订单',
    paramFields: [{ key: 'includeRefunds', label: '包含退款', kind: 'boolean', default: false }],
    paramsSchema: z.object({ includeRefunds: z.boolean().default(false) }),
    datasets,
    buildScript: () => 'console.log("script")',
    parse: () => ({ rows: [], errors: [] }),
  }
}

describe('createCollectionRegistry', () => {
  it('returns registered items from list() and plain info from listInfo()', () => {
    const registry = createCollectionRegistry()
    const item = makeItem('jst-orders', '淘宝订单')
    registry.register(item)

    expect(registry.get('jst-orders')).toBe(item)
    expect(registry.list()).toEqual([item])

    const info = registry.listInfo()
    expect(info).toHaveLength(1)
    expect(info[0]).toEqual({
      id: 'jst-orders',
      name: '淘宝订单',
      description: '淘宝订单 描述',
      categoryHint: '订单',
      paramFields: item.paramFields,
      datasets: item.datasets,
    })
    expect(Object.keys(info[0]).sort()).toEqual(
      ['categoryHint', 'datasets', 'description', 'id', 'name', 'paramFields'],
    )
    expect('buildScript' in info[0]).toBe(false)
    expect('parse' in info[0]).toBe(false)
  })

  it('throws when registering a duplicate id', () => {
    const registry = createCollectionRegistry()
    registry.register(makeItem('jst-orders'))
    expect(() => registry.register(makeItem('jst-orders'))).toThrow('采集项重复注册：jst-orders')
  })

  it('throws when getting an unknown id', () => {
    const registry = createCollectionRegistry()
    expect(() => registry.get('missing')).toThrow('未注册的采集项：missing')
  })
})
