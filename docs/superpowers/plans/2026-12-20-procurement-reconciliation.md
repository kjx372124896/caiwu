# 财务统计 · 采购对账 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 重做财务统计页顶部导航并实现「采购对账」：以采购支付宝账单为基准，联合阿里巴巴订单明细和 WPS 采购登记明细，按采购支付宝账号隔离、严格唯一匹配，展示汇总、店铺汇总、订单明细、待确认登记和未匹配流水；「总账」仅占位。

**Architecture:** 新写一个不依赖数据库的纯对账函数处理三张表的规范化行；服务端新增只读加载器按动态列元数据读取当期当前版本行并调用纯函数，通过新 HTTP 接口返回；桌面端沿用现有 `ServerApiClient → WorkbenchApp → IPC → preload` 链路转发；前端新增纯视图筛选模块 `buildProcurementView`，重写 `StatisticsPage` 为专用采购对账界面。旧统计项后端/接口保留不动。

**Tech Stack:** TypeScript、React 19、Vitest + Testing Library、Fastify、PostgreSQL (`pg`)、Electron IPC、Zod（现有依赖，无新增依赖）。

**Spec:** `docs/superpowers/specs/2026-12-20-procurement-reconciliation-design.md`

## Global Constraints

- 金额一律用整数“分”计算与存储，界面用 `formatCents` 格式化为 `¥x.xx`。
- 匹配不得跨采购支付宝账号猜测；批量付款必须同时满足：时间差在 ±10 秒内、使用整张订单完整 `实付款(元)` 求和、金额完全相等（分）、在**全部采购支付宝账号**范围内组合唯一且无冲突；否则整笔列为未匹配，不拆分（例如 284.24 不可拆出 268.00）。
- 支付宝账号以 `账号编号` 隔离，`账号名称` 仅用于显示；缺 `账号名称` 列/值为空时显示 `账号 <账号编号>`。
- 阿里巴巴订单按 `订单编号` 去重；已付款 = 有 `订单付款时间` 且 `实付款(元) > 0`；退款只认支付宝 `T50060NP<订单号>` 收入流水，不靠订单状态推断。
- 少登记 = 支付宝已确认付款且采购登记中没有任何行引用该订单；被无法唯一映射的多单号登记组引用的订单只报 `registration_pending`。
- 采购金额/退款差异只在支付宝已确认付款后比较；跨月退款不生成订单行，只进未匹配退款；往来转账不论收支方向都不计入付款/退款/净支出。
- 页面顶部二级导航固定为「采购对账」「总账」；总账显示「总账功能暂未开放」；默认账期为上月；界面文案使用简体中文。
- 旧统计项相关 API、SQLite 表和测试保留；不新增数据库迁移，不修改三张表的采集/导入逻辑。
- 不创建 git commit，除非用户明确要求。

## Review Focus

- **多账号同时间同金额候选冲突**：两个采购支付宝账号在同一时间窗都能匹配同一组 1688 订单时，必须全部判为未匹配，不能先到先得。由 Task 1 `does not guess when two accounts can match the same payment` 测试固定。
- **时间窗取整边界与多秒批次**：付款时间横跨相邻 1～2 秒时仍可唯一匹配，窗口外（>10 秒）订单不得参与。由 Task 1 的相邻秒成功用例与窗口外候选用例固定。
- **多单号登记唯一映射失败**：`A // B` 行无法一一对应时，两张订单都不能被算作已登记或重复计入金额。由 Task 1 多单号唯一/不唯一用例和 Task 4 视图筛选用例固定。
- **动态表物理列名与原始表头不同 / 旧版本原始文件**：加载器必须通过元数据映射列并只读 `是否当前=true` 的当期行，缺表/缺列返回警告而不是 500。由 Task 2 加载器与路由测试固定。
- **多采购支付宝筛选下的指标联动与去重**：多账号付款订单在单账号筛选下出现并计数，在“全部”只计一次；无确认付款账号的订单只在“全部”出现；按店铺筛选时未匹配流水隐藏。由 Task 4 视图测试和 Task 5 页面交互测试固定。

---

## File Structure

- Create: `src/core/statistics/procurementReconciliation.ts` — 纯类型与对账算法。
- Create: `src/core/statistics/procurementReconciliation.test.ts` — 算法单测。
- Create: `src/core/statistics/procurementReconciliationView.ts` — 前端账号/店铺/状态/关键词筛选与指标重算纯函数。
- Create: `src/core/statistics/procurementReconciliationView.test.ts` — 视图纯函数单测。
- Create: `src/server/statistics/procurementReconciliation.ts` — 读取三张动态表并调用纯函数。
- Create: `src/server/app.procurementReconciliation.test.ts` — 加载器与 HTTP 路由测试。
- Modify: `src/server/app.ts` — 注册新接口。
- Modify: `src/shared/serverApi.ts`、`src/core/server/client.ts`、`src/core/app.ts`、`src/shared/api.ts`、`src/shared/channels.ts`、`src/main/ipc.ts`、`src/preload/index.ts` — 桌面端转发链路。
- Modify: `src/core/server/client.test.ts`、`src/core/app.statistics.test.ts`、`src/main/ipc.test.ts` — 转发测试与 fake client 补齐。
- Rewrite: `src/renderer/src/pages/StatisticsPage.tsx`、`src/renderer/src/pages/StatisticsPage.test.tsx` — 专用采购对账页面与测试。
- Modify: `src/renderer/src/styles.css`、`src/renderer/src/App.test.tsx` — 页面样式与 App 测试 stub/断言。

