# 支付宝账单账号映射实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为店铺/采购支付宝账单分别维护「支付宝账号 → 账号名称」映射，导入时强制校验并把账号名称写入数据表。

**Architecture:** PostgreSQL 新增按「数据集编号 + 账号编号」唯一的映射表；服务端提供映射增删查与导入校验，保存映射时回填历史原始文件和数据表；桌面端通过现有 ServerApiClient → WorkbenchApp → IPC → preload 链路暴露三个方法；渲染端新增账号映射弹窗与入口按钮。

**Tech Stack:** TypeScript、PostgreSQL、Fastify、Electron IPC、React、vitest。

**Spec:** `docs/superpowers/specs/2026-12-19-manual-bill-account-mapping-design.md`

## Global Constraints

- 两张表各自配置映射：唯一键为 `("数据集编号","账号编号")`，数据集仅限 `store-alipay-bill` / `procurement-alipay-bill`。
- 手动账单数据表列顺序为 `账号名称` 在第一列，随后是原 12 个 CSV 表头。
- 未配置映射的导入必须整份拒绝，返回 400 且不落盘、不写原始文件、不写数据行。
- 错误提示包含：`未配置账号映射，请先点击「账号映射」配置后再导入`。
- 删除映射不删除既有数据；修改映射名称要回填该表该账号的历史行与原始文件 `所属名称`。
- 不修改 CSV 解析规则与 `/api/raw-files` 行为。

## Review Focus

- 旧版已导入的表没有「账号名称」列：保存映射后应补列、元数据把「账号名称」放第一列并回填历史行。
- 同一支付宝账号在店铺/采购两表配了不同名称：映射列表、导入拦截和写入必须按数据集隔离。
- 修改映射名称后，历史数据表行和原始文件「所属名称」必须同步，而不是只影响之后导入。
- 未映射导入失败时不能残留临时原始文件、原始文件记录或数据行。
- 账号名称为空、账号含非法字符（含 `..`）时保存应返回 400；账号名称按纯参数化文本写入，允许中文/空格/特殊字符。

---

### Task 1: 核心映射类型与手动账单列定义

**Files:**
- Create: `src/core/imports/accountMappings.ts`
- Create: `src/core/imports/accountMappings.test.ts`
- Modify: `src/core/imports/alipayBill.ts`
- Modify: `src/core/imports/manualDatasets.ts`
- Test: `src/core/imports/alipayBill.test.ts`
- Test: `src/server/data/datasets.test.ts`（手动表预置列改为含 `账号名称` 首列）

**Interfaces:**
- Produces:
  - `export interface BillAccountMapping { datasetId: string; accountId: string; accountName: string; updatedAt: string }`
  - `export function normalizeBillAccountId(value: unknown): string`
  - `export function normalizeBillAccountMapping(input: { accountId?: unknown; accountName?: unknown }): { accountId: string; accountName: string }`
  - `export const MANUAL_BILL_ACCOUNT_NAME_COLUMN = '账号名称'`
  - `export const MANUAL_BILL_COLUMNS: string[] = ['账号名称', ...ALIPAY_BILL_HEADERS]`
  - `alipayBill.ts` 导出 `ALIPAY_BILL_ACCOUNT_RE`（原私有 `ACCOUNT_RE`）。

- [ ] **Step 1: 写失败测试**

`accountMappings.test.ts` 覆盖：
- `normalizeBillAccountId(' 2088...0156 ') === '2088...0156'`，空值抛 `支付宝账号不能为空`，`'../x'` 与 `'a b'` 抛 `支付宝账号格式不正确`。
- `normalizeBillAccountMapping({ accountId: ' 2088 ', accountName: ' 一号店 ' })` 返回去空白后的对象；空名称抛 `账号名称不能为空`。

`alipayBill.test.ts` 的 `manual datasets` 断言改为 `dataset.columns` 等于 `['账号名称', ...ALIPAY_BILL_HEADERS]`；`src/server/data/datasets.test.ts` 中手动表列断言同步改为以 `账号名称` 开头。

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run src/core/imports/accountMappings.test.ts src/core/imports/alipayBill.test.ts`
Expected: FAIL（模块/导出不存在、列顺序不符）。

- [ ] **Step 3: 实现**

- `alipayBill.ts`：将 `ACCOUNT_RE` 导出为 `ALIPAY_BILL_ACCOUNT_RE`，解析校验同时拒绝 `..`。
- `accountMappings.ts`：实现两个 normalize 函数与 `BillAccountMapping` 类型。
- `manualDatasets.ts`：新增常量，两个数据集 `columns` 使用 `[...MANUAL_BILL_COLUMNS]`。

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run src/core/imports/accountMappings.test.ts src/core/imports/alipayBill.test.ts`
Expected: PASS。

