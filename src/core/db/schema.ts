import {
  DEFAULT_JST_EXPORT_FIELDS,
  DEFAULT_JST_EXPORT_FIELDS_TEXT,
  LEGACY_JST_EXPORT_FIELDS,
} from '../collection/items/jstExportConfig'
import type { Db } from './database'

export interface Migration {
  version: number
  sql: string
  up?: (db: Db) => void
}

const JST_ORDERS_ITEM_ID = 'jst-orders'
const JST_ORDERS_DATA_TABLE = 'jst_orders_data'
const COLLECTION_SYSTEM_COLUMNS = ['_wb_row_id', '_wb_raw_file_id', '_wb_account_id', '_wb_period']

function quoteIdent(name: string): string {
  return '"' + name.replace(/"/g, '""') + '"'
}

/**
 * 迁移 v7：聚水潭订单数据表早期由报表 JSON 接口采集，旧接口字段混入
 * `jst_orders_data`；新采集流程走 exportOrder 导出（字段清单为
 * DEFAULT_JST_EXPORT_FIELDS）。这里重建数据表并改写元数据，只保留系统列与
 * 新采集流程字段，旧字段对应的列被移除，已有行中保留字段的值照常保留。
 */
function removeLegacyJstOrderFields(db: Db): void {
  const desired = [...DEFAULT_JST_EXPORT_FIELDS]
  const desiredSet = new Set(desired)
  const systemSet = new Set(COLLECTION_SYSTEM_COLUMNS)
  const table = JST_ORDERS_DATA_TABLE

  const tableExists =
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !==
    undefined

  let allowedColumns = desired
  if (tableExists) {
    const existing = (
      db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all() as { name: string }[]
    ).map((row) => row.name)
    const existingSet = new Set(existing)
    const obsolete = existing.filter((name) => !systemSet.has(name) && !desiredSet.has(name))
    allowedColumns = desired.filter((name) => existingSet.has(name))

    if (obsolete.length > 0) {
      const tmp = `${table}__cleanup`
      db.exec(`DROP TABLE IF EXISTS ${quoteIdent(tmp)}`)
      const definitions = [
        '"_wb_row_id" INTEGER PRIMARY KEY AUTOINCREMENT',
        '"_wb_raw_file_id" TEXT NOT NULL',
        '"_wb_account_id" TEXT NOT NULL',
        '"_wb_period" TEXT NOT NULL',
        ...allowedColumns.map(quoteIdent),
      ]
      db.exec(`CREATE TABLE ${quoteIdent(tmp)} (${definitions.join(', ')})`)

      const copyColumns = [
        ...COLLECTION_SYSTEM_COLUMNS.filter((name) => existingSet.has(name)),
        ...allowedColumns,
      ]
      if (copyColumns.length > 0) {
        const columnList = copyColumns.map(quoteIdent).join(', ')
        db.exec(
          `INSERT INTO ${quoteIdent(tmp)} (${columnList})
           SELECT ${columnList} FROM ${quoteIdent(table)}`,
        )
      }
      db.exec(`DROP TABLE ${quoteIdent(table)}`)
      db.exec(`ALTER TABLE ${quoteIdent(tmp)} RENAME TO ${quoteIdent(table)}`)
    }
  }

  const meta = db
    .prepare('SELECT columns_json FROM collection_item_tables WHERE item_id = ?')
    .get(JST_ORDERS_ITEM_ID) as { columns_json: string } | undefined
  if (!meta) return

  let metaColumns: string[] = []
  try {
    const parsed: unknown = JSON.parse(meta.columns_json)
    if (Array.isArray(parsed)) {
      metaColumns = parsed.filter((entry): entry is string => typeof entry === 'string')
    }
  } catch {
    metaColumns = []
  }
  const metaColumnSet = new Set(metaColumns)
  const allowedSet = new Set(allowedColumns)
  const nextColumns = desired.filter(
    (name) => allowedSet.has(name) && (tableExists || metaColumnSet.has(name)),
  )
  db.prepare('UPDATE collection_item_tables SET columns_json = ? WHERE item_id = ?').run(
    JSON.stringify(nextColumns),
    JST_ORDERS_ITEM_ID,
  )
}

/**
 * 迁移 v10：默认导出字段新增「订单退款金额」「退款状态」。已保存的
 * jst-orders 绑定仍带着旧默认字段清单，这里仅当它恰好等于旧默认清单（或为空）
 * 时替换为新默认清单；自定义字段清单保持不变。
 */
function upgradeJstOrdersRefundExportFields(db: Db): void {
  const rows = db
    .prepare('SELECT params_json FROM collection_bindings WHERE item_id = ?')
    .all(JST_ORDERS_ITEM_ID) as { params_json: string }[]
  const update = db.prepare('UPDATE collection_bindings SET params_json = ? WHERE item_id = ?')
  for (const row of rows) {
    let parsed: unknown
    try {
      parsed = JSON.parse(row.params_json)
    } catch {
      continue
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
    const params = parsed as Record<string, unknown>
    if (typeof params.exportFields !== 'string') continue
    const fields = params.exportFields
      .split(/[,，;；\n]+/)
      .map((part) => part.trim())
      .filter((part) => part !== '')
    const isLegacyDefault =
      fields.length === LEGACY_JST_EXPORT_FIELDS.length &&
      fields.every((field, index) => field === LEGACY_JST_EXPORT_FIELDS[index])
    if (!isLegacyDefault && fields.length > 0) continue
    params.exportFields = DEFAULT_JST_EXPORT_FIELDS_TEXT
    update.run(JSON.stringify(params), JST_ORDERS_ITEM_ID)
  }
}

/**
 * 迁移 v11：兼容在 v10 之前手工只追加过「退款状态」的 jst-orders 绑定，
 * 把它同样升级为包含「订单退款金额」「退款状态」的新默认清单；自定义清单保持不变。
 */
function upgradeJstOrdersPartialRefundExportFields(db: Db): void {
  const expected = [...LEGACY_JST_EXPORT_FIELDS, '退款状态']
  const rows = db
    .prepare('SELECT params_json FROM collection_bindings WHERE item_id = ?')
    .all(JST_ORDERS_ITEM_ID) as { params_json: string }[]
  const update = db.prepare('UPDATE collection_bindings SET params_json = ? WHERE item_id = ?')
  for (const row of rows) {
    let parsed: unknown
    try {
      parsed = JSON.parse(row.params_json)
    } catch {
      continue
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
    const params = parsed as Record<string, unknown>
    if (typeof params.exportFields !== 'string') continue
    const fields = params.exportFields
      .split(/[,，;；\n]+/)
      .map((part) => part.trim())
      .filter((part) => part !== '')
    const isPartialDefault =
      fields.length === expected.length && fields.every((field, index) => field === expected[index])
    if (!isPartialDefault) continue
    params.exportFields = DEFAULT_JST_EXPORT_FIELDS_TEXT
    update.run(JSON.stringify(params), JST_ORDERS_ITEM_ID)
  }
}

/**
 * 迁移 v12：默认导出字段新增「店铺状态」，把仍等于上一版默认清单的
 * jst-orders 绑定升级为最新默认清单；自定义清单保持不变。
 */
function upgradeJstOrdersStoreStatusExportField(db: Db): void {
  const expected = [...LEGACY_JST_EXPORT_FIELDS, '订单退款金额', '退款状态']
  const rows = db
    .prepare('SELECT params_json FROM collection_bindings WHERE item_id = ?')
    .all(JST_ORDERS_ITEM_ID) as { params_json: string }[]
  const update = db.prepare('UPDATE collection_bindings SET params_json = ? WHERE item_id = ?')
  for (const row of rows) {
    let parsed: unknown
    try {
      parsed = JSON.parse(row.params_json)
    } catch {
      continue
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
    const params = parsed as Record<string, unknown>
    if (typeof params.exportFields !== 'string') continue
    const fields = params.exportFields
      .split(/[,，;；\n]+/)
      .map((part) => part.trim())
      .filter((part) => part !== '')
    const isPreviousDefault =
      fields.length === expected.length &&
      fields.every((field, index) => field === expected[index])
    if (!isPreviousDefault) continue
    params.exportFields = DEFAULT_JST_EXPORT_FIELDS_TEXT
    update.run(JSON.stringify(params), JST_ORDERS_ITEM_ID)
  }
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    sql: `
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE accounts (
  id TEXT PRIMARY KEY, type TEXT NOT NULL, name TEXT NOT NULL,
  fields_json TEXT NOT NULL DEFAULT '{}', profile_dir TEXT NOT NULL UNIQUE,
  profile_id TEXT, login_status TEXT NOT NULL DEFAULT 'pending_login',
  last_used_at TEXT, archived_at TEXT, created_at TEXT NOT NULL);
CREATE TABLE stores (
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE,
  store_account_id TEXT NOT NULL UNIQUE REFERENCES accounts(id),
  jst_account_id TEXT REFERENCES accounts(id),
  enabled INTEGER NOT NULL DEFAULT 1, note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
CREATE TABLE alipay_accounts (
  id TEXT PRIMARY KEY, name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('store','procurement')),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  store_id TEXT REFERENCES stores(id), created_at TEXT NOT NULL);
CREATE UNIQUE INDEX idx_alipay_store ON alipay_accounts(store_id) WHERE kind='store';
CREATE UNIQUE INDEX idx_alipay_proc_account ON alipay_accounts(account_id) WHERE kind='procurement';
CREATE TABLE procurement_account_stores (
  alipay_account_id TEXT NOT NULL REFERENCES alipay_accounts(id) ON DELETE CASCADE,
  store_id TEXT NOT NULL REFERENCES stores(id), PRIMARY KEY (alipay_account_id, store_id));
CREATE TABLE accounts_1688 (
  id TEXT PRIMARY KEY, name TEXT NOT NULL,
  alipay_account_id TEXT NOT NULL UNIQUE REFERENCES alipay_accounts(id), created_at TEXT NOT NULL);
CREATE TABLE operators (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL);
CREATE TABLE raw_files (
  id TEXT PRIMARY KEY, path TEXT NOT NULL, sha256 TEXT NOT NULL, source TEXT NOT NULL,
  period TEXT NOT NULL, owner_type TEXT NOT NULL, owner_id TEXT NOT NULL,
  batch_id TEXT NOT NULL, is_current INTEGER NOT NULL DEFAULT 1,
  parse_status TEXT NOT NULL DEFAULT 'pending', imported_at TEXT NOT NULL,
  UNIQUE(source, period, owner_type, owner_id, sha256));
CREATE TABLE jst_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT, raw_file_id TEXT NOT NULL REFERENCES raw_files(id),
  store_id TEXT NOT NULL REFERENCES stores(id), order_no TEXT NOT NULL, biz_date TEXT NOT NULL,
  amount_cents INTEGER NOT NULL, expense_cents INTEGER NOT NULL DEFAULT 0, raw_json TEXT NOT NULL);
CREATE TABLE jst_refunds (
  id INTEGER PRIMARY KEY AUTOINCREMENT, raw_file_id TEXT NOT NULL REFERENCES raw_files(id),
  store_id TEXT NOT NULL REFERENCES stores(id), order_no TEXT NOT NULL, biz_date TEXT NOT NULL,
  amount_cents INTEGER NOT NULL, raw_json TEXT NOT NULL);
CREATE TABLE reconciliation_runs (
  id TEXT PRIMARY KEY, item_id TEXT NOT NULL, period TEXT NOT NULL, params_json TEXT NOT NULL,
  input_raw_file_ids_json TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL, error TEXT,
  details_json TEXT NOT NULL DEFAULT '[]', started_at TEXT NOT NULL, finished_at TEXT);
CREATE TABLE reconciliation_results (
  id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL REFERENCES reconciliation_runs(id),
  store_id TEXT, metric_key TEXT NOT NULL, label TEXT NOT NULL, value_cents INTEGER NOT NULL, note TEXT);
CREATE TABLE exceptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, biz_key TEXT NOT NULL UNIQUE, item_id TEXT NOT NULL,
  period TEXT NOT NULL, type TEXT NOT NULL, store_id TEXT, ref_key TEXT NOT NULL,
  amount_cents INTEGER, message TEXT NOT NULL, is_open INTEGER NOT NULL DEFAULT 1,
  first_run_id TEXT NOT NULL, last_run_id TEXT NOT NULL,
  disposition TEXT NOT NULL DEFAULT 'pending', note TEXT NOT NULL DEFAULT '',
  handled_by TEXT, handled_at TEXT);
CREATE INDEX idx_exceptions_scope ON exceptions(item_id, period, is_open);
`,
  },
  {
    version: 2,
    sql: `
DROP TABLE IF EXISTS exceptions;
DROP TABLE IF EXISTS reconciliation_results;
DROP TABLE IF EXISTS reconciliation_runs;
DROP TABLE IF EXISTS jst_refunds;
DROP TABLE IF EXISTS jst_orders;
DROP TABLE IF EXISTS procurement_account_stores;
DROP TABLE IF EXISTS accounts_1688;
DROP TABLE IF EXISTS alipay_accounts;
DROP TABLE IF EXISTS stores;
DROP TABLE IF EXISTS operators;
DROP TABLE IF EXISTS accounts;
CREATE TABLE account_categories (
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, profile_prefix TEXT NOT NULL DEFAULT 'acct',
  sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE category_fields (
  id TEXT PRIMARY KEY, category_id TEXT NOT NULL REFERENCES account_categories(id),
  key TEXT NOT NULL, label TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE(category_id, key));
CREATE TABLE category_relations (
  id TEXT PRIMARY KEY, name TEXT NOT NULL,
  from_category_id TEXT NOT NULL REFERENCES account_categories(id),
  to_category_id TEXT NOT NULL REFERENCES account_categories(id),
  from_cardinality TEXT NOT NULL CHECK(from_cardinality IN ('one','many')),
  to_cardinality TEXT NOT NULL CHECK(to_cardinality IN ('one','many')),
  created_at TEXT NOT NULL);
CREATE TABLE accounts (
  id TEXT PRIMARY KEY, category_id TEXT NOT NULL REFERENCES account_categories(id),
  name TEXT NOT NULL, profile_dir_name TEXT NOT NULL UNIQUE,
  login_status TEXT NOT NULL DEFAULT 'pending_login' CHECK(login_status IN ('pending_login','ready','expired')),
  note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE account_field_values (
  account_id TEXT NOT NULL REFERENCES accounts(id), field_id TEXT NOT NULL REFERENCES category_fields(id),
  value TEXT NOT NULL, PRIMARY KEY(account_id, field_id));
CREATE TABLE account_links (
  relation_id TEXT NOT NULL REFERENCES category_relations(id),
  from_account_id TEXT NOT NULL REFERENCES accounts(id), to_account_id TEXT NOT NULL REFERENCES accounts(id),
  PRIMARY KEY(relation_id, from_account_id, to_account_id));
CREATE TABLE collection_bindings (
  item_id TEXT PRIMARY KEY, category_id TEXT REFERENCES account_categories(id),
  account_ids_json TEXT NOT NULL DEFAULT '[]', params_json TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL);
CREATE TABLE collection_batches (
  id TEXT PRIMARY KEY, period TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT);
CREATE TABLE collection_runs (
  id TEXT PRIMARY KEY, batch_id TEXT NOT NULL REFERENCES collection_batches(id),
  item_id TEXT NOT NULL, account_id TEXT NOT NULL, account_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('queued','running','success','failed','login_required')),
  message TEXT NOT NULL DEFAULT '', log_text TEXT NOT NULL DEFAULT '',
  raw_file_ids_json TEXT NOT NULL DEFAULT '[]', row_counts_json TEXT NOT NULL DEFAULT '{}',
  parse_errors_json TEXT NOT NULL DEFAULT '[]', started_at TEXT, finished_at TEXT);
CREATE TABLE jst_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT, raw_file_id TEXT NOT NULL, account_id TEXT NOT NULL, period TEXT NOT NULL,
  store_name TEXT NOT NULL, order_no TEXT NOT NULL, biz_date TEXT NOT NULL,
  amount_cents INTEGER NOT NULL, expense_cents INTEGER NOT NULL DEFAULT 0, raw_json TEXT NOT NULL DEFAULT '{}');
CREATE TABLE jst_refunds (
  id INTEGER PRIMARY KEY AUTOINCREMENT, raw_file_id TEXT NOT NULL, account_id TEXT NOT NULL, period TEXT NOT NULL,
  store_name TEXT NOT NULL, order_no TEXT NOT NULL, biz_date TEXT NOT NULL,
  amount_cents INTEGER NOT NULL, raw_json TEXT NOT NULL DEFAULT '{}');
CREATE TABLE stat_bindings (
  stat_item_id TEXT PRIMARY KEY, store_category_id TEXT REFERENCES account_categories(id),
  enabled INTEGER NOT NULL DEFAULT 1, params_json TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL);
CREATE TABLE statistics_runs (
  id TEXT PRIMARY KEY, item_id TEXT NOT NULL, period TEXT NOT NULL, params_json TEXT NOT NULL,
  status TEXT NOT NULL, error TEXT, details_json TEXT NOT NULL DEFAULT '[]', started_at TEXT NOT NULL, finished_at TEXT);
CREATE TABLE statistics_results (
  id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL REFERENCES statistics_runs(id),
  store_id TEXT, metric_key TEXT NOT NULL, label TEXT NOT NULL, value_cents INTEGER NOT NULL, note TEXT);
CREATE TABLE statistics_exceptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, biz_key TEXT NOT NULL UNIQUE, item_id TEXT NOT NULL,
  period TEXT NOT NULL, type TEXT NOT NULL, store_id TEXT, ref_key TEXT NOT NULL,
  amount_cents INTEGER, message TEXT NOT NULL, is_open INTEGER NOT NULL DEFAULT 1,
  first_run_id TEXT NOT NULL, last_run_id TEXT NOT NULL,
  disposition TEXT NOT NULL DEFAULT 'pending', note TEXT NOT NULL DEFAULT '',
  handled_by TEXT, handled_at TEXT);
CREATE INDEX idx_collection_runs_batch ON collection_runs(batch_id);
CREATE INDEX idx_jst_orders_period ON jst_orders(period);
CREATE INDEX idx_jst_refunds_period ON jst_refunds(period);
CREATE INDEX idx_stat_exceptions_scope ON statistics_exceptions(item_id, period, is_open);
`,
  },
  {
    version: 3,
    sql: `
ALTER TABLE accounts ADD COLUMN default_login_url TEXT NOT NULL DEFAULT '';
`,
  },
  {
    version: 4,
    sql: `
ALTER TABLE account_categories ADD COLUMN is_builtin INTEGER NOT NULL DEFAULT 0;
`,
  },
  {
    version: 5,
    sql: `
CREATE TABLE collection_item_tables (
  item_id TEXT PRIMARY KEY, table_name TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
  columns_json TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL);
`,
  },
  {
    version: 6,
    sql: `
DELETE FROM collection_bindings WHERE item_id = 'jst-refunds';
DELETE FROM collection_item_tables WHERE item_id = 'jst-refunds';
DROP TABLE IF EXISTS "jst_refunds_data";
`,
  },
  {
    version: 7,
    sql: '',
    up: removeLegacyJstOrderFields,
  },
  {
    version: 8,
    sql: `
CREATE TABLE wps_spreadsheets (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  store_account_id TEXT NOT NULL UNIQUE REFERENCES accounts(id),
  url TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_wps_spreadsheets_account_url ON wps_spreadsheets(account_id, url);
ALTER TABLE collection_runs ADD COLUMN executor_account_id TEXT;
`,
  },
  {
    version: 9,
    sql: `
ALTER TABLE wps_spreadsheets ADD COLUMN remark TEXT NOT NULL DEFAULT '';
`,
  },
  {
    version: 10,
    sql: '',
    up: upgradeJstOrdersRefundExportFields,
  },
  {
    version: 11,
    sql: '',
    up: upgradeJstOrdersPartialRefundExportFields,
  },
  {
    version: 12,
    sql: '',
    up: upgradeJstOrdersStoreStatusExportField,
  },
  {
    version: 13,
    sql: `
CREATE TABLE "原始文件" (
  "序号" INTEGER PRIMARY KEY AUTOINCREMENT,
  "编号" TEXT NOT NULL UNIQUE,
  "存储路径" TEXT NOT NULL,
  "原始文件名" TEXT NOT NULL DEFAULT '',
  "哈希" TEXT NOT NULL,
  "来源" TEXT NOT NULL,
  "账期" TEXT NOT NULL,
  "所属类型" TEXT NOT NULL CHECK ("所属类型" IN ('account')),
  "所属编号" TEXT NOT NULL,
  "所属名称" TEXT NOT NULL DEFAULT '',
  "版本批次编号" TEXT NOT NULL,
  "是否当前" INTEGER NOT NULL DEFAULT 1,
  "解析状态" TEXT NOT NULL DEFAULT 'pending' CHECK ("解析状态" IN ('pending','done','failed')),
  "采集时间" TEXT NOT NULL,
  "上传用户编号" TEXT,
  UNIQUE ("来源","账期","所属类型","所属编号","哈希")
);
CREATE TABLE "采集数据表" (
  "序号" INTEGER PRIMARY KEY AUTOINCREMENT,
  "采集项编号" TEXT NOT NULL UNIQUE,
  "表名" TEXT NOT NULL UNIQUE,
  "标题" TEXT NOT NULL,
  "更新时间" TEXT NOT NULL
);
CREATE TABLE "采集数据表列" (
  "采集项编号" TEXT NOT NULL,
  "列序号" INTEGER NOT NULL,
  "原始表头" TEXT NOT NULL,
  "物理列名" TEXT NOT NULL,
  "类型提示" TEXT NOT NULL DEFAULT '文本',
  PRIMARY KEY ("采集项编号","列序号"),
  UNIQUE ("采集项编号","物理列名")
);
CREATE TABLE "支付宝账单账号映射" (
  "数据集编号" TEXT NOT NULL,
  "账号编号" TEXT NOT NULL,
  "账号名称" TEXT NOT NULL,
  "更新时间" TEXT NOT NULL,
  PRIMARY KEY ("数据集编号","账号编号")
);
CREATE TABLE "手工支付宝匹配" (
  "编号" TEXT PRIMARY KEY,
  "账期" TEXT NOT NULL,
  "账号编号" TEXT NOT NULL,
  "账务流水号" TEXT NOT NULL,
  "差额原因" TEXT NOT NULL DEFAULT '',
  "创建人编号" TEXT,
  "创建时间" TEXT NOT NULL,
  UNIQUE ("账期","账号编号","账务流水号")
);
CREATE TABLE "手工支付宝匹配订单" (
  "匹配编号" TEXT NOT NULL REFERENCES "手工支付宝匹配"("编号") ON DELETE CASCADE,
  "订单编号" TEXT NOT NULL,
  PRIMARY KEY ("匹配编号","订单编号")
);
CREATE TABLE "手工登记匹配" (
  "编号" TEXT PRIMARY KEY,
  "账期" TEXT NOT NULL,
  "登记行标识" TEXT NOT NULL,
  "创建人编号" TEXT,
  "创建时间" TEXT NOT NULL,
  UNIQUE ("账期","登记行标识")
);
CREATE TABLE "手工登记匹配订单" (
  "匹配编号" TEXT NOT NULL REFERENCES "手工登记匹配"("编号") ON DELETE CASCADE,
  "订单编号" TEXT NOT NULL,
  PRIMARY KEY ("匹配编号","订单编号")
);
`,
  },
  {
    version: 14,
    sql: `
DROP TABLE IF EXISTS "手工支付宝匹配订单";
DROP TABLE IF EXISTS "手工登记匹配订单";
DROP TABLE IF EXISTS "手工支付宝匹配";
DROP TABLE IF EXISTS "手工登记匹配";
DROP TABLE IF EXISTS statistics_exceptions;
DROP TABLE IF EXISTS statistics_results;
DROP TABLE IF EXISTS statistics_runs;
DROP TABLE IF EXISTS stat_bindings;
`,
  },
]