---

### Task 1: 核心对账纯函数与类型

**Files:**
- Create: `src/core/statistics/procurementReconciliation.ts`
- Test: `src/core/statistics/procurementReconciliation.test.ts`

**Interfaces:**
- Consumes: 无。
- Produces（后续任务依赖，名称必须一致）:

```ts
export type ReconciliationRawRow = Record<string, string | null>
export interface ReconciliationSourceInput {
  tableFound: boolean
  missingColumns: string[]
  rows: ReconciliationRawRow[]
}
export interface ProcurementReconciliationInput {
  period: string
  procurementAlipay: ReconciliationSourceInput
  alibabaOrders: ReconciliationSourceInput
  purchaseRegistration: ReconciliationSourceInput
}
export interface ReconciliationSourceStatus {
  tableFound: boolean
  rowCount: number
  missingColumns: string[]
}
export type OrderIssueCode =
  | 'missing_registration' | 'purchase_diff' | 'refund_diff'
  | 'alibaba_missing' | 'alibaba_diff' | 'alipay_payment_unmatched'
  | 'registration_pending' | 'multi_account_payment' | 'multi_store_registration'
export type OrderStatus = 'consistent' | 'abnormal' | 'unpaid' | 'zero_paid'
export interface OrderIssue { code: OrderIssueCode; message: string; amountCents?: number }
export interface AlipayAccountRef { accountId: string; accountName: string }
export interface OrderAlipayTransaction {
  flowKey: string
  accountId: string
  accountName: string
  flowNo: string | null
  occurredAt: string
  kind: 'payment' | 'refund' | 'batch_payment'
  amountCents: number
  wholeAmountCents: number
  productName: string | null
  remark: string | null
  businessType: string | null
  merchantOrderNo: string | null
}
export interface RegistrationDetailRow {
  storeName: string
  date: string
  subOrderNo: string
  rawPurchaseNo: string
  purchaseOrderNos: string[]
  purchaseAmountCents: number
  refundAmountCents: number
  assignment: 'direct' | 'multi_order_unique'
  rawPurchaseAmount: string | null
  rawRefundAmount: string | null
}
export interface PendingRegistrationRow {
  storeName: string
  date: string
  subOrderNo: string
  rawPurchaseNo: string
  purchaseOrderNos: string[]
  rawPurchaseAmount: string | null
  rawRefundAmount: string | null
  reason: 'missing_order_no' | 'invalid_amount' | 'multi_order_unresolved'
  relatedOrderNos: string[]
}
export interface OrderReconciliationRow {
  orderNo: string
  title: string
  stores: string[]
  paidTime: string | null
  alibabaStatus: string | null
  inAlibaba: boolean
  alibabaAmountCents: number | null
  alipayPaidCents: number
  alipayRefundCents: number
  alipayNetCents: number
  registeredPurchaseCents: number
  registeredRefundCents: number
  registeredNetCents: number
  netDiffCents: number
  paymentAccountIds: string[]
  registrationRowCount: number
  status: OrderStatus
  issues: OrderIssue[]
  transactions: OrderAlipayTransaction[]
  registrationRows: RegistrationDetailRow[]
}
export interface AlipayFlowRow {
  flowKey: string
  accountId: string
  accountName: string
  flowNo: string | null
  businessNo: string | null
  merchantOrderNo: string | null
  occurredAt: string
  incomeCents: number
  expenseCents: number
  businessType: string | null
  productName: string | null
  remark: string | null
}
export type UnmatchedPaymentReason =
  | 'missing_alibaba_source' | 'no_candidates' | 'no_exact_subset'
  | 'ambiguous_subset' | 'conflict' | 'other_expense'
export interface UnmatchedPaymentFlow {
  flow: AlipayFlowRow
  reason: UnmatchedPaymentReason
  reasonText: string
  candidateOrders: Array<{ orderNo: string; amountCents: number; paidTime: string | null }>
  exactSubsetCount: number
}
export interface UnmatchedIncomeFlow { flow: AlipayFlowRow; reasonText: string }
export interface ReconciliationAccountSummary {
  accountId: string
  accountName: string
  paymentCount: number
  paymentCents: number
  refundCount: number
  refundCents: number
  netCents: number
}
export interface StoreReconciliationSummary {
  storeName: string
  registeredOrderCount: number
  alipayPaidCents: number
  alipayRefundCents: number
  alipayNetCents: number
  registeredPurchaseCents: number
  registeredRefundCents: number
  registeredNetCents: number
  netDiffCents: number
  abnormalOrderCount: number
  multiStoreOrderCount: number
}
export interface UnregisteredSummary { missingOrderCount: number; alipayNetCents: number }
export interface ProcurementReconciliationSummary {
  alipayPaymentCount: number
  alipayPaymentCents: number
  alipayRefundCount: number
  alipayRefundCents: number
  alipayNetCents: number
  allocatedPaymentCents: number
  unallocatedPaymentCents: number
  allocatedRefundCents: number
  unallocatedRefundCents: number
  alibabaOrderCount: number
  alibabaPaidOrderCount: number
  alibabaPaidCents: number
  alibabaDiffCents: number
  registeredNetCents: number
  registeredOrderCount: number
  registeredNetDiffCents: number
  abnormalOrderCount: number
  issueCounts: Record<OrderIssueCode, number>
  pendingRegistrationCount: number
  pendingRegistrationPurchaseCents: number
  pendingRegistrationRefundCents: number
}
export interface ProcurementReconciliationResult {
  period: string
  sources: {
    procurementAlipay: ReconciliationSourceStatus
    alibabaOrders: ReconciliationSourceStatus
    purchaseRegistration: ReconciliationSourceStatus
  }
  warnings: string[]
  accounts: ReconciliationAccountSummary[]
  summary: ProcurementReconciliationSummary
  orders: OrderReconciliationRow[]
  storeSummaries: StoreReconciliationSummary[]
  unregisteredSummary: UnregisteredSummary
  pendingRegistrations: PendingRegistrationRow[]
  unmatchedPayments: UnmatchedPaymentFlow[]
  unmatchedIncomes: UnmatchedIncomeFlow[]
  transfers: AlipayFlowRow[]
}
export function reconcileProcurement(input: ProcurementReconciliationInput): ProcurementReconciliationResult
```

