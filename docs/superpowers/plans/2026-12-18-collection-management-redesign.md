# 采集管理页重做与动态数据表 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把采集管理页改为“一项功能一行”的列表，点击由脚本（聚水潭订单走登录态 JSON 接口）采集；每个采集功能把返回 JSON 的全部字段原样写入自己的动态数据表，并在数据管理页直接查看。

**Architecture:** 采集脚本把行对象数组写为 JSON 下载文件，运行器通用解析并维护每个采集项的动态表（`collection_item_tables` 元数据 + 物理表列自动增长）；新增 `runItem`/`latestRuns` 支撑采集页单项运行；数据管理动态列出这些表并分页查看。

**Tech Stack:** Electron + React 19 + TypeScript + `node:sqlite` + zod + vitest/testing-library；脚本经 `ego-browser nodejs` 在 EGO profile 中执行。

**Spec:** `docs/superpowers/specs/2026-12-18-collection-management-redesign-design.md`

## Global Constraints

- 不改动现有财务统计逻辑与页面；旧固定表 `jst_orders` / `jst_refunds` 与 `store-sales-expense` 保持不动。
- 新物理表名避开旧表：`jst_orders_data`、`jst_refunds_data`。
- 每个采集功能一张物理表：系统列 `_wb_row_id INTEGER PRIMARY KEY AUTOINCREMENT`、`_wb_raw_file_id`、`_wb_account_id`、`_wb_period`，其余列名保留 JSON 原始键名；SQL 中所有标识符使用双引号转义。
- 原始 JSON 仍走现有 `raw_files` 保存/去重/版本机制，查询只取 `is_current = 1` 关联的行。
- 脚本结果仍使用 `__WB_RESULT__` 单行协议；下载文件内容为对象数组。
- 同一时间只允许一个采集任务运行；不自动 git commit（用户未要求）。

## Review Focus

- 接口返回新字段/缺字段时的建表与 `ALTER TABLE`：字段集合跨次采集变化不应丢数据或报错。
- 字段值类型保留：数字/null/中文文本按原样存入库，分页查询回显一致；空 JSON 数组也能正常完成。
- 列名/表名的 SQL 引号转义：含中文、空格、引号或危险字符的 JSON 键不会破坏 SQL。
- 登录失效与坏响应：页面跳登录、响应非 JSON、`IsSuccess=false`、合计行都要正确归类为 `login_required`/`failed` 而不是写入脏数据。
- 单项采集边界：未配置分类、分类无账号、并发点击、重试时只跑目标采集项。

---

### Task 1: 动态数据表存储模块与迁移 v5

**Files:**
- Modify: `src/core/db/schema.ts`（追加 version 5）
- Create: `src/core/collection/tables.ts`
- Create: `src/core/collection/tables.test.ts`

**Interfaces:**
- Produces:
  - `quoteIdent(name: string): string`
  - `CollectionTableMeta { itemId: string; tableName: string; title: string; columns: string[]; updatedAt: string }`
  - `listCollectionTables(db: Db): CollectionTableMeta[]`
  - `getCollectionTableMeta(db: Db, itemId: string): CollectionTableMeta | null`
  - `parseJsonRows(text: string): { rows: Record<string, unknown>[]; errors: { rowNumber: number; message: string }[] }`（根不是数组或 JSON 法解析时抛错）
  - `writeCollectionRows(db: Db, input: { itemId: string; tableName: string; title: string; rawFileId: string; accountId: string; period: string; rows: Record<string, unknown>[]; now: string }): CollectionTableMeta`（建表/加列、替换该 raw_file 旧行、更新元数据）
- Migration v5: `CREATE TABLE collection_item_tables (item_id TEXT PRIMARY KEY, table_name TEXT NOT NULL UNIQUE, title TEXT NOT NULL, columns_json TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL);`