---

### Task 2: 映射表迁移与服务端映射服务

**Files:**
- Modify: `src/server/db/migrations.ts`
- Modify: `src/server/db/migrations.test.ts`
- Create: `src/server/data/accountMappings.ts`
- Create: `src/server/data/accountMappings.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `BillAccountMapping`、`normalizeBillAccountMapping`、`normalizeBillAccountId`、`MANUAL_BILL_ACCOUNT_NAME_COLUMN`、`getManualDataset`。
- Produces:
  - `listBillAccountMappings(db: PgDb, datasetId: string): Promise<BillAccountMapping[]>`
  - `getBillAccountMapping(db: PgDb, datasetId: string, accountId: string): Promise<BillAccountMapping | null>`
  - `saveBillAccountMapping(db: PgDb, input: { datasetId: string; accountId: string; accountName: string }, now?: Date): Promise<BillAccountMapping>`
  - `removeBillAccountMapping(db: PgDb, input: { datasetId: string; accountId: string }): Promise<void>`

- [ ] **Step 1: 写失败测试**

`migrations.test.ts` 期望迁移版本 `[1, 2, 3]`，表名包含 `支付宝账单账号映射`，重跑迁移仍保持 3 条记录。

`accountMappings.test.ts`（使用 `createTestPgDb`、临时目录）覆盖：
1. 保存/列出/修改/删除：保存 `store-alipay-bill + 2088... + 一号店` 后 `list` 返回该条（`datasetId/accountId/accountName/updatedAt`）；再次保存同账号名称变为 `一号店改` 且只有一条；删除后列表为空。
2. 两表隔离：同一账号分别保存到 `store-alipay-bill`（`店铺名`）与 `procurement-alipay-bill`（`采购名`），各自 `list` 只返回本表记录且名称不同；`getBillAccountMapping` 未命中返回 `null`。
3. 校验：未知数据集、空账号、`../x`、空名称均抛 `ValidationError`（消息含对应中文提示）。
4. 导入后回填：保存映射 → 调 `importManualBillAndIngest` 导入一条账单 → 再保存映射为新名称 → 断言数据表行 `账号名称`、原始文件 `所属名称` 都更新为新名称，删除映射后数据行仍保留。
5. 旧表补列：用 `writeCollectionRows` 建一个只有原 12 列的 `store-alipay-bill` 表并插入 `原始文件` 记录（`来源='store-alipay-bill'`、`所属编号=account`）→ 保存映射 → 断言 `采集数据表列` 第一列是 `账号名称`、物理表有 `账号名称` 且该历史行被回填。

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run src/server/db/migrations.test.ts src/server/data/accountMappings.test.ts`
Expected: FAIL（迁移版本/表不存在、模块不存在）。

- [ ] **Step 3: 实现迁移**

`MIGRATIONS` 增加 version 3 `支付宝账单账号映射`，表结构按 spec 4.1，主键 `("数据集编号","账号编号")`。

- [ ] **Step 4: 实现 `accountMappings.ts`**

- `requireManualDataset(datasetId)`：非 `getManualDataset` 抛 `ValidationError('未知的手动导入数据表：...')`。
- `list/get/remove` 直接操作映射表；`get` 未命中返回 `null`。
- `save` 先用 `normalizeBillAccountMapping` 校验，捕获其 `Error` 转为 `ValidationError`（保留原中文消息）。
- `save` 在事务中：
  1. upsert 映射并 `RETURNING` 映射行；
  2. `UPDATE "原始文件" SET "所属名称"=$1 WHERE "来源"=$2 AND "所属类型"='account' AND "所属编号"=$3`；
  3. 若 `getCollectionTableMeta(tx, datasetId)` 存在：缺 `账号名称` 列时 `ALTER TABLE ... ADD COLUMN IF NOT EXISTS "账号名称" text`，重建 `采集数据表列` 把 `账号名称` 放第 1 列（已有列保持原物理列名和类型提示）；再按 `原始文件编号 IN (SELECT "编号" FROM "原始文件" WHERE 来源/类型/所属编号)` 更新历史行账号名称。
- `remove` 校验数据集与账号格式后 `DELETE`，不触碰数据行。

- [ ] **Step 5: 运行测试确认通过**

Run: `npx vitest run src/server/db/migrations.test.ts src/server/data/accountMappings.test.ts`
Expected: PASS。

---

### Task 3: 导入拦截、账号名称写入与服务端路由

**Files:**
- Modify: `src/server/data/rawFiles.ts`
- Modify: `src/server/app.ts`
- Test: `src/server/app.manualImport.test.ts`

