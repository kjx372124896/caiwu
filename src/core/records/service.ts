import { randomUUID } from 'node:crypto'
import { transaction, type Db } from '../db/database'

export interface Store {
  id: string
  name: string
  storeAccountId: string
  jstAccountId: string | null
  enabled: boolean
  note: string
}

export interface AlipayAccount {
  id: string
  name: string
  kind: 'store' | 'procurement'
  accountId: string
  storeId: string | null
}

export interface ProcurementLink {
  alipayAccountId: string
  alipayName: string
  accountId: string
  account1688: { id: string; name: string }
  storeIds: string[]
}

export interface RecordsService {
  createStore(input: { name: string; storeAccountId: string; jstAccountId?: string | null; note?: string }): Store
  listStores(): Store[]
  createStoreAlipay(input: { storeId: string; name: string }): AlipayAccount
  createProcurement(input: {
    accountId: string
    alipayName: string
    account1688Name: string
    storeIds: string[]
  }): ProcurementLink
  listProcurementAlipays(): ProcurementLink[]
  createOperator(name: string): { id: string; name: string }
  listOperators(): { id: string; name: string }[]
}

interface StoreRow {
  id: string
  name: string
  store_account_id: string
  jst_account_id: string | null
  enabled: number
  note: string
  created_at: string
}

interface AccountRefRow {
  id: string
  type: string
}

interface AlipayRow {
  id: string
  name: string
  kind: 'store' | 'procurement'
  account_id: string
  store_id: string | null
}

function rowToStore(row: StoreRow): Store {
  return {
    id: row.id,
    name: row.name,
    storeAccountId: row.store_account_id,
    jstAccountId: row.jst_account_id ?? null,
    enabled: Boolean(row.enabled),
    note: row.note,
  }
}

function trimName(value: string, label: string): string {
  const name = value.trim()
  if (!name) throw new Error(`${label}不能为空`)
  return name
}

