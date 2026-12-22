# 采购对账四视图 + 手工匹配 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. 本仓库约定：用户未要求提交时不要自行 `git commit`。

**Goal:** 将财务统计·采购对账页从旧的指标卡/异常体系重做为四个方向性列表视图，并支持支付宝支出与采购登记行的手工匹配持久化。

**Architecture:** 重写核心纯函数 `reconcileProcurement` 输出四组视图行（`alipayRows` / `orderAlipayRows` / `registrationRows` / `orderRegistrationRows`），手工匹配先占用再跑原有自动匹配；手工匹配存服务端 PostgreSQL 4 张新表，经 4 个新接口保存/删除并返回重算结果；渲染端重写为 4 个 Tab + 共用匹配抽屉。

**Tech Stack:** TypeScript、React 19、Fastify、PostgreSQL (`pg`)、Vitest + Testing Library、Electron IPC。

**Spec:** `docs/superpowers/specs/2026-12-20-procurement-reconciliation-four-views-design.md`

## Global Constraints

- 匹配顺序固定：手工匹配先占用对应流水/登记行与 1688 订单，自动匹配只在剩余数据上运行。
- 手工支付宝匹配只允许未匹配的**支出**流水；勾选订单 `实付款(元)` 合计 ≠ 流水支出金额时必须填写非空差额原因（前后端都校验）；合计相等时不保存原因（统一存空字符串）。
- 手工采购登记匹配不要求金额相等，不设差额原因。
- 支付宝手工匹配业务键：`账期 + 账号编号 + 账务流水号`；`账务流水号` 为空的行不可手工匹配。采购登记行键为内容指纹（与行顺序无关）。订单键为 `订单编号`。
- 自动匹配沿用现有唯一性口径：`T50060NP(\d+)` 订单号直连、在线支付 `业务类型=在线支付` + 无订单号 + 支出 + 订单付款时间 ±10 秒窗口 + 整单实付精确求和且组合唯一 + 全账号冲突检查、多单号采购登记唯一双射映射。
- 金额内部一律整数分；页面展示元。账期格式 `YYYY-MM`，非法账期 400。
- 所有服务端新增接口需登录守卫（`preHandler: guard`）。
- 不实现指标卡、店铺汇总、异常标签体系、独立未匹配区块、导出、权限角色。
- 旧设计文档 `docs/superpowers/specs/2026-12-20-procurement-reconciliation-design.md` 已废弃，不再对照它实现。
- 数据库迁移当前最高版本是 **3**，本次新迁移版本为 **4**。

## Review Focus

- **编辑手工匹配时旧订单不可选**：修改一条已存在的手工匹配时，其原先占用的订单在当前结果里状态为 `manual` 而非 `unmatched`；服务端校验前必须先排除该目标自身的旧手工匹配再重算，渲染端候选列表也要包含 `manualMatchKey` 指向本条的行，否则「修改匹配」无法改选订单。
- **重采后手工匹配失效**：手工匹配引用的流水、登记行或任一订单在当期数据中消失时，必须忽略该条并计入 `staleManualMatches`，不能抛错、不能半应用。
- **无 `账务流水号` 的支付宝流水**：`flowKey` 会回退为 `账号:row-<行号>`，这类行不能走手工匹配接口（业务键要求非空流水号），UI 不显示【匹配】按钮，接口对空 `transactionNo` 返回 400。
- **全空白采购登记行**：WPS 表尾空行必须忽略，不生成 `registrationRows`；有内容但无有效单号/金额非法的行要生成 `unmatched` 行并带 `unmatchedReason`，且允许手工匹配。
- **手工占用改变批量付款候选**：被手工匹配占用的 1688 订单必须从在线支付批量匹配候选中剔除（含唯一组合/冲突检查），剔除后其他批量付款可能变为唯一可匹配，按现有算法自然得出即可。
- **差额原因与金额比较**：比较的是勾选订单 `实付款(元)`（分）之和与流水支出金额（分）；差额为 0 但用户填了原因时忽略原因；服务端必须重新计算校验，不能信任前端传入的差额。

---

### Task 1: 核心四视图模型与自动匹配

**Files:**
- Modify (rewrite): `src/core/statistics/procurementReconciliation.ts`
- Modify (rewrite): `src/core/statistics/procurementReconciliation.test.ts`

**Interfaces:**
- Consumes: `parseYuanToCents` from `src/core/money.ts`。
- Produces (from `src/core/statistics/procurementReconciliation.ts`):

