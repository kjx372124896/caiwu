# 财务统计 · 支付宝对账设计

> **架构说明（2026-12-22 单机版迁移后）**：项目现已改为纯单机 Electron 桌面端 + 本机 SQLite（`node:sqlite`），渲染进程通过 preload 暴露的 IPC 直接调用主进程，不再有独立服务端、PostgreSQL、HTTP 接口、登录页/会话或登录守卫。本文档写于迁移之前，文中出现的 Fastify、PostgreSQL、`/api/...` HTTP 接口、服务端、登录守卫、`src/server/**` 等均属**历史设计背景**，仅供追溯；当前架构与实现请以 `docs/superpowers/specs/2026-12-22-sqlite-standalone-architecture-design.md` 为准。

日期：2026-12-22
状态：已确认

## 1. 目标

财务统计导航新增「支付宝对账」，按账期同时计算并展示店铺支付宝与采购支付宝每个账号的期初余额、收入合计、支出合计和期末余额。

导航顺序：`采购对账`、`支付宝对账`、`聚水潭对账`、`总账`。

成功标准：选择账期后，页面同时出现「店铺支付宝」和「采购支付宝」两张表，金额与支付宝账单数据一致；余额异常或数据缺失时有明确提示。

## 2. 非目标

- 不修改支付宝账单导入、账号映射与原始文件逻辑。
- 不做流水明细列表、导出、按账号筛选或跨账期趋势。
- 不改变采购对账、聚水潭对账、总账现有行为。

## 3. 方案选择

> 注（历史设计）：本节的服务端 / HTTP 接口 / 登录守卫描述已于 2026-12-22 单机版迁移中废弃；当前由 Electron 主进程直接读写本机 SQLite 并通过 IPC 提供同等能力。

| 方案 | 说明 | 结论 |
| --- | --- | --- |
| A. 新增专用服务端接口 + 纯函数聚合 | `POST /api/statistics/alipay-reconciliation` 读取两张动态表当前版本当期数据，核心纯函数按账号计算余额 | **采用**：与现有采购/聚水潭对账一致，计算可单测 |
| B. 复用 `StatItem` 统计项机制 | 新增统计项走 `/api/statistics/compute` | 放弃：结果模型是通用指标，页面仍需二次转换，且需要店铺账号列表参数 |
| C. 前端直接查询动态表计算 | 渲染端拿原始行后计算 | 放弃：逻辑分散在 UI，难测试且暴露原始数据查询 |

## 4. 数据口径

数据源：

- 店铺支付宝：采集项 `store-alipay-bill`，表名 `店铺支付宝账单`。
- 采购支付宝：采集项 `procurement-alipay-bill`，表名 `采购支付宝账单`。

必需列：`账号编号`、`发生时间`、`收入金额（+元）`、`支出金额（-元）`、`账户余额（元）`。
可选列：`账号名称`。

读取范围：动态表中 `原始文件.是否当前 = true` 且 `账期 = period` 的数据；`账号编号` 为系统列。

计算规则：

- 金额统一转为整数分；收入、支出取绝对值，空值按 0；`账户余额（元）` 为空或非法时跳过该行并记录警告。
- 同一 `账号编号` 的行归为一组，按 `发生时间` 升序排序（时间非法时保留原始行序并警告）。
- 账号名取 `账号名称` 首个非空值，缺失时显示 `账号 <账号编号>`。
- 期初余额 = 最早一笔流水的 `账户余额 - 收入 + 支出`。
- 收入合计 = 所有行收入之和；支出合计 = 所有行支出之和。
- 期末余额 = 期初余额 + 收入合计 - 支出合计。
- 最后流水余额 = 最晚一笔流水的 `账户余额`；若与期末余额不一致，产生警告并在页面提示。
- 账号按 `账号编号` 升序排列。

返回结构：

```ts
interface AlipayAccountBalanceRow {
  accountId: string
  accountName: string
  openingBalanceCents: number
  totalIncomeCents: number
  totalExpenseCents: number
  closingBalanceCents: number
  lastRecordedBalanceCents: number
  balanceDifferenceCents: number
  rowCount: number
}

interface AlipaySourceReconciliationResult {
  tableFound: boolean
  rowCount: number
  missingColumns: string[]
  warnings: string[]
  accounts: AlipayAccountBalanceRow[]
}

interface AlipayReconciliationResult {
  period: string
  store: AlipaySourceReconciliationResult
  procurement: AlipaySourceReconciliationResult
}
```

## 5. 接口与页面

> 注（历史设计）：本节的服务端 / HTTP 接口 / 登录守卫描述已于 2026-12-22 单机版迁移中废弃；当前由 Electron 主进程直接读写本机 SQLite 并通过 IPC 提供同等能力。

- 接口：`POST /api/statistics/alipay-reconciliation`，请求体 `{ period }`，账期格式 `YYYY-MM`，需要登录守卫；非法账期返回 400。
- 页面：账期选择器（默认上月）+ 刷新；下方两张卡片「店铺支付宝」「采购支付宝」。
- 表格列：`支付宝账号`、`期初余额`、`收入合计`、`支出合计`、`期末余额`。
- 数据源缺失/缺列、非法金额、余额不一致均以警告条展示。
- 链路沿用现有统计页：`serverApi` → `client` → `core/app` → IPC → `preload` → `shared/api`。
- 测试覆盖：核心余额公式与异常、服务端当期当前版本读取、HTTP 鉴权与参数、页面导航与双表展示。