- [ ] **Step 1: Write failing tests in `procurementReconciliation.test.ts`**

Use compact row-builder helpers (`alipayRow`, `alibabaRow`, `wpsRow`) with all columns defaulted. Write these tests with exact expectations:

1. `deduplicates Alibaba SKU rows and matches direct Alipay payment/refund`: two Alibaba rows for `A100` (16.50, paidTime `2026-11-01 10:00:05`, different titles); Alipay account `acc-1` name `采购一`: direct expense `T50060NPA100` 16.50 + income `T50060NPA100` 5.00; WPS row store `店1` order `A100` purchase `16.5` refund `4`. Assert 1 order; `alibabaAmountCents=1650`; `alipayPaidCents=1650`; `alipayRefundCents=500`; `registeredNetCents=1250`; `netDiffCents=100`; issues exactly `['refund_diff']`; status `'abnormal'`; title contains one distinct title only.
2. `matches one online payment to multiple orders across adjacent seconds only when exact subset is unique`: account `acc-1` online payment `2026-11-02 10:27:59` expense `-100.06`; Alibaba `B1` 72.62 paid `10:28:01`, `B2` 27.44 paid `10:28:02`, `B3` 99.00 paid `10:27:40` (outside ±10s). Assert `B1/B2` each have `paymentAccountIds=['acc-1']`, `alipayPaidCents` 7262/2744, `B3` has 0 and issue `alipay_payment_unmatched`; `unmatchedPayments=[]`; `summary.allocatedPaymentCents=10006`.
3. `leaves an online payment unmatched when amount differs (284.24 vs 268.00)`: online payment `2026-11-12 09:21:07` `-284.24`; Alibaba `C1` 268.00 paid `09:21:09`. Assert `C1.alipayPaidCents=0`, issues `['alipay_payment_unmatched']`, `unmatchedPayments[0].reason='no_exact_subset'`, `exactSubsetCount=0`, `candidateOrders=[{orderNo:'C1',amountCents:26800,paidTime:'2026-11-12 09:21:09'}]`, `summary.allocatedPaymentCents=0`, `summary.unallocatedPaymentCents=28424`.
4. `does not guess when two accounts can match the same payment`: accounts `acc-1`/`acc-2` both have online payment `2026-11-03 10:00:00` `-50.00`; Alibaba `D1` 50.00 paid `10:00:02`. Assert both payments in `unmatchedPayments` with reason `'conflict'`; `D1.alipayPaidCents=0`; no assigned payment account.
5. `reports ambiguous subsets when multiple order combinations sum to the same amount`: one online payment `2026-11-04 10:00:00` `-30.00`; orders `E1=10.00`, `E2=10.00`, `E3=20.00` all paid `10:00:02`. Assert unmatched reason `'ambiguous_subset'`, `exactSubsetCount=2`.
6. `classifies cross-month refund, non-T50060NP income and transfers`: account `acc-1`: income `T50060NPOLD999` 10.80; incomes merchant `110906001` 268.00 and `110906002` 16.24; income 2000.00 remark `转账`; expense `T50060NPF1` 8.80 with no WPS row. Assert `summary.alipayRefundCents=29504`, `alipayPaymentCents=880`, `transfers.length=1`, `unmatchedIncomes.length=3`, `orders.length=1` (only `F1`), `summary.allocatedRefundCents=0`, `summary.unallocatedRefundCents=29504`, `F1.issues` contains `missing_registration`.
7. `assigns multi-order WPS rows only via unique one-to-one net match`: orders `G1` net 66.80 and `G2` net 26.00 (direct payments); two WPS rows raw `采购单号='G1 // G2'`, purchase amounts `66.8` and `26`. Assert both `registrationRows[0].assignment='multi_order_unique'`, `pendingRegistrations=[]`, both `status='consistent'`. Then same input with both WPS amounts `30`: assert `pendingRegistrations.length=2` reason `'multi_order_unresolved'`, both orders have `registration_pending`, neither has `missing_registration`, `registeredPurchaseCents=0`.
8. `handles blank/invalid WPS rows as pending and WPS-only orders as Alibaba missing without amount diff`: WPS row blank `采购单号`/blank amounts → pending reason `'missing_order_no'`; WPS row order `H2` amount `abc` → pending reason `'invalid_amount'`; WPS row order `H1` amount `172` with no Alibaba/Alipay → order `H1` issues exactly `['alibaba_missing']`, `registeredNetCents=17200`, no `purchase_diff`.
9. `treats Alibaba unpaid and zero-paid orders as non-exclusions`: Alibaba `I1` status `交易关闭`, no paidTime, `实付款(元)='37.5'`; Alibaba `I2` status `交易成功`, paidTime `2026-11-05 10:00:00`, amount `0`. Assert statuses `'unpaid'` and `'zero_paid'`, both issues `[]`, `summary.alibabaPaidOrderCount=0`, `alibabaPaidCents=0`, no `missing_registration`.
10. `flags multi-account payments and multi-store registration`: direct payments for `J1` from `acc-1` and `acc-2` → issue `multi_account_payment`, `paymentAccountIds` sorted `['acc-1','acc-2']`; WPS rows for `J2` in stores `店A`/`店B` with matching amounts → issue `multi_store_registration`.
11. `reports Alibaba amount mismatch and missing/invalid source warnings`: direct payment 20.00 for `K1` while Alibaba amount 18.00 → `alibaba_diff`; missing tables with `tableFound=false` produce `warnings` containing each table name and empty metrics without throwing.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run src/core/statistics/procurementReconciliation.test.ts`
Expected: FAIL because module/function does not exist.

- [ ] **Step 3: Implement `reconcileProcurement` in `src/core/statistics/procurementReconciliation.ts`**

Implementation decisions fixed by the spec:
- Parse money with local strict parser to cents (strip commas/¥/spaces, allow optional leading `-`, max 2 decimals; invalid => null). Normalize times `YYYY-MM-DD HH:mm:ss` by replacing `T` with space and trimming `.000Z`/timezone tail if present.
- Alipay classification order: order-linked (`^T50060NP(\d+)$`) expense/income; online payment (业务类型 `在线支付`, expense >0, no linked order) -> batch matcher; transfer (`备注` includes `转账`, or businessType `其它` with no merchantOrder/product/remark); other income/expense -> unmatched.
- Batch matcher: collect all unclaimed positive-amount Alibaba orders in window `[paymentTime - 10s, paymentTime + 10s]`; enumerate exact-cent subsets with pruning and stop after finding 2 solutions; first compute per-payment solutions globally across all accounts; accept a payment only if it has exactly 1 solution and none of its orders appears in any other online payment's solutions. Mark failures with the first applicable reason (`missing_alibaba_source`, `no_candidates`, `no_exact_subset`, `ambiguous_subset`, `conflict`).
- Direct order-linked payments/refunds attach to orders from any account; add `multi_account_payment` when payment account IDs > 1. Order-linked refunds for orders not otherwise in the union are not added to `orders`; push to `unmatchedIncomes`.
- WPS rows: split order numbers by non-digit separators keeping digit tokens length ≥ 6; invalid amount (non-empty unparseable) or no order number -> pending. For multi-order groups (same sorted order set), only assign if each row's net equals exactly one referenced order's confirmed Alipay net, one-to-one and all rows/orders covered; otherwise pending `multi_order_unresolved` and add `registration_pending` to referenced existing orders; don't mark those orders `missing_registration`.
- Order union = Alibaba unique orders ∪ orders with confirmed Alipay payment ∪ valid WPS order numbers. Build issues in deterministic order, compute summaries/store summaries using spec §5.6.
- `sources` status uses `tableFound`, `rows.length`, `missingColumns`; warnings for missing table / missing columns / zero rows (wording includes table Chinese name: `采购支付宝账单` / `阿里巴巴订单明细` / `采购登记明细`).
- Return deterministic ordering: orders sorted by `paidTime` desc then `orderNo`; unmatched flows by `occurredAt` desc; stores sorted by name; accounts sorted by `accountId`.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run src/core/statistics/procurementReconciliation.test.ts` and `npm run typecheck`
Expected: all PASS.

