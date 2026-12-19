# WPS 采购登记采集 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 调整内置分类（删「采购支付宝」、加「WPS」及固定 WPS 环境），在 WPS 分类下绑定金山文档在线表格，并新增按店铺表格配置、按账期采集 `采购登记明细` 的采集项。

**Architecture:** 本机 SQLite 保存 WPS 在线表格绑定与采集项映射；内置 WPS 账号使用独立 EGO profile；采集与表头读取通过 `ego-browser nodejs` 打开金山文档页面读取；每份勾选表格生成一条归属店铺账号的运行记录，采集脚本输出固定 6 字段 JSON，复用现有服务端 `/api/raw-files` 入库为 PostgreSQL 动态表。

**Tech Stack:** Electron + React + TypeScript、`node:sqlite`、Vitest、zod、EGO lite (`ego-browser`)、Fastify + PostgreSQL。

**Spec:** `docs/superpowers/specs/2026-12-19-wps-purchase-registration-design.md`

## Global Constraints

- 内置分类顺序固定为：聚水潭 / 店铺账号 / 阿里巴巴 / WPS；WPS 分类 id `builtin-category-wps`，前缀 `wps`。
- 旧「采购支付宝」分类启动时直接删除，并清理本机 SQLite 依赖记录；不删除磁盘 EGO 目录。
- 内置 WPS 账号固定：id `builtin-wps-account`、名称 `WPS`、独立 profile 目录名 `WPS`、默认登录页 `https://www.kdocs.cn/`；不可新增、删除、改名、修改默认登录页。
- 在线表格链接只允许 `http://` / `https://` 且主机名以 `kdocs.cn` 结尾；一个店铺只能绑定一份在线表格。
- 新采集项 id `wps-purchase-registration`、名称 `WPS-采购登记`、数据表 `采购登记明细`。
- `采购登记明细` 业务列固定为：`店铺`、`日期`、`子订单编号`、`采购单号`、`登记采购金额`、`登记退款金额`。
- 采集按账期 `YYYY-MM` 过滤 `日期` 列；所有符合行全部保留，不合并、不去重；日期输出归一化为 `YYYY-MM-DD`。
- 表头行号 1 起始，默认 1；表头匹配去首尾空白后精确匹配；重复表头取第一个。
- 表头/子表只在用户点击读取或刷新时实时读取；打开配置弹窗直接回显已保存配置。
- 所有采集与表头读取只能使用内置 WPS 账号的独立 profile，不能使用其他 EGO 环境。
- 运行记录的 `account_id/account_name` 是店铺账号，`executor_account_id` 是内置 WPS 账号；打开环境登录使用 `executorAccountId ?? accountId`。

## Review Focus

- 金山文档未登录或页面跳转登录页：采集和读取表头都必须返回/提示重新登录，不能解析出空数据后报成功。
- 表头行号不为 1、表头有空白或重复列名、配置的列名不存在：行号正确生效，缺失列明确报错。
- 日期为空、非法、带时间、斜杠格式、Excel 序列值和跨月行：只保留目标月份，非法行跳过并计数，不崩溃。
- 账期内 0 行：运行成功，`采购登记明细` 仍创建并包含 6 个固定业务列。
- 表格被解绑/删除后：采集/重试给出明确错误；登录失效时“打开环境登录”打开 WPS 独立 profile 而不是店铺账号 profile。

---

### Task 1: 内置分类调整、采购支付宝清理与 SQLite 迁移 v8

**Files:**
- Create: `src/core/accounts/wpsConstants.ts`
- Create: `src/core/accounts/wpsAccount.ts`
- Create: `src/core/accounts/wpsAccount.test.ts`
- Modify: `src/core/accounts/categories.ts`
- Modify: `src/core/accounts/categories.test.ts`
- Modify: `src/core/db/schema.ts`
- Modify: `src/core/db/schemaV2.test.ts`
- Modify: `src/core/app.ts`
- Modify: `src/core/app.test.ts`

**Interfaces:**
- Produces: `WPS_CATEGORY_ID`, `WPS_CATEGORY_NAME`, `WPS_ACCOUNT_ID`, `WPS_ACCOUNT_NAME`, `WPS_PROFILE_DIR_NAME`, `WPS_LOGIN_URL` from `wpsConstants.ts`.
- Produces: `ensureBuiltInWpsAccount(db: Db, deps?: { now?: () => Date }): void` from `wpsAccount.ts`.
- Produces: migration v8 with `wps_spreadsheets` table and `collection_runs.executor_account_id TEXT`.

- [ ] **Step 1: Write failing tests for built-in categories and WPS account**

In `categories.test.ts`, update existing expectations to `['聚水潭','店铺账号','阿里巴巴','WPS']` and add tests:

```ts
it('deletes 采购支付宝 and its local dependents while preserving other categories', () => {
  // seed old data: category named 采购支付宝 with an account, field value, relation, collection_binding, stat_binding
  // run seedBuiltInCategories
  // expect category, account, field, relation, binding category_id null, account removed from account_ids_json
})

it('ensures the built-in WPS account with fixed profile and login URL', () => {
  seedBuiltInCategories(db)
  ensureBuiltInWpsAccount(db)
  const wps = db.prepare("SELECT * FROM accounts WHERE id = 'builtin-wps-account'").get() as any
  expect(wps.name).toBe('WPS')
  expect(wps.category_id).toBe('builtin-category-wps')
  expect(wps.profile_dir_name).toBe('WPS')
  expect(wps.default_login_url).toBe('https://www.kdocs.cn/')
  ensureBuiltInWpsAccount(db)
  expect(db.prepare("SELECT COUNT(*) n FROM accounts WHERE id = 'builtin-wps-account'").get()).toEqual({ n: 1 })
})
```

In `schemaV2.test.ts`, add test: migrating fresh DB creates `wps_spreadsheets` with FK columns and `collection_runs.executor_account_id` column.

- [ ] **Step 2: Run failing tests**

Run: `npx vitest run src/core/accounts/categories.test.ts src/core/accounts/wpsAccount.test.ts src/core/db/schemaV2.test.ts`
Expected: FAIL (WPS category/account, migration v8 missing).

- [ ] **Step 3: Implement constants, migration and seeding**

`wpsConstants.ts` exports the constants listed above (including both WPS names/ids). In `schema.ts` add migration version 8:

```sql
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
```

`categories.ts`: replace purchase-alipay built-in with WPS (`profilePrefix: 'wps'`); in `seedBuiltInCategories`, delete every category named `采购支付宝` or id `builtin-category-purchase-alipay` inside the transaction after cleanup (wps_spreadsheets rows referencing its accounts, accounts + field values + links, fields, relations/links, null out `collection_bindings.category_id` and remove deleted account ids from `account_ids_json`, null out `stat_bindings.store_category_id`). Do not touch filesystem.

`wpsAccount.ts`: insert the fixed account row if missing (use WPS category id; pick `WPS` if free, otherwise `WPS (2)`, `WPS (3)`… only if another account already uses that dir); keep existing row untouched on reruns.

Call `ensureBuiltInWpsAccount(db, { now })` from `createWorkbenchApp` immediately after `seedBuiltInCategories`.

- [ ] **Step 4: Run tests to verify pass**

Run: `npx vitest run src/core/accounts/categories.test.ts src/core/accounts/wpsAccount.test.ts src/core/db/schemaV2.test.ts src/core/app.test.ts`
Expected: PASS. Update any app tests asserting the old 4 built-in category names.

- [ ] **Step 5: Commit**

```bash
git add src/core/accounts/wpsConstants.ts src/core/accounts/wpsAccount.ts src/core/accounts/wpsAccount.test.ts src/core/accounts/categories.ts src/core/accounts/categories.test.ts src/core/db/schema.ts src/core/db/schemaV2.test.ts src/core/app.ts src/core/app.test.ts
git commit -m "feat: replace purchase alipay builtin with WPS category and account"
```

---

### Task 2: WPS 在线表格绑定服务与账号保护

**Files:**
- Create: `src/core/accounts/wpsSpreadsheets.ts`
- Create: `src/core/accounts/wpsSpreadsheets.test.ts`
- Modify: `src/core/accounts/accounts.ts`
- Modify: `src/core/accounts/accounts.test.ts`

**Interfaces:**
- Produces:
  - `interface WpsSpreadsheet { id: string; accountId: string; storeAccountId: string; url: string; sortOrder: number; createdAt: string; updatedAt: string }`
  - `interface WpsSpreadsheetEntry { id?: string; storeAccountId: string; url: string }`
  - `createWpsSpreadsheetService(db: Db, deps?: { now?: () => Date; newId?: () => string }): WpsSpreadsheetService`
  - `WpsSpreadsheetService.list(filter?: { accountId?: string }): WpsSpreadsheet[]`
  - `WpsSpreadsheetService.replaceForAccount(accountId: string, entries: WpsSpreadsheetEntry[]): WpsSpreadsheet[]`
  - `validateWpsSpreadsheetUrl(raw: string): string`

- [ ] **Step 1: Write failing tests**

In `wpsSpreadsheets.test.ts`:
- accepts `https://www.kdocs.cn/l/abc` and rejects `http://example.com/x`, `ftp://www.kdocs.cn/x`, blank.
- `replaceForAccount(WPS_ACCOUNT_ID, ...)` creates rows, preserves id/createdAt for existing id, replaces removed rows, trims URL.
- rejects store account not in `builtin-category-store`, duplicate store globally (`店铺已绑定在线表格`), duplicate URL in same account, account not `builtin-wps-account`.