export function createRecordsService(
  db: Db,
  deps?: { newId?: () => string; now?: () => Date }
): RecordsService {
  const newId = deps?.newId ?? randomUUID
  const now = deps?.now ?? (() => new Date())
  const timestamp = (): string => now().toISOString()

  const getAccount = (id: string, label: string): AccountRefRow => {
    const row = db.prepare('SELECT id, type FROM accounts WHERE id = ?').get(id) as AccountRefRow | undefined
    if (!row) throw new Error(`${label}账号不存在：${id}`)
    return row
  }

  return {
    createStore(input) {
      const name = trimName(input.name, '店铺名称')
      const note = (input.note ?? '').trim()
      const storeAccount = getAccount(input.storeAccountId, '店铺')
      if (storeAccount.type !== 'store') {
        throw new Error(`账号 ${input.storeAccountId} 不是店铺类型账号`)
      }
      const existing = db
        .prepare('SELECT id FROM stores WHERE store_account_id = ?')
        .get(input.storeAccountId) as { id: string } | undefined
      if (existing) {
        throw new Error(`店铺账号 ${input.storeAccountId} 已被其他店铺使用`)
      }
      if (input.jstAccountId != null) {
        const jstAccount = getAccount(input.jstAccountId, '聚水潭')
        if (jstAccount.type !== 'jst') {
          throw new Error(`账号 ${input.jstAccountId} 不是聚水潭类型账号`)
        }
      }
      const store: Store = {
        id: newId(),
        name,
        storeAccountId: input.storeAccountId,
        jstAccountId: input.jstAccountId ?? null,
        enabled: true,
        note,
      }
      db.prepare(
        'INSERT INTO stores (id, name, store_account_id, jst_account_id, enabled, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(store.id, store.name, store.storeAccountId, store.jstAccountId, 1, store.note, timestamp())
      return store
    },

    listStores() {
      const rows = db
        .prepare('SELECT * FROM stores ORDER BY created_at, id')
        .all() as unknown as StoreRow[]
      return rows.map(rowToStore)
    },

    createStoreAlipay(input) {
      const name = trimName(input.name, '支付宝名称')
      const store = db
        .prepare('SELECT id, store_account_id FROM stores WHERE id = ?')
        .get(input.storeId) as { id: string; store_account_id: string } | undefined
      if (!store) throw new Error(`店铺不存在：${input.storeId}`)
      const existing = db
        .prepare("SELECT id FROM alipay_accounts WHERE kind = 'store' AND store_id = ?")
        .get(input.storeId) as { id: string } | undefined
      if (existing) throw new Error(`店铺 ${input.storeId} 已绑定支付宝账号`)
      const alipay: AlipayAccount = {
        id: newId(),
        name,
        kind: 'store',
        accountId: store.store_account_id,
        storeId: store.id,
      }
      db.prepare(
        'INSERT INTO alipay_accounts (id, name, kind, account_id, store_id, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(alipay.id, alipay.name, alipay.kind, alipay.accountId, alipay.storeId, timestamp())
      return alipay
    },

    createProcurement(input) {
      const alipayName = trimName(input.alipayName, '采购支付宝名称')
      const account1688Name = trimName(input.account1688Name, '1688账号名称')
      const account = getAccount(input.accountId, '采购支付宝')
      if (account.type !== 'procurement') {
        throw new Error(`账号 ${input.accountId} 不是采购类型账号`)
      }
      const storeIds = [...new Set(input.storeIds)]

      return transaction(db, () => {
        const existing = db
          .prepare("SELECT id FROM alipay_accounts WHERE kind = 'procurement' AND account_id = ?")
          .get(input.accountId) as { id: string } | undefined
        if (existing) throw new Error(`采购账号 ${input.accountId} 已绑定支付宝`)

        const alipayAccountId = newId()
        db.prepare(
          'INSERT INTO alipay_accounts (id, name, kind, account_id, store_id, created_at) VALUES (?, ?, ?, ?, NULL, ?)'
        ).run(alipayAccountId, alipayName, 'procurement', input.accountId, timestamp())

        const account1688Id = newId()
        db.prepare(
          'INSERT INTO accounts_1688 (id, name, alipay_account_id, created_at) VALUES (?, ?, ?, ?)'
        ).run(account1688Id, account1688Name, alipayAccountId, timestamp())

        const checkStore = db.prepare('SELECT id FROM stores WHERE id = ?')
        const insertLink = db.prepare(
          'INSERT INTO procurement_account_stores (alipay_account_id, store_id) VALUES (?, ?)'
        )
        for (const storeId of storeIds) {
          if (!checkStore.get(storeId)) throw new Error(`店铺不存在：${storeId}`)
          insertLink.run(alipayAccountId, storeId)
        }

        return {
          alipayAccountId,
          alipayName,
          accountId: input.accountId,
          account1688: { id: account1688Id, name: account1688Name },
          storeIds,
        }
      })
    },

    listProcurementAlipays() {
      const rows = db
        .prepare(
          `SELECT a.id AS alipay_account_id, a.name AS alipay_name, a.account_id,
                  x.id AS a1688_id, x.name AS a1688_name
           FROM alipay_accounts a
           JOIN accounts_1688 x ON x.alipay_account_id = a.id
           WHERE a.kind = 'procurement'
           ORDER BY a.created_at, a.id`
        )
        .all() as unknown as {
        alipay_account_id: string
        alipay_name: string
        account_id: string
        a1688_id: string
        a1688_name: string
      }[]
      const storeRows = db.prepare(
        'SELECT store_id FROM procurement_account_stores WHERE alipay_account_id = ? ORDER BY rowid'
      )
      return rows.map((row) => ({
        alipayAccountId: row.alipay_account_id,
        alipayName: row.alipay_name,
        accountId: row.account_id,
        account1688: { id: row.a1688_id, name: row.a1688_name },
        storeIds: (storeRows.all(row.alipay_account_id) as { store_id: string }[]).map((r) => r.store_id),
      }))
    },

    createOperator(rawName) {
      const name = trimName(rawName, '运营名称')
      const existing = db.prepare('SELECT id FROM operators WHERE name = ?').get(name) as
        | { id: string }
        | undefined
      if (existing) throw new Error(`运营名称已存在：${name}`)
      const operator = { id: newId(), name }
      db.prepare('INSERT INTO operators (id, name, created_at) VALUES (?, ?, ?)').run(
        operator.id,
        operator.name,
        timestamp()
      )
      return operator
    },

    listOperators() {
      const rows = db
        .prepare('SELECT id, name FROM operators ORDER BY created_at, id')
        .all() as unknown as { id: string; name: string }[]
      return rows.map((row) => ({ id: row.id, name: row.name }))
    },
  }
}
