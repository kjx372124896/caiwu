# M2 实施计划：自动采集平台（账号分类、采集引擎、数据管理、财务统计）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 M1 改造成“左侧导航 + 自动采集 + 数据管理 + 财务统计”的工作台：账号分类/字段/关联由用户管理；采集项用 `ego-browser nodejs` 脚本自动下载/采集并入库；数据可查询；统计项按账期合并输出每店指标与异常。

**Architecture:** 沿用 Electron + React + TypeScript 单仓库，全部业务逻辑在 Node-free 的 `src/core/`（`node:sqlite` + Vitest）。数据库迁移 v2 为新基线（旧表删除）。账号分类/字段/关联是用户数据；采集项、数据集、统计项是代码插件注册表。采集运行时 spawn `ego-browser nodejs`（stdin 传脚本），脚本以最后一行 `__WB_RESULT__` JSON 回报结果；运行器串行执行批次并把下载文件经原始文件版本化入库、解析为强类型数据集行。财务统计沿用 M1 的异常合并语义（按 `biz_key` 保留人工处理状态）。

**Tech Stack:** Electron ≥ 38、electron-vite、React、TypeScript、`node:sqlite`、Zod、ExcelJS、Vitest、Testing Library。

**Spec:** `docs/superpowers/specs/2026-12-18-auto-collection-workbench-design.md`

## Global Constraints

- 运行环境 Windows 10+，单机；工具链 Node 24 / npm；测试命令都在仓库根目录 `F:\淘宝工作台` 下运行。
- EGO 自动化只用 `ego-browser` CLI（`spawn('ego-browser', ['nodejs'])`，无 shell，脚本写 stdin），不引入 Playwright 或其他浏览器库。
- 金额一律以“分”为单位的整数存储和计算；显示格式为两位小数（`¥` + `formatCents`）。
- 不存储任何账号密码；登录由人在 EGO 中完成。
- 财务数据只存本机（`userData` 与 `profileRoot`），不上传任何外部服务。
- 所有账号环境目录都在设置项 `profileRoot` 这一个根目录下，由应用创建，命名匹配 `^[a-z0-9][a-z0-9-]*$`。
- 账号分类、采集项、统计项必须通过用户数据/注册表扩展，不在界面或数据库层写死类型分支（界面不得出现 `'jst'`/`'store'`/`'procurement'` 等写死类型判断）。
- 未与真实样本确认的业务口径必须做成参数或显式规则，不埋在代码里。
- 时间戳一律 ISO 字符串（`new Date().toISOString()`），沿用 M1 风格；id 用 `randomUUID()`（测试可注入 `newId`/`now`）。

## Controller Rulings（实施时遵守，不需要再问）

- Ruling A：`CollectionItem.paramsSchema` 校验**该项持久化的附加参数**（不含账期）；账期 `period` 是运行器级参数，由运行器用 `^\d{4}-(0[1-9]|1[0-2])$` 校验后注入 `ScriptContext.params`（`{ ...itemParams, period }`）。
- Ruling B：M2 采集脚本的产出只支持 `downloads`（文件）+ `parse`；脚本结果里的 `data` 字段保留在类型中但运行器忽略（不落库）。
- Ruling C：统计项一次运行总是计算绑定店铺分类下的**全部店铺**；页面的“店铺”筛选只是对结果的显示过滤，不按店铺分别跑运行。
- Ruling D：`collection_bindings.account_ids_json` 为空数组表示“该分类全部账号”。
- Ruling E：采集项脚本的下载文件在入库前统一校验：`result.downloads` 中任意文件不存在或路径不在 `outDir` 内 → 本次 run 记为 `failed`，本次不写入任何原始文件/数据行。

## Review Focus

1. **关联基数与删除保护**：向基数 `one` 的关联填多个目标、把账号关联到错误分类的账号、`to_cardinality='one'` 的目标已被别的账号占用、删除仍有账号或被绑定/关联引用的分类或账号——都应报中文错误且数据库不变。→ Task 2、Task 3 测试。
2. **采集脚本异常输出**：无 `__WB_RESULT__` 标记、超时、非零退出、标记 JSON 非法、`downloads` 指向不存在或越出 `outDir` 的文件 → run 为 `failed`，不留半截原始文件或数据行，同一批次后续 run 继续执行。→ Task 5、Task 6 测试。
3. **采集重复与重跑**：同一文件内容重复下载不产生新版本；新内容同名文件使旧版本 `is_current=0` 且统计只读当前版本；解析抛错时 run 为 `failed` 且 `raw_files.parse_status='failed'`。→ Task 4、Task 6、Task 9 测试。
4. **店铺名匹配与未匹配**：报表店铺名带前后空格能匹配到账号；匹配不到的行不参与指标、每个店名出一条 `unknown_store` 异常，且换绑/新增店铺账号后重跑统计无需重新采集。→ Task 9 测试。
5. **需重新登录与重试**：脚本报 `login_required` 时 run 标 `login_required`、批次其它 run 继续、批次正常结束；`retryRun` 在同一批次新建 run 并成功入库。→ Task 6 测试。

---

### Task 1: 数据库 v2 基线、旧模块清理与最小可编译骨架

**Files:**
- Modify: `src/core/db/schema.ts`（追加 version 2 迁移）
- Modify: `src/core/db/database.test.ts`（或新增 `src/core/db/schemaV2.test.ts`）
- Delete: `src/core/accounts/registry.ts`、`registry.test.ts`、`types.ts`、`service.ts`、`service.test.ts`；`src/core/records/service.ts`、`service.test.ts`；`src/core/imports/importJst.ts`、`importJst.test.ts`；整个 `src/core/reconciliations/`；`src/renderer/src/pages/AccountsPage.tsx`、`AccountsPage.test.tsx`、`RecordsPage.tsx`、`ImportPage.tsx`、`ImportPage.test.tsx`、`ReconciliationPage.tsx`、`ReconciliationPage.test.tsx`
- Rewrite: `src/core/app.ts`（最小：settings/dataDir/close）、`src/core/app.test.ts`、`src/shared/api.ts`、`src/shared/channels.ts`、`src/main/ipc.ts`、`src/preload/index.ts`、`src/renderer/src/App.tsx`
- Modify: `src/main/index.ts`（去掉 `pickFile` 注入）
- Keep untouched: `src/core/money.ts`、`src/core/info.ts`、`src/core/profiles/*`、`src/core/imports/sheet.ts`、`jstParser.ts`、`rawFiles.ts`（及其测试，Task 4 再改）、`src/renderer/src/utils.ts`、`src/renderer/src/styles.css`

**Interfaces:**
- Consumes: 无
- Produces: `MIGRATIONS`（version 1 保留 + version 2 新表）；`WorkbenchApp` 最小门面 `{ settings: { getProfileRoot(): string; setProfileRoot(path: string): void }; dataDir(): string; close(): void }`；`WorkbenchApi` 最小 `{ settings: { getProfileRoot(): Promise<string>; setProfileRoot(p: string): Promise<void> } }`；`CHANNELS.settings.{getProfileRoot,setProfileRoot}`；`registerIpc(ipcMain, app, extras: { openPath(p: string): Promise<void> })`。

- [ ] **Step 1: 写迁移 v2 的测试（RED）**

在 `src/core/db/schemaV2.test.ts`：

