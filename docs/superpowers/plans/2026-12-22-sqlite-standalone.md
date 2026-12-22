# 单机版 SQLite 架构实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把项目从「Electron + 独立 Fastify 服务端 + PostgreSQL」改成纯单机架构：Electron 主进程直接读写本机 `data.db`（SQLite）和 `userData/raw/`，删除服务端、登录和全部 PostgreSQL 依赖。

**Architecture:** 保留本机现有英文运营表（账号/分类/绑定/运行记录/统计等），在同一个 SQLite 文件 `data.db` 中新增中文业务表（`原始文件`、`采集数据表`、`采集数据表列`、`支付宝账单账号映射`、`手工匹配`表）与中文动态业务表；把原 `src/server/data`、`src/server/statistics` 的数据访问层迁到 `src/core` 并改用 `node:sqlite` 同步接口，由 `WorkbenchApp` 直接调用。

**Tech Stack:** Electron ≥ 38、React、TypeScript、`node:sqlite` (`DatabaseSync`)、Zod、ExcelJS、Vitest。

**Spec:** `docs/superpowers/specs/2026-12-22-sqlite-standalone-architecture-design.md`

## Global Constraints

- 只使用 Node 内置 `node:sqlite`，不引入新的数据库依赖；不依赖 Docker/PostgreSQL/tsx 服务端。
- 本机 `data.db` 现有 v1–v12 迁移与已有数据保持不变；新迁移只追加，不删除/改名现有英文表。
- 业务表表名和业务列名继续使用中文；动态表名必须匹配 `^[\u4e00-\u9fff][\u4e00-\u9fff0-9]*$` 且 UTF-8 ≤ 63 字节；系统列固定为 `行序号`、`原始文件编号`、`账号编号`、`账期`。
- 原始文件保存在 `dataDir/raw/<账期>/<来源>/account-<账号编号>/<时间戳>-<id前8位>-<安全文件名>`，路径相对 `dataDir` 保存，并校验不越出 `dataDir`。
- 桌面端删除登录/用户/会话概念；服务端代码全部删除，不再出现 `getServerClient()` 调用。
- 各任务完成后运行相关测试；提交只包含该任务改动的文件，不把工作区里已有其他未提交改动一起 `git add`。

## Review Focus

- 启动时本机 `config.json` 仍含有旧 `serverUrl`：应用应直接进入主界面、不提示登录、不报错。
- 本机 `data.db` 处于 v12 且已有账号/绑定/采集记录：升级迁移后所有旧数据仍在，重复打开应用不会重复执行或破坏迁移。
- 同一来源/账期/账号重复入库相同内容文件：不新增原始文件、不重复插入业务行；内容不同则旧版本标记为非当前，数据查询只返回当前版本。
- 原始文件的 `source`/`ownerId`/文件名或数据库 `存储路径` 含 `..`、路径分隔符：入库和读取都必须拒绝，不能读写 `dataDir` 之外的文件。
- 动态表遇到中文系统列冲突、表名冲突或英文表头（如 `SKU`）：合法中文表头直接作列名，其余映射为 `列1` 等并在 `采集数据表列` 保留原始表头，查询/显示仍使用原始表头。

---

### Task 1: SQLite 中文业务表迁移与本地动态表服务

**Files:**
- Modify: `src/core/db/schema.ts`（在 v12 后追加 v13 迁移）
- Create: `src/core/db/testDb.ts`
- Create: `src/core/data/tableNaming.ts`
- Create: `src/core/data/tables.ts`
- Test: `src/core/data/tables.test.ts`（从 `src/server/data/tables.test.ts` 迁移并补充迁移断言）

**Interfaces:**
- Consumes: `src/core/db/database.ts` 的 `Db`、`transaction`、`openDatabase`、`migrate`
- Produces:
  - `createTestDb(): { db: Db; close(): void }`（内存 SQLite + `migrate`）
  - `tableNaming.ts` 原有导出：`SYSTEM_COLUMNS`、`TypeHint`、`DynamicColumnMeta`、`assertValidDynamicTableName`、`isDirectColumnName`、`inferTypeHint`、`toDbText`、`planDynamicColumns`（从 `src/server/data/tableNaming.ts` 迁移，不改逻辑）
  - `CollectionTableMeta`（原 `ServerCollectionTableMeta`：`itemId/tableName/title/columns: DynamicColumnMeta[]/updatedAt`）
  - `getCollectionTableMeta(db: Db, itemId: string): CollectionTableMeta | null`
  - `listCollectionTables(db: Db): CollectionTableMeta[]`
  - `writeCollectionRows(db: Db, input: WriteCollectionRowsInput): CollectionTableMeta`
  - `WriteCollectionRowsInput` 与原服务端一致（`itemId/tableName/title/rawFileId/accountId/period/rows/fixedColumns?/now`）

