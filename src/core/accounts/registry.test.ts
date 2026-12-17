import { describe, expect, it } from 'vitest'
import { createAccountTypeRegistry } from './registry'

describe('account type registry', () => {
  it('ships jst, store and procurement types', () => {
    const r = createAccountTypeRegistry()
    expect(r.list().map((t) => t.type)).toEqual(['jst', 'store', 'procurement'])
    expect(r.list().map((t) => t.profilePrefix)).toEqual(['jst', 'store', 'proc'])
  })

  it('accepts a new type registered at runtime and validates its fields', () => {
    const r = createAccountTypeRegistry()
    r.register({ type: 'supplier', label: '供应商', profilePrefix: 'sup', fields: [{ key: 'contact', label: '联系人', required: true }] })
    expect(r.get('supplier').label).toBe('供应商')
    expect(r.validateFields('supplier', { contact: ' 张三 ' })).toEqual({ contact: '张三' })
    expect(() => r.validateFields('supplier', {})).toThrow(/contact/)
    expect(() => r.register({ type: 'supplier', label: 'x', profilePrefix: 'x', fields: [] })).toThrow(/already/)
    expect(() => r.get('nope')).toThrow(/unknown/i)
  })

  it('rejects invalid account type names and profile prefixes', () => {
    const r = createAccountTypeRegistry()
    expect(() =>
      r.register({ type: 'Supplier', label: '供应商', profilePrefix: 'sup', fields: [] }),
    ).toThrow(/invalid account type/i)
    expect(() =>
      r.register({ type: 'supplier_x', label: '供应商', profilePrefix: 'sup', fields: [] }),
    ).toThrow(/invalid account type/i)
    expect(() =>
      r.register({ type: 'supplier', label: '供应商', profilePrefix: '', fields: [] }),
    ).toThrow(/invalid profile prefix/i)
    expect(() =>
      r.register({ type: 'supplier', label: '供应商', profilePrefix: '-sup', fields: [] }),
    ).toThrow(/invalid profile prefix/i)
    expect(r.list().map((t) => t.type)).toEqual(['jst', 'store', 'procurement'])
  })
})
