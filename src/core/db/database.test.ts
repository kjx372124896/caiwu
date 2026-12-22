import { describe, expect, it } from 'vitest'
import { DEFAULT_JST_EXPORT_FIELDS, DEFAULT_JST_EXPORT_FIELDS_TEXT } from '../collection/items/jstExportConfig'
import { quoteIdent, writeCollectionRows } from '../collection/tables'
import { MIGRATIONS } from './schema'
import { migrate, openDatabase, transaction } from './database'

describe('database', () => {
  it('applies migrations idempotently and creates the current tables', () => {
    const db = openDatabase(':memory:')
    migrate(db)
    migrate(db)
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((r) => r.name)
    for (const t of ['account_categories', 'category_fields', 'category_relations', 'accounts', 'account_field_values', 'account_links', 'collection_bindings', 'collection_batches', 'collection_runs', 'collection_item_tables', 'jst_orders', 'jst_refunds', 'stat_bindings', 'statistics_runs', 'statistics_results', 'statistics_exceptions', 'raw_files', 'settings', 'wps_spreadsheets', '原始文件', '采集数据表', '采集数据表列', '支付宝账单账号映射', '手工支付宝匹配', '手工支付宝匹配订单', '手工登记匹配', '手工登记匹配订单'])
      expect(tables).toContain(t)
    const rows = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as { version: number }[]
    expect(rows.map((r) => r.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13])
    const accountColumns = (db.prepare('PRAGMA table_info(accounts)').all() as { name: string }[]).map((r) => r.name)
    expect(accountColumns).toContain('default_login_url')
    const categoryColumns = (db.prepare('PRAGMA table_info(account_categories)').all() as { name: string }[]).map((r) => r.name)
    expect(categoryColumns).toContain('is_builtin')
  })

  it('adds an empty default login page when upgrading a version 2 database', () => {
    const db = openDatabase(':memory:')
    db.exec(`CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
      INSERT INTO schema_migrations VALUES (1, 'x'), (2, 'x');`)
    const v2 = MIGRATIONS.find((migration) => migration.version === 2)!
    db.exec(v2.sql)
    db.prepare(
      `INSERT INTO account_categories (id, name, profile_prefix, sort_order, created_at, updated_at)
       VALUES ('cat', '聚水潭', 'jst', 1, 'x', 'x')`,
    ).run()
    db.prepare(
      `INSERT INTO accounts (id, category_id, name, profile_dir_name, created_at, updated_at)
       VALUES ('acc', 'cat', '一号', '聚水潭一号', 'x', 'x')`,
    ).run()
    migrate(db)
    expect(db.prepare('SELECT default_login_url FROM accounts WHERE id = ?').get('acc')).toEqual({
      default_login_url: '',
    })
  })

  it('removes legacy Jushuitan report columns and keeps only export flow fields', () => {
    const db = openDatabase(':memory:')
    db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)')
    for (const migration of MIGRATIONS.filter((entry) => entry.version <= 6)) {
      db.exec(migration.sql)
      db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)').run(
        migration.version,
        'x',
      )
    }

    const legacyColumns = ['订单类型', 'shop_buyer_id', '销售金额', '买家实收']
    const allColumns = ['_wb_row_id', '_wb_raw_file_id', '_wb_account_id', '_wb_period', ...legacyColumns, ...DEFAULT_JST_EXPORT_FIELDS]
    db.exec(
      `CREATE TABLE "jst_orders_data" (${allColumns
        .map((name) => (name === '_wb_row_id' ? `"${name}" INTEGER PRIMARY KEY AUTOINCREMENT` : `${quoteIdent(name)} ${name.startsWith('_wb_') ? 'TEXT' : ''}`))
        .join(', ')})`,
    )
    db.prepare(
      `INSERT INTO collection_item_tables (item_id, table_name, title, columns_json, updated_at)
       VALUES ('jst-orders', 'jst_orders_data', '聚水潭订单明细', ?, 'old')`,
    ).run(JSON.stringify([...legacyColumns, ...DEFAULT_JST_EXPORT_FIELDS]))
    db.prepare(
      `INSERT INTO "jst_orders_data" ("_wb_raw_file_id", "_wb_account_id", "_wb_period",
         "订单类型", "内部订单号", "线上订单号", "店铺名称", "卖家实收")
       VALUES ('rf-1', 'acc-1', '2026-11', '旧类型', 2450750, 'TB1', '联调店', 99.5)`,
    ).run()

    migrate(db)

    const physicalColumns = (
      db.prepare(`PRAGMA table_info("jst_orders_data")`).all() as { name: string }[]
    ).map((row) => row.name)
    expect(physicalColumns).toEqual([
      '_wb_row_id',
      '_wb_raw_file_id',
      '_wb_account_id',
      '_wb_period',
      ...DEFAULT_JST_EXPORT_FIELDS,
    ])
    for (const legacy of legacyColumns) expect(physicalColumns).not.toContain(legacy)

    const meta = db
      .prepare("SELECT columns_json FROM collection_item_tables WHERE item_id = 'jst-orders'")
      .get() as { columns_json: string }
    expect(JSON.parse(meta.columns_json)).toEqual([...DEFAULT_JST_EXPORT_FIELDS])

    const row = db
      .prepare(
        `SELECT "_wb_period" AS period, "内部订单号" AS orderId, "线上订单号" AS onlineId,
                "店铺名称" AS store, "卖家实收" AS income
         FROM "jst_orders_data"`,
      )
      .get()
    expect(row).toEqual({
      period: '2026-11',
      orderId: 2450750,
      onlineId: 'TB1',
      store: '联调店',
      income: 99.5,
    })

    const next = writeCollectionRows(db, {
      itemId: 'jst-orders',
      tableName: 'jst_orders_data',
      title: '聚水潭订单明细',
      rawFileId: 'rf-2',
      accountId: 'acc-1',
      period: '2026-12',
      rows: [{ 内部订单号: 2450999, 店铺名称: '新店' }],
      now: '2026-12-19T00:00:00.000Z',
    })
    expect(next.columns).toEqual([...DEFAULT_JST_EXPORT_FIELDS])
    const afterColumns = (
      db.prepare(`PRAGMA table_info("jst_orders_data")`).all() as { name: string }[]
    ).map((row) => row.name)
    expect(afterColumns).toEqual(physicalColumns)
  })

  it('filters legacy metadata columns even when the Jushuitan data table does not exist yet', () => {
    const db = openDatabase(':memory:')
    db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)')
    for (const migration of MIGRATIONS.filter((entry) => entry.version <= 6)) {
      db.exec(migration.sql)
      db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)').run(
        migration.version,
        'x',
      )
    }
    db.prepare(
      `INSERT INTO collection_item_tables (item_id, table_name, title, columns_json, updated_at)
       VALUES ('jst-orders', 'jst_orders_data', '聚水潭订单明细', ?, 'old')`,
    ).run(JSON.stringify(['订单类型', '内部订单号', '销售金额', '店铺名称']))

    migrate(db)

    const meta = db
      .prepare("SELECT columns_json FROM collection_item_tables WHERE item_id = 'jst-orders'")
      .get() as { columns_json: string }
    expect(JSON.parse(meta.columns_json)).toEqual(['内部订单号', '店铺名称'])
  })

  it('rolls back a failed transaction', () => {
    const db = openDatabase(':memory:')
    migrate(db)
    expect(() => transaction(db, () => { db.exec("INSERT INTO settings(key, value) VALUES ('a', '1')"); throw new Error('boom') })).toThrow('boom')
    expect(db.prepare('SELECT COUNT(*) AS n FROM settings').get()).toEqual({ n: 0 })
  })
})