- [ ] **Step 1: 写迁移与表服务失败测试**

在 `src/core/data/tables.test.ts` 覆盖：
- `migrate` 后 `sqlite_master` 中存在 `原始文件`、`采集数据表`、`采集数据表列`、`支付宝账单账号映射`、`手工支付宝匹配`、`手工支付宝匹配订单`、`手工登记匹配`、`手工登记匹配订单`，且 `sqlite_master` 仍保留 `accounts`、`collection_runs`。
- 模拟 v12 老库升级：在临时文件数据库上先执行 `MIGRATIONS` 中 v1–v12 的 SQL/up（跳过 v13），插入一条 `accounts` 与 `collection_bindings` 行，再调用 `migrate(db)` 两次；断言旧行仍在、v13 表已创建、`schema_migrations` 最大版本为 13 且两次打开不报错。
- `writeCollectionRows` 首次写入 `聚水潭订单明细` 生成系统列与中文业务列；英文表头/与系统列冲突表头映射为 `列1` 并写入 `采集数据表列`；再次写入新增字段会 `ALTER TABLE ADD COLUMN` 并保留旧列与旧行；写入同 `rawFileId` 会替换旧行。
- `fixedColumns` 在 0 行时也建列；`表名配置不一致` 抛错；非法表名/`..` 抛错。

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run src/core/data/tables.test.ts`
Expected: FAIL（缺少 `src/core/data/tables.ts` 或迁移表不存在）

- [ ] **Step 3: 实现 v13 迁移与表服务**

`src/core/db/schema.ts` 追加 version 13 迁移（SQLite 方言）：

```sql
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
```

`tables.ts` 迁移规则：占位符改 `?`；`GENERATED ALWAYS AS IDENTITY` 改 `INTEGER PRIMARY KEY AUTOINCREMENT`；列存在性用 `PRAGMA table_info(...)`；索引名继续用 `indexName(tableName, '_原始文件编号_idx' / '_账期_idx')`；所有写入包在 `transaction(db, ...)`；查询结果转普通对象。

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run src/core/data/tables.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add src/core/db/schema.ts src/core/db/testDb.ts src/core/data/tableNaming.ts src/core/data/tables.ts src/core/data/tables.test.ts
git commit -m "feat: add local chinese business tables for sqlite"
```

---

### Task 2: 支付宝账号映射、原始文件入库与手动导入（本地 SQLite）

**Files:**
- Create: `src/core/data/pathSafety.ts`（从 `src/server/data/pathSafety.ts` 迁移，`ValidationError` 改普通 `Error`）
- Create: `src/core/data/accountMappings.ts`（从 `src/server/data/accountMappings.ts` 迁移）
- Create: `src/core/data/rawFiles.ts`（从 `src/server/data/rawFiles.ts` 迁移并去掉用户/HTTP 字段）
- Test: `src/core/data/accountMappings.test.ts`、`src/core/data/rawFiles.test.ts`（从 `src/server/data/*.test.ts` 迁移并适配 SQLite）

