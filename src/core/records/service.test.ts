import { beforeEach, afterEach, describe, expect, it } from 'vitest'
import { migrate, openDatabase, type Db } from '../db/database'
import { createRecordsService, type RecordsService } from './service'

function insertAccount(db: Db, id: string, type: string, name = id): void {
  db.prepare(
    'INSERT INTO accounts (id, type, name, profile_dir, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(id, type, name, `dir-${id}`, new Date().toISOString())
}

describe('records service', () => {
  let db: Db
  let svc: RecordsService
  let seq: number

  beforeEach(() => {
    db = openDatabase(':memory:')
    migrate(db)
    seq = 0
    svc = createRecordsService(db, { newId: () => `id-${++seq}` })
  })

  afterEach(() => {
    db.close()
  })

  it('creates a store and lists it', () => {
    insertAccount(db, 'acc-store-1', 'store', '主店铺')
    insertAccount(db, 'acc-jst-1', 'jst', '聚水潭一号')
    const store = svc.createStore({
      name: '  红江池  ',
      storeAccountId: 'acc-store-1',
      jstAccountId: 'acc-jst-1',
      note: '  备注  ',
    })
    expect(store).toEqual({
      id: 'id-1',
      name: '红江池',
      storeAccountId: 'acc-store-1',
      jstAccountId: 'acc-jst-1',
      enabled: true,
      note: '备注',
    })
    expect(svc.listStores()).toEqual([store])
  })

  it('defaults note to empty and jstAccountId to null', () => {
    insertAccount(db, 'acc-store-1', 'store')
    const store = svc.createStore({ name: '店铺A', storeAccountId: 'acc-store-1' })
    expect(store.jstAccountId).toBeNull()
    expect(store.note).toBe('')
    expect(store.enabled).toBe(true)
  })

  it('rejects empty store name', () => {
    insertAccount(db, 'acc-store-1', 'store')
    expect(() => svc.createStore({ name: '   ', storeAccountId: 'acc-store-1' })).toThrow(Error)
    expect(svc.listStores()).toEqual([])
  })

  it('rejects store account that does not exist or is not type store', () => {
    insertAccount(db, 'acc-jst-1', 'jst')
    insertAccount(db, 'acc-proc-1', 'procurement')
    expect(() => svc.createStore({ name: '店铺A', storeAccountId: 'missing' })).toThrow(Error)
    expect(() => svc.createStore({ name: '店铺A', storeAccountId: 'acc-jst-1' })).toThrow(Error)
    expect(() => svc.createStore({ name: '店铺A', storeAccountId: 'acc-proc-1' })).toThrow(Error)
    expect(svc.listStores()).toEqual([])
  })

  it('rejects a store account already used by another store', () => {
    insertAccount(db, 'acc-store-1', 'store')
    svc.createStore({ name: '店铺A', storeAccountId: 'acc-store-1' })
    expect(() => svc.createStore({ name: '店铺B', storeAccountId: 'acc-store-1' })).toThrow(Error)
    expect(svc.listStores()).toHaveLength(1)
  })

  it('rejects jst account that is not type jst', () => {
    insertAccount(db, 'acc-store-1', 'store')
    insertAccount(db, 'acc-proc-1', 'procurement')
    expect(() =>
      svc.createStore({ name: '店铺A', storeAccountId: 'acc-store-1', jstAccountId: 'acc-proc-1' })
    ).toThrow(Error)
    expect(() =>
      svc.createStore({ name: '店铺A', storeAccountId: 'acc-store-1', jstAccountId: 'missing' })
    ).toThrow(Error)
    expect(svc.listStores()).toEqual([])
  })

  it('creates store alipay linked to the store account', () => {
    insertAccount(db, 'acc-store-1', 'store')
    const store = svc.createStore({ name: '店铺A', storeAccountId: 'acc-store-1' })
    const alipay = svc.createStoreAlipay({ storeId: store.id, name: '  店铺支付宝A  ' })
    expect(alipay).toEqual({
      id: 'id-2',
      name: '店铺支付宝A',
      kind: 'store',
      accountId: 'acc-store-1',
      storeId: store.id,
    })
  })

  it('rejects second store alipay for the same store and unknown store', () => {
    insertAccount(db, 'acc-store-1', 'store')
    const store = svc.createStore({ name: '店铺A', storeAccountId: 'acc-store-1' })
    svc.createStoreAlipay({ storeId: store.id, name: '店铺支付宝A' })
    expect(() => svc.createStoreAlipay({ storeId: store.id, name: '店铺支付宝B' })).toThrow(Error)
    expect(() => svc.createStoreAlipay({ storeId: 'missing', name: '店铺支付宝C' })).toThrow(Error)
    expect(() => svc.createStoreAlipay({ storeId: store.id, name: '   ' })).toThrow(Error)
  })

  it('creates procurement linked to multiple stores and lists it', () => {
    insertAccount(db, 'acc-store-1', 'store')
    insertAccount(db, 'acc-store-2', 'store')
    insertAccount(db, 'acc-proc', 'procurement')
    const s1 = svc.createStore({ name: '店铺1', storeAccountId: 'acc-store-1' })
    const s2 = svc.createStore({ name: '店铺2', storeAccountId: 'acc-store-2' })
    const p = svc.createProcurement({
      accountId: 'acc-proc',
      alipayName: ' 采购支付宝A ',
      account1688Name: ' 1688-A ',
      storeIds: [s1.id, s2.id],
    })
    expect(p).toEqual({
      alipayAccountId: 'id-3',
      alipayName: '采购支付宝A',
      accountId: 'acc-proc',
      account1688: { id: 'id-4', name: '1688-A' },
      storeIds: [s1.id, s2.id],
    })
    expect(svc.listProcurementAlipays()).toEqual([{ ...p, storeIds: [s1.id, s2.id] }])
    expect(svc.listProcurementAlipays()[0].account1688.name).toBe('1688-A')
  })

  it('dedupes storeIds preserving order', () => {
    insertAccount(db, 'acc-store-1', 'store')
    insertAccount(db, 'acc-store-2', 'store')
    insertAccount(db, 'acc-proc', 'procurement')
    const s1 = svc.createStore({ name: '店铺1', storeAccountId: 'acc-store-1' })
    const s2 = svc.createStore({ name: '店铺2', storeAccountId: 'acc-store-2' })
    const p = svc.createProcurement({
      accountId: 'acc-proc',
      alipayName: '采购支付宝A',
      account1688Name: '1688-A',
      storeIds: [s2.id, s1.id, s2.id],
    })
    expect(p.storeIds).toEqual([s2.id, s1.id])
    expect(svc.listProcurementAlipays()[0].storeIds).toEqual([s2.id, s1.id])
  })

  it('lists multiple procurement links ordered by creation', () => {
    insertAccount(db, 'acc-proc-1', 'procurement')
    insertAccount(db, 'acc-proc-2', 'procurement')
    const p1 = svc.createProcurement({
      accountId: 'acc-proc-1',
      alipayName: '采购支付宝1',
      account1688Name: '1688-1',
      storeIds: [],
    })
    const p2 = svc.createProcurement({
      accountId: 'acc-proc-2',
      alipayName: '采购支付宝2',
      account1688Name: '1688-2',
      storeIds: [],
    })
    expect(svc.listProcurementAlipays()).toEqual([p1, p2])
  })

  it('rejects procurement account that is not type procurement', () => {
    insertAccount(db, 'acc-store-1', 'store')
    expect(() =>
      svc.createProcurement({
        accountId: 'acc-store-1',
        alipayName: '采购支付宝',
        account1688Name: '1688',
        storeIds: [],
      })
    ).toThrow(Error)
    expect(() =>
      svc.createProcurement({
        accountId: 'missing',
        alipayName: '采购支付宝',
        account1688Name: '1688',
        storeIds: [],
      })
    ).toThrow(Error)
    expect(svc.listProcurementAlipays()).toEqual([])
  })

  it('rejects duplicate procurement for the same account', () => {
    insertAccount(db, 'acc-proc', 'procurement')
    svc.createProcurement({
      accountId: 'acc-proc',
      alipayName: '采购支付宝A',
      account1688Name: '1688-A',
      storeIds: [],
    })
    expect(() =>
      svc.createProcurement({
        accountId: 'acc-proc',
        alipayName: '采购支付宝B',
        account1688Name: '1688-B',
        storeIds: [],
      })
    ).toThrow(Error)
    expect(svc.listProcurementAlipays()).toHaveLength(1)
  })

  it('rejects empty procurement names', () => {
    insertAccount(db, 'acc-proc', 'procurement')
    expect(() =>
      svc.createProcurement({
        accountId: 'acc-proc',
        alipayName: '  ',
        account1688Name: '1688-A',
        storeIds: [],
      })
    ).toThrow(Error)
    expect(() =>
      svc.createProcurement({
        accountId: 'acc-proc',
        alipayName: '采购支付宝A',
        account1688Name: ' ',
        storeIds: [],
      })
    ).toThrow(Error)
    expect(svc.listProcurementAlipays()).toEqual([])
  })

  it('rolls back everything when a store id does not exist', () => {
    insertAccount(db, 'acc-store-1', 'store')
    insertAccount(db, 'acc-proc', 'procurement')
    const s1 = svc.createStore({ name: '店铺1', storeAccountId: 'acc-store-1' })
    expect(() =>
      svc.createProcurement({
        accountId: 'acc-proc',
        alipayName: '采购支付宝A',
        account1688Name: '1688-A',
        storeIds: [s1.id, 'missing-store'],
      })
    ).toThrow(Error)
    expect(db.prepare('SELECT COUNT(*) AS n FROM alipay_accounts').get()).toEqual({ n: 0 })
    expect(db.prepare('SELECT COUNT(*) AS n FROM accounts_1688').get()).toEqual({ n: 0 })
    expect(db.prepare('SELECT COUNT(*) AS n FROM procurement_account_stores').get()).toEqual({ n: 0 })
    expect(svc.listProcurementAlipays()).toEqual([])
    // after a failed attempt the same procurement account can be created successfully
    const p = svc.createProcurement({
      accountId: 'acc-proc',
      alipayName: '采购支付宝A',
      account1688Name: '1688-A',
      storeIds: [s1.id],
    })
    expect(svc.listProcurementAlipays()).toEqual([p])
  })

  it('creates and lists operators, rejecting empty and duplicate names', () => {
    const op = svc.createOperator('  张三  ')
    expect(op).toEqual({ id: 'id-1', name: '张三' })
    expect(svc.listOperators()).toEqual([op])
    expect(() => svc.createOperator('   ')).toThrow(Error)
    expect(() => svc.createOperator('张三')).toThrow(Error)
    expect(svc.listOperators()).toEqual([op])
  })

  it('lists operators ordered by creation', () => {
    const a = svc.createOperator('张三')
    const b = svc.createOperator('李四')
    expect(svc.listOperators()).toEqual([a, b])
  })
})