- [ ] **Step 1: 写失败测试** `tables.test.ts`：迁移后元数据表存在；`writeCollectionRows` 建出 `_wb_*` + 中文字段列并插入数字/null/中文；第二次写入新增字段会加列且旧行保留；同 `rawFileId` 重复写入先删旧行；引号列名 `a"b` 可用；`parseJsonRows('[1]')` 返回行级错误、`parseJsonRows('{}')` 与非法 JSON 抛错。
- [ ] **Step 2: 运行** `npx vitest run src/core/collection/tables.test.ts` 确认失败（模块不存在）。
- [ ] **Step 3: 实现** `schema.ts` v5 与 `tables.ts`；列名校验拒绝空串/NUL/`_wb_` 前缀；`writeCollectionRows` 在事务中 `DELETE FROM "<table>" WHERE "_wb_raw_file_id" = ?` 后逐行插入（缺列绑 NULL）。
- [ ] **Step 4: 运行** 同 Step 2 确认通过。

### Task 2: 采集项定义改造与聚水潭订单脚本

**Files:**
- Modify: `src/core/collection/types.ts`, `src/core/collection/registry.ts`, `src/core/collection/registry.test.ts`
- Modify: `src/core/collection/items/jstOrders.ts`, `jstRefunds.ts`, `jstShared.ts`, `index.ts`, `jstItems.test.ts`
- Create: `src/core/collection/items/jstOrdersScript.ts`（或直接在 jstOrders.ts 内）

**Interfaces:**
- `CollectionItem { id; name; description; categoryHint; paramFields; paramsSchema; tableName: string; tableTitle: string; buildScript(ctx: ScriptContext): string }`（移除 `datasets` / `parse`）
- `CollectionItemInfo` 增加 `tableName`、`tableTitle`，移除 `datasets`
- `jstOrdersItem`: `tableName: 'jst_orders_data'`、`tableTitle: '聚水潭订单明细'`、`paramFields: []`、`paramsSchema: z.object({})`，`buildScript(ctx)` 生成真实脚本：
  - `const task = await createTaskSpace(<taskSpaceName>, { profileId: <profileDirName> })`
  - `page.goto('https://bi.scm121.com/app/daas/report/subject/adsfinance/detail_order.aspx?___skutype=combinesku')`
  - 登录检测：URL/title/正文含登录标识或无 `#__VIEWSTATE` → `login_required`（message `聚水潭登录已失效，请在环境中重新登录`）
  - 账期转 `[start, nextMonthStart)`，构造与线上一致的 `search` 数组（nolabels / cost_type / A.status / E.aftertype / C.afterstatus / combinesku_type / combinesku / A.send_date / export_date_begin / A.send_date / export_date_end / C.confirm_date）
  - `page.fetch('/app/daas/report/subject/adsfinance/detail_order.aspx?___skutype=combinesku&ts___=...&am___=LoadDataToJSON', { method:'POST', headers:{'content-type':'application/x-www-form-urlencoded; charset=UTF-8','x-requested-with':'XMLHttpRequest'}, body })`；body 为 `URLSearchParams`：`__VIEWSTATE`、`__VIEWSTATEGENERATOR`、`search`、`dataPageCount:''`、`__CALLBACKID:'ACall1'`、`__CALLBACKPARAM`（Args `[page, null, '{"fld":"内部订单号","type":"desc"}']`）
  - 解析 `0|{...}` → `JSON.parse(outer.ReturnValue)`；`IsSuccess=false` 或非法响应 → `failed`；循环 `pageIndex` 直到 `dp.IsLast`（上限 100 页）
  - 合并 `datas`，剔除 `内部订单号 == null` 的合计行与 `___` 前缀内部键；写 `${ctx.outDir}/jst-orders-${period}.json` 数组；返回 `{status:'ok', downloads:[{path, name}]}`
  - `finally` 中尽力 `await task.finish({ keep: [] })`；所有结果经 `console.log('__WB_RESULT__' + JSON.stringify(...))` 输出
- `jstRefundsItem`: `tableName: 'jst_refunds_data'`、`tableTitle: '聚水潭售后明细'`、占位脚本。
- `BUILTIN_DATASETS` 移除；`index.ts` 只导出 `BUILTIN_COLLECTION_ITEMS`。

- [ ] **Step 1: 更新 `registry.test.ts` 与 `jstItems.test.ts` 的期望**（元数据、`listInfo` 字段、脚本包含 `__WB_RESULT__`/`detail_order.aspx`/`profileId`、可 `new Function` 执行占位脚本得到 failed）。
- [ ] **Step 2: 运行** `npx vitest run src/core/collection/registry.test.ts src/core/collection/items/jstItems.test.ts` 确认失败。
- [ ] **Step 3: 实现上述文件改动**；`jstShared.ts` 只保留 `PENDING_SCRIPT_MESSAGE` 与 `pendingScript`。
- [ ] **Step 4: 运行** 同 Step 2 确认通过。