```ts
export type ReconciliationRawRow = Record<string, string | null>
export interface ReconciliationSourceInput { tableFound: boolean; missingColumns: string[]; rows: ReconciliationRawRow[] }
export interface ReconciliationSourceStatus { tableFound: boolean; rowCount: number; missingColumns: string[] }

export interface ManualAlipayMatch {
  accountId: string
  transactionNo: string
  orderNos: string[]
  differenceReason: string
  createdBy?: string | null
  createdAt?: string
}
export interface ManualRegistrationMatch {
  registrationKey: string
  orderNos: string[]
  createdBy?: string | null
  createdAt?: string
}
export interface ProcurementReconciliationInput {
  period: string
  procurementAlipay: ReconciliationSourceInput
  alibabaOrders: ReconciliationSourceInput
  purchaseRegistration: ReconciliationSourceInput
  manualAlipayMatches?: ManualAlipayMatch[]
  manualRegistrationMatches?: ManualRegistrationMatch[]
}

export type MatchSource = 'auto' | 'manual'

export type AlipayFlowStatus = 'matched' | 'manual' | 'unmatched' | 'cross_month_refund' | 'excluded'
export interface AlipayMatchRow {
  flowKey: string
  accountId: string
  accountName: string
  transactionNo: string | null
  merchantOrderNo: string | null
  occurredAt: string
  direction: 'expense' | 'income'
  amountCents: number
  productName: string | null
  remark: string | null
  businessType: string | null
  status: AlipayFlowStatus
  matchedOrderNos: string[]
  stores: string[]
  differenceReason: string | null
}

export type OrderAlipayStatus = 'matched' | 'manual' | 'unmatched' | 'no_payment'
export interface OrderAlipayFlowRef {
  flowKey: string
  accountId: string
  accountName: string
  transactionNo: string | null
  occurredAt: string
  direction: 'expense' | 'income'
  amountCents: number
}
export interface OrderAlipayMatchRow {
  orderNo: string
  title: string
  paidTime: string | null
  amountCents: number | null
  inAlibaba: boolean
  status: OrderAlipayStatus
  matchSource: MatchSource | null
  manualMatchKey: { accountId: string; transactionNo: string } | null
  flows: OrderAlipayFlowRef[]
  stores: string[]
}

export type RegistrationRowStatus = 'matched' | 'manual' | 'unmatched'
export interface RegistrationMatchRow {
  key: string
  storeName: string
  date: string
  subOrderNo: string
  rawPurchaseNo: string
  purchaseOrderNos: string[]
  purchaseAmountCents: number
  refundAmountCents: number
  rawPurchaseAmount: string | null
  rawRefundAmount: string | null
  status: RegistrationRowStatus
  matchSource: MatchSource | null
  matchedOrderNos: string[]
  unmatchedReason: string | null
}

export type OrderRegistrationStatus = 'matched' | 'manual' | 'unregistered' | 'no_payment'
export interface OrderRegistrationMatchRow {
  orderNo: string
  title: string
  paidTime: string | null
  amountCents: number | null
  inAlibaba: boolean
  status: OrderRegistrationStatus
  matchSource: MatchSource | null
  manualMatchKey: string | null
  stores: string[]
  registeredPurchaseCents: number
  registeredRefundCents: number
}

export interface ProcurementReconciliationResult {
  period: string
  sources: {
    procurementAlipay: ReconciliationSourceStatus
    alibabaOrders: ReconciliationSourceStatus
    purchaseRegistration: ReconciliationSourceStatus
  }
  warnings: string[]
  alipayRows: AlipayMatchRow[]
  orderAlipayRows: OrderAlipayMatchRow[]
  registrationRows: RegistrationMatchRow[]
  orderRegistrationRows: OrderRegistrationMatchRow[]
  staleManualMatches: number
}

export interface RegistrationKeyInput {
  storeName: string
  date: string
  subOrderNo: string
  rawPurchaseNo: string
  rawPurchaseAmount: string | null
  rawRefundAmount: string | null
}
export function registrationRowKey(input: RegistrationKeyInput): string
export function reconcileProcurement(input: ProcurementReconciliationInput): ProcurementReconciliationResult
```