**Interfaces:**
- Consumes: Task 1 的 `tables.ts`、`Db`、`openDatabase`、`migrate`；现有 `src/core/imports/sheet.ts`、`alipayBill.ts`、`manualDatasets.ts`、`accountMappings.ts`
- Produces:
  - `accountMappings.ts`：`listBillAccountMappings(db, datasetId): BillAccountMapping[]`、`getBillAccountMapping(db, datasetId, accountId): BillAccountMapping | null`、`saveBillAccountMapping(db, input: {datasetId; accountId; accountName}, now?: Date): BillAccountMapping`、`removeBillAccountMapping(db, input: {datasetId; accountId}): void`（全部同步）
  - `rawFiles.ts`：
    - `RawFileRecord`（`id/path/sha256/source/period/ownerType/ownerId/ownerName/batchId/isCurrent/parseStatus/importedAt`）
    - `IngestRawFileInput`（`itemId/period/accountId/accountName/params/filePath/fileName`）
    - `IngestRawFileResult`（与原 `src/shared/serverApi.ts` 同字段：`rawFile/parseStatus/rowCount/parseErrors/failure/tableName/columnCount`）
    - `RawFileIngestor = (input: IngestRawFileInput) => Promise<IngestRawFileResult>`
    - `importRawFileAndIngest(db, registry, input: IngestRawFileInput, deps: {dataDir; now?; newId?}): Promise<IngestRawFileResult>`
    - `importManualBillAndIngest(db, input: {datasetId; filePath; fileName}, deps: {dataDir; now?; newId?}): Promise<IngestRawFileResult>`
    - `hasAccountData(db, accountId): boolean`
    - `listRawFiles(db, filter?: {period?; source?}): RawFileRecord[]`
    - `getRawFileDownload(db, dataDir, id): {absolutePath; fileName}`

- [ ] **Step 1: 写失败测试**

`accountMappings.test.ts` 覆盖：新增映射返回并写入 `支付宝账单账号映射`；更新已有映射账号名；保存映射会更新 `原始文件.所属名称` 并回填动态表 `账号名称` 列（含表不存在时不报错）；删除映射；非法账号报错；非手动数据集报错。

`rawFiles.test.ts` 覆盖：
- `.json` 行数组入库：保存文件到 `dataDir/raw/...`、写 `原始文件`/`采集数据表`/`采集数据表列`/动态表；返回 `rowCount`。
- 相同内容同来源/账期/账号重复入库：返回同一 rawFile id，不新增行、不重复插入。
- 内容不同再次入库：新 rawFile `isCurrent=true`，旧记录变 `isCurrent=false`，动态表同 rawFileId 旧行被替换。
- `.xlsx`：正常解析；配置 `exportFields` 缺列返回失败信息含 `导出文件列与配置的导出字段不一致`。
- 坏 JSON/不支持扩展名/`.json` 非数组根：`parseStatus='failed'`、`failure` 含 `解析失败`。
- 手动导入支付宝 CSV：缺账号映射报错 `账单账号 … 未配置账号映射`；有映射时写回 `账号名称` 列并返回行数。
- 路径安全：`itemId`/`accountId` 含 `..` 或 `/` 抛错；`listRawFiles` 所属名称来自 `原始文件.所属名称`；`getRawFileDownload` 对越界 `存储路径` 抛错。

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run src/core/data/accountMappings.test.ts src/core/data/rawFiles.test.ts`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现本地服务**

迁移要点：
- `rawFiles.ts` 中原 `importRawFileAndIngest` 直接接收 `IngestRawFileInput`，用 `registry.get(input.itemId)` 取采集项，`source=input.itemId`、`ownerId=input.accountId`、`ownerName=input.accountName`、`uploadUserId=null`；内部文件路径与解析/入库流程沿用 `ingestResolvedFile` 逻辑。
- 一切 SQL 改 `?` 占位符与 SQLite 布尔 `1/0`；`原始文件` 写入/查询用中文字段；`db.withTransaction` 改 `transaction(db, ...)`。
- `parseRowsFromFile` 继续复用 `readSheetRows`/`parseJsonRows`/`parseExportFields`，`exportFields` 校验保持原错误文案。
- `importManualBillAndIngest` 复用 `parseAlipayBillCsv`、`decodeAlipayBillBytes`、`getBillAccountMapping`，写入 `[MANUAL_BILL_ACCOUNT_NAME_COLUMN]: mapping.accountName`。
- `getRawFileDownload` 解析 `resolve(dataDir, ...存储路径)` 并校验位于 `dataDir` 内；返回绝对路径与原始文件名，不再复制文件。

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run src/core/data/accountMappings.test.ts src/core/data/rawFiles.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add src/core/data/pathSafety.ts src/core/data/accountMappings.ts src/core/data/rawFiles.ts src/core/data/accountMappings.test.ts src/core/data/rawFiles.test.ts
git commit -m "feat: port raw file ingestion and bill mappings to local sqlite"
```

