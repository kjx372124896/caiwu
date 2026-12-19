# 采集管理页重做与动态数据表设计

日期：2026-12-18
状态：待确认

## 1. 目标

1. 采集管理页改为“功能列表”：一个采集功能一行，右侧按钮（配置、采集）。点击“采集”后由该功能对应的脚本在 EGO 浏览器中执行——自动操作页面，或直接复用 EGO 账号登录态调用接口取数。
2. 采集结果不做固定列映射：脚本返回的 JSON 行直接解析，有什么字段就建什么列，每个采集功能写入自己独立的一张数据表。
3. 数据管理页可直接查看这些数据表；后续财务统计再直接查询这些表。
4. 第一个落地功能：聚水潭订单（销售主题分析（财务）→ 明细(订单)），通过已登录的 EGO profile 直接调报表接口获取 JSON。

## 2. 非目标

- 本次不改财务统计的逻辑与页面；现有 `jst_orders` / `jst_refunds` 旧固定表与 `store-sales-expense` 统计项保持不动，等后续按新数据表重做统计时再处理。
- 本次不做聚水潭售后、支付宝等其他采集功能的真实脚本；保留采集项占位。
- 不做定时采集、Excel 导出。

## 3. 方案选择

### 3.1 取数方式（聚水潭订单）

- 备选 A：模拟点击“生成报表”→“导出 EXCEL”→下载文件→解析 xlsx。流程长、依赖页面导出、列受导出配置影响。
- **选定 B：直接调用报表 JSON 接口**。先在账号的 EGO profile 中打开 `https://bi.scm121.com/app/daas/report/subject/adsfinance/detail_order.aspx?___skutype=combinesku`，读取页面 `__VIEWSTATE` / `__VIEWSTATEGENERATOR`，再在页面上下文中用 `page.fetch` 带登录 Cookie POST：
  - URL：`/app/daas/report/subject/adsfinance/detail_order.aspx?___skutype=combinesku&ts___=<毫秒>&am___=LoadDataToJSON`
  - 表单：`__VIEWSTATE`、`__VIEWSTATEGENERATOR`、`search`（筛选条件 JSON）、`dataPageCount=`、`__CALLBACKID=ACall1`、`__CALLBACKPARAM`（页码、排序、`CallControl:"{page}"`）。
  - 响应：`0|{"IsSuccess":true,"ReturnValue":"{\"dp\":{...},\"datas\":[...]}"}`。`dp.PageSize` 固定 200，`dp.PageCount`/`dp.IsLast` 控制翻页；`datas` 最后一行是合计行（`内部订单号` 为 null、`___count` 有值），剔除；字段名以 `___` 开头的内部键剔除。
  - 已实测：2026-11 为 156 条、2026-12 至今 175 条、跨两月 331 条可分两页正确取回。
- 账期 `YYYY-MM` 转成发货时间左闭右开 `[YYYY-MM-01, 次月-01)`，沿用页面默认筛选（排除标签“特殊单,统计排除标”、成本类型发货时间成本价、排除合并拆分单、售后类型/状态、组合商品拆分、发货时间与售后确认时间同区间）。

### 3.2 存储方式

- 备选 A：固定 5 列 + 字段映射（原 M2 方案）——被否。
- 备选 B：单张通用表 + JSON 列——字段可查但统计需到处 `json_extract`，不符合“单独一个数据表”。
- **选定 C（你指定）：每个采集功能一张物理表，JSON 行中的字段直接作为列**。
  - 采集项声明 `tableName`（如 `jst_orders_data`）和 `tableTitle`（如 `聚水潭订单明细`）。
  - 元数据表 `collection_item_tables(item_id PK, table_name UNIQUE, title, columns_json, updated_at)` 记录每张表的字段顺序与名称，供数据管理页和后续统计使用。
  - 物理表结构：系统列 `_wb_row_id INTEGER PRIMARY KEY AUTOINCREMENT`、`_wb_raw_file_id TEXT`、`_wb_account_id TEXT`、`_wb_period TEXT`，再加上接口返回的全部字段列（列名保留 JSON 原始键名，SQL 中用双引号转义；列无声明类型，保留数字/文本/null 原样）。新字段首次出现时 `ALTER TABLE ADD COLUMN`。
  - 写入前按 `raw_file_id` 删除旧行再插入，与现有原始文件版本机制一致；查询时 `JOIN raw_files` 过滤 `is_current = 1`。
  - 原始响应 JSON 仍保存为 `raw/` 下的原始文件（内容去重、内容变化生成新当前版本），保留溯源与“在文件夹中显示”。

## 4. 脚本与入库协议