- `registrationRowKey`：`JSON.stringify([storeName, date, subOrderNo, rawPurchaseNo, rawPurchaseAmount ?? '', rawRefundAmount ?? ''].map((s) => s.trim()))`，保证与行顺序、重采集无关。
- 可保留并复用现文件中的 `cell`、`parseMoneyCell`、`parseLocalStamp`、`parseRegistrationAmount`、`parseRegistrationOrderNos`、`subsetSolutionsForTarget`、`hasSolutionContaining`、`sourceStatusAndWarnings`；删除旧类型（`OrderIssueCode`、`OrderReconciliationRow`、`summary`、`storeSummaries`、`pendingRegistrations`、`unmatchedPayments`、`unmatchedIncomes`、`transfers` 等）及旧汇总逻辑。
- 自动匹配规则细节：
  - 支付宝：`T50060NP` 支出/收入直连订单号；`在线支付` 批量付款按旧算法匹配（候选需 `paidTime !== null && amountCents > 0 && !directPaymentsByOrder.has(orderNo)`）；转账 → `excluded`；其他收入（无 `T50060NP` 或订单不在订单全集）→ `cross_month_refund`；其他支出 → `unmatched`；订单直连支出/收入分别得到 `matchedOrderNos`。订单全集 = 1688 导出去重订单 ∪ 被 `T50060NP` 订单号或采购登记单号引用的虚拟订单（`inAlibaba: false`、`amountCents: null`、`title: ''`）。
  - 采购登记：全空白行忽略；无有效单号 → `unmatched` 且 `unmatchedReason: '无有效采购单号'`；金额非法 → `unmatched` 且 `'登记金额无法解析'`；单号 → 自动匹配该订单；多单号组按旧规则（组内每行净额与订单支付宝净额双射唯一）否则全部 `unmatched` 且 `'多单号登记未能唯一匹配'`。
  - 视图行状态：
    - `AlipayMatchRow.status`：手工匹配 → `manual`；自动匹配（有 matchedOrderNos 或订单号直连/唯一批量）→ `matched`；无匹配收入 → `cross_month_refund`；转账 → `excluded`；其余支出 → `unmatched`。`differenceReason` 仅手工匹配流水取记录值，其余 `null`。`stores` 由匹配订单关联的登记行店铺去重排序得到。
    - `OrderAlipayMatchRow.status`：无付款时间或 `amountCents <= 0`（且无任何流水）→ `no_payment`；有流水 → `manual`（任一流水来自手工匹配）或 `matched`；已付款订单无流水 → `unmatched`。`flows` 按 `occurredAt, flowKey` 排序；`stores` 来自登记行。虚拟订单创建后按同样规则判定。
    - `RegistrationMatchRow.status`：`manual` / `matched` / `unmatched`，`matchedOrderNos` 排序去重。
    - `OrderRegistrationMatchRow.status`：无登记行时，已付款订单（`paidTime !== null && amountCents !== null && amountCents > 0`）→ `unregistered`，否则 `no_payment`；有登记行 → `manual`（任一登记行为手工）或 `matched`。`stores` 去重排序，`registeredPurchaseCents`/`registeredRefundCents` 为归属登记行合计。
  - 排序：`alipayRows` 按 `occurredAt` 降序再 `flowKey`；`orderAlipayRows`、`orderRegistrationRows` 按 `paidTime` 降序（空后置）再 `orderNo`；`registrationRows` 按 `date` 降序再 `key`。
  - 本任务 `manualAlipayMatches`/`manualRegistrationMatches` 未传或为空时不产生手工状态；`staleManualMatches` 先返回 0；Task 2 补齐手工逻辑。

- [ ] **Step 1: 写失败测试**（`src/core/statistics/procurementReconciliation.test.ts` 重写，用精简原始行夹具）：
  - 支付宝直连：`T50060NP${O1}` 支出 → `alipayRows` status `matched`、`matchedOrderNos [O1]`、`stores` 来自登记；同订单 `T50060NP${O1}` 收入 → 仍 matched 且 `orderAlipayRows` 的 flows 含 `direction: 'income'`。
  - 在线支付唯一组合成功、金额差 1 分不匹配（status `unmatched`）、时间窗口外不匹配、两个支付宝账号候选冲突不匹配。
  - 无订单号收入 → `cross_month_refund`；`T50060NP` 收入指向当期不存在订单 → `cross_month_refund`；备注含「转账」或 `业务类型: '其它'` 且无订单号无商品名无备注 → `excluded`。
  - 1688 多 SKU 同订单去重：`amountCents` 只取一次、标题去重；无付款时间或实付 0 → `no_payment`；已付款无流水 → `unmatched`。
  - 1688 缺失但被 `T50060NP` 引用 → 虚拟订单 `inAlibaba: false`、`status: 'matched'`。
  - 采购登记：单号直连；多单号组 `66.80/26.00` 唯一映射成功；不唯一时全部 `unmatched` + `'多单号登记未能唯一匹配'`；无有效单号 → `'无有效采购单号'`；金额非法 → `'登记金额无法解析'`；全空白行不产生行；`registrationRowKey` 对相同字段不同空白稳定、对字段顺序无关。
  - 订单→登记视图：已登记订单 `matched`、店铺与登记金额合计正确；已付款未登记 → `unregistered`；未付款 → `no_payment`。
  - 三表缺失：`warnings` 每条表一个，四组视图均为空数组。

- [ ] **Step 2: 运行测试确认失败**：`npx vitest run src/core/statistics/procurementReconciliation.test.ts`，期望因新导出缺失/断言失败。

- [ ] **Step 3: 实现核心模块**：按上面接口与规则重写 `src/core/statistics/procurementReconciliation.ts`（复用已有解析与 subset 函数）。

- [ ] **Step 4: 运行测试确认通过**：`npx vitest run src/core/statistics/procurementReconciliation.test.ts`。

---

### Task 2: 手工匹配应用、失效计数与校验函数

**Files:**
- Modify: `src/core/statistics/procurementReconciliation.ts`
- Modify: `src/core/statistics/procurementReconciliation.test.ts`

**Interfaces:**
- Produces（追加导出）：

```ts
export interface SaveAlipayManualMatchInput {
  period: string
  accountId: string
  transactionNo: string
  orderNos: string[]
  differenceReason?: string
}
export interface RemoveAlipayManualMatchInput {
  period: string
  accountId: string
  transactionNo: string
}
export interface SaveRegistrationManualMatchInput {
  period: string
  registrationKey: string
  orderNos: string[]
}
export interface RemoveRegistrationManualMatchInput {
  period: string
  registrationKey: string
}

export interface AlipayManualMatchCheck {
  ok: boolean
  message?: string
  differenceCents: number
  normalizedReason: string
}
export function checkAlipayManualMatch(
  result: ProcurementReconciliationResult,
  input: { accountId: string; transactionNo: string; orderNos: string[]; differenceReason?: string },
): AlipayManualMatchCheck
export function checkRegistrationManualMatch(
  result: ProcurementReconciliationResult,
  input: { registrationKey: string; orderNos: string[] },
): { ok: boolean; message?: string }
```

