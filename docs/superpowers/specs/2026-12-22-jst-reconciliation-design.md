# 财务统计 · 聚水潭对账与导航改造设计

> **架构说明（2026-12-22 单机版迁移后）**：项目现已改为纯单机 Electron 桌面端 + 本机 SQLite（`node:sqlite`），渲染进程通过 preload 暴露的 IPC 直接调用主进程，不再有独立服务端、PostgreSQL、HTTP 接口、登录页/会话或登录守卫。本文档写于迁移之前，文中出现的 Fastify、PostgreSQL、`/api/...` HTTP 接口、服务端、登录守卫、`src/server/**` 等均属**历史设计背景**，仅供追溯；当前架构与实现请以 `docs/superpowers/specs/2026-12-22-sqlite-standalone-architecture-design.md` 为准。

日期：2026-12-22
状态：已确认

## 1. 目标

财务统计页的导航改为与账号管理一致的横向导航栏，并新增「聚水潭对账」：

- 导航顺序：`采购对账`、`聚水潭对账`、`总账`。
- 聚水潭对账直接基于服务端动态表 `聚水潭订单明细`（采集项 `jst-orders`）当前原始文件的数据计算。
- 列表字段：`店铺名称`、`月份`、按 `店铺状态` 分组的 `卖家实收` 金额列、按 `退款状态` 分组的 `订单退款金额` 列。
- 状态列动态生成：数据里出现多少种状态，就生成多少列。

成功标准：打开财务统计·聚水潭对账可以看到按店铺和月份汇总的表格，金额与聚水潭订单明细当前数据一致，切换账期不影响聚水潭对账（它展示全部月份）。

## 2. 非目标

- 不提供导出、手工调整、按账期筛选。
- 不修改聚水潭订单明细的采集与导出字段配置。
- 不改变采购对账与总账的现有行为。

## 3. 方案选择

> 注（历史设计）：本节的服务端 / HTTP 接口 / 登录守卫描述已于 2026-12-22 单机版迁移中废弃；当前由 Electron 主进程直接读写本机 SQLite 并通过 IPC 提供同等能力。

| 方案 | 说明 | 结论 |
| --- | --- | --- |
| A. 服务端读动态表 + 核心纯函数聚合 | 新增 `/api/statistics/jst-reconciliation`；服务端读取当前原始文件对应行，核心模块按店铺+月份动态聚合状态列 | **采用**：与采购对账一致，计算可单元测试，列随数据动态变化 |
| B. 新增通用统计项 `StatItem` 走 `/api/statistics/compute` | 复用统计项机制 | 放弃：现有统计结果模型不支持动态二维列，前端还要二次转换 |
| C. 服务端 SQL 动态透视 | 直接在 PostgreSQL 中 `crosstab` 生成列 | 放弃：状态值动态且需要中文列名，SQL 复杂且难测试 |

## 4. 数据口径

必需字段：`店铺名称`、`付款日期`、`店铺状态`、`退款状态`、`卖家实收`、`订单退款金额`。

- 读取范围：动态表 `聚水潭订单明细` 中 `原始文件.是否当前 = true` 的全部账期数据。
- 行粒度：聚水潭导出的一行（子订单行）参与一次汇总，不做订单去重。
- 月份：取 `付款日期` 的 `YYYY-MM`；付款日期缺失或非法时回退到该行的 `账期`；仍无法确定时归为 `未知月份`。
- 分组：按 `店铺名称 + 月份` 分组。
- `卖家实收` 按 `店铺状态` 归入对应状态列。
- `订单退款金额` 按 `退款状态` 归入对应状态列。
- 空白状态归为 `未填写`。
- 金额用 `parseYuanToCents` 转为整数分；空金额按 0 处理；非法金额行跳过并计入警告数。
- 状态列顺序：按数据首次出现的顺序；缺失状态的行在该列补 0。
- 行顺序：月份倒序，再按店铺名称排序。

返回结构：

```ts
interface JstReconciliationResult {
  source: { tableFound: boolean; rowCount: number; missingColumns: string[] }
  warnings: string[]
  storeStatuses: string[]
  refundStatuses: string[]
  rows: Array<{
    storeName: string
    month: string
    sellerReceiptByStoreStatusCents: Record<string, number>
    orderRefundByRefundStatusCents: Record<string, number>
  }>
}
```

## 5. UI 与接口

> 注（历史设计）：本节的服务端 / HTTP 接口 / 登录守卫描述已于 2026-12-22 单机版迁移中废弃；当前由 Electron 主进程直接读写本机 SQLite 并通过 IPC 提供同等能力。

- `StatisticsPage` 顶部替换为 `category-nav` / `category-tab` 风格的三项导航，保留选中态与 `aria-current="page"`。
- 聚水潭对账视图：工具栏提供店铺/月份关键字搜索与刷新；表格动态表头，金额按元显示。
- 警告条展示服务端 warnings（缺表、缺列、非法金额数量）。
- 新接口 `POST /api/statistics/jst-reconciliation`，登录守卫，无请求参数。
- 渲染链路沿用采购对账：`serverApi` → `client` → `core/app` → IPC channel → `preload` → `shared/api`。
- 测试覆盖：核心聚合（动态列、月份回退、空值、非法金额）、服务端读取当前版本与缺列、HTTP 接口鉴权、渲染页导航与动态表格。