In `accounts.test.ts`:
- `create` in WPS category rejects with `/只能新增在线表格/`.
- `remove(WPS_ACCOUNT_ID)` rejects `/内置 WPS 账号不能删除/`; `rename` and `setDefaultLoginUrl` on WPS account reject.
- deleting a store account referenced by `wps_spreadsheets.store_account_id` rejects `/WPS 在线表格绑定/`.
- `openEnv(WPS_ACCOUNT_ID)` creates the missing profile directory (`WPS`) under the profile root before calling `profileBrowser.openProfile` with `startUrl = WPS_LOGIN_URL`.

- [ ] **Step 2: Run failing tests**

Run: `npx vitest run src/core/accounts/wpsSpreadsheets.test.ts src/core/accounts/accounts.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement service and guards**

Implement `wpsSpreadsheets.ts` with transaction replace: validate `accountId === WPS_ACCOUNT_ID` exists; for each entry validate URL, store account exists and has `category_id === 'builtin-category-store'`, no duplicate store in entries or other rows (excluding self id), no duplicate URL for account; delete rows removed from this account; upsert with existing id/createdAt when provided (id must belong to account), otherwise new id; sortOrder = index + 1.

In `accounts.ts`: add helper `assertNotWpsCategory(category)` and `assertNotBuiltinWpsAccount(id)`; call in `create`, `rename`, `setDefaultLoginUrl`, `remove`. In `remove`, also query `wps_spreadsheets WHERE store_account_id = ?` and reject. In `openEnv`, when `account.id === WPS_ACCOUNT_ID` and the profile directory does not exist under `deps.profileRoot()`, call `createProfileDir(root, account.profile_dir_name)` before `openProfile` (existing empty-dir initialization in `profileBrowser.openProfile` then seeds `Preferences` and opens the default WPS login URL). Ensure delete cleanup does not break when WPS account exists.

- [ ] **Step 4: Run tests to verify pass**

Run: `npx vitest run src/core/accounts/wpsSpreadsheets.test.ts src/core/accounts/accounts.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/accounts/wpsSpreadsheets.ts src/core/accounts/wpsSpreadsheets.test.ts src/core/accounts/accounts.ts src/core/accounts/accounts.test.ts
git commit -m "feat: add WPS spreadsheet binding service and account guards"
```

---

### Task 3: WPS 采购登记转换纯函数

**Files:**
- Create: `src/core/collection/items/wpsPurchasePure.ts`
- Create: `src/core/collection/items/wpsPurchasePure.test.ts`

**Interfaces:**
- Produces:
  - `type WpsPurchaseFieldKey = 'date' | 'subOrderNo' | 'purchaseNo' | 'purchaseAmount' | 'refundAmount'`
  - `WPS_PURCHASE_FIELDS: readonly { key: WpsPurchaseFieldKey; label: string; column: string }[]`
  - `WPS_PURCHASE_FIXED_COLUMNS: readonly string[]` = `['店铺','日期','子订单编号','采购单号','登记采购金额','登记退款金额']`
  - `type WpsPurchaseColumnMapping = Record<WpsPurchaseFieldKey, string>`
  - `parseWpsDate(value: unknown): string | null`
  - `resolveHeaderColumns(headerRow: unknown[], mapping: WpsPurchaseColumnMapping): { ok: true; indices: Record<WpsPurchaseFieldKey, number> } | { ok: false; missing: string[] }`
  - `buildWpsPurchaseRows(input: { headerRow: unknown[]; dataRows: unknown[][]; mapping: WpsPurchaseColumnMapping; period: string; storeName: string }): { ok: true; rows: Record<string, string>[]; skippedInvalidDate: number; skippedOtherMonth: number } | { ok: false; missing: string[] }`

- [ ] **Step 1: Write failing tests**

Test cases in `wpsPurchasePure.test.ts`:
- `parseWpsDate('2026-11-02')`, `'2026/11/3 10:30'`, `'2026-11-04T08:00:00'` → `2026-11-02`, `2026-11-03`, `2026-11-04`; `46023` → `2026-01-01`; `46327` → `2026-11-01`; blank/`'abc'` → null.
- `resolveHeaderColumns([' 日期 ','子订单号','采购单号','采购金额','退款金额'], {date:'日期',subOrderNo:'子订单号',purchaseNo:'采购单号',purchaseAmount:'采购金额',refundAmount:'退款金额'})` ok with trimmed matching; missing returns `{ ok:false, missing:['采购单号'] }`; duplicate headers picks first index.
- `buildWpsPurchaseRows` with header row, rows: in-period string date, slash date with time, Excel serial, out-of-month, empty row, invalid date, duplicate sub-order rows → only in-period rows returned (all preserved), `skippedInvalidDate:1`, `skippedOtherMonth:1`, every row has `店铺: '店铺一号'` and fixed Chinese keys, cell strings trimmed.

- [ ] **Step 2: Run failing tests**

Run: `npx vitest run src/core/collection/items/wpsPurchasePure.test.ts`
Expected: FAIL (module missing).

- [ ] **Step 3: Implement pure functions**

Keep functions self-contained (no template literals / outer module references inside functions that are later embedded in generated scripts; follow `alibabaOrdersPure.ts` style). Date serial conversion uses epoch `1899-12-30` for values >= 60, local-free UTC date formatting to `YYYY-MM-DD`.

- [ ] **Step 4: Run tests to verify pass**

Run: `npx vitest run src/core/collection/items/wpsPurchasePure.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/collection/items/wpsPurchasePure.ts src/core/collection/items/wpsPurchasePure.test.ts
git commit -m "feat: add WPS purchase registration row conversion"
```

---

### Task 4: 采集项定义、配置校验与服务端固定列

**Files:**
- Create: `src/core/collection/items/wpsPurchaseRegistration.ts`
- Create: `src/core/collection/items/wpsPurchaseRegistration.test.ts`
- Modify: `src/core/collection/items/index.ts`
- Modify: `src/core/collection/types.ts`
- Modify: `src/server/data/tables.ts`
- Modify: `src/server/data/tables.test.ts`
- Modify: `src/server/data/rawFiles.ts`

**Interfaces:**
- Produces from item module:
  - `WPS_PURCHASE_ITEM_ID = 'wps-purchase-registration'`
  - `WPS_PURCHASE_TABLE_NAME = '采购登记明细'`
  - `interface WpsPurchaseTableConfig { spreadsheetId: string; sheetName: string; headerRow: number; columns: WpsPurchaseColumnMapping }`
  - `interface WpsPurchaseParams { tables: WpsPurchaseTableConfig[] }`
  - `wpsPurchaseParamsSchema`
  - `wpsPurchaseRegistrationItem: CollectionItem` with `fixedColumns: WPS_PURCHASE_FIXED_COLUMNS`
  - `parseWpsPurchaseParams(raw: unknown): WpsPurchaseParams`
- Modify `CollectionItem` adds `fixedColumns?: string[]`.
- Modify `writeCollectionRows` input adds `fixedColumns?: string[]`; fixed columns first in `collectHeaders`.

- [ ] **Step 1: Write failing tests**

`wpsPurchaseRegistration.test.ts`:
- item metadata id/name/categoryHint/tableName/tableTitle/fixedColumns exactly match spec.
- `wpsPurchaseParamsSchema` accepts valid 1-table config; rejects empty `tables`, headerRow `0`/`1.5`, empty mapping value, duplicate `spreadsheetId`.

`tables.test.ts` (PG tests):
- `write({ itemId:'wps-purchase-registration', tableName:'采购登记明细', title:'采购登记明细', rows: [], fixedColumns:['店铺','日期','子订单编号','采购单号','登记采购金额','登记退款金额'] })` creates metadata columns and physical columns in fixed order even with 0 rows.
- writing rows adds only fixed + data columns without duplicates.

- [ ] **Step 2: Run failing tests**

Run: `npx vitest run src/core/collection/items/wpsPurchaseRegistration.test.ts src/server/data/tables.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement item and fixed columns**