```ts
import { describe, expect, it } from 'vitest'
import { migrate, openDatabase } from './database'
import { MIGRATIONS } from './schema'

describe('migration v2', () => {
  it('fresh database has v2 tables and no legacy tables', () => {
    const db = openDatabase(':memory:')
    migrate(db)
    const names = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((r) => r.name)
    for (const t of ['account_categories','category_fields','category_relations','accounts','account_field_values','account_links','collection_bindings','collection_batches','collection_runs','jst_orders','jst_refunds','stat_bindings','statistics_runs','statistics_results','statistics_exceptions','raw_files','settings']) {
      expect(names).toContain(t)
    }
    for (const t of ['stores','alipay_accounts','operators','accounts_1688','procurement_account_stores','reconciliation_runs','reconciliation_results','exceptions']) {
      expect(names).not.toContain(t)
    }
    db.close()
  })

  it('upgrading from v1 drops legacy tables and keeps settings', () => {
    const db = openDatabase(':memory:')
    db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)')
    db.exec(MIGRATIONS.find((m) => m.version === 1)!.sql)
    db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (1, ?)').run('x')
    db.prepare("INSERT INTO settings(key, value) VALUES ('profile_root', 'C:/x')").run()
    migrate(db)
    const names = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((r) => r.name)
    expect(names).toContain('account_categories')
    expect(names).not.toContain('stores')
    expect(names).not.toContain('reconciliation_runs')
    expect(db.prepare("SELECT value FROM settings WHERE key='profile_root'").get()).toEqual({ value: 'C:/x' })
    db.close()
  })
})
```

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run src/core/db/schemaV2.test.ts` → FAIL（缺新表）。

- [ ] **Step 3: 追加 migration version 2**

在 `MIGRATIONS` 数组追加 `{ version: 2, sql: \`...\` }`，SQL 主体（照抄，列名/约束不可改）：

```sql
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
```

- [ ] **Step 4: 删除旧模块并改写为最小骨架**

删除上面 “Delete” 列表中的文件。改写：
- `src/core/app.ts`：最小门面（保留原 `getProfileRoot`/`setProfileRoot` 实现与 `mkdirSync(dataDir)`、`openDatabase`、`migrate`），`WorkbenchApp` = `{ settings, dataDir(), close() }`，`createWorkbenchApp(options: { dataDir: string; defaultProfileRoot: string })`。
- `src/shared/api.ts`：`WorkbenchApi = { settings: { getProfileRoot(): Promise<string>; setProfileRoot(p: string): Promise<void> } }`。
- `src/shared/channels.ts`：`CHANNELS = { settings: { getProfileRoot: 'wb:settings:getProfileRoot', setProfileRoot: 'wb:settings:setProfileRoot' } } as const satisfies ChannelTree`（保留 `ChannelTree` 映射类型）。
- `src/main/ipc.ts`：`IpcExtras = { openPath(p: string): Promise<void> }`；`registerIpc` 只注册 settings 两个通道。
- `src/preload/index.ts`：只暴露 settings 两方法。
- `src/main/index.ts`：`registerIpc(ipcMain, workbenchApp, { openPath })`，去掉 `dialog` 导入与 `pickFile`。
- `src/renderer/src/App.tsx`：占位壳：`<div className="app-shell"><h1>{APP_INFO.name}</h1><p>M2 改版中</p></div>`。
- `src/core/app.test.ts`：只测 `settings.getProfileRoot` 默认值/写入后读回与 `setProfileRoot` 空串抛错（沿用原测试风格，用 `mkdtempSync` 临时目录）。

- [ ] **Step 5: 运行全部检查**

Run: `npm test` → 全 PASS；`npm run typecheck` → 0 错；`npm run build` → 退出 0。

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "refactor: reset database schema to v2 baseline and clear legacy modules" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 2: 分类、字段与关联服务

**Files:**
- Create: `src/core/accounts/categories.ts`, `src/core/accounts/categories.test.ts`

**Interfaces:**
- Consumes: `Db`, `transaction`（`src/core/db/database.ts`）；`DIR_NAME_RE`（`src/core/profiles/dirs.ts`）
- Produces:

```ts
export interface Category { id: string; name: string; profilePrefix: string; sortOrder: number }
export interface CategoryField { id: string; categoryId: string; key: string; label: string; sortOrder: number }
export type Cardinality = 'one' | 'many'
export interface CategoryRelation { id: string; name: string; fromCategoryId: string; toCategoryId: string; fromCardinality: Cardinality; toCardinality: Cardinality }
export interface CategoryService {
  list(): Category[]
  get(id: string): Category
  create(input: { name: string; profilePrefix?: string }): Category
  rename(id: string, name: string): void
  updateProfilePrefix(id: string, prefix: string): void
  remove(id: string): void
  fields: {
    listByCategory(categoryId: string): CategoryField[]
    create(categoryId: string, input: { key: string; label: string }): CategoryField
    update(id: string, input: { label: string }): void
    remove(id: string): void
  }
  relations: {
    list(): CategoryRelation[]
    create(input: { name: string; fromCategoryId: string; toCategoryId: string; fromCardinality: Cardinality; toCardinality: Cardinality }): CategoryRelation
    remove(id: string): void
  }
}
export function createCategoryService(db: Db, deps?: { now?: () => Date; newId?: () => string }): CategoryService
```

- [ ] **Step 1: 写失败测试**（`categories.test.ts`，用 `openDatabase(':memory:')` + `migrate`）
断言（测试名概括）：
  - `create` 默认 `profilePrefix='acct'`、重名抛 `/分类名称已存在/`、名称去空格后为空抛 `/分类名称不能为空/`、`profilePrefix` 不匹配 `DIR_NAME_RE` 抛 `/环境目录前缀/`。
  - `rename` / `updateProfilePrefix` 生效并更新 `updated_at`；改名后 `get` 返回新名。
  - `fields.create`：key 校验 `/^[a-z][a-z0-9_]*$/`（不合法抛 `/字段 key/`），同分类重复 key 抛 `/字段 key 已存在/`，`label` 空抛错；`listByCategory` 按 `sort_order, key` 排序；`fields.remove` 同时删除 `account_field_values` 中该字段的值（先手工插入一行验证被删）。
  - `relations.create`：两端分类必须存在；`fromCategoryId === toCategoryId` 抛 `/不能是同一分类/`；基数只接受 `one|many`；`relations.remove` 同时删除 `account_links` 中该关联的 link。
  - `remove` 保护：分类下有账号（直接插一行 accounts 验证）抛 `/仍有账号/`；被 relation 引用抛 `/仍被关联引用/`；被 `collection_bindings` 或 `stat_bindings` 引用抛 `/仍被采集项或统计项绑定/`；删除成功后 `list()` 不再包含且数据库无残留。

- [ ] **Step 2: 运行确认失败**：`npx vitest run src/core/accounts/categories.test.ts` → FAIL（模块不存在）。

- [ ] **Step 3: 实现 `categories.ts`**
约束：所有写操作在 `transaction` 内；错误消息中文如上；`sort_order` 新建时取 `MAX(sort_order)+1`；`name` 去首尾空格；`profilePrefix` 去空格转小写后校验 `DIR_NAME_RE`；删除保护按顺序检查 accounts → category_relations（from 或 to）→ collection_bindings.category_id → stat_bindings.store_category_id。

- [ ] **Step 4: 运行通过**：`npx vitest run src/core/accounts/categories.test.ts` → PASS。

- [ ] **Step 5: Commit**

```bash
git add src/core/accounts/categories.ts src/core/accounts/categories.test.ts && git commit -m "feat: add category, field and relation service" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 3: 账号服务（字段值、关联基数校验、环境目录、登录状态）

**Files:**
- Create: `src/core/accounts/accounts.ts`, `src/core/accounts/accounts.test.ts`

**Interfaces:**
- Consumes: `Db`, `transaction`；`CategoryService`（Task 2）；`profileDirName`, `createProfileDir`, `removeProfileDir`, `DIR_NAME_RE`（`src/core/profiles/dirs.ts`）；`EgoCli`, `EgoCliError`（`src/core/profiles/egoCli.ts`）
- Produces:

```ts
export type LoginStatus = 'pending_login' | 'ready' | 'expired'
export interface Account {
  id: string; categoryId: string; name: string; profileDirName: string; loginStatus: LoginStatus;
  note: string; createdAt: string; updatedAt: string;
  fields: Record<string, string>;            // field.key -> value（仅非空值）
  links: Record<string, string[]>;           // relationId -> [toAccountId...]
}
export interface AccountService {
  list(filter?: { categoryId?: string }): Account[]
  get(id: string): Account
  create(input: { categoryId: string; name: string; fields?: Record<string, string>; links?: Record<string, string[]> }): Promise<Account>
  rename(id: string, name: string): void
  updateFields(id: string, fields: Record<string, string>): void
  setLinks(accountId: string, relationId: string, toAccountIds: string[]): void
  refreshLoginStatus(id: string): Promise<LoginStatus>
  remove(id: string): void
}
export function createAccountService(db: Db, deps: {
  profileRoot: () => string; ego: EgoCli; now?: () => Date; newId?: () => string
}): AccountService
```

- [ ] **Step 1: 写失败测试**（`accounts.test.ts`，真实临时目录 `mkdtempSync(join(tmpdir(),'wb-acc-'))` 作 profileRoot，fake `EgoCli`，fake `newId` 固定返回 `'a1b2c3d4-...'` 便于断言目录名）
断言：
  - `create` 建行 + 建目录 `<prefix>-<name slug>-a1b2c3`（中文名 slug 为空时回落 `acct`，例如分类 `聚水潭` profilePrefix `jst`、账号名 `聚水潭一号` → `jst-acct-a1b2c3`）；`fields` 只有属于该分类字段 key 的值入库（未知 key 抛 `/未知字段/`）；`ego.listProfiles` 返回含 `{ id: profileDirName }` → `loginStatus='ready'`，否则 `'pending_login'`；`ego.listProfiles` 抛 `EgoCliError` 时仍建档为 `pending_login`；插入后抛意外错误（如 fake newId 第二次抛错或 stub db）清理行与目录不留半截。
  - 关联校验：`links` 中 relation 不存在抛 `/关联不存在/`；relation 的 `fromCategoryId` ≠ 账号分类抛 `/不适用于该分类/`；目标账号不存在或不在 `toCategoryId` 抛 `/关联目标不属于/`；`fromCardinality='one'` 传 2 个目标抛 `/最多只能选择 1 个/`；`toCardinality='one'` 目标已被其他账号占用抛 `/已被/`（提示占用账号名）；`create` 自带 links 合法时一并写入，`get(id).links[relationId]` 返回目标 id 数组。
  - `setLinks` 覆盖该 relations 下旧 link，并执行同样校验（越界时旧 link 不变）。
  - `updateFields` 全量替换非空字段值（空字符串删除该值）。
  - `refreshLoginStatus`：profiles 含目录名 → `ready` 并写库；不含 → `pending_login`；`EgoCliError` 向上抛。
  - `remove`：被 `account_links` 引用抛 `/仍被其他账号关联/`；被 `collection_bindings.account_ids_json` 包含抛 `/仍被采集项勾选/`；有 `raw_files`（owner_id=id）抛 `/已有采集数据/`；可删时删除目录与行、字段值、作为 from 的 links。

- [ ] **Step 2: 运行确认失败**。

- [ ] **Step 3: 实现 `accounts.ts`**
  - `create` 流程：校验分类/名称/字段/links（在事务外先做完校验）→ 生成 id、`profileDirName(category.profilePrefix, name, id)` → `createProfileDir` → `transaction` 插入 accounts、field values、links → 事务外 best-effort `ego.listProfiles()` 决定 `ready`/`pending_login` 并更新（`EgoCliError` 吞掉）→ 返回 `get(id)`。任意步骤抛错：尽力 `removeProfileDir` 与 `DELETE FROM accounts WHERE id=?`（参照 M1 Task 6 修复后的做法）。
  - 校验函数 `validateLinks(db, categoryId, links, selfId?)` 供 create 与 setLinks 复用；`to_cardinality='one'` 检查 `account_links` 中同 relation、同 to_account_id、from_account_id ≠ selfId 的既有行。
  - `list` 返回账号按分类 `sort_order`、账号 `name` 排序；一次查出所有字段值与 links 组装，避免 N+1。

- [ ] **Step 4: 运行通过**：`npx vitest run src/core/accounts` → PASS。

- [ ] **Step 5: Commit**

```bash
git add src/core/accounts/accounts.ts src/core/accounts/accounts.test.ts && git commit -m "feat: add account service with field values and relation links" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 4: 数据层：原始文件泛化、数据集注册表与通用查询

**Files:**
- Modify: `src/core/imports/rawFiles.ts`, `src/core/imports/rawFiles.test.ts`
- Create: `src/core/data/datasets.ts`, `src/core/data/datasets.test.ts`

**Interfaces:**
- Consumes: `Db`；`RawFile`、`importRawFile`
- Produces:

```ts
// rawFiles.ts 改动后
export type RawFileSource = string   // 任意非空采集项 id，如 'jst-orders'
export interface ImportRawFileInput {
  sourceFile: string; rawRoot: string; source: RawFileSource; period: string;
  ownerType: 'account'; ownerId: string
}
// importRawFile 不再限制 source 枚举（只要求非空字符串，trim 后非空）；返回值 RawFile 同前（source: string）

// datasets.ts
export interface DatasetColumn { key: string; label: string; kind: 'text' | 'number' | 'money' | 'date' | 'datetime' }
export interface DatasetDef { id: string; title: string; itemId: string; table: string; columns: DatasetColumn[] }
export interface DatasetQueryInput { period?: string; filters?: Record<string, string>; limit?: number; offset?: number }
export interface DatasetQueryResult { columns: DatasetColumn[]; rows: Record<string, string | number | null>[]; total: number }
export interface DatasetRegistry {
  register(def: DatasetDef): void
  get(id: string): DatasetDef
  list(): DatasetDef[]
}
export function createDatasetRegistry(): DatasetRegistry
export function queryDataset(db: Db, def: DatasetDef, input?: DatasetQueryInput): DatasetQueryResult
// 注册校验：id/table/column.key 匹配 /^[a-z][a-z0-9_]*$/，table 名与 key 不合规抛错；重复 id 抛错。

// 原始文件清单（同文件 datasets.ts 或新文件 data/rawFilesList.ts，二选一，推荐放 datasets.ts 导出）
export interface RawFileInfo extends RawFile { ownerName: string }
export function listRawFiles(db: Db, filter?: { period?: string; source?: string }): RawFileInfo[]
// SQL: raw_files rf LEFT JOIN accounts a ON a.id = rf.owner_id；ownerName = a.name ?? ''；按 imported_at DESC, rowid DESC 排序；period/source 提供时等值过滤。
```

- [ ] **Step 1: 写失败测试**
  - `rawFiles.test.ts`：把已有限制 source 的测试调整为：任意字符串 source（如 `'jst-orders'`）可导入；空串/空白 source 抛错；`ownerType: 'store'` 不再合法。其余用例（去重、版本化 supersede、DB 失败清理副本）保留。
  - `datasets.test.ts`：内存库 migrate 后插入两条 raw_files（一条 `is_current=1`、一条 `is_current=0`）向 `jst_orders` 表各插行；注册一个 `DatasetDef { id:'jst-orders', title:'聚水潭订单明细', itemId:'jst-orders', table:'jst_orders', columns:[{key:'store_name',label:'店铺',kind:'text'},{key:'order_no',label:'订单号',kind:'text'},{key:'amount_cents',label:'金额',kind:'money'}] }`。
    - `queryDataset(db, def)` 只返回 `is_current=1` 关联的行，`columns` 回显，`total=1`。
    - `period` 过滤；`filters:{ store_name:'联调' }` 做包含匹配（`CAST(... AS TEXT) LIKE '%联调%'`），不区分数字/文本列；空字符串过滤值被忽略。
    - 未知 filter key 抛 `/未知过滤列/`；`limit` 默认 100、超过 500 截到 500；`offset` 生效；`total` 等于过滤后总数而非本页行数。
    - 注册校验：非法 table 名 `Jst; DROP` 抛错、重复 id 抛错、`get` 未知 id 抛 `/未注册的数据集/`、`list()` 返回全部。
    - `listRawFiles`：按 imported_at 倒序、ownerName 关联账号名、period/source 过滤生效。

- [ ] **Step 2: 运行确认失败**。

- [ ] **Step 3: 实现**
  - `rawFiles.ts`：`SOURCES` 集合删除，改为 `if (typeof input.source !== 'string' || !input.source.trim()) throw new Error('source is required')`；`OWNER_TYPES` 只留 `account`。
  - `datasets.ts`：如上接口；`queryDataset` 拼 SQL 时表名/列名来自注册过的 `def`（已校验），过滤值用位置参数 `?` 绑定 `%${value}%`；列选择 `t."key" AS "key"`；`ORDER BY t.id DESC`。

- [ ] **Step 4: 运行通过**：`npx vitest run src/core/imports/rawFiles.test.ts src/core/data` → PASS。

- [ ] **Step 5: Commit**

```bash
git add src/core/imports/rawFiles.ts src/core/imports/rawFiles.test.ts src/core/data && git commit -m "feat: generalize raw file sources and add dataset registry with query" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 5: 采集框架：采集项类型、注册表与 EGO 脚本运行时

**Files:**
- Create: `src/core/collection/types.ts`, `src/core/collection/registry.ts`, `src/core/collection/registry.test.ts`, `src/core/collection/runtime.ts`, `src/core/collection/runtime.test.ts`

**Interfaces:**
- Consumes: `RawFile`；`DatasetDef`（Task 4）；`EgoCliError` 风格错误
- Produces:

```ts
// types.ts
export interface ParamField { key: string; label: string; kind: 'boolean' | 'text' | 'number'; default: boolean | string | number }
export interface ScriptContext {
  itemId: string; runId: string; accountId: string; accountName: string; profileDirName: string;
  params: Record<string, unknown>; fields: Record<string, string>;
  links: { relationId: string; relationName: string; accounts: { id: string; name: string; fields: Record<string, string> }[] }[];
  outDir: string; taskSpaceName: string
}
export interface ScriptDownload { path: string; name: string }
export interface ScriptResult { status: 'ok' | 'login_required' | 'failed'; message?: string; downloads: ScriptDownload[]; data?: unknown }
export interface ParseInput { rawFile: RawFile; period: string; accountId: string; params: Record<string, unknown>; log(msg: string): void }
export interface ParsedOutput { rows: { datasetId: string; rows: Record<string, unknown>[] }[]; errors: { rowNumber?: number; message: string }[] }
export interface CollectionItem {
  id: string; name: string; description: string; categoryHint: string;
  paramFields: ParamField[]; paramsSchema: ZodType;
  datasets: DatasetDef[];
  buildScript(ctx: ScriptContext): string;
  parse?(input: ParseInput): Promise<ParsedOutput> | ParsedOutput;
}
export interface CollectionItemInfo { id: string; name: string; description: string; categoryHint: string; paramFields: ParamField[]; datasets: DatasetDef[] }

// registry.ts
export interface CollectionRegistry {
  register(item: CollectionItem): void
  get(id: string): CollectionItem
  list(): CollectionItem[]
  listInfo(): CollectionItemInfo[]
}
export function createCollectionRegistry(): CollectionRegistry   // 重复 id 抛 `采集项重复注册：<id>`；get 未知抛 `未注册的采集项：<id>`

// runtime.ts
export interface EgoScriptOutcome { result: ScriptResult; stdout: string; stderr: string; exitCode: number | null; timedOut: boolean }
export const RESULT_MARKER = '__WB_RESULT__'
export function parseResultMarker(stdout: string): ScriptResult | null
// 取最后一个以 RESULT_MARKER 开头的行，JSON.parse 后校验：status ∈ ok|login_required|failed；downloads 缺省为 [] 且每项 {path:string,name:string}；不合法返回 null。
export function runEgoScript(opts: { script: string; command?: string; timeoutMs?: number; spawnImpl?: typeof import('node:child_process').spawn }): Promise<EgoScriptOutcome>
// 默认 command='ego-browser'，参数 ['nodejs']，stdio pipe，windowsHide；把 script 写 stdin 并 end；收集 stdout/stderr；超时 kill 并 timedOut=true。
// 不抛错：即使 exitCode≠0、超时、无标记，也返回 outcome；result 在无合法标记时为 { status:'failed', message, downloads: [] }，message 形如 `脚本未返回结果标记（退出码 1）: <stderr 前 500 字>` 或 `脚本超时（600000ms）`。
```

- [ ] **Step 1: 写失败测试**
  - `registry.test.ts`：`register` 后 `list()/listInfo()` 返回项（`listInfo` 含 `paramFields`、`datasets`，不含函数）；重复 id 抛错；`get` 未知抛错。
  - `runtime.test.ts`（全部用注入的假 `spawnImpl`：返回 `EventEmitter` 风格的 fake child，带 `stdin`（记录写入内容，`end()` 触发）、`stdout/stderr`（可手动 emit data）、`kill()`、随后 emit `'close'`）：
    1. 输出两行普通日志 + 最后一行 `__WB_RESULT__{"status":"ok","downloads":[{"path":"C:/tmp/a.xlsx","name":"a.xlsx"}]}`、退出码 0 → `result.status==='ok'`、downloads 解析正确、传给 spawn 的参数为 `['nodejs']`、写入 stdin 的内容等于 script。
    2. `login_required` 标记 → `result.status==='login_required'`。
    3. 无标记、退出码 0 → `result.status==='failed'` 且 message 含 `未返回结果标记`。
    4. 非零退出码 + stderr `boom` → `result.status==='failed'`，message 含 `boom`，`exitCode===1`。
    5. 永不退出 → 用 `timeoutMs: 20` 触发超时：`timedOut===true`，fake child 的 `kill` 被调用，`result.status==='failed'` 且 message 含 `超时`。
    6. 标记 JSON 非法或 `status:'weird'` → 视为无标记（failed）。
    7. 只有空 stdout 且 exit 0 → failed。

- [ ] **Step 2: 运行确认失败**。

- [ ] **Step 3: 实现**
  参照 `src/core/profiles/egoCli.ts` 的 spawn 处理（含 `child.stdin?.on('error', () => {})`、settle 只执行一次、`setEncoding('utf8')`）。`parseResultMarker` 只认最后一条匹配行；校验 status 与 downloads 形状。`ScriptResult.message` 仅在失败/需登录时带上（来自标记的 `message` 或生成的消息）。

- [ ] **Step 4: 运行通过**：`npx vitest run src/core/collection` → PASS。

- [ ] **Step 5: Commit**

```bash
git add src/core/collection && git commit -m "feat: add collection item registry and ego script runtime" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 6: 采集绑定、批次执行器与数据入库

**Files:**
- Create: `src/core/collection/runner.ts`, `src/core/collection/runner.test.ts`

**Interfaces:**
- Consumes: Task 2–5（`CategoryService` 可选，直接用 db 校验）、`Db`, `transaction`、`CollectionItem`/`CollectionRegistry`、`ScriptContext`/`ScriptResult`/`runEgoScript` 类型、`importRawFile`（Task 4 泛化后）、`DatasetDef`
- Produces:

```ts
export interface CollectionBinding { itemId: string; categoryId: string | null; accountIds: string[]; params: Record<string, unknown>; enabled: boolean }
export interface CollectionRun {
  id: string; batchId: string; itemId: string; itemName: string; accountId: string; accountName: string;
  status: 'queued' | 'running' | 'success' | 'failed' | 'login_required';
  message: string; logText: string; rawFileIds: string[]; rowCounts: Record<string, number>;
  parseErrors: { rowNumber?: number; message: string }[]; startedAt: string | null; finishedAt: string | null
}
export interface CollectionBatch { id: string; period: string; startedAt: string; finishedAt: string | null; runs: CollectionRun[] }
export interface CollectionBatchSummary { id: string; period: string; startedAt: string; finishedAt: string | null; total: number; succeeded: number; failed: number; loginRequired: number }
export interface CollectionRunner {
  bindings(): CollectionBinding[]
  saveBinding(itemId: string, input: { categoryId: string | null; accountIds: string[]; params: Record<string, unknown>; enabled: boolean }): CollectionBinding
  run(input: { period: string }): Promise<{ batchId: string }>
  getBatch(batchId: string): CollectionBatch
  listBatches(limit?: number): CollectionBatchSummary[]
  retryRun(runId: string): Promise<{ runId: string }>
  cancelBatch(batchId: string): void
  whenIdle(): Promise<void>
}
export function createCollectionRunner(db: Db, deps: {
  registry: CollectionRegistry; rawRoot: string; tmpRoot: string;
  runScript: (item: CollectionItem, ctx: ScriptContext) => Promise<ScriptResult>;
  now?: () => Date; newId?: () => string
}): CollectionRunner
```

`runScript` 默认实现（app 里注入）：`async (item, ctx) => (await runEgoScript({ script: item.buildScript(ctx), timeoutMs: (item as any).timeoutMs })).result`（`timeoutMs` 可省；测试用假的 `runScript`）。

- [ ] **Step 1: 写失败测试**（临时 `dataDir` 目录作 `rawRoot`/`tmpRoot`；内存 db + `migrate`；注册假采集项：`id:'demo'`、`paramFields:[{key:'prefix',label:'前缀',kind:'text',default:'x'}]`、`paramsSchema: z.object({ prefix: z.string().default('x') })`、`datasets:[{id:'demo',title:'演示',itemId:'demo',table:'jst_orders',columns:[{key:'store_name',label:'店铺',kind:'text'},{key:'order_no',label:'订单号',kind:'text'},{key:'biz_date',label:'日期',kind:'date'},{key:'amount_cents',label:'金额',kind:'money'},{key:'expense_cents',label:'支出',kind:'money'}]}]`、`buildScript:(ctx)=>'SCRIPT '+ctx.taskSpaceName`、`parse` 返回 `rows:[{datasetId:'demo', rows:[{store_name:' 联调店 ', order_no:'A1', biz_date:'2026-11-01', amount_cents:1000, expense_cents:100}]}]`）
  测试用例：
  1. **bindings 与 saveBinding**：初始 `bindings()` 为注册项返回默认（`categoryId:null, accountIds:[], params:{ prefix:'x' }, enabled:true`）；`saveBinding` 持久化；`categoryId` 不存在抛错；`accountIds` 含不属于该分类的账号抛 `/不属于/`；`params` 不符合 schema 抛 zod 错；`enabled:false` 的项在 `run` 时被跳过。
  2. **正常批次**：建分类+2 账号（profile dir 名随便插或经 createAccountService 建）；假 `runScript` 首次调用时在 `ctx.outDir` 写 `report.xlsx`（随便字节），返回 `{status:'ok', downloads:[{path: join(outDir,'report.xlsx'), name:'report.xlsx'}]}`；`await runner.run({ period:'2026-11' })` 返回 batchId；`await runner.whenIdle()`；`getBatch` 的 run 为 `success`、`rawFileIds` 长度 1、`rowCounts` 为 `{ demo: 1 }`；`raw_files` 一条记录（source='demo'、owner_type='account'、owner_id=账号 id、is_current=1）；`jst_orders` 一行 `store_name=' 联调店 '`（parse 原样写入，trim 由 parse 自己负责）、`amount_cents=1000`；`collection_batches.finished_at` 非空；`tmpRoot/<runId>` 已清理。
  3. **login_required 与继续**：两个账号，第一个假脚本返回 `{status:'login_required', downloads:[]}`，第二个返回 ok → 第一 run `login_required`、第二 run `success`、批次 `finished_at` 非空；`listBatches()[0]` 汇总 `loginRequired:1, succeeded:1`。
  4. **retryRun**：对上面的 login_required run id 调 `retryRun`（假脚本改为成功），`await whenIdle()` → 新 run 同 batch、`success`，旧 run 状态不变；`getBatch` 含 3 个 run。
  5. **下载校验（Ruling E）**：脚本返回 `downloads` 指向不存在的文件 → run `failed`、message 含 `下载文件不存在`、`raw_files` 无新增、数据集无行；返回 `path: join(outDir,'..','evil.txt')` 越界路径 → run `failed`、message 含 `超出输出目录`。
  6. **解析失败**：`parse` 抛 `Error('表头为空')` → run `failed`、message 含 `解析失败`、`raw_files.parse_status='failed'`、数据集无该文件行；若该 raw file 已有旧行（先手工插一行同 raw_file_id），旧行保留不被删。
  7. **未绑定分类**：`enabled:true` 且 `categoryId:null` → 创建一个 run，`accountId:''`、`status:'failed'`、message `未绑定账号分类`，不调用 `runScript`。
  8. **并发保护**：批次运行中再次 `run()` 抛 `/已有采集任务正在运行/`。
  9. **cancelBatch**：3 个账号，第一个 run 进行中时调 `cancelBatch`（在假 `runScript` 内部调用）→ 第一个正常完成，其余为 `failed`、message `已取消`，批次结束。
  10. `period` 非法抛 `/无效的账期/`。

- [ ] **Step 2: 运行确认失败**。

- [ ] **Step 3: 实现 `runner.ts`**
  要点：
  - `bindings()`：对每个注册项读取 `collection_bindings` 行；无行时返回默认值（`params` 由 `item.paramFields` 的 `default` 组成）。`saveBinding` 用 `item.paramsSchema.parse(input.params)` 并 upsert `params_json`；校验分类存在（若 categoryId 非空）与 accountIds 都属于该分类；`accountIds` 去重保序。
  - `run({ period })`：校验 `PERIOD_RE`（错误 `无效的账期：<period>`）与单飞锁；建 batch；对每个 `enabled` 项：无绑定/`categoryId=null` → 建一条 failed run（message `未绑定账号分类`）；否则账号列表 = `accountIds` 非空取之，否则该分类全部账号；无账号时建一条 failed run（account 空、message `该分类下没有账号`）；每个账号建一条 queued run。启动异步循环 `void executeQueue(batchId, period)` 并立即返回 `{ batchId }`；`whenIdle()` 返回当前循环的 promise（无则立即 resolve）。
  - 执行单个 run：置 running、`started_at`；`mkdirSync(join(tmpRoot, runId), {recursive:true})`；组装 ctx（`outDir` 用正斜杠：`join(tmpRoot, runId).replace(/\\/g,'/')`；`taskSpaceName = 'wb-' + item.id + '-' + runId.slice(0,8)`；`fields` 取账号字段值；`links` 按 `account_links JOIN category_relations` 组装，只含有目标的关联；`params = { ...parsedParams, period }`）；调用 `runScript`；`finally` 清理 tmp 目录。
  - `status==='ok'`：先校验所有 downloads（去重 path；`resolve(path)` 必须在 `resolve(outDir)` 之内且 `existsSync`，否则 failed 消息 `下载文件不存在：<name>` / `下载路径超出输出目录：<name>`，不写任何东西）；再逐个 `importRawFile`（`source: item.id`、同账期同账号同文件名的新内容会使旧版本 supersede，由 `importRawFile` 负责）→ 对每个 rawFile 调 `item.parse`（记录 logs）；parse 抛错 → `UPDATE raw_files SET parse_status='failed'`、run failed message `解析失败：<err>`、保留已入库的 raw_file 但该文件不写数据集行；parse 成功 → `transaction` 内 `DELETE FROM <dataset.table> WHERE raw_file_id=?` 再逐行插入（列 = 该数据集 `columns[].key` 中出现在行对象里的键，加 `raw_file_id, account_id, period`；行里多余的键忽略），并 `UPDATE raw_files SET parse_status='done'`；`rowCounts[datasetId] += rows.length`；`parseErrors` 累加 `errors`。所有 parse 完成后 status='success'，message 取脚本 `message` 或空。
  - `status==='login_required'|'failed'`：原样记录，不写 raw/数据集。
  - run 更新包括 `log_text`（stdout/stderr 由 app 注入的 `runScript` 无法拿到——因此 `runScript` 返回值仅 `ScriptResult`；`log_text` 写 `message` 与 parse 错误摘要即可，截断 20000 字）。
  - `retryRun(runId)`：读旧 run 得 itemId/accountId/batchId/accountName；单飞锁检查；新建 queued run 执行（可复用同一 `executeQueue` 单 run 版本），返回新 runId。
  - `cancelBatch(batchId)`：记录取消集合；队列循环在每个 run 开始前检查，若已取消则把剩余 queued 逐个置 failed `已取消` 并写 finished_at。
  - `listBatches(limit=20)`：按 `started_at DESC, rowid DESC` 取批次并统计各状态数量。

- [ ] **Step 4: 运行通过**：`npx vitest run src/core/collection` → PASS。

- [ ] **Step 5: Commit**

```bash
git add src/core/collection/runner.ts src/core/collection/runner.test.ts && git commit -m "feat: add collection runner with batches, bindings and dataset ingestion" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 7: 首批聚水潭采集项（订单明细 / 售后明细）：解析迁移与数据集定义

**Files:**
- Create: `src/core/collection/items/jstOrders.ts`, `src/core/collection/items/jstRefunds.ts`, `src/core/collection/items/jstShared.ts`, `src/core/collection/items/jstItems.test.ts`, `src/core/collection/items/index.ts`

**Interfaces:**
- Consumes: Task 5 类型；`readSheetRows`（`src/core/imports/sheet.ts`）；`parseJstRows`, `JstColumnMapping`（`src/core/imports/jstParser.ts`）；`RawFile`
- Produces:

```ts
// jstShared.ts（内部共享，导出供两个 item 与测试使用）
export interface JstItemParams { storeColumn: string; orderNoColumn: string; dateColumn: string; amountColumn: string; expenseColumn?: string }
export const JST_PARAM_FIELDS: ParamField[]  // storeColumn 店铺列(默认 '店铺')、orderNoColumn 订单号列(默认 '订单编号')、dateColumn 日期列(默认 '订单日期')、amountColumn 金额列(默认 '实付金额')、expenseColumn 支出列（可空）(默认 '')
export function jstParamsSchema(opts: { withExpense: boolean }): ZodType  // withExpense=true 时包含可空的 expenseColumn 参数
export const PENDING_SCRIPT_MESSAGE = '聚水潭采集脚本尚未接入（待真实环境调试）'
export function pendingScript(itemName: string): string
// 返回一段在 ego-browser nodejs 中可运行或至少直接回报的脚本：console.log('__WB_RESULT__' + JSON.stringify({ status: 'failed', message: `聚水潭采集脚本尚未接入（待真实环境调试）：<itemName>`, downloads: [] }))

// jstOrders.ts
export const jstOrdersItem: CollectionItem
// id 'jst-orders'；name '聚水潭-订单明细'；categoryHint '聚水潭'；
// datasets: [{ id:'jst-orders', title:'聚水潭订单明细', itemId:'jst-orders', table:'jst_orders',
//   columns:[{key:'store_name',label:'店铺',kind:'text'},{key:'order_no',label:'订单号',kind:'text'},{key:'biz_date',label:'业务日期',kind:'date'},{key:'amount_cents',label:'金额',kind:'money'},{key:'expense_cents',label:'支出',kind:'money'}] }]
// paramFields = JST_PARAM_FIELDS；paramsSchema = jstParamsSchema({ withExpense: true })
// parse: 读 rawFile.path → readSheetRows → 用参数构造 JstColumnMapping（空字符串字段视为未提供，expenseColumn 空则省略）调 parseJstRows → rows 形如
//   { store_name: record.storeName, order_no: record.orderNo, biz_date: record.bizDate, amount_cents: record.amountCents, expense_cents: record.expenseCents, raw_json: JSON.stringify(record.raw) }
// errors 原样带出（rowNumber 为 Excel 行号）。表头/列映射校验失败（缺列、必填列空）直接 throw 中文错误（消息与 M1 importJst.ts 相同：`列映射必填项不能为空：…`、`表头为空，无法导入：…`、`列映射中的列不存在于表头：…`）。

// jstRefunds.ts
export const jstRefundsItem: CollectionItem
// id 'jst-refunds'；name '聚水潭-售后明细'；categoryHint '聚水潭'；
// dataset 表 jst_refunds，columns: store_name 店铺、order_no 订单号、biz_date 业务日期、amount_cents 退款金额(money)
// paramsSchema = jstParamsSchema({ withExpense: false })（无 expenseColumn 参数）；parse 产出 { store_name, order_no, biz_date, amount_cents, raw_json }

// items/index.ts
export const BUILTIN_COLLECTION_ITEMS: CollectionItem[] = [jstOrdersItem, jstRefundsItem]
export const BUILTIN_DATASETS: DatasetDef[] = BUILTIN_COLLECTION_ITEMS.flatMap((i) => i.datasets)
```

- [ ] **Step 1: 写失败测试**（`jstItems.test.ts`）
  - 用 `mkdtempSync` 临时目录 + 内存 db + `migrate`；用 ExcelJS 写 `order.xlsx`（表头 `店铺 | 订单编号 | 订单日期 | 实付金额 | 支出`；行：`联调店 | A1 | 2026-11-01 | 100 | 10`；`  测试店  | A2 | 2026-11-02 | 25.5 | `）并 `importRawFile`（source `'jst-orders'`, period `'2026-11'`）得 rawFile。
  - `parse({ rawFile, period:'2026-11', accountId:'acc1', params: 默认参数, log })` → `rows[0].datasetId==='jst-orders'`、两行：`store_name` 分别为 `'联调店'`、`'测试店'`（trim 后）、`amount_cents` 10000 与 2550、`expense_cents` 1000 与 0、`biz_date` `'2026-11-01'`/`'2026-11-02'`、`raw_json` 可 JSON.parse；`errors` 为空。
  - 非法行：金额 `abc` → 1 条 error 且 `rowNumber` 为 Excel 行号（如第 3 行），有效行仍解析。
  - 映射列不在表头（参数 `amountColumn:'不存在'`）或必填列空串 → `parse` 抛 `/列映射中的列不存在于表头/`、`/列映射必填项不能为空/`。
  - 售后明细：表头 `店铺 | 订单编号 | 订单日期 | 退款金额`，参数 `amountColumn:'退款金额'`、`expenseColumn:''` → rows 写入 `amount_cents`、无 `expense_cents` 键。
  - `buildScript(ctx)` 返回的字符串包含 `__WB_RESULT__` 与 `status` 与 `failed`（占位脚本）；`BUILTIN_DATASETS` 含 `jst-orders`、`jst-refunds` 两个 def。
  - 注册表：`createCollectionRegistry()` 注册 `BUILTIN_COLLECTION_ITEMS` 不抛错、`createDatasetRegistry()` 注册 `BUILTIN_DATASETS` 不抛错。

- [ ] **Step 2: 运行确认失败**。

- [ ] **Step 3: 实现**
  `jstParamsSchema` 用 zod：五个字段均为 `z.string().trim()`；四个必填 `min(1, '<label>不能为空')` 且带默认值（见上）；`expenseColumn` 默认 `''`（可空）；`.strip()` 不必要。`parse` 中把映射字段为空的 `expenseColumn` 去掉再传给 `parseJstRows`。注意 `parseJstRows` 会把完全空白的行静默跳过；列映射校验逻辑可仿照 M1 `importJst.ts` 的 `normalizeMapping`（表头取 `Object.keys(rows[0] ?? {})`，空表头抛 `表头为空，无法导入：请检查工作表第 1 行是否包含表头`）。

- [ ] **Step 4: 运行通过**：`npx vitest run src/core/collection` → PASS。

- [ ] **Step 5: Commit**

```bash
git add src/core/collection/items && git commit -m "feat: add jushuitan order and refund collection items with parsing" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 8: 统计框架：统计项接口、注册表、绑定与运行器（异常合并沿用 M1）

**Files:**
- Create: `src/core/statistics/types.ts`, `src/core/statistics/registry.ts`, `src/core/statistics/registry.test.ts`, `src/core/statistics/bindings.ts`, `src/core/statistics/bindings.test.ts`, `src/core/statistics/runner.ts`, `src/core/statistics/runner.test.ts`

**Interfaces:**
- Consumes: `Db`, `transaction`；`ParamField`（`src/core/collection/types.ts`，可复用类型）；`Db` 中 Task 1 的 `stat_bindings`/`statistics_*` 表
- Produces:

```ts
// types.ts
export interface StoreAccount { id: string; name: string }
export interface StatContext { period: string; db: Db; stores: StoreAccount[]; log(msg: string): void }
export interface Metric { storeId: string | null; key: string; label: string; valueCents: number; note?: string }
export interface ExceptionInput { type: string; storeId: string | null; refKey: string; amountCents: number | null; message: string }
export interface StatResult { metrics: Metric[]; details: Record<string, string | number | null>[]; exceptions: ExceptionInput[] }
export interface StatItem<P = unknown> {
  id: string; name: string; description: string; paramFields: ParamField[];
  paramsSchema: ZodType<P>; run(ctx: StatContext, params: P): Promise<StatResult> | StatResult
}
export interface StatItemInfo { id: string; name: string; description: string; paramFields: ParamField[] }

// registry.ts
export interface StatisticsRegistry { register(item: StatItem<any>): void; get(id: string): StatItem<any>; list(): StatItem<any>[]; listInfo(): StatItemInfo[] }
export function createStatisticsRegistry(): StatisticsRegistry   // 重复抛 `统计项重复注册：<id>`；未知 get 抛 `未注册的统计项：<id>`

// bindings.ts
export interface StatBinding { itemId: string; storeCategoryId: string | null; enabled: boolean; params: Record<string, unknown> }
export interface StatisticsBindings {
  list(): StatBinding[]   // 每个注册项一条；无行时默认 storeCategoryId = 名为 '店铺' 的分类 id（存在时）否则 null；enabled=true；params 由 paramFields 默认值组成
  save(itemId: string, input: { storeCategoryId: string | null; enabled: boolean; params: Record<string, unknown> }): StatBinding
}
export function createStatisticsBindings(db: Db, registry: StatisticsRegistry, deps?: { now?: () => Date }): StatisticsBindings

// runner.ts
export type Disposition = 'pending' | 'handled' | 'ignored'
export interface ExceptionRow { id: number; bizKey: string; itemId: string; period: string; type: string; storeId: string | null; refKey: string; amountCents: number | null; message: string; isOpen: boolean; disposition: Disposition; note: string; handledBy: string | null; handledAt: string | null }
export interface LatestStatRun { runId: string; status: 'success' | 'failed'; startedAt: string; metrics: Metric[]; details: Record<string, string | number | null>[]; exceptions: ExceptionRow[] }
export function runStatistic(db: Db, item: StatItem<any>, input: { period: string; params: unknown; stores: StoreAccount[] }, deps?: { now?: () => Date; newId?: () => string }): Promise<{ runId: string; result: StatResult }>
// 校验 period（错误 `无效的期间 period：<period>`）与 paramsSchema；item.run 抛错 → 写入 status='failed' 的运行记录并 rethrow；
// 成功在事务内写 statistics_runs / statistics_results / statistics_exceptions，异常合并规则与 M1 runner 相同：
//   biz_key = `${itemId}|${period}|${type}|${storeId ?? '-'}|${refKey}`；已存在 → 更新字段并 is_open=1（保留 disposition/note/handled_by/handled_at）；
//   新异常插入 is_open=1, disposition='pending'；本次未出现的既有开放异常置 is_open=0；params_json 用 try/catch 的 JSON.stringify 兜底 '{}'。
export function getLatestStatRun(db: Db, itemId: string, period: string): LatestStatRun | null
// 最近一次 status='success' 的 run（ORDER BY started_at DESC, rowid DESC LIMIT 1）；metrics 按 id 序；exceptions 为该 item+period 全部行 ORDER BY is_open DESC, id。
export function setExceptionDisposition(db: Db, exceptionId: number, input: { disposition: Disposition; note?: string; handledBy?: string }, now?: () => Date): void
```

- [ ] **Step 1: 写失败测试**
  - `registry.test.ts`：同 Task 5 注册表模式（注册/重复/未知/listInfo）。
  - `bindings.test.ts`：内存库 migrate；建两个分类（`店铺` 与其他）；注册带 `paramFields:[{key:'flag',label:'标志',kind:'boolean',default:true}]`、`paramsSchema: z.object({ flag: z.boolean().default(true) })` 的项。`list()` 默认 `storeCategoryId` = `店铺` 分类 id、`params {flag:true}`、`enabled true`；无名为 `店铺` 的分类时默认 null；`save` 持久化并校验分类存在（不存在抛错）与 schema（非法抛 zod 错）；再次 `list()` 返回保存值。
  - `runner.test.ts`：假项 `id:'demo'`（`paramFields: []`、schema `z.object({})`），可配置 `run` 返回：
    - 成功：写 run/results；`getLatestStatRun` 返回 metrics 原样（含 storeId null 与具体店铺）、details、exceptions（isOpen true、disposition pending）。
    - 重跑合并：第一次异常 A + B；人工把 A 设 `handled` 并加 note；第二次只返回 A（金额变化）→ A 仍 `handled`、note 保留、金额更新、`isOpen=true`；B `isOpen=false` 仍出现在结果里；第三次再返回 B → B `isOpen=true` 且 disposition 仍为原值（pending）。
    - 抛错：`run` 抛 `Error('boom')` → `runStatistic` reject，`statistics_runs` 有 failed 记录，`getLatestStatRun` 仍返回上一次成功结果。
    - `period` 非法抛 `/无效的期间/`；`params` 不符合 schema 抛 zod 错且不写 run。
    - `setExceptionDisposition` 改 disposition/note/handledBy；未知 id 抛 `/异常记录不存在/`。
    - `biz_key` 含 `storeId=null` 时为 `demo|2026-11|t|-|k`。

- [ ] **Step 2: 运行确认失败**。

- [ ] **Step 3: 实现**（runner 由 M1 `reconciliations/runner.ts` 移植改表名；`biz_key` 行改为 5 段——注意 `storeId ?? '-'`）。

- [ ] **Step 4: 运行通过**：`npx vitest run src/core/statistics` → PASS。

- [ ] **Step 5: Commit**

```bash
git add src/core/statistics && git commit -m "feat: add statistics framework with bindings, runner and exception merge" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 9: 首个统计项“每店月度销售额与支出”（读数据集 + 店铺归属解析）

**Files:**
- Create: `src/core/statistics/items/storeSalesExpense.ts`, `src/core/statistics/items/storeSalesExpense.test.ts`, `src/core/statistics/items/index.ts`, `src/core/statistics/items/README.md`

**Interfaces:**
- Consumes: Task 8 类型；`Db` 中 `jst_orders`/`jst_refunds`/`raw_files`
- Produces:

```ts
export const storeSalesExpenseItem: StatItem<{ includeRefunds: boolean }>
// id 'store-sales-expense'；name '每店月度销售额与支出'；description '按聚水潭订单明细与售后明细计算每店销售额、支出与净额'
// paramFields: [{ key:'includeRefunds', label:'扣减售后退款', kind:'boolean', default:true }]
// paramsSchema: z.object({ includeRefunds: z.boolean().default(true) })
// items/index.ts: export const BUILTIN_STAT_ITEMS: StatItem<any>[] = [storeSalesExpenseItem]
```

口径（README 同步写）：读取 `jst_orders`/`jst_refunds` 中 `JOIN raw_files rf ON rf.id = raw_file_id WHERE rf.is_current = 1 AND rf.period = ?` 的行。`store_name` 去首尾空格后与 `ctx.stores` 中 `name.trim()` 精确匹配得到店铺账号；匹配不到的行不参与任何指标，按店名聚合（排序按店名）为一条 `unknown_store` 异常（`storeId:null, refKey:店名, amountCents:null, message:'未找到店铺账号：<店名>'`）。指标按 `ctx.stores` 顺序为每个店铺账号输出：`sales_cents` 销售额、`expense_cents` 支出、`net_cents` 净额；details 为 `{ storeId, storeName, orderCount, orderSalesCents, refundCount, refundCents, expenseCents, salesCents, netCents }`。售后退款（`includeRefunds=true` 时读）：同店铺账号且在当期订单号集合内的退款扣减销售额并计入 refundCount/refundCents；匹配不到订单的退款不计入，按 `(店铺账号 id, orderNo)` 聚合为 `orphan_refund` 异常（`refKey: '<storeId>:<orderNo>'`, 金额为合计，message `售后退款未找到对应订单：<orderNo>`；storeId 为店铺账号 id）；退款行若店铺名未知则不参与（其店名已由 unknown_store 覆盖）。排序：异常先按店铺在 `ctx.stores` 中的顺序，再按 refKey。

- [ ] **Step 1: 写失败测试**（`storeSalesExpense.test.ts`；内存库 migrate；辅助函数 `seedRaw(db, id, source, period, isCurrent)` 插 raw_files；插 `jst_orders`/`jst_refunds` 行）
  - `ctx.stores = [{id:'s1',name:'联调店'},{id:'s2',name:'测试店'},{id:'s3',name:'无单店'}]`
  - 订单：联调店 2 单（100 元支出 10 元、50 元支出 5 元）；测试店 1 单（200 元）；另一条 `store_name='  测试店  '`（带空格）1 单（30 元）→ 断言测试店订单 2 单合计 23000（验证 trim 匹配）。
  - 退款（includeRefunds=true）：联调店订单 A1 退 20（匹配）；联调店订单 X999 退 5（孤立）；未知店 `幽灵店` 订单 B1 退 7（该店名无对应账号）。
  - 另有订单 `幽灵店 | B1 | 2026-11-03 | 700 | 0`（未知店铺）。
  - 断言指标：联调店 sales 10000+5000-2000=13000、expense 1500、net 11500；测试店 sales 23000、expense 0、net 23000；无单店全 0。details 数值同上、orderCount/refundCount 正确。
  - 异常：`unknown_store` 1 条（refKey `幽灵店`，message `未找到店铺账号：幽灵店`，amountCents null）；`orphan_refund` 1 条（storeId `s1`，refKey `s1:X999`，amountCents 500，message `售后退款未找到对应订单：X999`）；`幽灵店` 的订单与退款都不参与任何店铺指标。
  - `includeRefunds=false`：联调店 sales 15000、测试店 23000、无 orphan_refund 异常；孤立退款不扣减。
  - 旧版本忽略：同一 period 插一个 `is_current=0` 的 raw_file 及其订单 999 元 → 不计入。
  - 其他 period 的订单不计入。
  - 换绑/新增店铺账号无需重采：同一批数据，第二次用 `ctx.stores` 把 `s3` 改名 `幽灵店` 运行 → unknown_store 消失，幽灵店订单 B1 70000 计入 s3，且退款 B1 700 匹配到该单 → s3 sales 69300、refundCount 1、无 orphan_refund。
  - 经 `runStatistic` 跑一次 + `createStatisticsBindings` 默认绑定 + `BUILTIN_STAT_ITEMS` 注册不抛错。

- [ ] **Step 2: 运行确认失败**。

- [ ] **Step 3: 实现**（逻辑参考 M1 `storeSalesExpense.ts`，把 `store_id` 换成运行时的 `store_name → 店铺账号` 映射；订单/退款都先解析店名，未知店名单独收集）。`items/README.md`：把 M1 的待确认口径说明迁过来并更新为当前实现（trim 匹配、未知店名异常、售后匹配口径）。

- [ ] **Step 4: 运行通过**：`npx vitest run src/core/statistics` → PASS。

- [ ] **Step 5: Commit**

```bash
git add src/core/statistics/items && git commit -m "feat: port store sales and expense statistics item to datasets" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 10: 应用门面、IPC、preload 与共享 API 全量接线

**Files:**
- Modify: `src/core/app.ts`, `src/core/app.test.ts`, `src/shared/api.ts`, `src/shared/channels.ts`, `src/main/ipc.ts`, `src/preload/index.ts`, `src/main/index.ts`

**Interfaces:**
- Consumes: Task 2–9
- Produces: `WorkbenchApp` 与 `WorkbenchApi`（renderer 唯一入口）：

```ts
// WorkbenchApi（每个方法返回 Promise，参数/结果为结构化克隆友好的普通对象；类型来自 core，仅 import type）
settings: { getProfileRoot(): Promise<string>; setProfileRoot(p: string): Promise<void> }
categories: {
  list(): Promise<Category[]>; create(input: { name: string; profilePrefix?: string }): Promise<Category>;
  rename(id: string, name: string): Promise<void>; updateProfilePrefix(id: string, prefix: string): Promise<void>; remove(id: string): Promise<void>
}
categoryFields: {
  listByCategory(categoryId: string): Promise<CategoryField[]>;
  create(categoryId: string, input: { key: string; label: string }): Promise<CategoryField>;
  update(id: string, input: { label: string }): Promise<void>; remove(id: string): Promise<void>
}
relations: {
  list(): Promise<CategoryRelation[]>;
  create(input: Parameters<CategoryService['relations']['create']>[0]): Promise<CategoryRelation>; remove(id: string): Promise<void>
}
accounts: {
  list(filter?: { categoryId?: string }): Promise<Account[]>;
  create(input: Parameters<AccountService['create']>[0]): Promise<Account>;
  rename(id: string, name: string): Promise<void>; updateFields(id: string, fields: Record<string, string>): Promise<void>;
  setLinks(accountId: string, relationId: string, toAccountIds: string[]): Promise<void>;
  refreshLoginStatus(id: string): Promise<LoginStatus>; remove(id: string): Promise<void>; openEnv(id: string): Promise<void>
}
collection: {
  items(): Promise<CollectionItemInfo[]>; bindings(): Promise<CollectionBinding[]>;
  saveBinding(itemId: string, input: Parameters<CollectionRunner['saveBinding']>[1]): Promise<CollectionBinding>;
  run(input: { period: string }): Promise<{ batchId: string }>; getBatch(batchId: string): Promise<CollectionBatch>;
  listBatches(limit?: number): Promise<CollectionBatchSummary[]>; retryRun(runId: string): Promise<{ runId: string }>;
  cancelBatch(batchId: string): Promise<void>
}
data: {
  datasets(): Promise<DatasetDef[]>;
  queryDataset(input: { datasetId: string } & DatasetQueryInput): Promise<DatasetQueryResult>;
  listRawFiles(filter?: { period?: string; source?: string }): Promise<RawFileInfo[]>
}
statistics: {
  items(): Promise<StatItemInfo[]>; bindings(): Promise<StatBinding[]>;
  saveBinding(itemId: string, input: Parameters<StatisticsBindings['save']>[1]): Promise<StatBinding>;
  run(input: { period: string }): Promise<{ runIds: Record<string, string> }>;   // 串行跑所有 enabled 且已绑定的统计项；单项失败已记录在其 failed run 中不抛出；无绑定分类的项跳过（不产生 run）
  latest(itemId: string, period: string): Promise<LatestStatRun | null>
}
exceptions: { setDisposition(id: number, input: { disposition: Disposition; note?: string; handledBy?: string }): Promise<void> }
```

`createWorkbenchApp(options: { dataDir; defaultProfileRoot; ego?: EgoCli; runScript?: (item: CollectionItem, ctx: ScriptContext) => Promise<ScriptResult>; now?; newId? })`。默认 `runScript` = `async (item, ctx) => (await runEgoScript({ script: item.buildScript(ctx) })).result`。注册：`BUILTIN_COLLECTION_ITEMS` → collection registry 与 dataset registry（`BUILTIN_DATASETS`）；`BUILTIN_STAT_ITEMS` → statistics registry。

- [ ] **Step 1: 写失败测试**（`app.test.ts` 重写/扩展；沿用临时 dataDir 与 fake `ego` { listProfiles: async () => [] }、`runScript` 假实现；同时更新 Task 1 留下的通道完整性测试——`ipc.test` 若存在则改为断言 `Object.keys(CHANNELS)` 与 `WorkbenchApi` 域/方法一一对应，可用 `registerIpc` 假 `ipcMain.handle` 收集通道名等于 `CHANNELS` 全部值）
  - 端到端：createCategory 聚水潭/店铺/店铺支付宝 + 关系 店铺→店铺支付宝 one/one；createAccount 两个（fake ego 返回 [] → pending_login）；`collection.saveBinding('jst-orders', {categoryId: jstCat.id, accountIds: [], params: 默认, enabled: true})`；`collection.run({ period:'2026-11' })` 配合假 `runScript`：在 outDir 写一份内存构造的 xlsx（表头 店铺/订单编号/订单日期/实付金额/支出，行 `联调店 | A1 | 2026-11-01 | 100 | 10`），返回 ok + downloads → `await runner.whenIdle()` 通过 app 暴露？——app 需暴露 `whenIdle` 给测试？改为 `WorkbenchApi` 不暴露；app 暴露 `collection.whenIdle(): Promise<void>`（不放进 WorkbenchApi/CHANNELS，仅测试可调）。
  - 之后 `data.queryDataset({ datasetId:'jst-orders', period:'2026-11' })` 返回 1 行 amount_cents 10000、store_name `联调店`；`data.listRawFiles({ period:'2026-11' })` 长度 1、ownerName 为账号名。
  - 店铺分类 + 账号 `联调店`；`statistics.run({ period:'2026-11' })` → `runIds['store-sales-expense']`；`statistics.latest('store-sales-expense','2026-11')` 指标 sales_cents 10000、expense_cents 1000、net_cents 9000；`exceptions.setDisposition(id, { disposition:'handled' })` 后 latest 中该异常 disposition 更新。
  - `accounts.openEnv` 不经 app（在 IPC 层用 `extras.openPath(join(profileRoot, account.profileDirName))`）；`app.accounts.refreshLoginStatus` 透传。

- [ ] **Step 2: 运行确认失败**。

- [ ] **Step 3: 实现**
  `app.ts` 组装各服务：`categories`、`accounts = createAccountService(db, { profileRoot: getProfileRoot, ego, now, newId })`、`collectionRunner = createCollectionRunner(db, { registry, rawRoot, tmpRoot: join(dataDir,'tmp','collect'), runScript: options.runScript ?? defaultRunScript, now, newId })`、`statisticsBindings`、`datasets` 查询（`registry.get(input.datasetId)` 后 `queryDataset(db, def, rest)`）、`statistics.run`：对 `bindings.list()` 中 `enabled && storeCategoryId` 的项逐个：`stores` = 该分类账号 `{id,name}`（`accounts.list({categoryId})` 映射）、`params = item.paramsSchema.parse(binding.params)`、`await runStatistic(db, item, { period, params, stores }, {now,newId})` 捕获错误（已记录 failed run）继续下一项。`statistics.saveBinding` 校验 storeCategoryId 存在（除 null）。IPC 逐域注册（`openEnv` 在 ipc.ts 用 `extras.openPath(join(app.settings.getProfileRoot(), app.accounts.get(id).profileDirName))`）；`CHANNELS` 与 `WorkbenchApi` 一一对应；preload 同构映射；`main/index.ts` 不再需要 `dialog`/`pickFile`。

- [ ] **Step 4: 运行通过**：`npm test`、`npm run typecheck`、`npm run build` 全绿。

- [ ] **Step 5: Commit**

```bash
git add src && git commit -m "feat: wire workbench facade, ipc, preload and shared api for M2" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 11: 左侧导航壳与“账号管理”页

**Files:**
- Modify: `src/renderer/src/App.tsx`, `src/renderer/src/styles.css`
- Create: `src/renderer/src/App.test.tsx`, `src/renderer/src/pages/AccountsPage.tsx`, `src/renderer/src/pages/AccountsPage.test.tsx`

**Interfaces:**
- Consumes: `window.workbench`（`WorkbenchApi`，`src/renderer/src/env.d.ts` 沿用）
- Produces: `App`（侧栏四项：`账号管理` / `采集管理` / `数据管理` / `财务统计`；默认 `账号管理`；其余三页本任务先用占位组件 `<p>…</p>`，Task 12–14 替换为真实页面）；`AccountsPage`（默认导出）。

- [ ] **Step 1: 写失败测试**
  - `App.test.tsx`：stub `window.workbench`（所有域的最小 mock，尤其 `categories.list` 返回 `[]`、`relations.list` 返回 `[]`、`accounts.list` 返回 `[]`、`settings.getProfileRoot` 返回 `'C:/root'`）；渲染后侧栏有四个按钮；默认主区显示“账号管理”内容；点击“采集管理”“数据管理”“财务统计”主区内容切换（占位文案如 `采集管理`）；侧栏底部显示环境根目录 `C:/root`。
  - `AccountsPage.test.tsx`（stub 数据：分类 `[聚水潭(cat-jst, 前缀 jst), 店铺(cat-store)]`；字段 `cat-jst: 备注`；关联 `[{id:'rel1',name:'店铺-店铺支付宝',fromCategoryId:'cat-store',toCategoryId:'cat-alipay',fromCardinality:'one',toCardinality:'one'}]`；账号 `[{id:'acc1',categoryId:'cat-jst',name:'聚水潭一号',profileDirName:'jst-acct-111111',loginStatus:'ready',fields:{},links:{},…}]`）：
    1. 渲染后显示分类列表与账号；点击“新增分类”表单提交（名称 `采购支付宝`、前缀 `proc`）调用 `workbench.categories.create({ name:'采购支付宝', profilePrefix:'proc' })` 并刷新列表；后端拒绝时显示错误横幅。
    2. 选中分类 `聚水潭` 显示其字段 `备注` 与“新增字段”表单 → 提交调用 `categoryFields.create('cat-jst', { key, label })`。
    3. 选中分类 `店铺` 显示关联 `店铺-店铺支付宝` 与“新建关联”表单（名称、对方分类下拉、我方基数、对方基数）→ 提交调用 `relations.create({...})`。
    4. 新增账号表单：选分类 `聚水潭` 后出现该分类字段输入（标签 `备注`）；填名称 `聚水潭二号` 提交 → `accounts.create({ categoryId:'cat-jst', name:'聚水潭二号', fields:{ 备注:'…' }, links:{} })`；选到有 from 关联的分类且有可选目标账号时出现关联下拉并随 payload 发送 `links`。
    5. 账号行按钮：`打开环境` → `accounts.openEnv('acc1')`；`刷新登录状态` → `accounts.refreshLoginStatus('acc1')` 后刷新列表；`删除`（`window.confirm` stub 返回 true）→ `accounts.remove('acc1')`。
    6. 列表加载失败时显示错误横幅而不是崩溃。

- [ ] **Step 2: 运行确认失败**：`npx vitest run src/renderer/src/App.test.tsx src/renderer/src/pages/AccountsPage.test.tsx` → FAIL。

- [ ] **Step 3: 实现**
  - `App.tsx`：`<div className="app-shell sidebar-layout">`，左侧 `<nav className="sidebar" aria-label="主导航">` 含标题（`APP_INFO.name`）、四个 `button.nav-item`（`aria-current` 或 `.active`）、底部 `<div className="sidebar-footer">环境根目录：{profileRoot}</div>`（`settings.getProfileRoot()` 挂载时取）；右侧 `<main className="app-main">`。
  - `AccountsPage.tsx`：上下两块（或页内两个标签“分类与关联”/“账号”，默认前者）。分类与关联块：左列分类（点击选中）+ 新增分类表单（名称、前缀）；右列选中分类的编辑区：名称（可改名）、前缀（可更新）、字段列表（增/删/改标签）、关联列表（新建：名称、对方分类下拉、我方基数 one/many 下拉、对方基数；删除按钮）。账号块：分类筛选下拉 + 账号表格（名称、分类名、字段值摘要、关联摘要、登录状态中文标签 待登录/已就绪/登录失效、环境目录名、操作按钮 打开环境/刷新登录状态/删除）；“新增账号”展开表单：分类下拉 → 动态字段输入 → 名称 → 对每个 `fromCategoryId === 所选分类` 的关联渲染目标账号多选（`fromCardinality==='one'` 用单选下拉；目标选项为该关联 `toCategoryId` 分类下的账号）。所有异步操作 try/catch 设置错误横幅；成功后重载数据。保持 M1 页面测试可用的简单受控组件写法（`label` + `htmlFor`）。删除用 `window.confirm`。金额无关。
  - `styles.css`：追加 `.sidebar-layout`、`.sidebar`、`.nav-item`、`.nav-item.active`、`.sidebar-footer`、`.card`、`.field-row`、`.badge` 等基础样式；保留 M1 已有 class 以免破坏其它样式。

- [ ] **Step 4: 运行通过**：`npx vitest run src/renderer/src/App.test.tsx src/renderer/src/pages/AccountsPage.test.tsx` → PASS。

- [ ] **Step 5: Commit**

```bash
git add src/renderer && git commit -m "feat: add sidebar shell and account management page" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 12: “采集管理”页

**Files:**
- Create: `src/renderer/src/pages/CollectionPage.tsx`, `src/renderer/src/pages/CollectionPage.test.tsx`
- Modify: `src/renderer/src/App.tsx`（`采集管理` 渲染 `<CollectionPage />`）

**Interfaces:**
- Consumes: `window.workbench.collection.*`、`categories.list`、`accounts.list`、`accounts.openEnv`、`lastMonth`（`src/renderer/src/utils.ts`）
- Produces: `CollectionPage`（默认导出）

- [ ] **Step 1: 写失败测试**（stub：`collection.items` 返回 `[{id:'jst-orders',name:'聚水潭-订单明细',description:'采订单',categoryHint:'聚水潭',paramFields:[{key:'storeColumn',label:'店铺列',kind:'text',default:'店铺'},{key:'includeRefunds',label:'扣减',kind:'boolean',default:true}],datasets:[...]}]`；`collection.bindings` 返回 `[{itemId:'jst-orders',categoryId:null,accountIds:[],params:{storeColumn:'店铺',includeRefunds:true},enabled:true}]`；`categories.list` 返回 `[{id:'cat-jst',name:'聚水潭',profilePrefix:'jst',sortOrder:0}]`；`accounts.list` 返回 `[{id:'acc1',categoryId:'cat-jst',name:'聚水潭一号',profileDirName:'jst-acct-111111',…}]`；`collection.run` 返回 `{batchId:'b1'}`；`collection.getBatch` 第一次返回进行中批次（2 个 run：一个 `login_required` 账号 acc1，一个 `success`），之后返回 `finishedAt` 非空的完成批次；`collection.retryRun` 返回 `{runId:'r3'}`；`collection.listBatches` 返回 `[{id:'b1',period:'2026-11',…}]`；`accounts.openEnv`；`vi.useFakeTimers()` + `vi.advanceTimersByTimeAsync(1000)` 驱动轮询）：
  1. 挂载后渲染采集项名称、说明；绑定分类下拉默认按 `categoryHint` 预选 `聚水潭`；勾选账号后选择分类/账号保存 → `collection.saveBinding('jst-orders', { categoryId:'cat-jst', accountIds:['acc1'], params:{ storeColumn:'店铺', includeRefunds:true }, enabled:true })`；切换复选框 `扣减` 后再保存 params 中 `includeRefunds:false`。
  2. 账期输入默认 `lastMonth()`；点“一键采集”调用 `collection.run({ period: <input value> })`，随后调用 `getBatch('b1')` 并渲染 run 行（采集项名、账号名、状态中文 成功/需重新登录/失败/进行中/排队）；`login_required` 行有“打开环境登录”按钮 → `accounts.openEnv('acc1')`，并有“重试”按钮 → `collection.retryRun(runId)`。
  3. 轮询：定时器推进后再次 `getBatch`，完成后停止轮询（`clearInterval`，可通过完成后推进不再新增 `getBatch` 调用断言）。
  4. 挂载时显示历史批次（`listBatches`）；点击历史批次调用 `getBatch(id)` 展示其 run。

- [ ] **Step 2: 运行确认失败**。

- [ ] **Step 3: 实现**
  页面结构：顶部工具栏（账期 `<input>` + `一键采集` 按钮 + 错误横幅）；“采集项”卡片列表：每项显示名称/说明、分类 `<select>`（选项来自 categories，首项“未绑定分类”，挂载时若绑定为空则界面显示 `categoryHint` 作为默认选中——仅界面预选，保存时写入真实 categoryId）、账号勾选列表（该分类下账号，全部勾选=全部；`selectedIds` 为空数组时按 Ruling D 表示全部，UI 显示提示“未勾选任何账号 = 该分类全部账号”）、按 `paramFields` 动态渲染控件（boolean→checkbox、text→text input、number→number input）、`启用` checkbox、`保存` 按钮（保存当前卡片绑定，成功后提示“已保存”并刷新 bindings）；下方“运行结果”区：当前批次 run 表（采集项、账号、状态中文：queued 排队 / running 进行中 / success 成功 / failed 失败 / login_required 需重新登录、message、行数摘要、操作按钮：`需重新登录` → 打开环境登录；`failed`/`login_required` → 重试；保留 `rowCounts`/`parseErrors` 摘要）；历史批次列表（点击加载 `getBatch`）。轮询：`run` 成功拿到 batchId 后 `setInterval(poll, 1000)`，`poll` 调 `getBatch`，若 `finishedAt` 非空清除定时器；组件卸载清理。所有异步错误进横幅。

- [ ] **Step 4: 运行通过**：`npx vitest run src/renderer/src/pages/CollectionPage.test.tsx` → PASS。

- [ ] **Step 5: Commit**

```bash
git add src/renderer && git commit -m "feat: add collection management page with one-click run and polling" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 13: “数据管理”页

**Files:**
- Create: `src/renderer/src/pages/DataPage.tsx`, `src/renderer/src/pages/DataPage.test.tsx`
- Modify: `src/renderer/src/App.tsx`（`数据管理` 渲染 `<DataPage />`）

**Interfaces:**
- Consumes: `window.workbench.data.*`、`window.workbench.collection.listBatches`、`collection.getBatch`
- Produces: `DataPage`（默认导出）

- [ ] **Step 1: 写失败测试**（stub：`data.datasets` 返回 `[{id:'jst-orders',title:'聚水潭订单明细',itemId:'jst-orders',table:'jst_orders',columns:[{key:'store_name',label:'店铺',kind:'text'},{key:'order_no',label:'订单号',kind:'text'},{key:'amount_cents',label:'金额',kind:'money'}]}]`；`data.queryDataset` 返回 `{columns:[…], rows:[{store_name:'联调店',order_no:'A1',amount_cents:110000}], total:1}`；`data.listRawFiles` 返回 `[{id:'rf1',path:'C:/raw/a.xlsx',sha256:'x',source:'jst-orders',period:'2026-11',ownerType:'account',ownerId:'acc1',ownerName:'聚水潭一号',batchId:'b',isCurrent:true,parseStatus:'done',importedAt:'2026-12-01T00:00:00.000Z'}]`；`collection.listBatches` 返回 `[{id:'b1',period:'2026-11',startedAt:'…',finishedAt:'…',total:1,succeeded:1,failed:0,loginRequired:0}]`；`collection.getBatch` 返回含 1 个 run 的批次）：
  1. 默认显示“数据集”子标签：左侧数据集列表含“聚水潭订单明细”；右侧表格表头为中文标签（店铺/订单号/金额），金额单元格显示 `¥1100.00`；有 total 计数显示；输入账期后点击“查询”调用 `data.queryDataset({ datasetId:'jst-orders', period:<值>, filters: {…非空关键词} })`。
  2. 关键词输入（按首个 text 列过滤）后查询，filters 中带该列 key 与值。
  3. 切到“原始报表”：表格显示文件名、来源、所属账号（聚水潭一号）、账期、当前版本标记（当前/历史）、解析状态中文；调用 `listRawFiles`。
  4. 切到“采集记录”：显示历史批次列表；点击某批次调用 `collection.getBatch('b1')` 显示 run 明细（采集项、账号、状态中文、message）。

- [ ] **Step 2: 运行确认失败**。

- [ ] **Step 3: 实现**
  子标签按钮（`数据集`/`原始报表`/`采集记录`，`aria-pressed`）。数据集视图：挂载时 `data.datasets()`；选中首个；查询区：账期输入（可空 = 全部）、关键词输入（绑定到首个 `kind==='text'` 的列，若没有 text 列则不显示）、`查询` 按钮；结果表：表头 `columns[].label`，单元格：`kind==='money'` 且值为数字 → `¥${formatCents(v)}`（从 `../../../core/money` 运行时导入，纯函数），null/undefined → 空串；底部显示 `共 N 条` 并可按“上一页/下一页”改 offset（每页 50）。原始报表视图：挂载/切换时 `data.listRawFiles()`，表格列 账期、来源、所属账号、文件名（取 `path` 的 basename）、大小（可省略）、采集时间、版本（`isCurrent ? '当前' : '历史'`）、解析状态（pending 待解析 / done 已解析 / failed 解析失败）。采集记录视图：`collection.listBatches()` 列表（id、账期、开始时间、完成时间、总数/成功/失败/需登录），点击行 `collection.getBatch(id)` 显示 run 表（采集项 id、账号名、状态中文、message、行数 `rowCounts` 摘要）。

- [ ] **Step 4: 运行通过**：`npx vitest run src/renderer/src/pages/DataPage.test.tsx` → PASS。

- [ ] **Step 5: Commit**

```bash
git add src/renderer && git commit -m "feat: add data management page for datasets, raw files and batches" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 14: “财务统计”页

**Files:**
- Create: `src/renderer/src/pages/StatisticsPage.tsx`, `src/renderer/src/pages/StatisticsPage.test.tsx`
- Modify: `src/renderer/src/App.tsx`（`财务统计` 渲染 `<StatisticsPage />`）

**Interfaces:**
- Consumes: `window.workbench.statistics.*`、`exceptions.setDisposition`、`categories.list`、`accounts.list`、`lastMonth`、`formatCents`
- Produces: `StatisticsPage`（默认导出）

- [ ] **Step 1: 写失败测试**（stub：`statistics.items` 返回 `[{id:'store-sales-expense',name:'每店月度销售额与支出',description:'…',paramFields:[{key:'includeRefunds',label:'扣减售后退款',kind:'boolean',default:true}]}]`；`statistics.bindings` 返回 `[{itemId:'store-sales-expense',storeCategoryId:'cat-store',enabled:true,params:{includeRefunds:true}}]`；`categories.list` 返回 `[{id:'cat-store',name:'店铺',profilePrefix:'store',sortOrder:0}]`；`accounts.list` 返回 `[{id:'s1',categoryId:'cat-store',name:'联调店',…},{id:'s2',categoryId:'cat-store',name:'测试店',…}]`；`statistics.latest` 返回 `{runId:'r1',status:'success',startedAt:'…',metrics:[{storeId:'s1',key:'sales_cents',label:'销售额',valueCents:110000},{storeId:'s1',key:'expense_cents',label:'支出',valueCents:30000},{storeId:'s1',key:'net_cents',label:'净额',valueCents:80000},{storeId:'s2',key:'sales_cents',label:'销售额',valueCents:0},{storeId:'s2',key:'expense_cents',label:'支出',valueCents:0},{storeId:'s2',key:'net_cents',label:'净额',valueCents:0}],details:[{storeId:'s1',storeName:'联调店',salesCents:110000,netCents:80000}],exceptions:[{id:7,bizKey:'k',itemId:'store-sales-expense',period:'2026-11',type:'orphan_refund',storeId:'s1',refKey:'s1:X',amountCents:5000,message:'售后退款未找到对应订单：X',isOpen:true,disposition:'pending',note:'',handledBy:null,handledAt:null}]}`；`statistics.run` 返回 `{runIds:{'store-sales-expense':'r1'}}`；`exceptions.setDisposition`）：
  1. 挂载后：账期输入默认 `lastMonth()`；显示统计项卡片名称与参数复选框 `扣减售后退款`（默认勾选）及“保存绑定”按钮；“店铺”下拉含 `全部店铺`、`联调店`、`测试店`。
  2. 挂载后对已启用且有绑定的项调用 `statistics.latest('store-sales-expense', period)` 并显示每店汇总表：行为店铺，含 `对联调店` 与金额 `¥1100.00`、`¥300.00`、`¥800.00`；异常消息与 `¥50.00` 可见；详情区中文表头（`净额`）且 `¥800.00` 可见。
  3. 店铺筛选选 `测试店` → 汇总表只显示 `测试店` 行（`联调店` 的指标不可见），异常区仍显示该店异常与未归属异常（storeId null）；切回 `全部店铺` 恢复两行。
  4. 点击“运行统计” → `statistics.run({ period:<input value> })` 后重新 `statistics.latest`；异常行点 `已处理` → `exceptions.setDisposition(7, { disposition:'handled' })` 后重新拉取 latest。
  5. 保存绑定：改复选框为未勾选后点“保存绑定” → `statistics.saveBinding('store-sales-expense', { storeCategoryId:'cat-store', enabled:true, params:{ includeRefunds:false } })`。
  6. latest 返回 null 时显示 `暂无统计结果，请先采集数据后运行统计`。

- [ ] **Step 2: 运行确认失败**。

- [ ] **Step 3: 实现**
  挂载 `Promise.all([statistics.items(), statistics.bindings(), categories.list(), accounts.list()])`；账期默认 `lastMonth()`。顶部：账期 input、店铺 select（选项 = 第一个 `enabled && storeCategoryId` 绑定对应的分类下的账号，`全部店铺` 为 `''`）、`运行统计` 按钮。统计项卡片：名称、说明、按 `paramFields` 渲染控件（初值取绑定 params 或 default）、店铺分类下拉（选项 categories，预选绑定 `storeCategoryId`）、`启用` 复选框、`保存绑定`。数据加载：对每个启用且有 `storeCategoryId` 的项调用 `statistics.latest(itemId, period)`（账期变化时重新拉取，用请求序号/取消标志防止过期覆盖）。汇总表：行动店铺（来自绑定分类账号 + 仅在选中店铺时该店铺），列 = 每个统计项的指标（按 `label` 取并集，列头加统计项名前缀避免重名，如 `每店月度销售额与支出-销售额`；单元格 `¥${formatCents(v)}`，无该项指标显示 `—`）；选中某店铺时仅该行。详情区：沿用确定性中文表头映射（storeId 店铺ID、storeName 店铺、orderCount 订单数、orderSalesCents 订单销售额、refundCount 退款笔数、refundCents 退款金额、expenseCents 支出、salesCents 销售额、netCents 净额；未知 key 原样；`*Cents` 数字按 `¥${formatCents}` 格式化）；异常区：按店铺过滤（选中店铺时显示 `storeId === 所选` 或 `storeId === null`），每条显示 message、金额（非空时 `¥…`）、状态（isOpen ? disposition 中文 待处理/已处理/已忽略 : `已消除`）、按钮 `已处理`/`已忽略`/`待处理` 调 `exceptions.setDisposition` 后重拉 latest。所有异步错误进横幅。

- [ ] **Step 4: 运行通过**：`npx vitest run src/renderer/src/pages/StatisticsPage.test.tsx` → PASS。

- [ ] **Step 5: Commit**

```bash
git add src/renderer && git commit -m "feat: add finance statistics page with store summary and exceptions" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 15: README 重写与最终验证

**Files:**
- Modify: `README.md`

**Interfaces:**
- Consumes: 全部已完成模块
- Produces: 仓库说明文档

- [ ] **Step 1: 重写 `README.md`（中文）**
  内容：环境要求（Windows 10+、Node 24、`ego-browser`、Electron 二进制下载与 `ELECTRON_MIRROR` 镜像提示）；安装/启动/测试/构建命令；数据位置（`userData/data.db`、`raw/`、`tmp/collect`、默认 `profileRoot`）；四个页面操作说明（账号管理：分类/字段/关联/账号/打开环境/刷新登录状态；采集管理：绑定分类与账号、参数、一键采集、需重新登录与重试；数据管理：数据集/原始报表/采集记录；财务统计：账期、店铺筛选、运行统计、异常处理）；如何新增采集项与统计项（指向设计文档 §11 与 `src/core/collection/items/`、`src/core/statistics/items/`）；口径待确认事项（指向 `src/core/statistics/items/README.md`）；尚未实现（真实聚水潭采集脚本待真实环境调试、支付宝/采购采集项与统计项、定时采集、Excel 导出）；人工验收清单（`npm run dev` 打开窗口、四页可切换、在账号管理建分类与账号后 `profileRoot` 下出现目录等未勾选项）。

- [ ] **Step 2: 最终验证**
  Run: `npm test` → 全部 PASS；`npm run typecheck` → 0 错误；`npm run build` → 退出 0。
  人工（有桌面时）：`npm run dev` 打开窗口，检查左侧四项导航可切换（未验证项如实记录）。

- [ ] **Step 3: Commit**

```bash
git add README.md && git commit -m "docs: rewrite readme for M2 auto-collection workbench" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```
