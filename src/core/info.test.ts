import { describe, expect, it } from 'vitest'
import { APP_INFO } from './info'

describe('APP_INFO', () => {
  it('names the workbench', () => {
    expect(APP_INFO).toEqual({ id: 'taobao-workbench', name: '淘宝对账工作台' })
  })
})