### Task 3: 运行器改造（JSON 通用入库 + 单项运行）

**Files:**
- Modify: `src/core/collection/runner.ts`, `src/core/collection/runner.test.ts`

**Interfaces:**
- `CollectionRunner` 新增：
  - `runItem(itemId: string, input: { period: string }): Promise<{ batchId: string }>`：校验采集项/账期/无活动任务；未绑定分类抛 `请先配置账号分类`；分类无账号抛 `该分类下没有账号`；只为该采集项创建批次与运行记录并异步串行执行。
  - `latestRuns(): Record<string, CollectionRun | null>`：每个已注册采集项最近一条 run（`ORDER BY rowid DESC LIMIT 1`），无则 `null`。
- 入库改为：对每个 download 调 `importRawFile` → 读文件文本 → `parseJsonRows` → 事务内 `writeCollectionRows` → 成功 `parse_status='done'`、失败 `parse_status='failed'` 且运行失败信息 `解析失败：<原因>`；行级错误写入 `parseErrors` 但运行仍可成功；`rowCounts[item.id] = 插入行数`；非对象行记 `第N行：不是对象` 并跳过；空数组合法。
- 删除 `ParsedOutput`/`item.parse`/`item.datasets` 逻辑；保留 `run({period})`、重试、取消、批处理、脚本上下文等现有行为。

- [ ] **Step 1: 更新 `runner.test.ts`** 夹具：demo 模板改用 `tableName: 'demo_data'`、`tableTitle: '演示'`、无 `parse`；`writeReport` 写 JSON 数组到 `report.json`；断言查询 `demo_data` 行与列。新增测试：坏 JSON 失败且 `parse_status='failed'`；非对象元素行级错误；`runItem` 只跑目标项并校验未配置分类/无账号；`latestRuns`。
- [ ] **Step 2: 运行** `npx vitest run src/core/collection/runner.test.ts` 确认失败。
- [ ] **Step 3: 实现 `runner.ts` 改动**（复用现有事务/取消/重试结构，抽取 `createBatchWithQueue` 供 `run` 与 `runItem` 使用）。
- [ ] **Step 4: 运行** 同 Step 2 确认通过。

### Task 4: 数据查询改造 + App/IPC/API 接线

**Files:**
- Modify: `src/core/data/datasets.ts`, `src/core/data/datasets.test.ts`
- Modify: `src/core/app.ts`, `src/core/app.test.ts`
- Modify: `src/shared/api.ts`, `src/shared/channels.ts`, `src/preload/index.ts`, `src/main/ipc.ts`, `src/main/ipc.test.ts`

**Interfaces:**
- `DatasetQueryInput` 增加 `keyword?: string`（对全部数据列 `CAST(t."col" AS TEXT) LIKE ?` 取 OR）；`DatasetDef` 保留，列 `kind` 统一 `'text'`。
- `datasets.ts`：
  - `listCollectionDatasets(db: Db): DatasetDef[]`（按 `collection_item_tables` 返回 `{ id: itemId, title, itemId, table: tableName, columns: columns.map(key => ({key, label:key, kind:'text'})) }`）
  - 移除 `createDatasetRegistry` 与严格小写列名校验；表名仍严格校验 `^[a-z][a-z0-9_]*$`；列/表名 SQL 处使用 `quoteIdent` 转义。
- `WorkbenchApp.collection` 增加 `runItem(itemId, input)`、`latestRuns()`（并受 `assertNoAccountRemoval` 约束）；`WorkbenchApp.data.datasets()` 返回 `listCollectionDatasets(db)`；`queryDataset` 先按 `datasetId` 从元数据查表（找不到抛 `数据表不存在：<id>`）。
- `WorkbenchApi`/`CHANNELS`/preload/ipc 增加 `collection.runItem`、`collection.latestRuns`。