- 手工支付宝匹配应用：
  - 合法条件：流水存在于 `alipayRows`（按 `accountId + transactionNo`）、`direction === 'expense'`、`status !== 'excluded'`、`orderNos` 非空、每个 `orderNo` 都在 1688 导出订单中（`inAlibaba === true` 的订单全集成员）。不满足 → 忽略并 `staleManualMatches += 1`。
  - 合法时在自动匹配前占用：目标流水直接得到该组订单（`status: 'manual'`、`matchedOrderNos` = 去重排序的 `orderNos`、`differenceReason` = 记录原因）；对应订单的 `manualMatchKey` = `{accountId, transactionNo}`，并且这些订单不进入 `directPaid`/批量候选（不再被自动匹配到别处）；订单的 `flows` 加入该流水引用（`direction: 'expense'`、`amountCents` = 流水金额）。`orderNo` 不在订单全集的视为失效（计入 stale）。
  - 手工登记匹配应用：合法条件：`registrationKey` 对应一条非空白登记行（自动匹配前）、`orderNos` 非空、每个 `orderNo` 都在 1688 导出订单中（`inAlibaba === true`）。合法时该登记行 `status: 'manual'`、`matchedOrderNos` = 去重排序 orderNos；对应订单 `manualMatchKey = registrationKey`，并占用订单（自动登记匹配不得再把其他登记行匹配到它）；登记行的金额合计进入订单的登记金额合计/店铺。
  - 被手工占用的登记行和订单均不参与后续自动匹配；订单仍是订单全集成员（在 `orderAlipayRows`/`orderRegistrationRows` 中出现）。
- `checkAlipayManualMatch(result, input)`（`result` 为**排除目标自身旧手工匹配后**重算的结果）：
  - `orderNos` 去空白去重，空 → `{ ok: false, message: '请至少选择一张 1688 订单', differenceCents: 0, normalizedReason: '' }`。
  - 找不到 `accountId+transactionNo` 流水、非支出、或 `status !== 'unmatched'` → `ok: false`（消息含「不可匹配」或「已匹配」，如 `该支付宝流水当前不可匹配` / `该流水已匹配，不能重复匹配`）。
  - 任一订单不在 `orderAlipayRows` 或 `status !== 'unmatched'` 或 `inAlibaba !== true` 或 `amountCents === null` 或 `paidTime === null` 或 `amountCents <= 0` → `ok: false, message: '订单 ${orderNo} 不可选（已匹配或无需匹配）'`。
  - `differenceCents = sum(order.amountCents) - flow.amountCents`；`reason = (input.differenceReason ?? '').trim()`；`differenceCents !== 0 && reason === ''` → `ok: false, message: '勾选订单合计与流水金额不一致，请填写差额原因'`；`differenceCents === 0` 时 `normalizedReason` 强制为 `''`；否则返回 `ok: true`。
- `checkRegistrationManualMatch(result, input)`：`orderNos` 去重非空（否则 `请至少选择一张 1688 订单`）；`registrationRows` 中找不到 `key === registrationKey` 或 `status !== 'unmatched'` → `ok:false, message: '该采购登记行当前不可匹配'`；任一订单不在 `orderRegistrationRows` 或 `status !== 'unregistered'` → `ok:false, message: '订单 ${orderNo} 不可选（已登记或无需登记）'`；否则 `ok: true`。

- [ ] **Step 1: 写失败测试**（追加到同一测试文件）：
  - 手工支付宝匹配：未匹配支出选 2 张订单（合计与流水不等）填原因 → 流水 `status: 'manual'`、`matchedOrderNos`、`differenceReason`、`stores` 正确；两张订单 `status: 'manual'`、`matchSource: 'manual'`、`manualMatchKey` 正确、`flows` 含该流水；原自动候选被占用后其他批量付款变化符合预期。
  - 手工匹配与自动匹配互斥：同一订单同时被自动唯一组合选中且被手工占用时，手工优先，该批量付款按剩余候选重算（可能变为未匹配）。
  - 失效计数：手工匹配指向不存在的流水/不存在订单/收入流水/不存在的 `registrationKey` → 忽略且 `staleManualMatches` 精确计数；有效项仍生效。
  - 手工登记匹配：未匹配（含无有效单号）登记行选多张订单 → status manual、订单 `status: 'manual'`、`manualMatchKey`、店铺与金额合计进入订单行；被占用订单不再被自动登记匹配。
  - `checkAlipayManualMatch`：全部分支——成功（差额 0 清空原因 / 差额非 0 带原因）、空订单、流水已匹配、订单已匹配、差额非 0 缺原因、`differenceReason` 全空白拒绝。
  - `checkRegistrationManualMatch`：成功、空订单、登记行已匹配/不存在、订单已登记或 `no_payment` 拒绝。

- [ ] **Step 2: 运行确认失败** → **Step 3: 实现** → **Step 4: 运行确认通过**（同 Task 1 命令）。

---

### Task 3: 数据库迁移与服务端读写/校验层

