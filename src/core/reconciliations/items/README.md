# 对账项 `store-sales-expense`：每店月度销售额与支出

本目录存放对账项实现及口径说明。当前第一条对账项为 `store-sales-expense`（`storeSalesExpense.ts`）。

## 当前默认口径（待真实样本确认）

以下计算方式是基于当前对聚水潭导出表的理解做出的**默认假设**，尚未经过真实聚水潭样本核对，后续拿到真实样本确认后按需调整：

- **数据范围**：仅读取所对期间（`ctx.period`）内 `is_current = 1` 的原始文件；被新版本取代的旧文件（`is_current = 0`）以及其他期间的文件一律不计入。
  - 订单：`jst_orders` 关联 `raw_files`，条件为 `source = 'jst_order' AND is_current = 1 AND period = ?`。
  - 售后/退款：`jst_refunds` 关联 `raw_files`，条件为 `source = 'jst_refund' AND is_current = 1 AND period = ?`，仅在参数 `includeRefunds` 为 `true` 时读取。
- **销售额**（指标 `sales_cents`，标签「销售额」）= Σ 订单 `amount_cents` −（`includeRefunds = true` 时）Σ 已匹配到**同店订单**的退款 `amount_cents`；`includeRefunds = false` 时不扣减退款，退款按 0 处理。找不到对应订单的退款（孤立退款）不扣减销售额，仅按下方规则输出异常。
- **支出**（指标 `expense_cents`，标签「支出」）= Σ 订单 `expense_cents`。
- **净额**（指标 `net_cents`，标签「净额」）= 销售额 − 支出。
- **详情行**（`details`）：`ctx.stores` 中每个店铺一行，字段固定为
  `{ storeId, storeName, orderCount, orderSalesCents, refundCount, refundCents, expenseCents, salesCents, netCents }`。
  其中 `orderCount` 为该店订单条数，`refundCount` / `refundCents` 为计入销售额扣减的已匹配退款条数与金额（`includeRefunds = false` 时为 0）；因此恒有 `salesCents = orderSalesCents − refundCents`、`netCents = salesCents − expenseCents`。
- **异常**：纳入读取范围的退款中，若同一店铺（`store_id`）内其 `order_no` 在本次读取的订单中找不到对应订单，则输出一条 `orphan_refund` 异常：
  - `refKey` 为 `${storeId}:${orderNo}`，`message` 为 `售后退款未找到对应订单：${orderNo}`；
  - 同一 `(storeId, orderNo)` 的多条退款合并为一条异常，`amountCents` 为这些退款的合计金额；
  - 异常顺序按 `ctx.stores` 中的店铺顺序、再按 `orderNo` 排序。
- **输入文件追溯**（`inputRawFileIds`）：本次实际读取到的全部 current 原始文件 id（去重），即订单原始文件 + 退款原始文件；`includeRefunds = false` 时不包含退款原始文件。

## 暴露的参数

- `includeRefunds: boolean`，默认 `true`。是否将售后退款从销售额中扣减，并在结果中读取退款文件、产生孤立退款异常。该参数通过 `paramsSchema`（zod）定义，会在界面参数区暴露给使用者，并在运行对账时经 zod 解析后传入 `run`。

## 待确认事项与如何调整

- `amount_cents`、`expense_cents` 与退款 `amount_cents` 的含义（订单实付金额、运费/支出列、退款金额列的正负号与是否应扣减）需对照真实聚水潭「订单报表」「售后退款报表」样本确认。
- 若口径确认后与当前默认假设不同，调整位置：
  1. 数值口径：修改 `storeSalesExpense.ts` 中 `run` 内的 SQL（取数范围/列）、销售额/支出/净额的计算公式与异常规则；
  2. 可配置项：在 `paramsSchema` 中增加或调整参数，并在 `run` 中读取对应字段（同时更新本说明的「暴露的参数」）；
  3. 详情字段：同步更新 `details.push({...})` 的字段与本说明；
  4. 测试：同步更新 `storeSalesExpense.test.ts` 中的夹具与期望值。
- 改动口径后，请用 `npm test -- src/core/reconciliations/items` 与 `npm run typecheck` 验证。