**Interfaces:**
- Consumes: Task 2 的 `getBillAccountMapping`、`listBillAccountMappings`、`saveBillAccountMapping`、`removeBillAccountMapping`；Task 1 的 `MANUAL_BILL_ACCOUNT_NAME_COLUMN`。
- Produces 路由：
  - `POST /api/data/listBillAccountMappings` body `{ datasetId }` → `{ result: BillAccountMapping[] }`
  - `POST /api/data/saveBillAccountMapping` body `{ datasetId, accountId, accountName }` → `{ result: BillAccountMapping }`
  - `POST /api/data/removeBillAccountMapping` body `{ datasetId, accountId }` → `{ result: null }`

- [ ] **Step 1: 写失败测试**

在 `app.manualImport.test.ts`：
- 新增测试：用合法 CSV 上传未配置映射的账号 → 400，`error.message` 包含 `未配置账号映射，请先点击「账号映射」配置后再导入`；随后 `listRawFiles` 该来源/账期为空，`queryDataset` 该账期 total 为 0。
- 新增测试：通过三个新路由完成保存/列出/删除；未知数据集返回 400。
- 更新原有导入测试：上传前先调用 `/api/data/saveBillAccountMapping` 保存映射；断言 `columnCount === 13`、原始文件 `ownerName` 为映射名称、`datasets` 中两表列以 `账号名称` 开头、查询行包含 `账号名称`。
- 断言两表隔离：只配置店铺账号时，采购账单导入同一/其他账号仍返回 400；配置采购映射后可导入且使用采购名称。

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run src/server/app.manualImport.test.ts`
Expected: FAIL（路由 404、未映射导入仍成功/列数 12）。

- [ ] **Step 3: 实现导入校验与写入**

`importManualBillAndIngest` 在解析后立即调用 `getBillAccountMapping(db, dataset.id, parsed.accountId)`：
- 无映射：抛 `ValidationError(\`账单账号 ${parsed.accountId} 未配置账号映射，请先点击「账号映射」配置后再导入\`)`，必须在 `ingestResolvedFile` 之前返回。
- 有映射：`rows = parsed.rows.map(row => ({ [MANUAL_BILL_ACCOUNT_NAME_COLUMN]: mapping.accountName, ...row }))`，`ownerName = mapping.accountName`。

- [ ] **Step 4: 实现路由**

在 `app.ts` 现有 `/api/data/...` 路由旁新增三个守卫路由，校验参数为字符串，调用服务并用 `toServiceHttpError` 转换 `ValidationError`。

- [ ] **Step 5: 运行测试确认通过**

Run: `npx vitest run src/server/app.manualImport.test.ts`
Expected: PASS。

---

### Task 4: 客户端、WorkbenchApp 与 IPC 链路

**Files:**
- Modify: `src/shared/serverApi.ts`
- Modify: `src/shared/api.ts`
- Modify: `src/shared/channels.ts`
- Modify: `src/core/server/client.ts`
- Modify: `src/core/app.ts`
- Modify: `src/main/ipc.ts`
- Modify: `src/preload/index.ts`
- Test: `src/core/server/client.test.ts`
- Test: `src/core/app.data.test.ts`
- Test: `src/main/ipc.test.ts`

**Interfaces:**
- Produces（`ServerApiClient.data` / `WorkbenchApp.data` / `WorkbenchApi.data` 同名方法）:
  - `listBillAccountMappings(datasetId: string): Promise<BillAccountMapping[]>`
  - `saveBillAccountMapping(input: { datasetId: string; accountId: string; accountName: string }): Promise<BillAccountMapping>`
  - `removeBillAccountMapping(input: { datasetId: string; accountId: string }): Promise<void>`
- Produces IPC 通道：`wb:data:listBillAccountMappings`、`wb:data:saveBillAccountMapping`、`wb:data:removeBillAccountMapping`。

- [ ] **Step 1: 写失败测试**

- `client.test.ts`：mock fetch 分别返回映射列表/单条/null，断言 POST 到对应 URL、带 `Authorization: Bearer t`、JSON body 正确、返回解包结果。
- `app.data.test.ts`：factory 增加三个 mock，调用 `app.data.*` 并断言转发参数与返回值；未登录调用也抛 `未登录，请先连接服务端`。
- `ipc.test.ts`：`EXPECTED_TREE.data` 增加三个方法，通道总数 48 → 51；stub ServerApiClient 增加三个方法；新增转发测试断言 `CHANNELS.data.*` 调用到 `app.data.*`。

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run src/core/server/client.test.ts src/core/app.data.test.ts src/main/ipc.test.ts`
Expected: FAIL（类型/方法/通道缺失）。

- [ ] **Step 3: 实现链路**

- `shared/serverApi.ts` 从 `core/imports/accountMappings` 引入 `BillAccountMapping` 并加入接口。
- `shared/api.ts`、`core/app.ts` 增加方法声明与 `getServerClient()` 转发。
- `client.ts` 用 `requestJson` 调三个 `/api/data/*` 路由（remove 返回 `null` 后返回 `void`）。
- `channels.ts`、`main/ipc.ts`、`preload/index.ts` 补齐 3 个通道、处理器与暴露方法。

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run src/core/server/client.test.ts src/core/app.data.test.ts src/main/ipc.test.ts`
Expected: PASS。

---

### Task 5: 账号映射弹窗与数据管理页入口

**Files:**
- Create: `src/renderer/src/components/AccountMappingModal.tsx`
- Modify: `src/renderer/src/pages/DataPage.tsx`
- Modify: `src/renderer/src/styles.css`
- Test: `src/renderer/src/pages/DataPage.test.tsx`

**Interfaces:**
- Consumes: Task 4 的 `window.workbench.data.listBillAccountMappings/saveBillAccountMapping/removeBillAccountMapping`。
- Produces: `AccountMappingModal(props: { dataset: DatasetDef; onClose: () => void; onChanged: () => void }): JSX.Element`。

- [ ] **Step 1: 写失败测试**

`DataPage.test.tsx`：
- `stubWorkbench` 的 data 增加三个 mock；默认 `listBillAccountMappings` 解析为 `[]`。
- 选中 `manualImport` 表后，断言存在 `账号映射` 与 `导入账单` 按钮，且 `账号映射` 在 DOM 中位于 `导入账单` 之前；非手动表不显示。
- 点击 `账号映射` 打开 `dialog` 名称 `账号映射 - 店铺支付宝账单`，加载映射列表；填写输入框标签 `支付宝账号`、`账号名称` 并点击 `添加映射`，断言 `saveBillAccountMapping` 参数并刷新列表/数据表。
- 点击行内 `修改` 后提交 `保存修改`；mock `window.confirm` 为 true 后点击 `删除`，断言 `removeBillAccountMapping` 参数。
- 模拟 `importManualBill` 抛错 `账单账号 ... 未配置账号映射，请先点击「账号映射」配置后再导入`，断言导入弹窗显示 `导入失败：...` 提示。

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run src/renderer/src/pages/DataPage.test.tsx`
Expected: FAIL（按钮/弹窗/方法不存在）。

- [ ] **Step 3: 实现弹窗**

`AccountMappingModal.tsx` 基于 `Modal`：
- 标题 `账号映射 - ${dataset.title}`；提示仅对当前表生效、导入前需配置。
- 打开时加载列表；加载失败显示 `role="alert"` 错误。
- 表单输入标签 `支付宝账号`、`账号名称`；提交按钮新建时 `添加映射`、编辑时 `保存修改`；编辑中账号输入框禁用并提供 `取消修改`。
- 保存前校验非空并展示错误；保存/删除成功后重新加载列表并调用 `onChanged`；删除前 `window.confirm` 确认。
- 列表展示支付宝账号、账号名称、更新时间及 `修改`/`删除` 按钮；底部 `关闭`。

在 `styles.css` 增加 `.account-mapping-modal`、表单行、列表与状态颜色样式，复用现有 `.modal-actions` 与 `.primary-button`。

- [ ] **Step 4: 接入 `DataPage`**

- 增加 `mappingTarget: DatasetDef | null` 状态。
- 手动表操作区在 `导入账单` 前渲染 `<button type="button" className="ghost-button">账号映射</button>`。
- 渲染 `AccountMappingModal`，`onChanged={() => void reloadDatasets(mappingTarget.id)}`，关闭时清空 `mappingTarget`。

- [ ] **Step 5: 运行测试确认通过**

Run: `npx vitest run src/renderer/src/pages/DataPage.test.tsx`
Expected: PASS。

---

### Task 6: 全量回归与规格同步

**Files:**
- Modify: `docs/superpowers/specs/2026-12-19-manual-bill-account-mapping-design.md`（状态改为已确认）
- 视测试结果修改受影响测试。

- [ ] **Step 1: 运行全量测试**

Run: `npm test`
Expected: 全部 PASS（含 PG 测试库；如本机未启动 PostgreSQL，先运行 `npm run db:up`）。

- [ ] **Step 2: 类型检查**

Run: `npm run typecheck`
Expected: 无错误。

- [ ] **Step 3: 构建**

Run: `npm run build`
Expected: 构建成功。

- [ ] **Step 4: 修复回归**

若失败，定位到对应任务补测试并修复，重复上述三步直到全部通过。