**Files:**
- Modify: `src/server/db/migrations.ts`（追加 version 4）
- Modify: `src/server/db/migrations.test.ts`
- Modify: `src/server/statistics/procurementReconciliation.ts`
- Create: `src/server/statistics/procurementReconciliation.test.ts`

**Interfaces:**
- Migration version 4 `采购对账手工匹配`：按设计文档 §6 创建 `"手工支付宝匹配"`、`"手工支付宝匹配订单"`、`"手工登记匹配"`、`"手工登记匹配订单"` 4 张表（`"创建人编号" text` 不设外键或引用 `"用户"("编号")` 均可，取 `text` 可空；`"创建时间" timestamptz NOT NULL`）。
- `src/server/statistics/procurementReconciliation.ts` 导出：

```ts
export async function loadProcurementReconciliation(db: PgDb, period: string): Promise<ProcurementReconciliationResult>
export async function saveAlipayManualMatch(
  db: PgDb,
  input: SaveAlipayManualMatchInput,
  userId: string | null,
): Promise<ProcurementReconciliationResult>
export async function removeAlipayManualMatch(
  db: PgDb,
  input: RemoveAlipayManualMatchInput,
): Promise<ProcurementReconciliationResult>
export async function saveRegistrationManualMatch(
  db: PgDb,
  input: SaveRegistrationManualMatchInput,
  userId: string | null,
): Promise<ProcurementReconciliationResult>
export async function removeRegistrationManualMatch(
  db: PgDb,
  input: RemoveRegistrationManualMatchInput,
): Promise<ProcurementReconciliationResult>
```

- 读取：沿用现有 `readDynamicSource`；新增读取手工匹配表（按账期）组装 `ManualAlipayMatch[]`（`orderNos` 从明细表查询分组）与 `ManualRegistrationMatch[]`。
- 保存支付宝匹配（在 `db.withTransaction` 内）：
  1. 校验 `period`（`PERIOD_RE`，否则 `ValidationError('无效的账期 period：...')`）。
  2. 读取三张数据源和当期手工匹配，构造排除目标 `accountId+transactionNo` 后的手工匹配列表，`reconcileProcurement` 得 `base`。
  3. `check = checkAlipayManualMatch(base, input)`；`!check.ok` → `throw new ValidationError(check.message ?? '手工匹配参数无效')`。
  4. `DELETE FROM "手工支付宝匹配" WHERE "账期"=$1 AND "账号编号"=$2 AND "账务流水号"=$3`（明细 ON DELETE CASCADE），插入新匹配（`编号: randomUUID()`、`差额原因: check.normalizedReason`、`创建人编号: userId`、`创建时间: new Date().toISOString()`）及全部明细订单。
  5. 用新手工匹配列表 `reconcileProcurement` 返回最新结果（无需再读库）。
- 保存登记匹配：对称流程，用 `checkRegistrationManualMatch`，写 `"手工登记匹配"` + `"手工登记匹配订单"`，`input.registrationKey` 为空串 → `ValidationError`。
- 删除接口：校验账期后删除对应父行（不存在也不报错），再读取最新手工匹配并 `reconcileProcurement` 返回。
- 注意事务内不要调用会再开事务的辅助函数；`reconcileProcurement` 是纯同步函数。

- [ ] **Step 1: 更新迁移测试为失败状态**：`migrations.test.ts` 期望表名包含 4 张新表、版本 `[1,2,3,4]`、重跑仍 4 条；运行 `npx vitest run src/server/db/migrations.test.ts` 确认失败。
- [ ] **Step 2: 实现迁移 version 4**，运行迁移测试通过。
- [ ] **Step 3: 写服务端层失败测试**（`procurementReconciliation.test.ts`，复用 `createTestPgDb`、`writeCollectionRows`、`addRawFile` 类夹具，测试直接调用上述导出函数）：
  - 读取三表返回四视图（结构断言 `alipayRows/orderAlipayRows/registrationRows/orderRegistrationRows`）。
  - 保存手工支付宝匹配后：返回值与再次 `loadProcurementReconciliation` 都含 `status: 'manual'` 与原因；`手工支付宝匹配` 表持久化且保存人 id 正确；修改匹配（换订单/原因）覆盖旧明细。
  - 差额不为 0 未填原因 → 抛 `ValidationError`；填原因成功；差额为 0 时传入原因被存为空串。
  - 选择已被自动/手工匹配的订单、不存在的流水、非支出流水 → `ValidationError`；**修改自身匹配时原订单重新可选**（先手工匹配成功，再以同一流水改为另一组订单应成功）。
  - 删除手工匹配后恢复自动匹配结果（`loadProcurementReconciliation` 中不再 manual）。
  - 登记手工匹配保存/修改/删除，包含一条无有效单号的未匹配登记行可被手工匹配；选择已登记订单被拒。
- [ ] **Step 4: 实现服务端模块**，运行 `npx vitest run src/server/statistics/procurementReconciliation.test.ts src/server/db/migrations.test.ts` 通过。

---

### Task 4: 服务端 HTTP 接口

**Files:**
- Modify: `src/server/app.ts`
- Modify (rewrite): `src/server/app.procurementReconciliation.test.ts`