---

### Task 2: 服务端动态表加载器与路由

**Files:**
- Create: `src/server/statistics/procurementReconciliation.ts`
- Modify: `src/server/app.ts`
- Test: `src/server/app.procurementReconciliation.test.ts`

**Interfaces:**
- Consumes: `reconcileProcurement`, `ProcurementReconciliationResult`, `ReconciliationSourceInput` from Task 1; existing `PgDb`, `quoteIdent`, `getCollectionTableMeta`, `HttpError`, `ValidationError`.
- Produces:
  - `loadProcurementReconciliation(db: PgDb, period: string): Promise<ProcurementReconciliationResult>`
  - HTTP `POST /api/statistics/procurement-reconciliation` body `{ period: string }`, response `{ result: ProcurementReconciliationResult }`.

- [ ] **Step 1: Write failing tests in `src/server/app.procurementReconciliation.test.ts`**

Use `createTestPgDb()`, `createAuthService(...).ensureAdmin`, `createServer`, `writeCollectionRows`, temp `dataDir`. Cover:
1. 未登录请求返回 401；非法 `period`（如 `2026-13`、空）返回 400。
2. 缺三张表时登录后请求 `2026-11` 返回 200，`result.sources` 三表 `tableFound=false`，`warnings.length >= 3`，空指标为 0。
3. 写入 `原始文件`（当前版本）和 `writeCollectionRows` 三张表小样本（含多 SKU 阿里巴巴、两个采购支付宝账号、登记多单号唯一行），请求返回订单去重结果与账号隔离匹配；再插入一条 `是否当前=false` 的同账期旧版本原始文件及不同金额行，断言结果不受旧版本影响。
4. 动态物理列映射：手工建一张 `采购登记明细` 动态表和元数据，使某一必需列（如 `登记采购金额`）的 `物理列名` 与 `原始表头` 不同（如 `列1`），断言加载器仍读取到正确金额。
5. 缺少必需列（例如元数据列中删掉 `商户订单号`）：不抛 500，`sources.procurementAlipay.missingColumns` 包含该列且 `warnings` 提示。
6. 没有 `账号名称` 列的采购支付宝表：结果 `accounts[0].accountName` 回退为 `账号 <账号编号>`。

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/server/app.procurementReconciliation.test.ts`
Expected: FAIL (route/module missing).

- [ ] **Step 3: Implement loader and route**

Loader:
- Validate `period` with `/^\d{4}-(0[1-9]|1[0-2])$/`, else throw `ValidationError`.
- For each table call `getCollectionTableMeta(db, itemId)`. Item/table names: `procurement-alipay-bill` / `采购支付宝账单`; `alibaba-orders` / `阿里巴巴订单明细`; `wps-purchase-registration` / `采购登记明细`.
- Required logical columns: alipay `['账务流水号','业务流水号','商户订单号','商品名称','发生时间','收入金额（+元）','支出金额（-元）','业务类型','备注']` plus system `账号编号`; optional `账号名称`. alibaba `['订单编号','实付款(元)','订单状态','订单付款时间']`; optional `货品标题`. registration `['店铺','日期','子订单编号','采购单号','登记采购金额','登记退款金额']`.
- If meta absent: `{ tableFound:false, missingColumns:[], rows:[] }`. If any required column not in meta (`原始表头`), return tableFound true with missingColumns and no rows. Otherwise build parameterized `SELECT` joining `"原始文件" rf ON rf."编号" = t."原始文件编号"` where `rf."是否当前" = true AND t."账期" = $1`, selecting each required/optional mapped `物理列名` aliased to original header (system columns as `"账号编号"`); optional missing column selects `NULL AS "账号名称"`/`"货品标题"`.
- Route in `app.ts`: `app.post('/api/statistics/procurement-reconciliation', { preHandler: guard }, ...)` validate `typeof body.period === 'string'`, call loader inside try/catch -> `toServiceHttpError`, return `{ result }`. Invalid period via loader becomes 400; non-string/missing period route throws `HttpError(400,'BAD_REQUEST','缺少账期')`.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run src/server/app.procurementReconciliation.test.ts` and `npm run typecheck`
Expected: PASS.

