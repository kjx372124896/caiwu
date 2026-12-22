# 统计项 `store-sales-expense`：每店月度销售额与支出

本目录存放统计项实现及口径说明。`store-sales-expense`（`storeSalesExpense.ts`）经 `items/index.ts` 的 `BUILTIN_STAT_ITEMS` 导出，
在本地 SQLite 中基于动态数据表 `聚水潭订单明细` 计算，结果由统计运行器写入本机 `statistics_runs` / `statistics_results` / `statistics_exceptions`。

## 数据来源

- 读取动态数据表 `聚水潭订单明细`（`采集项编号 = 'jst-orders'`）关联 `原始文件`：
  条件 `rf."是否当前" = true AND rf."账期" = 当前统计账期`。旧版本原始文件与其他账期的行不计入。
- 数据表或所需列尚未创建时，本次统计计算返回错误，由桌面端记录一条失败运行。错误信息分别为
  `数据表「聚水潭订单明细」尚未创建，请先采集聚水潭订单明细` 和 `数据表「聚水潭订单明细」缺少列：<原始表头>`。

## 参数（统计绑定参数，默认值见 `paramFields` / `paramsSchema`）

| 参数 key | 标签 | 默认值 | 含义 |
| --- | --- | --- | --- |
| `storeColumn` | 店铺列 | `店铺名称` | 匹配店铺账号的列 |
| `orderNoColumn` | 订单号列 | `内部订单号` | 订单号列（用于订单数去重与异常定位） |
| `salesColumn` | 销售额列 | `卖家实收` | 计入销售额的金额列 |
| `expenseColumn` | 支出列 | 空字符串 | 计入支出的金额列；留空表示支出恒为 0 |

运行时用本机 `采集数据表列` 把上述原始表头解析成物理列名。

## 计算口径

- **店铺归属**：店铺列的值去首尾空格后，与桌面端传入的 `stores[].name.trim()` 精确匹配；匹配不到的行不计入任何店铺指标，
  店名去重后每个输出一条 `unknown_store` 异常：`storeId: null`，`refKey: 店名`，`amountCents: null`，`message: 未找到店铺账号：<店名>`。
- **金额解析**：使用 `money.ts` 的 `parseYuanToCents`（支持 `¥/￥`、千分位、负号）；空值/null 按 0；无法解析时跳过该行并输出
  `invalid_amount` 异常：`storeId` 为已匹配店铺编号，`refKey` 为数据行 `行序号`，`amountCents: null`，
  `message: 金额格式错误：<列名> = <原始值>`。支出列留空时不读取支出列，支出按 0；有支出列且解析失败同样产生 `invalid_amount` 并跳过该行。
- **指标**：按 `stores` 顺序为每店输出 `sales_cents`（销售额 = Σ 销售额列）、`expense_cents`（支出 = Σ 支出列）、
  `net_cents`（净额 = 销售额 − 支出）。
- **详情行**：每店一行，字段固定为
  `{ storeId, storeName, orderCount, orderSalesCents, refundCount, refundCents, expenseCents, salesCents, netCents }`；
  其中 `orderCount` 为该店非空 `订单号列` 去重后的数量；`refundCount` / `refundCents` 恒为 0（保留字段兼容统计页表头）；
  `orderSalesCents = salesCents`。
- **异常**：只产生 `unknown_store` 与 `invalid_amount`。排序规则：先按店铺在 `stores` 中的顺序，再按 `refKey` 字典序；
  未知店铺（`storeId: null`）的 `unknown_store` 排在所有店铺异常之后，彼此按店名排序。
- 不再读取旧固定表 `jst_orders` / `jst_refunds`，也不产生 `orphan_refund`；旧统计运行与异常数据保留在本机 SQLite。

## 待确认事项与如何调整

以下默认假设待真实聚水潭样本核对：

- 销售额默认取 `卖家实收` 列、支出默认留空（为 0）；如实际口径应取 `卖家实收金额`、`买家实付` 或其他列，可在统计绑定参数中修改，或调整默认值。
- 订单数按 `内部订单号` 去重；如应按行数或子订单编号统计，调整 `orderCount` 计算。
- 店铺名按去首尾空格后的精确匹配；如需店铺别名映射再扩展。
- 调整位置：修改 `storeSalesExpense.ts` 中的参数默认值/SQL/金额与异常逻辑，并同步更新 `storeSalesExpense.test.ts` 和本说明。
- 验证：`npm test -- src/core/statistics/items/storeSalesExpense.test.ts`（使用内存 SQLite，无需外部服务）。