Create item file using zod:
```ts
const fieldMap = z.object({
  date: z.string().trim().min(1),
  subOrderNo: z.string().trim().min(1),
  purchaseNo: z.string().trim().min(1),
  purchaseAmount: z.string().trim().min(1),
  refundAmount: z.string().trim().min(1),
})
export const wpsPurchaseParamsSchema = z.object({
  tables: z.array(z.object({
    spreadsheetId: z.string().trim().min(1),
    sheetName: z.string().trim().min(1),
    headerRow: z.number().int().min(1).default(1),
    columns: fieldMap,
  })).min(1).superRefine((tables, ctx) => { /* duplicate spreadsheetId issue */ }),
})
```
`buildScript` initially imports `buildWpsPurchaseRegistrationScript` from script module (Task 5 creates that file; in this task create the script file stub only if needed, or reorder Task 5 before Task 4 — keep Task 5 immediately after and do not run full typecheck in Task 4? Better create `wpsPurchaseRegistrationScript.ts` minimal placeholder in Task 4 and fill in Task 5. Plan specifies: in this task export `buildWpsPurchaseRegistrationScript` that throws; Task 5 replaces. Tests for item don't call buildScript.)

`types.ts`: add `fixedColumns?: string[]`.
`server/data/tables.ts`: add `fixedColumns?: string[]` to `WriteCollectionRowsInput`; `collectHeaders(rows, existing, fixedColumns = [])` prepends normalized fixed columns not already seen.
`server/data/rawFiles.ts`: pass `fixedColumns: item.fixedColumns` in `writeCollectionRows` call.

- [ ] **Step 4: Run tests to verify pass**

Run: `npx vitest run src/core/collection/items/wpsPurchaseRegistration.test.ts src/server/data/tables.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/collection/items/wpsPurchaseRegistration.ts src/core/collection/items/wpsPurchaseRegistration.test.ts src/core/collection/items/wpsPurchaseRegistrationScript.ts src/core/collection/items/index.ts src/core/collection/types.ts src/server/data/tables.ts src/server/data/tables.test.ts src/server/data/rawFiles.ts
git commit -m "feat: register WPS purchase collection item and fixed columns"
```

---

### Task 5: 金山文档采集脚本与表头读取脚本

**Files:**
- Modify/Create: `src/core/collection/items/wpsPurchaseRegistrationScript.ts`
- Create: `src/core/collection/items/wpsPurchaseRegistrationScript.test.ts`

**Interfaces:**
- Produces:
  - `buildWpsPurchaseRegistrationScript(ctx: ScriptContext): string`
  - `buildWpsInspectSpreadsheetScript(input: { taskSpaceName: string; profileDirName: string; url: string; sheetName?: string; headerRow?: number }): string`
  - Script result marker contract: collect returns `{ status, message?, downloads }`; inspect returns `{ status: 'ok'|'login_required'|'failed', message?, data?: { sheets: string[] } | { columns: string[] }, downloads: [] }`.

- [ ] **Step 1: Write failing tests**

Script generation tests:
- collect script embeds `profileDirName`, `url`, `sheetName`, `headerRow`, `period`, `storeName`, mapping column names, `__WB_RESULT__`, login message, and uses `createTaskSpace`.
- inspect script embeds URL/profile/sheetName/headerRow and returns `sheets` or `columns` in `data`.
- generated script uses pure helpers `parseWpsDate`, `resolveHeaderColumns`, `buildWpsPurchaseRows` (embed via `.toString()` like other items).

- [ ] **Step 2: Run failing tests**

Run: `npx vitest run src/core/collection/items/wpsPurchaseRegistrationScript.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement script generator**

Follow `storeAccountBalanceScript.ts` / `jstOrdersScript.ts` pattern: embed pure helpers and config, `emit`, `failed`, `loginRequired`, `sleep`, `runStep`/`page.evaluate` pattern, `createTaskSpace(CFG.taskSpaceName, { profileId: CFG.profileDirName })`, `task.finish({ keep: [] })`.

Page-side adapter: in a clearly isolated `pageStep` function, open the URL, detect login redirect/title, read workbook sub-sheet names, and read cell values for a sheet via 金山文档 page's own internal APIs. Before finalizing, manually open one real `kdocs.cn` spreadsheet in the WPS EGO profile and capture the network requests to confirm exact endpoint/params/pagination; implement the adapter against the captured shapes. This adapter is the only place allowed to know 金山文档 endpoints.

Collect flow: locate sheet by `sheetName` (missing → failed naming it), read all cell values, header row = values[headerRow - 1], call `resolveHeaderColumns` (missing → failed naming missing headers), build rows with `buildWpsPurchaseRows` (invalid/out-of-month skipped and logged count), write JSON array to `${outDir}/${storeName}-${period}.json` (sanitize file name; fallback `wps-purchase-${period}.json`), return ok with download. Login redirect → `login_required` with message `WPS 登录已失效，请在 WPS 环境中重新登录`.

Inspect flow: same open/login detection; if `sheetName` absent return `data:{ sheets }`; else return `data:{ columns }` from header row `headerRow ?? 1` (non-empty trimmed cell texts in column order).

- [ ] **Step 4: Run tests and typecheck pass**

Run: `npx vitest run src/core/collection/items/wpsPurchaseRegistrationScript.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/collection/items/wpsPurchaseRegistrationScript.ts src/core/collection/items/wpsPurchaseRegistrationScript.test.ts
git commit -m "feat: add WPS spreadsheet collection and inspection scripts"
```

---

### Task 6: 采集运行器按店铺表格展开与共享 WPS profile

**Files:**
- Modify: `src/core/collection/runner.ts`
- Modify: `src/core/collection/runner.test.ts`

**Interfaces:**
- Consumes: `WpsSpreadsheetService.list()` from Task 2; `WPS_ACCOUNT_ID`, `WPS_PURCHASE_ITEM_ID`.
- Produces:
  - `CollectionRun` adds `executorAccountId: string | null`.
  - `createCollectionRunner` deps adds optional `wpsSpreadsheets?: Pick<WpsSpreadsheetService, 'list'>`, default `createWpsSpreadsheetService(db)`.
  - Queue entries carry `profileAccount?: AccountRow`; WPS runs store `executor_account_id`, use store account for `account_id/account_name/ingest/ctx.accountId`, use WPS account for `profileDirName/fields/links`.
  - `readBinding` returns defaults; WPS run expansion ignores `binding.categoryId/accountIds` and relies on `params.tables`.

- [ ] **Step 1: Write failing runner tests**

In `runner.test.ts` add harness registration of real WPS item or demo item with id `wps-purchase-registration`; tests:
- setup WPS category/account (`dir-wps`), store category/account (`acc-store`), `wps_spreadsheets` row, collection binding params with one table mapping; `runItem('wps-purchase-registration',{period:'2026-11'})`; assert `runScript` ctx has `profileDirName: 'dir-wps'`, `accountId: 'acc-store'`, `params.sheetName/columns/period`; `ingest` called with `accountId:'acc-store', accountName:'店铺一号'`; batch run has `accountId:'acc-store'`, `executorAccountId:'builtin-wps-account'`.
- multiple bound/selected tables create separate runs per store.
- selected `spreadsheetId` no longer exists → runItem rejects `/在线表格绑定不存在/`; retry on such run creates failed run or rejects with same message.
- `getBatch` maps `executor_account_id` to `executorAccountId`, null for legacy runs.

- [ ] **Step 2: Run failing tests**

Run: `npx vitest run src/core/collection/runner.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement runner changes**

Add `executor_account_id` to run SELECT/insert/update. `QueueEntry` gets `profileAccount?: AccountRow`. `insertQueuedRun(batchId,item,account,executorAccountId)` writes column. In `executeRun`, `const executor = entry.profileAccount ?? entry.account`; `ctx.profileDirName = executor.profile_dir_name`; `ctx.fields = loadFields(executor.id)`; `ctx.links = loadLinks(executor.id)`; `ctx.accountId/Name` remain `entry.account`. Add `expandWpsEntries(binding, period)` helper: parse params via `item.paramsSchema.parse`, for each table lookup spreadsheet via wps service, lookup store account and WPS account (`WPS_ACCOUNT_ID`); if missing throw `在线表格绑定不存在或已删除，请重新配置`; build params `{ period, url, sheetName, headerRow, columns, storeAccountId, storeName }`. Use in `run`, `runItem`, and `retryRun` (match spreadsheet where `store_account_id = old.account_id`). For `retryRun` of WPS item, rebuild entry from current binding; missing binding fails clearly. Normalize `params` in `executeRun` adding period preserves WPS params (paramsSchema parse on read returns object with tables; normalize for WPS should not strip runtime table params — in `executeRun` merge entry.params with `{ period }`; readBinding validation only used for normal items; for WPS expansion use `binding.params` raw parsed shape).

- [ ] **Step 4: Run tests to verify pass**

Run: `npx vitest run src/core/collection/runner.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/collection/runner.ts src/core/collection/runner.test.ts
git commit -m "feat: expand WPS collection runs per store table"
```

---

### Task 7: App、IPC、Preload 接口

**Files:**
- Modify: `src/core/app.ts`
- Modify: `src/core/app.test.ts`
- Modify: `src/main/ipc.ts`
- Modify: `src/main/ipc.test.ts`
- Modify: `src/preload/index.ts`
- Modify: `src/shared/api.ts`
- Modify: `src/shared/channels.ts`
- Modify: `src/renderer/src/env.d.ts` (only if type reference needed)

**Interfaces:**
- Consumes: `createWpsSpreadsheetService`, `buildWpsInspectSpreadsheetScript`, `WPS_CATEGORY_ID`, `WPS_ACCOUNT_ID`, `WPS_PURCHASE_ITEM_ID`.
- Produces on `WorkbenchApp` and `WorkbenchApi`:
  - `wpsSpreadsheets: { list(accountId?: string): Promise<WpsSpreadsheet[]>; replaceForAccount(accountId: string, entries: WpsSpreadsheetEntry[]): Promise<WpsSpreadsheet[]> }`
  - `collection.inspectWpsSpreadsheet(input: { spreadsheetId: string; sheetName?: string; headerRow?: number }): Promise<{ sheets: string[] } | { columns: string[] }>`
- Channels: `wb:wpsSpreadsheets:list`, `wb:wpsSpreadsheets:replaceForAccount`, `wb:collection:inspectWpsSpreadsheet` (total leaf channels 54).
- `createWorkbenchApp` options add optional `runInspectScript?: (script: string) => Promise<ScriptResult>` (default runs `runEgoScript({ script, timeoutMs: 60000 }).result`).

- [ ] **Step 1: Write failing tests**

`app.test.ts`:
- `wpsSpreadsheets.replaceForAccount` / `list` round-trip through app.
- `collection.saveBinding('wps-purchase-registration', ...)` forces `categoryId = WPS_CATEGORY_ID`, `accountIds = [WPS_ACCOUNT_ID]`; rejects table `spreadsheetId` not in bindings with `在线表格绑定不存在`.
- `collection.inspectWpsSpreadsheet` with injected `runInspectScript` returning ok data returns `{ sheets }` / `{ columns }`; login_required rejects with `/请先打开 WPS 环境登录/`; failed rejects with script message; script contains stored URL and WPS profile dir.

`ipc.test.ts`: update EXPECTED_TREE and total channels to 54; registry test for new handlers.

- [ ] **Step 2: Run failing tests**

Run: `npx vitest run src/core/app.test.ts src/main/ipc.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement APIs and IPC**

In `app.ts` instantiate `wpsSpreadsheets` service; expose new domain. In `collection.saveBinding`, for WPS item validate each table exists in `wpsSpreadsheets.list()` and call runner with `{ ...input, categoryId: WPS_CATEGORY_ID, accountIds: [WPS_ACCOUNT_ID] }`. Implement inspect: lookup spreadsheet, verify it exists; get WPS account profile dir from accounts.get(WPS_ACCOUNT_ID) (or built-in row); build inspect script; call `runInspectScript`; if status `login_required` throw `WPS 登录已失效，请先打开 WPS 环境登录后再读取`; if `failed`/no data throw message; return data. Add WorkbenchApp interface methods. Wire channels in `channels.ts`, `ipc.ts`, `preload/index.ts`, `shared/api.ts`; update `ipc.test.ts` tree.

- [ ] **Step 4: Run tests to verify pass**

Run: `npx vitest run src/core/app.test.ts src/main/ipc.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/app.ts src/core/app.test.ts src/main/ipc.ts src/main/ipc.test.ts src/preload/index.ts src/shared/api.ts src/shared/channels.ts
git commit -m "feat: expose WPS spreadsheet binding and inspection APIs"
```

---

### Task 8: 账号管理页 WPS 环境与在线表格绑定

**Files:**
- Modify: `src/renderer/src/pages/AccountsPage.tsx`
- Modify: `src/renderer/src/pages/AccountsPage.test.tsx`

**Interfaces:**
- Consumes: `WPS_CATEGORY_ID`, `WPS_ACCOUNT_ID`; `window.workbench.wpsSpreadsheets.list/replaceForAccount`; `accounts.list()` store accounts from `builtin-category-store`.

- [ ] **Step 1: Write failing UI tests**

In `AccountsPage.test.tsx` (update existing category fixtures to remove 采购支付宝/add WPS):
- switching to WPS category hides 「新增账号」, shows fixed WPS environment row with 「打开环境」「刷新登录状态」 and no 「编辑」「删除」 buttons.
- 「管理在线表格」 opens modal listing bound rows URL + store select; adding a row, selecting store, saving calls `wpsSpreadsheets.replaceForAccount('builtin-wps-account', [...])`.
- no store accounts shows hint `请先在店铺账号分类中创建店铺账号`; duplicate store selection or invalid URL error from API displays alert.

- [ ] **Step 2: Run failing tests**

Run: `npx vitest run src/renderer/src/pages/AccountsPage.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement WPS account management UI**

In `AccountsPage.tsx`: `isWpsCategory = activeCategory?.id === WPS_CATEGORY_ID || activeCategory?.name === 'WPS'`; hide 新增账号 when true; for WPS account row hide 编辑/删除; show 「管理在线表格」 button. Add modal state `{ kind: 'wps-spreadsheets'; account: Account }`; on open load `wpsSpreadsheets.list(account.id)` and store accounts from already loaded accounts (category `builtin-category-store`); editable rows with URL text input, store `<select>`, 删除, 「＋ 新增在线表格」; save calls `replaceForAccount`; close/reload on success; show error inside modal.

- [ ] **Step 4: Run tests to verify pass**

Run: `npx vitest run src/renderer/src/pages/AccountsPage.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/src/pages/AccountsPage.tsx src/renderer/src/pages/AccountsPage.test.tsx
git commit -m "feat: manage WPS online spreadsheets from accounts page"
```

---

### Task 9: 采集管理页 WPS 映射配置与打开环境修正

**Files:**
- Create: `src/renderer/src/components/WpsPurchaseConfig.tsx`
- Modify: `src/renderer/src/pages/CollectionPage.tsx`
- Modify: `src/renderer/src/pages/CollectionPage.test.tsx`

**Interfaces:**
- Consumes: `WpsSpreadsheet`, `WpsPurchaseTableConfig`, `WPS_PURCHASE_ITEM_ID`, `WPS_PURCHASE_FIELDS`, `window.workbench.collection.inspectWpsSpreadsheet`.
- Produces component:
  - `WpsPurchaseConfig({ spreadsheets, storeNameById, value, onChange, disabled }: { spreadsheets: WpsSpreadsheet[]; storeNameById: Record<string, string>; value: WpsPurchaseTableConfig[]; onChange(next: WpsPurchaseTableConfig[]): void; disabled?: boolean }): JSX.Element`

- [ ] **Step 1: Write failing UI tests**

In `CollectionPage.test.tsx`:
- WPS item config modal shows no 分类/账号 selector; lists bound tables `店铺一号` + URL; saved binding params display saved sheet/header/mapping without calling `inspectWpsSpreadsheet` on open.
- clicking 「读取子表」 calls inspect without sheetName and populates sheet options; selecting sheet + 「读取表头」 calls inspect with sheetName/headerRow and populates 5 field selects; saving calls `saveBinding('wps-purchase-registration', ...)` with `params.tables` mapping.
- summary for WPS binding shows `已配置 N 份表格`.
- WPS `login_required` run shows 「打开环境登录」; clicking calls `accounts.openEnv('builtin-wps-account')` even though run.accountId is the store account id.

- [ ] **Step 2: Run failing tests**

Run: `npx vitest run src/renderer/src/pages/CollectionPage.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement config UI and login fix**

`WpsPurchaseConfig.tsx`: for each spreadsheet render checkbox + store name + URL. For checked entries show sub-sheet select (options = saved sheetName + loaded sheets), 「读取子表 / 刷新」, 表头行号 number (min 1, default 1), 5 mapping selects (options = saved mapping value + loaded columns), 「读取表头 / 刷新」; per-table loading/error state; when sheetName/headerRow changes clear loaded columns but keep saved selection visible. No automatic inspect on mount. If saved spreadsheetId is no longer in `spreadsheets`, show warning row with option to remove. Newly checked table creates `{ spreadsheetId, sheetName:'', headerRow:1, columns:{ all:'' } }`.

`CollectionPage.tsx`: when `configItem.id === WPS_PURCHASE_ITEM_ID`, load `wpsSpreadsheets.list()` on modal open and render `WpsPurchaseConfig` instead of category/account/param fields; initialize draft tables from binding params (validate loosely); on submit save `{ categoryId: null, accountIds: [], params: { tables: draftTables }, enabled: true }` (app validates/forces WPS account). `summarizeBinding` for WPS returns `已配置 ${tables.length} 份表格` or `未配置`. For login button use `const openAccountId = loginRun.executorAccountId ?? loginRun.accountId` in `handleOpenEnv`.

- [ ] **Step 4: Run tests to verify pass**

Run: `npx vitest run src/renderer/src/pages/CollectionPage.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/src/components/WpsPurchaseConfig.tsx src/renderer/src/pages/CollectionPage.tsx src/renderer/src/pages/CollectionPage.test.tsx
git commit -m "feat: configure WPS purchase mapping in collection page"
```

---

### Task 10: 文档更新与整体验证

**Files:**
- Modify: `README.md`
- Modify: any remaining tests affected by built-in categories or channel count (`src/main/ipc.test.ts`, `src/core/app.test.ts`, `src/renderer/src/App.test.tsx`)

- [ ] **Step 1: Update README**

Update account management built-in categories (WPS replaces 采购支付宝), WPS account / spreadsheet binding rules, new collection item `wps-purchase-registration`, data table `采购登记明细`, fixed 6 columns, period filtering, and WPS profile login behavior.

- [ ] **Step 2: Run full verification**

Run: `npm run typecheck`
Expected: 0 errors.

Run: `npm run db:up` (if PG not already running), then:
Run: `npm test`
Expected: all tests pass.

Run: `npm run build`
Expected: exit code 0.

- [ ] **Step 3: Manual acceptance checklist**

Record results for: start app with old DB containing 采购支付宝 → category removed, WPS category + account present; bind real kdocs links to two stores; open WPS env default page `https://www.kdocs.cn/`; configure mapping via live sheet/header read, reopen config without re-reading; collect period and verify only that month's rows in `采购登记明细` with `店铺` column; verify 0-row period still has 6 columns; expire login and confirm `login_required` + open WPS env; delete a spreadsheet binding and confirm rerun fails clearly.

- [ ] **Step 4: Commit**

```bash
git add README.md src
git commit -m "docs: document WPS purchase registration collection"
```