describe('migration v10', () => {
  const legacyDefaultFields = [
    '内部订单号',
    '线上订单号',
    '店铺编号',
    '店铺名称',
    '平台站点',
    '付款日期',
    '状态',
    '快递公司',
    '快递单号',
    '省份',
    '城市',
    '区县',
    '买家留言',
    '订单备注',
    '旗帜',
    '确认收货时间',
    '买家实付金额',
    '卖家实收金额',
    '子订单编号',
    '线上子订单编号',
    '商品编码',
    '商品名称',
    '颜色及规格',
    '数量',
    '子订单状态',
    '店铺款式编码',
    '店铺商品编码',
    '买家实付',
    '卖家实收',
  ].join(',')

  function buildV9Database() {
    const db = openDatabase(':memory:')
    db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)')
    for (const migration of MIGRATIONS.filter((entry) => entry.version <= 9)) {
      db.exec(migration.sql)
      migration.up?.(db)
      db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)').run(
        migration.version,
        'x',
      )
    }
    return db
  }

  it('appends refund fields to saved Jushuitan order bindings that still use the old default list', () => {
    const db = buildV9Database()
    const insert = db.prepare(
      `INSERT INTO collection_bindings (item_id, account_ids_json, params_json, enabled, updated_at)
       VALUES (?, '[]', ?, 1, 'x')`,
    )
    insert.run('jst-orders', JSON.stringify({ exportFields: legacyDefaultFields }))
    insert.run('alibaba-orders', JSON.stringify({ exportFields: legacyDefaultFields }))
    db.prepare(
      `INSERT INTO collection_bindings (item_id, account_ids_json, params_json, enabled, updated_at)
       VALUES ('stat-item', '[]', ?, 1, 'x')`,
    ).run(JSON.stringify({ exportFields: legacyDefaultFields }))
    // 自定义字段清单不能被迁移改写
    db.prepare(
      `UPDATE collection_bindings SET params_json = ? WHERE item_id = 'alibaba-orders'`,
    ).run(JSON.stringify({ exportFields: '内部订单号,店铺名称' }))

    migrate(db)

    const readParams = (itemId: string) =>
      JSON.parse(
        (
          db
            .prepare('SELECT params_json FROM collection_bindings WHERE item_id = ?')
            .get(itemId) as { params_json: string }
        ).params_json,
      )
    expect(readParams('jst-orders')).toEqual({ exportFields: DEFAULT_JST_EXPORT_FIELDS_TEXT })
    expect(readParams('alibaba-orders')).toEqual({ exportFields: '内部订单号,店铺名称' })
    expect(readParams('stat-item')).toEqual({ exportFields: legacyDefaultFields })
    db.close()
  })

  it('leaves custom Jushuitan order field lists and other params untouched', () => {
    const db = buildV9Database()
    db.prepare(
      `INSERT INTO collection_bindings (item_id, account_ids_json, params_json, enabled, updated_at)
       VALUES ('jst-orders', '[]', ?, 1, 'x')`,
    ).run(JSON.stringify({ exportFields: '内部订单号,店铺名称' }))

    migrate(db)

    const params = JSON.parse(
      (
        db.prepare("SELECT params_json FROM collection_bindings WHERE item_id = 'jst-orders'").get() as {
          params_json: string
        }
      ).params_json,
    )
    expect(params).toEqual({ exportFields: '内部订单号,店铺名称' })
    db.close()
  })

  it('upgrades a saved list that only appended refund status to the new default', () => {
    const db = buildV9Database()
    const partial = `${legacyDefaultFields},退款状态`
    db.prepare(
      `INSERT INTO collection_bindings (item_id, account_ids_json, params_json, enabled, updated_at)
       VALUES ('jst-orders', '[]', ?, 1, 'x')`,
    ).run(JSON.stringify({ exportFields: partial }))

    migrate(db)

    const params = JSON.parse(
      (
        db.prepare("SELECT params_json FROM collection_bindings WHERE item_id = 'jst-orders'").get() as {
          params_json: string
        }
      ).params_json,
    )
    expect(params).toEqual({ exportFields: DEFAULT_JST_EXPORT_FIELDS_TEXT })
    db.close()
  })
})