- 采集脚本仍经 `ego-browser nodejs` 执行，stdout 最后一行输出 `__WB_RESULT__` + JSON（`status`/`message`/`downloads`）。
- 新增约定：`downloads` 中的 `.json` 文件内容必须是“行对象数组”（`[{字段: 值, ...}, ...]`）。运行器通用解析该 JSON：
  - 根不是数组或文件不是合法 JSON → 本次运行失败，信息 `解析失败：…`，原始文件解析状态记“解析失败”。
  - 数组元素不是对象 → 记一条行级解析错误并跳过该行。
  - 空数组合法，计 0 行。
- 不再需要采集项的 `parse(ctx)`、固定 `datasets` 和列映射参数；`CollectionItem` 简化为：`id/name/description/categoryHint/paramFields/paramsSchema/tableName/tableTitle/buildScript(ctx)`。
- 运行器通用入库：读取 JSON → 合并元数据列 + 新字段 → 必要时建表/加列 → 事务内删除该 raw_file 旧行并插入全部行 → 更新元数据列与 `parse_status` → `rowCounts[itemId] = 行数`。
- 脚本结束前尽力 `task.finish({ keep: [] })`；登录失效（页面跳登录或页面无 `__VIEWSTATE` 表单）返回 `login_required`，信息“聚水潭登录已失效，请在环境中重新登录”。

## 5. 聚水潭订单脚本（`jst-orders`）

- 采集项：`id: 'jst-orders'`、`name: '聚水潭-订单明细'`、`categoryHint: '聚水潭'`、`tableName: 'jst_orders_data'`、`tableTitle: '聚水潭订单明细'`、无参数。
- 脚本流程：
  1. `createTaskSpace(ctx.taskSpaceName, { profileId: ctx.profileDirName })`，打开 `p1` 到报表页。
  2. 读取 `__VIEWSTATE` / `__VIEWSTATEGENERATOR` 并做登录检测。
  3. 按账期构造 `search`，循环分页 POST，直到 `dp.IsLast` 为 true（加安全上限，如 100 页）。
  4. 合并所有页 `datas`，剔除合计行和 `___` 前缀内部键，写入 `${ctx.outDir}/jst-orders-${period}.json`。
  5. 输出 `__WB_RESULT__` 结果（`ok` + downloads，或 `failed`/`login_required` + message），`finally` 中结束任务空间。
- `jst-refunds` 保留占位项（`tableName: 'jst_refunds_data'`，占位脚本仍返回失败），后续用同一模式接入。

## 6. 采集管理页

- 顶部：标题“采集管理”，账期输入（`YYYY-MM`，默认上个月）。
- 主体：功能列表（表格或同样式列表），一行一个采集项：
  - 功能：名称 + 说明。
  - 账号：绑定摘要（`分类 / 账号名…`；未绑定显示“未配置账号”）。
  - 上次采集：状态徽标、时间、信息、写入行数（来自最近一条运行记录）。
  - 操作（靠右）：`配置`、`采集`（运行中显示“采集中…”并禁用）；`login_required` 行显示 `打开环境登录`；失败/需登录行显示 `重试`。
- 点击“采集”调用新接口 `collection.runItem(itemId, { period })`，返回 `batchId`，页面每秒轮询 `getBatch` 更新该行状态；结束后刷新上次采集信息。
- “配置”弹窗沿用现有绑定：分类下拉、该分类下账号多选（不勾选 = 全部分类账号）、采集项自定义参数（当前为空）。保存调用 `saveBinding`，固定 `enabled: true`。未配置分类就点采集时提示“请先配置账号分类”。
- 移除页面上的卡片表单、“一键采集”、运行结果大表和历史批次区；批次与运行历史继续在“数据管理 → 采集记录”查看。
- 后端新增：`CollectionRunner.runItem(itemId, { period })`、`CollectionRunner.latestRuns(): Record<itemId, CollectionRun | null>`；经 IPC 暴露给渲染层。保留现有 `run({ period })` 后端能力。

## 7. 数据管理页

- “数据集”改为“数据表”列表：列出 `collection_item_tables` 中的表（按采集项标题显示），右侧显示全部字段列（可横向滚动）、账期筛选、关键词（对所有字段做模糊匹配）与分页（每页 50 条），直接读取 `is_current = 1` 的数据行。
- “原始报表”和“采集记录”保持现有功能，原始文件扩展名变为 `.json` 也能正常展示与定位。

## 8. 验证

- 单元测试：JSON 通用入库（建表/加列/数字与 null 保留/重复采集替换/新版本 `is_current` 过滤/坏 JSON 失败）、`runItem` 单采集项运行与绑定校验、聚水潭脚本生成内容、采集管理页列表/配置/采集轮询/重试/登录按钮、数据管理动态表查看。
- 类型检查与构建通过。
- 真机联调：用账号“二组”的 EGO profile 点击聚水潭订单“采集”，验证 2026-11 / 2026-12 数据表行数、字段完整、数据管理可查看。