---

### Task 3: 桌面端 API / 客户端 / IPC 转发链路

**Files:**
- Modify: `src/shared/serverApi.ts`, `src/core/server/client.ts`, `src/core/app.ts`, `src/shared/api.ts`, `src/shared/channels.ts`, `src/main/ipc.ts`, `src/preload/index.ts`
- Modify tests: `src/core/server/client.test.ts`, `src/core/app.statistics.test.ts`, `src/main/ipc.test.ts`

**Interfaces:**
- Consumes: `ProcurementReconciliationResult` from Task 1.
- Produces:
  - `ServerApiClient.procurementReconciliation(period: string): Promise<ProcurementReconciliationResult>`
  - `WorkbenchApp.statistics.procurementReconciliation(period: string): Promise<ProcurementReconciliationResult>`
  - `WorkbenchApi.statistics.procurementReconciliation(period: string): Promise<ProcurementReconciliationResult>`
  - `CHANNELS.statistics.procurementReconciliation = 'wb:statistics:procurementReconciliation'`

- [ ] **Step 1: Write failing tests**

- `client.test.ts`: `procurementReconciliation('2026-11')` POSTs JSON `{ period: '2026-11' }` with auth header to `/api/statistics/procurement-reconciliation`, unwraps `result`.
- `core/app.statistics.test.ts`: fake client's `procurementReconciliation` called with period and result returned; add the new method to `fakeClient()` default stub.
- `ipc.test.ts`: add `procurementReconciliation` to `EXPECTED_TREE.statistics` and channel count becomes 55; add forwarding assertion calling `CHANNELS.statistics.procurementReconciliation` with `'2026-11'`; add new method to the fake server client factory object.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run src/core/server/client.test.ts src/core/app.statistics.test.ts src/main/ipc.test.ts`
Expected: FAIL due to missing types/methods/channel.

- [ ] **Step 3: Implement all seven files**

Add type-only import and method; `WorkbenchApp` forwards `getServerClient().procurementReconciliation(period)`; `channels.ts` adds leaf; `ipc.ts` handle forwards to `app.statistics.procurementReconciliation(period)`; `preload/index.ts` invoke forwards `(period) => invoke(CHANNELS.statistics.procurementReconciliation, period)`. Keep existing statistics methods untouched.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run src/core/server/client.test.ts src/core/app.statistics.test.ts src/main/ipc.test.ts` and `npm run typecheck`
Expected: PASS.