---

### Task 3: 数据管理数据集服务（本地 SQLite）

**Files:**
- Modify: `src/core/data/datasets.ts`（整体替换旧 SQLite 实现）
- Test: `src/core/data/datasets.test.ts`（从 `src/server/data/datasets.test.ts` 迁移）

**Interfaces:**
- Consumes: Task 1 `getCollectionTableMeta`/`listCollectionTables`；Task 2 `RawFileRecord`；`BUILTIN_MANUAL_DATASETS`、`getManualDataset`
- Produces:
  - `DatasetColumn { key; label; kind: 'text' }`、`DatasetDef { id; title; itemId; table; columns; manualImport?; description? }`、`DatasetQueryInput { period?; keyword?; filters?; limit?; offset? }`、`DatasetQueryResult { columns; rows; total }`、`RawFileInfo`（`= RawFileRecord`）
  - `listDatasets(db: Db): DatasetDef[]`
  - `queryDataset(db: Db, input: { datasetId: string } & DatasetQueryInput): DatasetQueryResult`

- [ ] **Step 1: 写失败测试**

测试覆盖（改自 `server/data/datasets.test.ts`）：
- `listDatasets`：从 `采集数据表` 列出已建表数据集，列 key/label 为原始表头；手动导入数据集未建表时也预置 `store-alipay-bill`/`procurement-alipay-bill`（`manualImport: true`、中文列、`table` 为中文表名）。
- `queryDataset`：按 `datasetId` 查动态表，默认按 `行序号` 倒序、每页默认 100、最多 500；只返回 `是否当前 = 1` 的行；`period` 过滤、`keyword` 对多列 `LIKE`、`filters` 按原始表头过滤、`limit/offset` 分页、`total` 正确；未知数据集抛 `数据表不存在：…`；未知过滤列抛 `未知过滤列：…`；手动表未建表时返回预置列、0 行。
- 中文表头/映射列（`列1`）查询结果键为原始中文表头。

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run src/core/data/datasets.test.ts`
Expected: FAIL（旧实现依赖 `raw_files` / `_wb_*` 列，测试不通过）

- [ ] **Step 3: 实现本地数据集服务**

将 `src/server/data/datasets.ts` 的逻辑迁到 `src/core/data/datasets.ts`：`是否当前 = 1`、`LIKE` 替代 `ILIKE`、`?` 占位符；`queryDataset` 用 `getCollectionTableMeta` 取物理列映射并按原始表头返回别名；手动数据集未建表时返回预置列与空行；移除旧 `raw_files`/账号关联逻辑；`RawFileInfo` 用 `export type { RawFileRecord as RawFileInfo } from './rawFiles'` 导出（保留 `src/shared/api.ts` 的现有类型导入路径）。

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run src/core/data/datasets.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add src/core/data/datasets.ts src/core/data/datasets.test.ts
git commit -m "feat: port dataset listing and querying to local sqlite"
```

---

### Task 4: 统计计算本地化

**Files:**
- Create: `src/core/statistics/compute.ts`
- Modify: `src/core/statistics/items/storeSalesExpense.ts`（SQL 改 SQLite 方言）
- Test: `src/core/statistics/compute.test.ts`（新增）与 `src/core/statistics/items/storeSalesExpense.test.ts`（从 PG 测试改为 SQLite 内存库）

**Interfaces:**
- Consumes: `Db`、Task 1 `writeCollectionRows`、`StatItem`/`StatContext`/`StatResult`/`StoreAccount`
- Produces: `computeStatisticItem(db: Db, item: StatItem<any>, input: { period: string; params: unknown; stores: StoreAccount[] }): Promise<StatResult>`

- [ ] **Step 1: 写失败测试并调整现有测试**

