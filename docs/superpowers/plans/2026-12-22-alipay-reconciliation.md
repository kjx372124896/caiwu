# 财务统计 · 支付宝对账 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. 本仓库约定：用户未要求提交时不要自行 `git commit`。

**Goal:** 财务统计新增「支付宝对账」页面，按账期同时计算店铺支付宝和采购支付宝各账号的期初/期末余额。

**Architecture:** 新增核心纯函数 `reconcileAlipay` 按账号聚合余额；服务端读取两张动态表当期当前版本行并通过新接口返回；渲染端沿用现有统计页链路新增导航标签和双表视图。

**Tech Stack:** TypeScript、React 19、Fastify、PostgreSQL (`pg`)、Vitest + Testing Library、Electron IPC。

**Spec:** `docs/superpowers/specs/2026-12-22-alipay-reconciliation-design.md`

## Global Constraints

- 导航顺序：`采购对账`、`支付宝对账`、`聚水潭对账`、`总账`。
- 数据源：`store-alipay-bill`（店铺支付宝账单）与 `procurement-alipay-bill`（采购支付宝账单）。
- 读取 `原始文件.是否当前 = true` 且 `账期 = period` 的行；`账号编号` 为系统列，`账号名称` 可选。
- 期初余额 = 最早流水的 `账户余额 - 收入 + 支出`；期末余额 = 期初 + 收入合计 - 支出合计；与最后流水余额不一致时警告。
- 金额内部整数分，页面展示元；账号按 `账号编号` 排序。
- 新接口需要登录守卫，非法账期 400。
- 不需要数据库迁移。

## Review Focus

- 发生时间乱序时仍按时间取最早/最晚流水，而不是按行序。
- 支出金额为负数时按绝对值汇总；空金额为 0；非法余额/金额跳过并警告。
- 同一账号多行必须累加，账户余额缺失不能导致整个接口 500。
- 缺表/缺列返回空账号加 warning。
- 多账号时按账号编号排序并分别计算双表。
- 原有采购对账、聚水潭对账、总账功能不受影响。

---

### Task 1: 核心支付宝余额计算

**Files:**
- Create: `src/core/statistics/alipayReconciliation.ts`
- Test: `src/core/statistics/alipayReconciliation.test.ts`

**Interfaces:**
- Consumes: `parseYuanToCents`, `formatCents` from `src/core/money.ts`
- Produces: `reconcileAlipay(input)` and types `AlipaySourceInput`, `AlipayAccountBalanceRow`, `AlipaySourceResult`, `AlipayReconciliationInput`, `AlipayReconciliationResult`

- [ ] **Step 1: 写失败测试**：覆盖余额公式、多行累加、支出负数、乱序时间、多账号排序、可选账号名称缺失、缺表/缺列、非法金额警告、期末与末笔余额不一致警告。
- [ ] **Step 2: 运行测试确认失败**：`npx vitest run src/core/statistics/alipayReconciliation.test.ts`
- [ ] **Step 3: 实现聚合函数**。
- [ ] **Step 4: 运行测试确认通过**。
- [ ] **Step 5: 不提交**（按仓库约定）。

### Task 2: 服务端读取与 HTTP 接口

**Files:**
- Create: `src/server/statistics/alipayReconciliation.ts`
- Test: `src/server/statistics/alipayReconciliation.test.ts`
- Modify: `src/server/app.ts`
- Test: `src/server/app.alipayReconciliation.test.ts`

**Interfaces:**
- Consumes: `reconcileAlipay`; `getCollectionTableMeta`, `quoteIdent`, `createTestPgDb`, `writeCollectionRows`
- Produces: `loadAlipayReconciliation(db, period)`；`POST /api/statistics/alipay-reconciliation`

- [ ] **Step 1: 写服务端读取失败测试**：验证只读当期当前版本、两张表分别返回、缺列上报。
- [ ] **Step 2: 运行测试确认失败**。
- [ ] **Step 3: 实现读取与接口**（鉴权、period 校验）。
- [ ] **Step 4: 写 HTTP 测试**（401、400、200 成功与警告）。
- [ ] **Step 5: 运行相关测试确认通过**。

### Task 3: API / IPC 链路打通

**Files:**
- Modify: `src/shared/serverApi.ts`、`src/shared/api.ts`、`src/shared/channels.ts`、`src/core/server/client.ts`、`src/core/app.ts`、`src/main/ipc.ts`、`src/preload/index.ts`
- Tests: `client.test.ts`、`app.statistics.test.ts`、`ipc.test.ts`

**Interfaces:**
- Produces: `window.workbench.statistics.alipayReconciliation(period: string): Promise<AlipayReconciliationResult>`

- [ ] **Step 1: 写/改失败测试**。
- [ ] **Step 2: 实现各层转发与 channel `wb:statistics:alipayReconciliation`**，IPC channel 数增加到 61。
- [ ] **Step 3: 运行相关测试确认通过**。

### Task 4: 导航与支付宝对账页面

**Files:**
- Create: `src/renderer/src/components/statistics/AlipayReconciliationView.tsx`
- Modify: `src/renderer/src/pages/StatisticsPage.tsx`
- Tests: `StatisticsPage.test.tsx`、`App.test.tsx`

**Interfaces:**
- Consumes: `WorkbenchApi.statistics.alipayReconciliation`
- Produces: 财务统计四项导航；账期工具栏；店铺支付宝与采购支付宝双表

- [ ] **Step 1: 写导航/双表失败测试**：四个 tab、点击支付宝对账请求数据、双表表头、余额展示、账期切换重新请求。
- [ ] **Step 2: 实现视图组件与页面状态**。
- [ ] **Step 3: 更新 App 测试 stub**。
- [ ] **Step 4: 运行相关测试确认通过**。

### Task 5: 全量验证

- [ ] 运行 `npm test`
- [ ] 运行 `npm run typecheck`
- [ ] 汇总结果，不自动 commit。