describe('migration v12', () => {
  const v11DefaultFields = [...DEFAULT_JST_EXPORT_FIELDS.filter((field) => field !== '店铺状态')].join(',')

  function buildV11Database() {
    const db = openDatabase(':memory:')
    db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)')
    for (const migration of MIGRATIONS.filter((entry) => entry.version <= 11)) {
      db.exec(migration.sql)
      migration.up?.(db)
      db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)').run(
        migration.version,
        'x',
      )
    }
    return db
  }

  it('appends store status to saved Jushuitan order bindings using the previous default list', () => {
    const db = buildV11Database()
    const insert = db.prepare(
      `INSERT INTO collection_bindings (item_id, account_ids_json, params_json, enabled, updated_at)
       VALUES (?, '[]', ?, 1, 'x')`,
    )
    insert.run('jst-orders', JSON.stringify({ exportFields: v11DefaultFields }))
    insert.run('alibaba-orders', JSON.stringify({ exportFields: v11DefaultFields }))

    migrate(db)

    const readParams = (itemId: string) =>
      JSON.parse(
        (
          db
            .prepare('SELECT params_json FROM collection_bindings WHERE item_id = ?')
            .get(itemId) as { params_json: string }
        ).params_json,
      )
    expect(readParams('jst-orders')).toEqual({ exportFields: DEFAULT_JST_EXPORT_FIELDS_TEXT })
    expect(readParams('alibaba-orders')).toEqual({ exportFields: v11DefaultFields })
    db.close()
  })

  it('leaves custom Jushuitan order field lists untouched', () => {
    const db = buildV11Database()
    db.prepare(
      `INSERT INTO collection_bindings (item_id, account_ids_json, params_json, enabled, updated_at)
       VALUES ('jst-orders', '[]', ?, 1, 'x')`,
    ).run(JSON.stringify({ exportFields: '内部订单号,店铺名称' }))

    migrate(db)

    const params = JSON.parse(
      (
        db.prepare("SELECT params_json FROM collection_bindings WHERE item_id = 'jst-orders'").get() as {
          params_json: string
        }
      ).params_json,
    )
    expect(params).toEqual({ exportFields: '内部订单号,店铺名称' })
    db.close()
  })
})