- `storeSalesExpense.test.ts` 改用 `createTestDb()` 与 `writeCollectionRows` 种子数据，验证原有全部断言：缺表提示 `数据表「聚水潭订单明细」尚未创建，请先采集聚水潭订单明细`、缺列提示、未知店铺异常、金额格式错误异常、订单数按内部订单号去重、支出列可空、只统计 `是否当前 = 1` 的原始文件且匹配账期。
- `compute.test.ts` 覆盖：非法账期抛 `无效的期间 period`；参数 schema 校验失败抛 `统计参数不合法`；成功时把 `period/stores/params` 传入 `item.run`；`queryRows` 支持 `?` 参数查询动态表。

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run src/core/statistics/items/storeSalesExpense.test.ts src/core/statistics/compute.test.ts`
Expected: FAIL

- [ ] **Step 3: 实现本地统计计算**

`compute.ts`：
```ts
export async function computeStatisticItem(
  db: Db,
  item: StatItem<any>,
  input: { period: string; params: unknown; stores: StoreAccount[] },
): Promise<StatResult>
```
- 校验 `PERIOD_RE` 与 `item.paramsSchema.parse`（错误信息沿用 `无效的期间 period：…`、`统计参数不合法：…`）。
- `ctx.db = { queryRows: async <R,>(sql: string, params?: unknown[]) => db.prepare(sql).all(...((params ?? []) as never[])) as R[] }`；`stores`、`log` 原样传入；捕获错误时保留 `item.run` 的中文错误信息（不得再出现 `PostgreSQL`）。
- `storeSalesExpense.ts`：`requireQueryable` 错误文案改为 `统计项需要查询接口`；SQL 中 `$1` 改 `?`、`NULL::text AS expense_amount` 改 `NULL AS expense_amount`；其余口径不变。

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run src/core/statistics/items/storeSalesExpense.test.ts src/core/statistics/compute.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add src/core/statistics/compute.ts src/core/statistics/compute.test.ts src/core/statistics/items/storeSalesExpense.ts src/core/statistics/items/storeSalesExpense.test.ts
git commit -m "feat: compute statistics locally with sqlite"
```

---

### Task 5: 三个对账与手工匹配本地化

**Files:**
- Create: `src/core/statistics/jstReconciliationStore.ts`
- Create: `src/core/statistics/alipayReconciliationStore.ts`
- Create: `src/core/statistics/procurementReconciliationStore.ts`
- Test: `src/core/statistics/jstReconciliationStore.test.ts`、`alipayReconciliationStore.test.ts`、`procurementReconciliationStore.test.ts`（从 `src/server/statistics/*.test.ts` 迁移）

**Interfaces:**
- Consumes: `Db`、`transaction`、Task 1 `getCollectionTableMeta`/`writeCollectionRows`、`core/statistics/jstReconciliation.ts`、`alipayReconciliation.ts`、`procurementReconciliation.ts` 的纯逻辑
- Produces（均返回 Promise，内部用同步 SQLite）：
  - `jstReconciliationStore.ts`: `loadJstReconciliation(db: Db): Promise<JstReconciliationResult>`
  - `alipayReconciliationStore.ts`: `loadAlipayReconciliation(db: Db, period: string): Promise<AlipayReconciliationResult>`
  - `procurementReconciliationStore.ts`:
    - `loadProcurementReconciliation(db: Db, period: string): Promise<ProcurementReconciliationResult>`
    - `saveAlipayManualMatch(db: Db, input: SaveAlipayManualMatchInput): Promise<ProcurementReconciliationResult>`
    - `removeAlipayManualMatch(db: Db, input: RemoveAlipayManualMatchInput): Promise<ProcurementReconciliationResult>`
    - `saveRegistrationManualMatch(db: Db, input: SaveRegistrationManualMatchInput): Promise<ProcurementReconciliationResult>`
    - `removeRegistrationManualMatch(db: Db, input: RemoveRegistrationManualMatchInput): Promise<ProcurementReconciliationResult>`

- [ ] **Step 1: 写失败测试**

