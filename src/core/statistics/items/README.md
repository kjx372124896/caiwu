# 统计项 `store-sales-expense`：每店月度销售额与支出

本目录存放统计项实现及口径说明。当前第一条统计项为 `store-sales-expense`（`storeSalesExpense.ts`），经 `items/index.ts` 的 `BUILTIN_STAT_ITEMS` 导出。

## 当前默认口径（待真实样本确认）

以下计算方式是基于当前对聚水潭导出表的理解做出的**默认假设**，尚未经过真实聚水潭样本核对，后续拿到真实样本确认后按需调整：

- **数据范围**：仅读取 `ctx.period` 所对应期间内 `is_current = 1` 的原始文件下的数据集行；被新版本取代的旧文件（`is_current = 0`）以及其他期间的行一律不计入。
  - 订单：`jst_orders` 关联 `raw_files`，条件为 `rf.is_current = 1 AND rf.period = ?`。
  - 售后/退款：`jst_refunds` 关联 `raw_files`，条件为 `rf.is_current = 1 AND rf.period = ?`，仅在参数 `includeRefunds` 为 `true` 时读取（为 `false` 时完全不读退款行，也不产生 `orphan_refund`）。
- **店铺归属（运行时解析，换绑/新增店铺账号无需重采）**：每行数据的 `store_name` 去首尾空格后，与 `ctx.stores` 中各店铺账号 `name.trim()` 精确匹配，得到该行所属的店铺账号。匹配不到任何店铺账号的行不参与任何店铺指标。
  - **未知店铺异常**：读取范围内所有匹配不到店铺账号的店名（去空格后）去重，每个店名输出一条 `unknown_store` 异常：`storeId: null`，`refKey: 店名`，`amountCents: null`，`message: '未找到店铺账号：<店名>'`。即使该店名只有售后行（无订单行）也会产生一条；`includeRefunds = false` 时退款行不读取，仅在订单行中出现的未知店名产生该异常。
- **销售额**（指标 `sales_cents`，标签「销售额」）= Σ 订单 `amount_cents` −（`includeRefunds = true` 时）Σ 已匹配到**同店铺账号当期订单号**的退款 `amount_cents`；`includeRefunds = false` 时不扣减退款，退款按 0 处理。匹配规则为：退款行的店铺账号与其 `order_no` 在该店铺账号当期订单号集合中存在相同订单号。找不到对应订单的退款（孤立退款）不扣减销售额，仅按下方规则输出异常。
- **支出**（指标 `expense_cents`，标签「支出」）= Σ 订单 `expense_cents`。
- **净额**（指标 `net_cents`，标签「净额」）= 销售额 − 支出。
- **指标顺序**：按 `ctx.stores` 顺序为每个店铺账号输出 3 条指标：`sales_cents`（销售额）、`expense_cents`（支出）、`net_cents`（净额）。
- **详情行**（`details`）：`ctx.stores` 中每个店铺一行，字段固定为
  `{ storeId, storeName, orderCount, orderSalesCents, refundCount, refundCents, expenseCents, salesCents, netCents }`。
  其中 `storeId` / `storeName` 取自 `ctx.stores`；`orderCount` 为该店订单条数，`refundCount` / `refundCents` 为计入销售额扣减的已匹配退款条数与金额（`includeRefunds = false` 时为 0）；因此恒有 `salesCents = orderSalesCents − refundCents`、`netCents = salesCents − expenseCents`。
- **异常**：纳入读取范围的退款中，若同一店铺账号内其 `order_no` 在本次读取的订单中找不到对应订单，则输出一条 `orphan_refund` 异常：
  - `storeId` 为店铺账号 id，`refKey` 为 `${storeId}:${orderNo}`，`message` 为 `售后退款未找到对应订单：${orderNo}`；
  - 同一 `(店铺账号 id, orderNo)` 的多条退款合并为一条异常，`amountCents` 为这些退款的合计金额；
  - 未知店铺的退款不产生 `orphan_refund`（其店名已由 `unknown_store` 覆盖）。
- **异常排序**：先按店铺在 `ctx.stores` 中的顺序，再按 `refKey` 字典序；未知店铺（`storeId: null`）的 `unknown_store` 异常排在所有店铺异常之后，彼此按店名排序。

## 暴露的参数

- `includeRefunds: boolean`，默认 `true`。是否将售后退款从销售额中扣减，并读取退款数据、产生孤立退款异常。该参数通过 `paramsSchema`（zod）定义，并登记在 `paramFields`（`{ key: 'includeRefunds', label: '扣减售后退款', kind: 'boolean', default: true }`），会在界面参数区暴露给使用者，并在运行时经 zod 解析后传入 `run`。

## 待确认事项与如何调整

- `amount_cents`、`expense_cents` 与退款 `amount_cents` 的含义（订单实付金额、运费/支出列、退款金额列的正负号与是否应扣减）需对照真实聚水潭「订单报表」「售后退款报表」样本确认。
- 店铺名与店铺账号的匹配目前按去首尾空格后的精确匹配；聚水潭导出中的店铺简称/别名是否需要额外映射需真实样本确认。
- 孤立退款（同店铺账号当期订单中找不到订单号）是否可能来自跨期订单（如 10 月订单 11 月退款）需真实样本确认；当前按当期订单号集合严格匹配。
- 若口径确认后与当前默认假设不同，调整位置：
  1. 数值口径：修改 `storeSalesExpense.ts` 中 `run` 内的 SQL（取数范围/列）、销售额/支出/净额的计算公式与异常规则；
  2. 可配置项：在 `paramsSchema` / `paramFields` 中增加或调整参数，并在 `run` 中读取对应字段（同时更新本说明的「暴露的参数」）；
  3. 详情字段：同步更新 `details.push({...})` 的字段与本说明；
  4. 测试：同步更新 `storeSalesExpense.test.ts` 中的夹具与期望值。
- 改动口径后，请用 `npm test -- src/core/statistics` 与 `npm run typecheck` 验证。