---

### Task 4: 前端筛选与指标重算纯函数

**Files:**
- Create: `src/core/statistics/procurementReconciliationView.ts`
- Test: `src/core/statistics/procurementReconciliationView.test.ts`

**Interfaces:**
- Consumes: `ProcurementReconciliationResult`, `OrderReconciliationRow`, etc. from Task 1.
- Produces:

```ts
export type ProcurementStatusFilter =
  | 'all' | 'abnormal' | 'missing_registration' | 'amount_diff' | 'refund_diff'
  | 'alibaba_missing' | 'alipay_payment_unmatched' | 'registration_pending'
  | 'consistent' | 'unpaid'
export interface ProcurementViewFilter {
  accountId: string // '' = 全部
  storeName: string // '' = 全部
  status: ProcurementStatusFilter
  keyword: string
}
export interface ProcurementViewResult {
  scopedOrderCount: number
  orders: OrderReconciliationRow[]
  summary: ProcurementReconciliationSummary
  storeSummaries: StoreReconciliationSummary[]
  unregisteredSummary: UnregisteredSummary
  pendingRegistrations: PendingRegistrationRow[]
  unmatchedPayments: UnmatchedPaymentFlow[]
  unmatchedIncomes: UnmatchedIncomeFlow[]
  transfers: AlipayFlowRow[]
}
export function buildProcurementView(
  result: ProcurementReconciliationResult,
  filter: ProcurementViewFilter,
): ProcurementViewResult
```

- [ ] **Step 1: Write failing tests in `procurementReconciliationView.test.ts`**

Construct a result fixture with: accounts `acc-1`/`acc-2`; orders — `O1` paid by `acc-1` store `店A` consistent; `O2` missing registration paid by `acc-1`; `O3` paid by both `acc-1`+`acc-2` with `multi_account_payment` registered in `店B`; `O4` WPS-only in `店B` with `alibaba_missing` and no payment account; `O5` paid by `acc-2` registered in `店A` and `店B`. Unmatched payment for `acc-2`, transfer for `acc-1`, pending WPS rows for `店A`/`店B`. Assert:
- 全部/全部：orders 5, metrics equal `result.summary`, all unmatched/transfers/pending present.
- `accountId='acc-1'`：orders = O1,O2,O3; O4 excluded; O3 counted; summary payment/refund totals come from `result.accounts` for `acc-1`, allocated sums from O1–O3, unmatched flows only `acc-1` transfer, pending empty; `O3` also appears under `acc-2` so single-account counts may exceed all.
- `storeName='店A'`：orders = O1,O3,O5 (multi-store included); unmatched and pending filtered to 店A only; unregisteredSummary hidden (0); storeSummaries only 店A; summary totals computed from scoped orders; multi-store order's alipay amount not double-counted into 店A and 店B store rows.
- `accountId='acc-1'` + `storeName='店B'`：intersection = O3,O5(not acc1? O5 acc2 so only O3) → `[O3]`.
- `status='missing_registration'` or `'amount_diff'` or `'consistent'` or `'unpaid'` filters only `orders`, not `summary`/`storeSummaries`; `amount_diff` matches `purchase_diff` or `alibaba_diff`; `unpaid` matches `unpaid` or `zero_paid`.
- `keyword` matches orderNo/stores/title case-insensitively; summary unaffected.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/core/statistics/procurementReconciliationView.test.ts`
Expected: FAIL (module missing).

- [ ] **Step 3: Implement `buildProcurementView`**

Follow spec §5.7 exactly. Recompute:
- `scopedOrders` = result.orders filtered by account (`paymentAccountIds.includes(accountId)` when set) and store (`registrationRows.some(r => r.storeName === storeName)` when set).
- Flows: store filter hides `unmatchedPayments/unmatchedIncomes/transfers`; else account filter filters by `accountId`. Pending: empty when account filter set; else filter by storeName.
- Summary totals: all/all copy `result.summary`'s alipay totals; account-only use matching `result.accounts` entry for alipay payment/refund totals/counts; store filter computes alipay payment/refund amounts from scoped orders and distinct contributing transaction `flowKey`s. Always recompute allocated/unallocated, Alibaba metrics, registered metrics, abnormal counts, issue counts, pending counts from scoped scopes/pending rows.
- Store summaries: rebuild per store from scoped orders' assigned `registrationRows`; registered amounts per store from that store's rows; alipay paid/refund/net only added when the order's distinct stores length is 1; multi-store orders increment `multiStoreOrderCount`; abnormal count only single-store orders with issues. If store filter set, keep only selected store.
- Unregistered: only when store filter empty; count scoped orders with `missing_registration` and sum their `alipayNetCents`.
- Order list: apply status + keyword after metrics computed.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run src/core/statistics/procurementReconciliationView.test.ts` and `npm run typecheck`
Expected: PASS.

