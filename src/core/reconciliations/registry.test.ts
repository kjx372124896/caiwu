import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createReconciliationRegistry } from './registry'
import type { ReconciliationItem } from './types'

function item(id: string, name: string): ReconciliationItem<unknown> {
  return {
    id,
    name,
    paramsSchema: z.object({}),
    run: () => ({ metrics: [], details: [], exceptions: [] }),
  }
}

describe('reconciliation registry', () => {
  it('registers, gets and lists items in registration order', () => {
    const reg = createReconciliationRegistry()
    const a = item('a', '对账 A')
    const b = item('b', '对账 B')
    reg.register(a)
    reg.register(b)
    expect(reg.get('a')).toBe(a)
    expect(reg.get('b')).toBe(b)
    expect(reg.list()).toEqual([
      { id: 'a', name: '对账 A' },
      { id: 'b', name: '对账 B' },
    ])
  })

  it('throws on duplicate id', () => {
    const reg = createReconciliationRegistry()
    reg.register(item('a', 'A'))
    expect(() => reg.register(item('a', 'A2'))).toThrow(/already/)
    expect(reg.list()).toEqual([{ id: 'a', name: 'A' }])
  })

  it('throws on unknown id', () => {
    const reg = createReconciliationRegistry()
    expect(() => reg.get('missing')).toThrow()
  })
})