- `jstReconciliationStore.test.ts`：从 `server/statistics/jstReconciliation.test.ts` 迁移；覆盖未建表、缺列、按账期/当前版本读取并汇总、旧版本忽略、退款/状态口径。
- `alipayReconciliationStore.test.ts`：覆盖店铺/采购支付宝两表读取、缺表/缺列告警、按账期过滤、账号编号必填列处理。
- `procurementReconciliationStore.test.ts`：从 `server/statistics/procurementReconciliation.test.ts` 迁移，覆盖三源读取、手工支付宝匹配/删除、手工登记匹配/删除、非法参数抛错、事务后数据持久化与级联删除、`创建人编号` 为 NULL。

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run src/core/statistics/jstReconciliationStore.test.ts src/core/statistics/alipayReconciliationStore.test.ts src/core/statistics/procurementReconciliationStore.test.ts`
Expected: FAIL（store 模块不存在）

- [ ] **Step 3: 实现本地对账数据层**

- 把原 `server/statistics/{jst,alipay,procurement}Reconciliation.ts` 的读取逻辑迁入对应 Store，SQL 改 SQLite 占位符/布尔 `0/1`，`NULL::text` 改 `NULL`；纯逻辑直接调用现有 `reconcile*` 函数。
- 手工匹配写入使用 `transaction(db, () => {...})`，删除/插入 `手工支付宝匹配`、`手工支付宝匹配订单`、`手工登记匹配`、`手工登记匹配订单`，`创建人编号` 写 `null`；错误文案沿用（如 `缺少支付宝流水标识`、`缺少采购登记行标识`）。

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run src/core/statistics/jstReconciliationStore.test.ts src/core/statistics/alipayReconciliationStore.test.ts src/core/statistics/procurementReconciliationStore.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add src/core/statistics/jstReconciliationStore.ts src/core/statistics/alipayReconciliationStore.ts src/core/statistics/procurementReconciliationStore.ts src/core/statistics/jstReconciliationStore.test.ts src/core/statistics/alipayReconciliationStore.test.ts src/core/statistics/procurementReconciliationStore.test.ts
git commit -m "feat: load reconciliations and manual matches from local sqlite"
```

---

### Task 6: WorkbenchApp 去服务端化与认证移除

**Files:**
- Modify: `src/core/app.ts`
- Modify: `src/core/settings/localConfig.ts`
- Modify: `src/main/index.ts`、`src/main/ipc.ts`、`src/preload/index.ts`
- Modify: `src/shared/channels.ts`、`src/shared/api.ts`
- Delete: `src/core/app.auth.test.ts`（认证测试）；修改 `src/core/app.test.ts`、`src/core/app.collection.test.ts`、`src/core/app.data.test.ts`、`src/core/app.statistics.test.ts`、`src/main/ipc.test.ts`

**Interfaces:**
- Consumes: Task 2–5 的本地服务；`src/core/collection/runner.ts` 的 `ingest: RawFileIngestor`
- Produces:
  - `WorkbenchApp` 删除 `auth` 域；`createWorkbenchApp` 参数删除 `tokenStore`、`serverClientFactory`
  - `LocalConfig = { profileRoot: string }`（`readLocalConfig` 忽略旧 `serverUrl`）
  - `WorkbenchApi`/`CHANNELS`/preload 删除 `events` 与 `auth`

- [ ] **Step 1: 更新失败测试**

