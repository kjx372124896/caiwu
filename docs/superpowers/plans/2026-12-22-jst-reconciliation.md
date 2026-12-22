# 财务统计 · 聚水潭对账 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. 本仓库约定：用户未要求提交时不要自行 `git commit`。

**Goal:** 将财务统计导航改为账号管理风格，并新增基于 `聚水潭订单明细` 的聚水潭对账动态表格。

**Architecture:** 新增核心纯函数按店铺+月份聚合并动态生成店铺状态/退款状态列；服务端读取动态表当前版本行并经新 HTTP 接口返回；渲染端通过现有 IPC 链路获取，新增导航标签和表格视图。

**Tech Stack:** TypeScript、React 19、Fastify、PostgreSQL (`pg`)、Vitest + Testing Library、Electron IPC。

**Spec:** `docs/superpowers/specs/2026-12-22-jst-reconciliation-design.md`

## Global Constraints

- 导航标签顺序固定：`采购对账`、`聚水潭对账`、`总账`；未知账期不影响聚水潭对账。
- 聚水潭对账读取 `聚水潭订单明细` 当前原始文件（`是否当前 = true`）的全部账期数据。
- 必需字段：`店铺名称`、`付款日期`、`店铺状态`、`退款状态`、`卖家实收`、`订单退款金额`。
- 月份取 `付款日期` 前 7 位；非法或缺失时回退 `账期`；仍无法确定则为 `未知月份`。
- 空白状态归为 `未填写`；金额用 `parseYuanToCents` 转整数分；空金额按 0；非法金额行跳过并累计警告。
- 状态列按数据首次出现顺序生成；每行缺省状态补 0；行按月份倒序、店铺名称排序。
- 新接口需要登录守卫；金额展示为元。
- 当前数据库迁移最高版本为 4，本功能不需要数据库迁移。

## Review Focus

- 付款日期为空或非法时月份回退到账期，不能丢弃数据。
- 某店铺某月没有某个状态时，该状态列应补 0，表格列不错位。
- 非法金额行应跳过并给警告，不能导致整个接口 500。
- 动态表缺表或缺列时返回空行与明确 warning，而不是崩溃。
- 原有采购对账、总账功能不受导航改造影响。

---

### Task 1: 核心聚水潭对账聚合

**Files:**
- Create: `src/core/statistics/jstReconciliation.ts`
- Test: `src/core/statistics/jstReconciliation.test.ts`

**Interfaces:**
- Consumes: `parseYuanToCents` from `src/core/money.ts`
- Produces:

```ts
export type JstReconciliationRawRow = Record<string, string | null>
export interface JstReconciliationSourceInput {
  tableFound: boolean
  missingColumns: string[]
  rows: JstReconciliationRawRow[]
}
export interface JstReconciliationSourceStatus {
  tableFound: boolean
  rowCount: number
  missingColumns: string[]
}
export interface JstReconciliationRow {
  storeName: string
  month: string
  sellerReceiptByStoreStatusCents: Record<string, number>
  orderRefundByRefundStatusCents: Record<string, number>
}
export interface JstReconciliationResult {
  source: JstReconciliationSourceStatus
  warnings: string[]
  storeStatuses: string[]
  refundStatuses: string[]
  rows: JstReconciliationRow[]
}
export function reconcileJstOrders(source: JstReconciliationSourceInput): JstReconciliationResult
```

- [ ] **Step 1: 写失败测试**：覆盖多变体状态列、同店跨月、缺省状态补 0、月份回退账期、空白状态归为 `未填写`、空金额为 0、非法金额跳过并警告、缺表/缺列 warning。
- [ ] **Step 2: 运行测试确认失败**：`npx vitest run src/core/statistics/jstReconciliation.test.ts`
- [ ] **Step 3: 实现聚合函数**：按店铺+月份维护累加器，预扫描状态首次出现顺序与金额解析。
- [ ] **Step 4: 运行测试确认通过**：同上。
- [ ] **Step 5: 不提交**（按仓库约定）。

### Task 2: 服务端读取与 HTTP 接口

**Files:**
- Create: `src/server/statistics/jstReconciliation.ts`
- Test: `src/server/statistics/jstReconciliation.test.ts`
- Modify: `src/server/app.ts`
- Test: `src/server/app.jstReconciliation.test.ts`

**Interfaces:**
- Consumes: `reconcileJstOrders` from Task 1; `getCollectionTableMeta`, `quoteIdent`, `createTestPgDb`, `writeCollectionRows`
- Produces: `loadJstReconciliation(db: PgDb): Promise<JstReconciliationResult>`；`POST /api/statistics/jst-reconciliation`

- [ ] **Step 1: 写服务端读取失败测试**：验证只读当前原始文件、跨账期合并、缺列上报。
- [ ] **Step 2: 运行测试确认失败**。
- [ ] **Step 3: 实现 `loadJstReconciliation` 并注册登录守卫接口**：查询动态表当前行并调用核心聚合。
- [ ] **Step 4: 写 HTTP 鉴权与成功响应测试**。
- [ ] **Step 5: 运行相关测试确认通过**。

### Task 3: API / IPC 链路打通

**Files:**
- Modify: `src/core/statistics` consumers:
  - `src/shared/serverApi.ts`
  - `src/shared/api.ts`
  - `src/shared/channels.ts`
  - `src/core/server/client.ts`
  - `src/core/app.ts`
  - `src/main/ipc.ts`
  - `src/preload/index.ts`
- Tests: 对应 `client.test.ts`、`core/app.statistics.test.ts`、`main/ipc.test.ts`

**Interfaces:**
- Produces: `window.workbench.statistics.jstReconciliation(): Promise<JstReconciliationResult>`

- [ ] **Step 1: 写/改失败测试**：client 请求 URL、app 透传、IPC 调用。
- [ ] **Step 2: 实现各层转发与 channel `wb:statistics:jstReconciliation`**。
- [ ] **Step 3: 运行相关测试确认通过**。

### Task 4: 导航改造与聚水潭对账视图

**Files:**
- Create: `src/renderer/src/components/statistics/JstReconciliationView.tsx`
- Modify: `src/renderer/src/pages/StatisticsPage.tsx`
- Modify: `src/renderer/src/styles.css`
- Tests:
  - `src/renderer/src/pages/StatisticsPage.test.tsx`
  - `src/renderer/src/App.test.tsx`
  - optional component test: `src/renderer/src/components/statistics/JstReconciliationView.test.tsx`

**Interfaces:**
- Consumes: `WorkbenchApi.statistics.jstReconciliation`
- Produces: 财务统计导航三项；聚水潭对账表格与搜索

- [ ] **Step 1: 写导航失败测试**：三个 `category-tab`、默认采购对账、点击切到聚水潭对账并请求数据。
- [ ] **Step 2: 实现 `category-nav` 风格导航与独立加载状态**。
- [ ] **Step 3: 写动态表格失败测试**：动态状态列、金额展示、搜索过滤、warning 显示。
- [ ] **Step 4: 实现 `JstReconciliationView` 与样式**。
- [ ] **Step 5: 更新 App 测试 stub**。
- [ ] **Step 6: 运行相关测试确认通过**。

### Task 5: 全量验证

- [ ] 运行 `npm test`
- [ ] 运行 `npm run typecheck`
- [ ] 汇总结果，不自动 commit。