---

### Task 5: 财务统计页重做（采购对账 / 总账占位）

**Files:**
- Rewrite: `src/renderer/src/pages/StatisticsPage.tsx`
- Rewrite: `src/renderer/src/pages/StatisticsPage.test.tsx`
- Modify: `src/renderer/src/styles.css`
- Modify: `src/renderer/src/App.test.tsx`

**Interfaces:**
- Consumes: `WorkbenchApi.statistics.procurementReconciliation(period)` (Task 3), `buildProcurementView` + `ProcurementStatusFilter` (Task 4), types from Task 1, `MonthPicker`, `lastMonth`, `formatCents`.
- Produces: default-export `StatisticsPage(): JSX.Element`; 页面顶部导航按钮 `采购对账`/`总账`，总账占位文案 `总账功能暂未开放`。

- [ ] **Step 1: Write failing page tests in `StatisticsPage.test.tsx`**

Stub `window.workbench.statistics.procurementReconciliation` and `window.workbench.events.onUnauthorized`. Fixture result includes 2 accounts, 3 orders (少登记 with expanded 支付宝流水, 金额差异 with 采购登记明细, 一致), 1 store, 1 pending registration, 1 unmatched payment with candidate, 1 unmatched income, 1 transfer, warnings. Tests:
1. 初始渲染：标题「财务统计」；按钮「采购对账」处于选中（`aria-pressed="true"` 或 tab selected）；调用新 API 且参数为 `lastMonth()`；六个指标卡标签 `支付宝付款合计`/`支付宝退款合计`/`支付宝净支出`/`1688订单实付`/`采购登记净额`/`异常订单` 显示（含 `¥` 金额）；点击「总账」显示 `总账功能暂未开放`，再点「采购对账」回到对账内容。
2. 数据源警告显示在 `role="alert"` 或警告区；空结果/缺表显示 `暂无采购对账数据`；API 抛错显示错误横幅与 `重试` 按钮。
3. 切换账期：用 `pickPeriod('账期', '2026-10')`，断言 API 再次以 `'2026-10'` 调用且旧结果清空/重新加载。
4. 筛选与搜索：选择采购支付宝账号、店铺、状态下拉与输入搜索关键词后，订单表行数/内容变化，指标卡随账号/店铺变化；状态/搜索不改变指标卡。断言列头包含 `1688 订单号`、`店铺`、`支付宝实付`、`支付宝退款`、`支付宝净额`、`1688 实付`、`登记采购`、`登记退款`、`登记净额`、`净额差异`。
5. 行展开：点击 `展开` 按钮（`aria-expanded` 切换）显示该订单「支付宝流水」与「采购登记明细」内容；批量付款流水显示整笔金额与归属金额/账号。
6. 分页：生成 51 条订单，默认显示 50 行/`第 1 / 2 页`，点击 `下一页` 显示第 2 页 1 行；`上一页` 可用。
7. 独立区域：`待确认采购登记` 显示原因与原始金额；`未匹配支付宝付款` 显示原因及候选订单摘要但不显示为已匹配；`未匹配退款/收入` 与折叠的 `不计入采购的流水` 可展开查看。
8. 修改 `App.test.tsx` stub 添加 `procurementReconciliation` 返回一个空结果（三表 tableFound=false），把旧断言 `暂无统计结果，请先采集数据后运行统计` 改为 `暂无采购对账数据`（或页面实际空态文案，保持一致）。

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run src/renderer/src/pages/StatisticsPage.test.tsx src/renderer/src/App.test.tsx`
Expected: FAIL with old page/missing API method.

- [ ] **Step 3: Implement page and styles**

Structure:
- `StatisticsPage` state: `activeTab: 'procurement' | 'ledger'` default `'procurement'`; `period` default `lastMonth()`; `result`/`loading`/`error`; `accountId`/`storeName`/`status` (`ProcurementStatusFilter='all'`)/`keyword`; `page` default 1; `expandedOrderNo` set; `transfersOpen` boolean.
- `useEffect` on `period` + refresh nonce calls `window.workbench.statistics.procurementReconciliation(period)` with stale-request guard; clear old result before new load; reset page to 1; error shows `.error-banner` role alert + `重试` button calling refresh.
- Top: `<h2>财务统计</h2>`, tab buttons `采购对账`/`总账` with `aria-pressed`. Ledger tab renders heading `总账`? Keep only placeholder text `总账功能暂未开放` with `role="status"` maybe.
- Procurement toolbar: label `账期` + `MonthPicker id="statistics-period"`; label `采购支付宝` select options `全部` + accounts `accountName`; label `店铺` select from registration store names (derive from orders registrationRows + storeSummaries + pending rows, sorted); label `状态` select with options: `全部` / `有异常` / `少登记` / `金额差异` / `退款差异` / `1688漏单` / `未匹配支付宝` / `登记待确认` / `一致` / `未付款/0元`; search input label `搜索` placeholder `订单号 / 店铺 / 商品`; button `刷新`.
- Use `useMemo(() => buildProcurementView(result, {accountId, storeName, status, keyword}), [...])`; reset page to 1 when account/store/status/keyword changes. Paginate `view.orders` 50 per page.
- Render warning banner list when `result.warnings.length>0`.
- Metric cards with `aria-label` or heading/term + value; use `formatCents` with `¥`. Subtexts per spec: Alibaba diff (`与支付宝已归属付款差 ¥...`), registered diff, issue counts.
- Store summary table with columns per spec + final row `未登记（无店铺归属）` showing `unregisteredSummary`.
- Order table: columns `状态`、`1688 订单号`、`店铺`、`付款时间`、`1688 状态`、`支付宝实付`、`支付宝退款`、`支付宝净额`、`1688 实付`、`登记采购`、`登记退款`、`登记净额`、`净额差异`、`操作`; status cell shows main status label (`一致`/`未付款`/`0 元订单`/`异常`) + issue badges; expand button `展开`/`收起` with `aria-expanded` and `aria-label={`展开订单 ${orderNo}`}`. Expanded row shows two sub-sections `支付宝流水` table (账号/时间/流水号/类型/金额/说明) and `采购登记明细` table (店铺/日期/子订单编号/原始采购单号/采购金额/退款金额); batch payment shows `整笔 ¥X，归属本单 ¥Y`.
- Pending registrations section table (店铺/日期/子订单编号/原始采购单号/原始金额/原因); reasons Chinese: `缺少采购单号`, `金额格式错误`, `多单号无法唯一归属`.
- Unmatched payments table (账号/时间/流水号/金额/原因/候选订单) with reason Chinese mapping and candidate list `订单号 ¥金额 付款时间`; unmatched incomes table; transfers `<details>` summary `不计入采购的流水（N 笔）` table.
- Empty state when result null/orders 0 and no sources: `暂无采购对账数据`; when filtered orders 0: `当前筛选条件下没有订单`.
- Styles in `styles.css`: `.finance-tabs`/`.finance-tab.active`, `.recon-toolbar`, `.recon-warnings`, `.metric-grid`/`.metric-card`, `.badge` variants, `.recon-order-table` numeric right align + tabular-nums, `.recon-expanded` grid, `.recon-section`, responsive stacking; keep existing light palette.

- [ ] **Step 4: Run page tests, App test, typecheck**

Run: `npx vitest run src/renderer/src/pages/StatisticsPage.test.tsx src/renderer/src/App.test.tsx` and `npm run typecheck`
Expected: PASS.

---

### Task 6: 全量验证与真实数据抽查

- [ ] **Step 1: Run full verification**

Run: `npm test`
Expected: all test files PASS (including existing tests).
Run: `npm run typecheck`
Expected: PASS with no TS errors.
Run: `npm run build`
Expected: electron-vite build completes successfully.

- [ ] **Step 2: Smoke-test against local PostgreSQL 2026-11 data**

Run a one-off `npx tsx` script (not committed) that connects to `postgres://workbench:workbench@localhost:5433/workbench` with schema `工作台` using `createPgPool/createPgDb` and calls `loadProcurementReconciliation(db, '2026-11')`. Confirm and record output:
- `summary.alipayPaymentCents === 934629`, `alipayRefundCents === 255606`, `alipayNetCents === 679023`;
- `unmatchedPayments` has exactly 1 paid batch: amount 28424 at `2026-11-12 09:21:07`, reason `no_exact_subset`, candidate `5127603230113145110` 26800; order `5127603230113145110` has `alipayPaidCents === 0` and issue `alipay_payment_unmatched`;
- multi-order WPS orders `5127443715030135928` / `5127442275496190302` have `registeredPurchaseCents` 6680 / 2600 and `multi_order_unique` rows;
- `pendingRegistrations.length === 1` (blank purchase no row);
- cross-month refunds are not in `orders` (`orders.length === 392` = 391 张阿里巴巴订单 + 1 张仅采购登记订单 `5127429099702002826`) and appear in `unmatchedIncomes`;
- `transfers.length === 4` totaling 800000 cents, excluded from summary totals;
- `summary.alibabaPaidOrderCount === 369`, `alibabaPaidCents === 933005`, `allocatedPaymentCents === 906205`, `alibabaDiffCents === -26800`.

If any assertion fails, diagnose using systematic debugging before changing code; do not weaken algorithm to match data.

- [ ] **Step 3: Review the final diff**

Run: `git status --short` and `git diff --stat`
Expected: changes only in plan/spec files and planned source/test/style files; `data/` remains untracked and untouched. No commit created.