- 删除 `src/core/app.auth.test.ts`；在 `src/core/app.test.ts` 等测试中移除 `tokenStore/serverClientFactory/auth` 断言，改为临时 `dataDir` 下真实 `createWorkbenchApp`，验证：启动可直接调用数据/采集/统计接口，不依赖登录；`config.json` 含旧 `serverUrl` 仍能正常读取 `profileRoot`。
- `app.data.test.ts`：通过本地 SQLite 种子（写入动态表/原始文件/映射）验证 `datasets/queryDataset/listRawFiles/revealRawFile/importManualBill/账号映射` 真实行为；`revealRawFile` 返回 `dataDir/raw/...` 下绝对路径。
- `app.collection.test.ts`：注入假 `runScript` 产出 JSON 下载文件，验证 `collection.runItem` 入库写入本机 SQLite 并更新 `rowCounts`、原始文件保存到 `dataDir/raw/`；删除服务端上传 mock。
- `app.statistics.test.ts`：用本地动态表种子验证 `statistics.run` 走本地计算并写入 `statistics_runs/results/exceptions`；三个对账与手工匹配走本地 Store；账号删除保护：存在 `原始文件` 时拒绝删除账号。
- `src/main/ipc.test.ts`：移除 auth 频道处理断言，验证 data/settings/collection 等 IPC 仍转发。
- 补充：旧 `config.json`（`{"serverUrl":"http://old","profileRoot":"..."}`）打开应用不报错；已有 v12 风格 DB 的数据保留（可由 migration 测试/临时库覆盖）。

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run src/core/app.test.ts src/core/app.collection.test.ts src/core/app.data.test.ts src/core/app.statistics.test.ts src/main/ipc.test.ts`
Expected: FAIL（仍引用服务端客户端/认证）

- [ ] **Step 3: 改 WorkbenchApp 与 IPC/Preload**

- `src/core/app.ts`：删除 `createServerApiClient`/`ServerApiError`/`AuthUser`/`ServerApiClient`/`TokenStore`/`activeClient`/`activeUser`/通知监听及 `auth`；`createWorkbenchApp` 只接受 `dataDir/defaultProfileRoot/ego/profileBrowser/runScript/runInspectScript/now/newId`。
- 本地接线：
  - `accounts`: `hasCollectedData: async (id) => hasAccountData(db, id)`
  - `collectionRunner.ingest`: `(input) => importRawFileAndIngest(db, collectionRegistry, input, { dataDir, now, newId })`
  - `data`: 调用 `listDatasets`、`queryDataset`、`listRawFiles`、`getRawFileDownload`（`revealRawFile` 返回 `absolutePath`）、`importManualBillAndIngest`、账号映射服务
  - `statistics.run`: `compute: (computeInput) => computeStatisticItem(db, item, { period: computeInput.period, params: computeInput.params, stores: computeInput.stores })`
  - `statistics` 对账/手工匹配：调用 Task 5 Store 函数
- `localConfig.ts` 只保留 `profileRoot`；读取旧 JSON 时忽略 `serverUrl`；`setProfileRoot` 写 `{ profileRoot }`。
- `main/index.ts` 删除 `safeStorage`/`sessionPath`/`tokenStore`/`onUnauthorized`；`ipc.ts`/`channels.ts`/`api.ts`/`preload/index.ts` 删除 `events`、`auth`（同步删除 `AUTH_UNAUTHORIZED_EVENT`）。
- `collection/runner.ts` 中 `RawFileIngestor` 类型改为从 `core/data/rawFiles` 导入（不再引用 `shared/serverApi`）。

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run src/core/app.test.ts src/core/app.collection.test.ts src/core/app.data.test.ts src/core/app.statistics.test.ts src/main/ipc.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add src/core/app.ts src/core/settings/localConfig.ts src/main/index.ts src/main/ipc.ts src/preload/index.ts src/shared/channels.ts src/shared/api.ts src/core/collection/runner.ts src/core/app.test.ts src/core/app.collection.test.ts src/core/app.data.test.ts src/core/app.statistics.test.ts src/main/ipc.test.ts
git rm src/core/app.auth.test.ts
git commit -m "refactor: run workbench app fully on local sqlite"
```

---

### Task 7: 渲染层移除登录页

**Files:**
- Modify: `src/renderer/src/App.tsx`
- Delete: `src/renderer/src/components/LoginScreen.tsx`、`src/renderer/src/components/LoginScreen.test.tsx`
- Modify: `src/renderer/src/App.test.tsx`

**Interfaces:**
- Consumes: `window.workbench.settings.getProfileRoot()` 与四个页面组件
- Produces: 无登录态 `App` 组件（直接渲染侧栏与页面）

- [ ] **Step 1: 更新失败测试**