**Interfaces:**
- `src/server/app.ts` 在现有 `POST /api/statistics/procurement-reconciliation` 下新增（均在 `guard` 下，body 类型校验失败抛 `HttpError(400, 'BAD_REQUEST', ...)`，服务层错误经 `toServiceHttpError`）：
  - `POST /api/statistics/procurement-reconciliation/alipay-matches` → `saveAlipayManualMatch(opts.db, { period, accountId, transactionNo, orderNos, differenceReason }, request.user?.id ?? null)` 返回 `{ result }`；要求 `period/accountId/transactionNo` 为非空字符串、`orderNos` 为字符串数组（元素非空，去重由 core 处理）、`differenceReason` 缺省或字符串。
  - `POST /api/statistics/procurement-reconciliation/alipay-matches/remove` → `removeAlipayManualMatch(opts.db, { period, accountId, transactionNo })` 返回 `{ result }`。
  - `POST /api/statistics/procurement-reconciliation/registration-matches` → `saveRegistrationManualMatch(opts.db, { period, registrationKey, orderNos }, request.user?.id ?? null)` 返回 `{ result }`。
  - `POST /api/statistics/procurement-reconciliation/registration-matches/remove` → `removeRegistrationManualMatch(opts.db, { period, registrationKey })` 返回 `{ result }`。
- 现有查询接口响应结构直接变为新 `ProcurementReconciliationResult`。

- [ ] **Step 1: 重写 `app.procurementReconciliation.test.ts` 为失败状态**：覆盖
  - 5 个接口未登录均 401；非法账期 400；查询接口 `period` 非字符串/空 400；保存接口缺字段或 `orderNos` 非数组/元素为空字符串 400。
  - 三表缺失时查询返回 200、三条 warnings、四组空数组。
  - 用 `writeCollectionRows` 写入「1688 订单 X1(30 元) + 支付宝未匹配支出 55 元」等夹具：查询视图未匹配；`alipay-matches` 差额 25 未填原因 400；填原因 200 返回 manual 行；`remove` 后恢复 unmatched；保存人写入 `用户` id。
  - 登记手工匹配：无有效单号的登记行通过 `registration-matches` 匹配到未登记订单 200，返回 manual；`remove` 恢复。
  - 查询旧数据版本：`是否当前=false` 的原始文件行不参与（沿用原用例）。
- [ ] **Step 2: 运行确认失败** → **Step 3: 实现路由** → **Step 4: 运行 `npx vitest run src/server/app.procurementReconciliation.test.ts` 通过**。

---

### Task 5: 客户端链路与 IPC 转发

**Files:**
- Modify: `src/shared/serverApi.ts`
- Modify: `src/core/server/client.ts`
- Modify: `src/core/app.ts`
- Modify: `src/shared/api.ts`
- Modify: `src/shared/channels.ts`
- Modify: `src/main/ipc.ts`
- Modify: `src/preload/index.ts`
- Modify: `src/core/server/client.test.ts`、`src/core/app.statistics.test.ts`、`src/main/ipc.test.ts`、`src/renderer/src/App.test.tsx`

**Interfaces:**
- 上述 4 层（`ServerApiClient`、`WorkbenchApp['statistics']`、`WorkbenchApi['statistics']`、preload）统一新增：
  - `saveAlipayManualMatch(input: SaveAlipayManualMatchInput): Promise<ProcurementReconciliationResult>`
  - `removeAlipayManualMatch(input: RemoveAlipayManualMatchInput): Promise<ProcurementReconciliationResult>`
  - `saveRegistrationManualMatch(input: SaveRegistrationManualMatchInput): Promise<ProcurementReconciliationResult>`
  - `removeRegistrationManualMatch(input: RemoveRegistrationManualMatchInput): Promise<ProcurementReconciliationResult>`
  - 请求类型从 `src/core/statistics/procurementReconciliation` 导入；`procurementReconciliation(period)` 签名不变，返回类型为新结果。
- `CHANNELS.statistics` 新增：`saveAlipayManualMatch: 'wb:statistics:saveAlipayManualMatch'`、`removeAlipayManualMatch: 'wb:statistics:removeAlipayManualMatch'`、`saveRegistrationManualMatch: 'wb:statistics:saveRegistrationManualMatch'`、`removeRegistrationManualMatch: 'wb:statistics:removeRegistrationManualMatch'`。
- `core/server/client.ts`：POST 到 Task 4 对应路径，`requestJson<{ result: ProcurementReconciliationResult }>` 后返回 `.result`（或按现有 `requestJson` 行为返回 result 对象）。
- `ipc.ts` 用 `handle(CHANNELS.statistics.xxx, (input) => app.statistics.xxx(input))`；preload 用 `invoke(CHANNELS.statistics.xxx, input)`。

- [ ] **Step 1: 更新/新增失败测试**：
  - `client.test.ts`：4 个新方法请求路径与 body 断言、返回值透传。
  - `app.statistics.test.ts`：fake client 补齐新方法，验证 `app.statistics.xxx` 委托与 `procurementReconciliation` 返回新类型夹具（把旧结果夹具替换为最小新 `ProcurementReconciliationResult`，例如 `{ period, sources, warnings: [], alipayRows: [], orderAlipayRows: [], registrationRows: [], orderRegistrationRows: [], staleManualMatches: 0 }`）。
  - `ipc.test.ts`：`statistics` 方法列表加入 4 个新名；验证通道转发与参数。
  - `App.test.tsx`：`procurementReconciliation` mock 返回最小新结果结构。
