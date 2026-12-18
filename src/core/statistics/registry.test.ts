import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createStatisticsRegistry } from './registry'
import type { StatItem } from './types'

function makeItem(id: string, name = id): StatItem {
  return {
    id,
    name,
    description: `${name} 描述`,
    paramFields: [{ key: 'flag', label: '标志', kind: 'boolean', default: true }],
    paramsSchema: z.object({ flag: z.boolean().default(true) }),
    run: () => ({ metrics: [], details: [], exceptions: [] }),
  }
}

describe('createStatisticsRegistry', () => {
  it('returns registered items from list() and plain info from listInfo()', () => {
    const registry = createStatisticsRegistry()
    const item = makeItem('store-sales', '店铺销售')
    registry.register(item)

    expect(registry.get('store-sales')).toBe(item)
    expect(registry.list()).toEqual([item])

    const info = registry.listInfo()
    expect(info).toHaveLength(1)
    expect(info[0]).toEqual({
      id: 'store-sales',
      name: '店铺销售',
      description: '店铺销售 描述',
      paramFields: item.paramFields,
    })
    expect(Object.keys(info[0]).sort()).toEqual(['description', 'id', 'name', 'paramFields'])
    expect('run' in info[0]).toBe(false)
    expect('paramsSchema' in info[0]).toBe(false)
  })

  it('throws when registering a duplicate id', () => {
    const registry = createStatisticsRegistry()
    registry.register(makeItem('store-sales'))
    expect(() => registry.register(makeItem('store-sales'))).toThrow('统计项重复注册：store-sales')
  })

  it('throws when getting an unknown id', () => {
    const registry = createStatisticsRegistry()
    expect(() => registry.get('missing')).toThrow('未注册的统计项：missing')
  })
})
