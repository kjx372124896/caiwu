import { describe, expect, it } from 'vitest'
import { normalizeBillAccountId, normalizeBillAccountMapping } from './accountMappings'

describe('bill account mapping validation', () => {
  it('trims valid account IDs and rejects empty or unsafe IDs', () => {
    expect(normalizeBillAccountId(' 20886427316302000156 ')).toBe('20886427316302000156')
    expect(() => normalizeBillAccountId('   ')).toThrow('支付宝账号不能为空')
    expect(() => normalizeBillAccountId(undefined)).toThrow('支付宝账号不能为空')
    expect(() => normalizeBillAccountId('../x')).toThrow('支付宝账号格式不正确')
    expect(() => normalizeBillAccountId('a b')).toThrow('支付宝账号格式不正确')
  })

  it('normalizes account id and name together', () => {
    expect(
      normalizeBillAccountMapping({ accountId: ' 2088 ', accountName: ' 一号店 ' }),
    ).toEqual({ accountId: '2088', accountName: '一号店' })
    expect(() =>
      normalizeBillAccountMapping({ accountId: '2088', accountName: '   ' }),
    ).toThrow('账号名称不能为空')
  })
})