- [ ] **Step 2: 实现链路修改**，运行 `npx vitest run src/core/server/client.test.ts src/core/app.statistics.test.ts src/main/ipc.test.ts src/renderer/src/App.test.tsx` 通过。

---

### Task 6: 渲染端四视图页面与匹配抽屉

**Files:**
- Delete: `src/core/statistics/procurementReconciliationView.ts`、`src/core/statistics/procurementReconciliationView.test.ts`
- Create: `src/renderer/src/components/procurement/format.ts`
- Create: `src/renderer/src/components/procurement/MatchDrawer.tsx`
- Create: `src/renderer/src/components/procurement/AlipayMatchView.tsx`
- Create: `src/renderer/src/components/procurement/OrderAlipayView.tsx`
- Create: `src/renderer/src/components/procurement/RegistrationMatchView.tsx`
- Create: `src/renderer/src/components/procurement/OrderRegistrationView.tsx`
- Modify (rewrite): `src/renderer/src/pages/StatisticsPage.tsx`
- Modify: `src/renderer/src/styles.css`
- Modify (rewrite): `src/renderer/src/pages/StatisticsPage.test.tsx`

**Interfaces:**
- `format.ts`：`money(cents: number | null | undefined): string`（元，两位小数，`—` 空值）、`signedMoney(cents)`、`flowDirectionLabel`/状态文案、`errorMessage(err)`。
- `StatisticsPage.tsx`：
  - 保留「财务统计」标题与 `采购对账 / 总账` 二级导航（总账仍显示「总账功能暂未开放」）。
  - 状态：`activeTab: 'procurement' | 'ledger'`、`period`（默认 `lastMonth()`）、`result`、`loading`、`error`、`refreshKey`；`procurementView: 'alipay' | 'orderAlipay' | 'registration' | 'orderRegistration'`（默认 `'alipay'`）。
  - 数据加载逻辑沿用现有 effect；页面调用 `window.workbench.statistics.procurementReconciliation(period)`。
  - 手工匹配动作统一在页面处理并通过 props 传给子视图：保存/删除成功后直接 `setResult(next)`（接口返回完整结果），失败 `setError(errorMessage(err))` 并保留原结果；成功后关闭抽屉。
  - 工具栏：账期 `input[type="month"]`/现有账期选择器、四个视图 Tab（文案：`支付宝匹配 1688 订单`、`1688 匹配支付宝`、`采购登记匹配 1688`、`1688 匹配采购登记`）、刷新按钮。
  - 警告区：`result.warnings` 非空显示每条；`staleManualMatches > 0` 显示 `有 ${n} 条手工匹配因原始数据变化已失效`。
- 四个视图组件 props 统一 `{ rows, onOpenMatch?, onRemoveManualMatch? }` 形式（具体字段名由实现者固定并在组件内导出 props 类型）；所有筛选/搜索为组件内本地状态，使用 `useMemo` 过滤，不重新请求服务端。
- `MatchDrawer.tsx` props：
```ts
export interface MatchDrawerCandidate {
  orderNo: string
  title: string
  paidTime: string | null
  amountCents: number | null
  storeLabels: string[]
}
export interface MatchDrawerProps {
  title: string
  flowAmountCents?: number          // 支付宝匹配时传入流水支出金额
  requireReasonOnDiff: boolean      // 支付宝匹配 true；登记匹配 false
  candidates: MatchDrawerCandidate[]
  initialSelectedOrderNos: string[]
  initialReason?: string
  busy: boolean
  error?: string | null
  onConfirm: (input: { orderNos: string[]; differenceReason: string }) => void
  onClose: () => void
}
```
  - 抽屉显示候选订单表格/列表（复选框多选）、搜索框、已选合计（`sum(amountCents)`）与流水金额（若传入）及差额；`requireReasonOnDiff && diff !== 0` 时显示必填「差额原因」输入框；确认按钮在未选订单、或需填原因但为空、或 `busy` 时禁用；`initialSelectedOrderNos` 回显。