`App.test.tsx`：
- 删除登录页渲染/登录/退出断言；mock `window.workbench` 提供 `settings.getProfileRoot` 返回 `C:/profiles`。
- 断言首次渲染不出现 `登录`、不等登录即可看到 `账号管理/采集管理/数据管理/财务统计` 导航与 `环境根目录：C:/profiles`；点击导航可切换页面；侧栏不出现 `当前用户` 与 `退出登录`。

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run src/renderer/src/App.test.tsx`
Expected: FAIL

- [ ] **Step 3: 实现无登录 App**

`App.tsx` 删除 `authState`、登录/登出、`AuthUser`、`LoginScreen`、`events.onUnauthorized` 监听；启动后直接渲染现有侧栏 + 四个页面；侧栏底部只保留 `环境根目录：...`。删除 LoginScreen 文件。

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run src/renderer/src/App.test.tsx`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add src/renderer/src/App.tsx src/renderer/src/App.test.tsx
git rm src/renderer/src/components/LoginScreen.tsx src/renderer/src/components/LoginScreen.test.tsx
git commit -m "refactor: remove login screen for standalone app"
```

---

### Task 8: 清理服务端、旧遗留模块、依赖与文档

**Files:**
- Delete: `src/server/**`、`src/core/server/**`、`src/shared/serverApi.ts`、`scripts/import-sqlite.ts`、`docker-compose.yml`、`.env.example`、`src/test/setupEnv.ts`
- Delete legacy dead SQLite modules: `src/core/collection/tables.ts`、`src/core/collection/tables.test.ts`、`src/core/imports/rawFiles.ts`、`src/core/imports/rawFiles.test.ts`
- Modify: `vitest.config.ts`（移除 `setupFiles`）、`package.json`（移除 `fastify`、`@fastify/multipart`、`pg`、`@types/pg`、`tsx` 及 `db:up/server:dev/server:start/server:user/import:sqlite` 脚本）、`README.md`

**Interfaces:** 无新增接口；清理后源码不再引用已删除模块。

- [ ] **Step 1: 运行引用检查确认仍需清理**

Run: `git grep -n "serverApi\|core/server\|src/server\|raw-cache\|serverUrl\|LoginScreen" -- src package.json`
Expected: 列出待删除/修改引用；清理后应为空（README 除外）

- [ ] **Step 2: 删除文件与依赖**

删除上述文件/目录；修改 `package.json` 移除依赖与脚本（保留 `dev/build/test/typecheck`）；`npm install` 更新 lockfile（移除 pg/fastify/tsx 依赖）；`vitest.config.ts` 去掉 `setupFiles`；删除 `src/core/collection/tables.ts` 等旧遗留模块前确认 `git grep` 无引用。

- [ ] **Step 3: 更新 README**

删除“独立服务端/PostgreSQL/Docker/登录/服务端部署/import:sqlite”章节；改写为单机说明：启动 `npm run dev` 直接进入主界面，数据存放在 `%APPDATA%\taobao-workbench\data.db` 与 `raw/`，备份方式为复制 `data.db` + `raw/`；保留采集/统计/数据管理使用说明（去掉服务端措辞）。

- [ ] **Step 4: 验证全量测试与构建**

Run:
```bash
npm test
npm run typecheck
npm run build
```
Expected: 全部通过，且输出中无 PostgreSQL/Docker 相关失败或跳过。

- [ ] **Step 5: 提交**

```bash
# 只暂存 Task 8 实际删除/修改的路径；不要暂存其他未提交的 src 文件或 data/docs。
git add -u -- src/server src/core/server src/core/collection/tables.ts src/core/collection/tables.test.ts src/core/imports/rawFiles.ts src/core/imports/rawFiles.test.ts src/shared/serverApi.ts src/test/setupEnv.ts scripts/import-sqlite.ts docker-compose.yml .env.example vitest.config.ts package.json package-lock.json README.md
git commit -m "chore: remove server stack and document standalone sqlite app"
```

注意：工作区里已有其他未提交的工作与 `data/`、`docs/` 文件，不能使用无路径限定的 `git add -A`。

---

### Task 9: 最终回归检查

**Files:** 无新功能文件；只做验证与必要小修。

- [ ] **Step 1: 检查无服务端/登录残留**

Run: `git grep -nE "fastify|postgres|pgDb|getServerClient|serverUrl|auth\.|LoginScreen" -- src package.json`
Expected: 无匹配（除非说明性注释明确无关）。

- [ ] **Step 2: 手动冒烟（可选但按环境执行）**

在可用时运行 `npm run dev`，确认窗口直接显示主界面、侧栏显示环境根目录、账号/采集/数据管理/财务统计可打开且无报错；检查 `%APPDATA%\taobao-workbench\data.db` 中已有账号/绑定记录仍在且新增中文表存在。

- [ ] **Step 3: 最终验证**

Run: `npm test && npm run typecheck && npm run build`
Expected: 全部通过。

- [ ] **Step 4: 如有修正则提交**

```bash
git add -u -- src docs/superpowers/plans/2026-12-22-sqlite-standalone.md
git commit -m "fix: finish standalone sqlite regression fixes"
```

只暂存本任务实际修改的文件；不要使用无路径限定的 `git add -A`。
