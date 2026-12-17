export const MIGRATIONS: { version: number; sql: string }[] = [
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
]