- 视图行为约定：
  - 支付宝视图：状态筛选值 `all | unmatched | matched | cross_month_refund | excluded`（label：全部/未匹配/已匹配/跨月退款/不计入采购）；搜索字段：流水号、商户订单号、商品名称、备注、订单号、店铺；采购支付宝筛选下拉（来自 `alipayRows` 去重 `accountId/accountName`）。未匹配支出且 `transactionNo` 非空显示【匹配】；`status === 'manual'` 显示【修改匹配】【取消匹配】。该视图展示列：发生时间、采购支付宝、收支（方向+金额）、商品名称/备注、商户订单号、账务流水号、匹配状态、匹配到的1688订单、店铺（差额原因在手工行显示）。打开匹配抽屉时候选来自 `orderAlipayRows` 中 `status === 'unmatched'` 或 `manualMatchKey` 等于当前 `{accountId, transactionNo}` 的行（标题/付款时间/实付款/店铺）。
  - 1688→支付宝视图：状态筛选 `all | unmatched | matched | no_payment`（全部/未匹配/已匹配/无需匹配）；搜索订单号/标题/店铺；列：订单编号（`inAlibaba === false` 时显示「1688导出缺失」徽标）、货品标题、订单付款时间、实付款、匹配状态、匹配到的支付宝流水（时间/账号/方向/金额列表）、店铺。无操作按钮。
  - 采购登记视图：状态筛选 `all | unmatched | matched`；搜索店铺/子订单编号/采购单号/订单号；列：店铺、日期、子订单编号、采购单号（原始值，可附拆分单号）、登记采购金额、登记退款金额、匹配状态（未匹配附带 `unmatchedReason`）、匹配到的1688订单、操作。打开抽屉候选来自 `orderRegistrationRows` 中 `status === 'unregistered'` 或 `manualMatchKey === row.key` 的行。
  - 1688→采购登记视图：状态筛选 `all | unregistered | matched | no_payment`（label：全部/待补登记/已登记/无需登记）；搜索订单号/标题/店铺；列：订单编号（含导出缺失徽标）、货品标题、订单付款时间、实付款、登记状态、店铺、登记采购金额、登记退款金额。`unregistered` 行**无【匹配】按钮**并显示提示文案「需人工核验后通知补登记，重新采集采购登记再刷新计算」。
- CSS：新增 `.pr-*` 前缀样式（tabs、表格、状态徽标、抽屉遮罩/面板、金额右对齐等），沿用现有浅色工作台风格；删除旧 `StatisticsPage` 专用的 `.recon-*` 样式（若其他页面未使用）。确认 `grep -rn "recon-" src/renderer` 除新样式外无残留引用。

- [ ] **Step 1: 写失败渲染测试**（重写 `StatisticsPage.test.tsx`，构造最小四视图夹具）：
  - 默认进入采购对账的「支付宝匹配 1688 订单」Tab；四个 Tab 可切换并显示对应列内容；切到总账显示占位。
  - 支付宝视图：展示五种状态文案；筛选「未匹配」只显示未匹配行；账号筛选与搜索生效；跨月退款/不计入行无【匹配】按钮；`transactionNo` 为 null 的未匹配支出无【匹配】按钮。
  - 匹配抽屉：点【匹配】列出 `orderAlipayRows` 中未匹配订单；勾选 2 张后显示勾选合计与差额；差额 ≠ 0 时确认按钮禁用，填差额原因后启用，点击调用 `saveAlipayManualMatch({ period, accountId, transactionNo, orderNos, differenceReason })` 并用返回值刷新列表（manual 行出现【修改匹配】【取消匹配】）；差额为 0 时无需原因可直接确认；【修改匹配】预选原订单且候选包含原订单；【取消匹配】调用 `removeAlipayManualMatch`。
  - 1688→支付宝视图：状态筛选「未匹配」；`inAlibaba: false` 行显示「1688导出缺失」。
  - 采购登记视图：`unmatchedReason` 展示；点击【匹配】候选来自未登记订单，可多选（无差额原因输入），确认调用 `saveRegistrationManualMatch`；取消调用 `removeRegistrationManualMatch`。
  - 1688→采购登记视图：`unregistered` 行显示「待补登记」与提示文案且无【匹配】按钮；筛选生效。
  - 顶部警告条显示 `warnings`；`staleManualMatches: 3` 显示 `有 3 条手工匹配因原始数据变化已失效`；接口失败显示错误与重试；账期切换重新请求。
- [ ] **Step 2: 运行 `npx vitest run src/renderer/src/pages/StatisticsPage.test.tsx` 确认失败。**
- [ ] **Step 3: 实现组件/页面/样式**（删除旧 view 辅助文件及其测试）。
- [ ] **Step 4: 运行 `npx vitest run src/renderer/src/pages/StatisticsPage.test.tsx` 通过。**

---

### Task 7: 全量回归与验证

**Files:**
- 无新增；检查全部改动与遗留引用。

- [ ] **Step 1: 遗留检查**：`grep -rn "OrderReconciliationRow\|OrderIssueCode\|buildProcurementView\|storeSummaries\|pendingRegistrations\|unmatchedPayments\|procurementReconciliationView" src` 应无命中（除废弃文档外）。
- [ ] **Step 2: 类型检查**：`npm run typecheck`，期望退出码 0。
- [ ] **Step 3: 全量测试**：`npm test`，期望所有测试文件通过（PostgreSQL 容器需运行；若 5433 未启动先 `npm run db:up`）。
- [ ] **Step 4: 构建**：`npm run build`，期望退出码 0。
- [ ] **Step 5: 真实数据冒烟**：确认服务端运行最新代码（`npm run server:dev` 不热重载，改完服务端代码需重启），用 2026-11 账期调用查询接口（需登录）或打开桌面端页面，确认四视图有数据、支付宝未匹配支出可打开抽屉勾选未匹配 1688 订单并保存（金额不等时要求原因）、取消后恢复原状态、1688→采购登记存在「待补登记」行且无匹配按钮。将无法在本地验证的点如实写进交付说明。