- [ ] **Step 1: 更新 `datasets.test.ts`**：用 `writeCollectionRows` 造动态表数据；测试 `listCollectionDatasets`、`queryDataset` 只读 current、账期过滤、keyword 全字段搜索、分页、未知表错误、含引号列名安全。
- [ ] **Step 2: 更新 `app.test.ts` 与 `ipc.test.ts`**：采集端到端改为返回 JSON 行脚本并断言 `app.data.datasets()`/`queryDataset` 读到原字段；统计相关用例改为继续向旧 `jst_orders`/`jst_refunds` 表播种或移除不再适用的固定数据集断言；增加 `runItem`/`latestRuns` IPC 断言。
- [ ] **Step 3: 运行** 相关测试确认失败。
- [ ] **Step 4: 实现上述文件改动** 并运行这些测试通过。

### Task 5: 重做采集管理页

**Files:**
- Rewrite: `src/renderer/src/pages/CollectionPage.tsx`, `src/renderer/src/pages/CollectionPage.test.tsx`
- Modify: `src/renderer/src/styles.css`（仅在必要时补列表/弹窗样式，复用现有 `card`/`data-table`/`toolbar`/`badge`/`modal` 等）

**Interfaces:**
- 页面状态：`items`、`bindings`、`categories`、`accounts`、`lastRuns`、`period`、配置弹窗草稿、进行中批次 `activeBatch`、错误、每项运行中标记。
- 每行：功能名称+说明；绑定摘要（分类名 + 选中账号名，空=“全部账号”，未绑定=“未配置账号”）；上次采集（状态徽标、时间、信息、`写入 N 行`）；右侧按钮：`配置`、`采集`（运行中 `采集中…`）；需登录显示 `打开环境登录`；失败/需登录显示 `重试`。
- 点击“采集”：`window.workbench.collection.runItem(item.id, { period })` → `getBatch` 每秒轮询直到 `finishedAt` → 刷新绑定/最近运行。`重试` 调 `retryRun`，`打开环境登录` 调 `accounts.openEnv`。
- 配置弹窗：分类下拉（默认按 `categoryHint` 匹配，否则未绑定分类）、分类下账号复选框（不选=全部）、渲染 `item.paramFields`；保存 `saveBinding(itemId, { categoryId: categoryId || null, accountIds, params, enabled: true })`。

- [ ] **Step 1: 重写 `CollectionPage.test.tsx`**：列表渲染与配置保存；点击采集调用 `runItem` 并轮询状态到完成；失败/需登录显示打开环境与重试；重试恢复轮询；加载错误提示；确认页面不再有“一键采集”。
- [ ] **Step 2: 运行** `npx vitest run src/renderer/src/pages/CollectionPage.test.tsx` 确认失败。
- [ ] **Step 3: 实现 `CollectionPage.tsx` 与样式**。
- [ ] **Step 4: 运行** 同 Step 2 确认通过。

### Task 6: 数据管理页动态数据表查看

**Files:**
- Modify: `src/renderer/src/pages/DataPage.tsx`, `src/renderer/src/pages/DataPage.test.tsx`
- Modify: `src/renderer/src/pages/App.test.tsx`（如涉及文案）

**Interfaces:**
- 子标签“数据集”改为“数据表”，列表显示 `listCollectionDatasets` 返回的 `title`；查询参数改用 `{ datasetId, period, keyword, limit:50, offset }`；表格容器可横向滚动；单元格原样显示（`null` 空串，其余 `String(value)`）；空列表提示“暂无数据表”。
- “原始报表”“采集记录”保持不变。

- [ ] **Step 1: 更新 `DataPage.test.tsx`**：动态表列表与切换、账期+关键词查询（断言调用参数含 `keyword`）、横向字段渲染、分页、空数据表提示。
- [ ] **Step 2: 运行** `npx vitest run src/renderer/src/pages/DataPage.test.tsx` 确认失败。
- [ ] **Step 3: 实现 `DataPage.tsx` 改动**。
- [ ] **Step 4: 运行** 同 Step 2 确认通过。

### Task 7: 全量验证与真机联调

- [ ] `npm test`、`npm run typecheck`、`npm run build` 全部通过（记录实际输出）。
- [ ] 用生成的聚水潭订单脚本对 profile `acct-acct-522273` 实际执行一次（通过临时脚本/真实调用），确认 `__WB_RESULT__` 返回 `ok` 且 JSON 行数、字段与报表接口一致；用其数据写入测试库验证动态表与数据管理查询；清理临时文件。
- [ ] 更新 README 中采集管理、数据集/数据表、脚本协议的描述。
