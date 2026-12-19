# 阿里巴巴（1688）订单导出采集项设计

日期：2026-12-19
状态：待确认

## 1. 目标

在采集管理页新增第二个内置采集项 `alibaba-orders`（阿里巴巴-订单明细）：

1. 在账号的 EGO profile 中打开 1688「已买到的货品」页面（`https://air.1688.com/app/ctf-page/trade-order-list/buyer-order-list.html`）。
2. 按下单时间筛选当前账期（自然月）的全部订单：`YYYY-MM-01 00:00:00` ~ 当月最后一天 `23:59:59`，不限制订单状态（页面“全部”标签）。
3. 触发「导出当前条件」→「生成新报表」，等待异步导出任务完成，下载导出的 `.xlsx` 文件。
4. 原始 Excel 存入原始报表；主进程用现有 `readSheetRows` 解析为行对象，写入独立动态数据表 `alibaba_orders_data`（标题：阿里巴巴订单明细），数据管理页自动可见。

## 2. 非目标

- 不改数据管理页、财务统计页、采集管理页与运行器（复用现有动态表与 `.xlsx` 入库能力）。
- 不做“导出所选订单”，不改 1688 的订单状态/搜索其他筛选条件。
- 不做支付宝账单、1688 卖家订单（本采集项对应内置「阿里巴巴」分类下的买家账号，如“日发万单”）。
- 不删除 1688 导出记录，不调整导出字段（1688 页面导出列固定，无字段配置页）。

## 3. 现场实测结论（2026-12-19）

- 账号「日发万单」（profile `阿里巴巴日发万单`，内置分类「阿里巴巴」）已登录，打开上述页面即进入“已买到的货品”。
- 页面是 Web Components（数据在多层 shadow DOM 内），核心组件：
  - `ORDER-SEARCH` / `ORDER-SEARCH-TIME`：下单时间筛选；`orderListService.changeParams({ orderDate: null, startDate, endDate })` 后 `searchOrders()` 即可完成与页面“搜索”按钮等价的查询，查询请求参数为 `startDateTime: 'YYYY-MM-01 00:00:00'`、`endDateTime: 'YYYY-MM-DD 23:59:59'`。
  - 顶部操作区按钮 `导出当前条件` → 弹窗「批量导出」→ `生成新报表`（另有 `查看过往导出报表`）。
  - 导出接口 `OrderExportDataLineService.buyerExportOrder`：返回的 `data.data` 是本次导出申请时间的时间戳（毫秒，与导出记录“申请时间”基本一致；实测记录时间可能比时间戳早约 1 秒，例如时间戳 `14:21:02.075` 对应记录 `14:21:01`）。
  - 导出记录接口 `OrderExportDataLineService.exportRecords`：记录字段 `{ exportStatus: 'PROCESSING' | 'SUCCESS', gmtCreate, gmtEnd, path }`，`path` 是带签名的 OSS 下载地址（30 天有效）。导出记录弹窗每行显示 申请时间 / 导出完成时间 / 导出状态 / 操作（“下载”链接），底部有 `刷新` 按钮。
- 实测 2026-11：下单时间筛选后查询总单数 391；“导出当前条件”生成的文件为单工作表 50 列（订单编号、买家公司名、买家会员名、卖家公司名、卖家会员名、货品总价(元)…订单备注），498 行（按订单商品行展开），覆盖全部 391 单，日期范围 2026-11-01 09:03:26 ~ 2026-11-30 15:05:02。说明「导出当前条件」会导出筛选条件下的全部订单，而非当前页。
- 导出为异步任务：实测约 7 秒完成（页面提示如仍在导出中请 5 分钟后刷新），且页面提示两次导出间隔需 5 分钟以上。
- 直接点击“下载”链接未触发 EGO `download` 事件；但用脚本内 Node `fetch(path)` 下载签名 URL 成功（无需 Cookie），文件字节数与内容正确。
- 实测 Excel 日期单元格（订单创建时间/订单付款时间）由现有 `readSheetRows` 转为 `YYYY-MM-DD HH:mm:ss` 文本，数值/文本列原样保留。

## 4. 方案选择

- **选定方案：真实操作 1688 页面（搜索走页面自身的 `orderListService`，导出/记录走可见按钮）+ 脚本内 Node 下载签名文件 + 复用现有 runner 的 xlsx 入库。**
  - 搜索：`orderListService` 是页面当前筛选表单实际使用的服务对象，调用 `changeParams` + `searchOrders` 与点击“搜索”等价，避免模拟日历控件（跨月翻页、q-date/q-select 多层 shadow DOM）带来的脆弱性。
  - 导出与等待：点击页面可见的「导出当前条件」→「生成新报表」，通过页面 XHR 钩子读取本次导出申请时间；再点击导出记录弹窗的可见「刷新」按钮，读取可见记录行直到出现申请时间与导出时间戳相差不超过 15 秒的记录且状态为导出成功，取该行“下载”链接。
  - 下载：用 Node `fetch` 下载签名 URL 并写入 `ctx.outDir/alibaba-orders-${period}.xlsx`（校验响应成功、非空、zip 头 `PK`），避免弹窗/下载事件不确定性。
- 备选（未选）：
  - 用 `page.waitForEvent('download')` 捕获“下载”点击：实测未触发下载事件，不可靠。
  - 直接调用 1688 mtop 接口绕开页面：需要自行计算签名，违背“操作页面导出”的既有采集约定。
  - 完全模拟日历控件设置下单时间：可用但依赖日历 DOM 细节，且页面自身提供了稳定的筛选服务。

## 5. 设计

### 5.1 采集项元数据

- `id: 'alibaba-orders'`
- `name: '阿里巴巴-订单明细'`
- `description`：通过阿里巴巴（1688）已买到的货品页面，按下单时间筛选账期月份，用“导出当前条件”导出全部订单 Excel 原样入库。
- `categoryHint: '阿里巴巴'`（配置弹窗默认预选内置「阿里巴巴」分类）
- `tableName: 'alibaba_orders_data'`，`tableTitle: '阿里巴巴订单明细'`
- `paramFields: []`，`paramsSchema: z.object({})`（无额外参数；账期由运行器注入 `params.period`）。

### 5.2 账期区间工具

新增共享纯函数 `monthPeriodRange(period)`（`src/core/collection/items/periodRange.ts`）：

- 校验 `/^\d{4}-(0[1-9]|1[0-2])$/`，非法抛 `无效的账期：<period>`。
- 返回 `{ period, startDate: 'YYYY-MM-01', endDate: 'YYYY-MM-<月末>', startDateTime: 'YYYY-MM-01 00:00:00', endDateTime: 'YYYY-MM-<月末> 23:59:59' }`（闰年 2 月按实际天数）。
- 现有 `jstExportConfig.paymentPeriodRange` 改为复用该函数，保持返回的 `{ start, end }` 与既有测试不变。

### 5.3 脚本流程（`alibabaOrdersScript.ts`）

脚本仍遵循 `__WB_RESULT__` 协议，`finally` 中尽力 `task.finish({ keep: [] })`；配置含 `taskSpaceName/profileDirName/period/outDir/startDate/endDate/fileNameBase = alibaba-orders-${period}/loginMessage = '阿里巴巴登录已失效，请在环境中重新登录'` 与轮询参数（搜索等待上限 60000ms、导出记录等待上限 300000ms、轮询间隔 3000ms）。`page.evaluate` 步骤按 `step` 字段分发，便于单测替换：

1. `probeOrdersPage`：深遍历 shadow DOM，判断：
   - 登录失效：URL 命中 `/login|passport|sso/i`，或标题/页面出现登录标识 → `{ ready: false, loginRequired: true, url, title }`；
   - 就绪：找到带 `orderListService.searchOrders` 的组件（`ORDER-SEARCH` / `DIALOG-EXPORT`）与可见的「导出当前条件」按钮 → `{ ready: true, loginRequired: false }`；
   - 未就绪：`{ ready: false, loginRequired: false }`。
   - 脚本侧每隔 1 秒探测，最多 30 秒：登录失效 → `login_required`；超时未就绪 → `failed('阿里巴巴订单页面加载超时')`。
2. `installHooks`：在页面安装仅在本次页面生效的 XHR/fetch 钩子：
   - 拦截请求体含 `OrderExportDataLineService.buyerExportOrder` 的调用，完成后把 `{ responseText, status, error }` 写入 `window.__wbAlibaba.exportResponse`；
   - 拦截 `window.Quark.Toast.fail`（若存在），把最后一条失败提示文本写入 `window.__wbAlibaba.toast`（并继续调用原实现）。
3. `startSearch({ startDate, endDate })`：找到 `orderListService`，调用 `changeParams({ orderDate: null, startDate, endDate })` 后触发 `searchOrders()`（不阻塞页面求值），把完成状态、错误、`total`、`searchedParams.startDate/endDate` 写入 `window.__wbAlibaba.search`。页面初次加载的默认查询可能仍在进行，使本次 `searchOrders()` 提前返回而未生效（`searchedParams` 未变成目标账期）；页面内会在该情况下每隔 400ms 重试（最多 10 次），直到目标账期成为 `searchedParams` 或出现错误。
4. 脚本侧轮询 `readSearchResult`（每 500ms，上限 60 秒）：
   - 完成且无错误且 `searchedParams` 的起止日期等于目标日期 → 继续（总单数 0 也继续，由页面导出结果决定）；
   - 错误信息含登录/会话/令牌等关键词 → `login_required`；其他错误 → `failed('阿里巴巴订单查询失败：<message>')`；
   - 超时 → `failed('阿里巴巴订单查询超时')`。
5. `openExportDialog`：点击可见的「导出当前条件」按钮；脚本侧轮询等待可见的「生成新报表」按钮出现（最多 10 秒）。
6. `clickGenerateExport`：清空 `window.__wbAlibaba.exportResponse`，点击可见「生成新报表」按钮。
7. 脚本侧轮询 `readExportRequest`（最多 15 秒）取得导出接口响应：
   - 解析响应 JSON：`ret[0]` 以 `SUCCESS` 开头且 `data.data` 为数字时间戳 → 记录 `createdAtMs = Number(ts)`；
   - 失败 → 优先取响应 `ret`/`msg` 文案，其次页面 toast 文本，返回 `failed('创建阿里巴巴导出任务失败：<message>')`（如命中登录失效关键词则 `login_required`）；
   - 超时 → `failed('创建阿里巴巴导出任务超时')`。
8. 脚本侧轮询 `refreshAndReadRecords`（每 3 秒，上限 300 秒）：
   - 步骤内：若找到可见的「刷新」按钮则点击并短暂等待（约 1000ms），然后读取可见（宽高 > 0）的 `.export-record-tr` 行：申请时间 / 导出完成时间 / 导出状态 / 操作列下载链接；返回 `{ dialogVisible, rows }`。
   - 脚本侧用 `selectAlibabaExportRecord(rows, createdAtMs)` 在行中匹配申请时间（本地时间解析为毫秒）与 `createdAtMs` 相差不超过 15 秒的记录。
   - 状态分类：含“成功/已完成” → `ready`；含“失败/取消/异常” → `failed`；其余 → 等待中（如“导出中”）。
   - `ready` 且链接非空：进入下载；`failed` → `failed('阿里巴巴导出失败：<状态>')`；超时 → `failed('等待阿里巴巴导出任务超时（300 秒）')`。
   - 若记录弹窗/刷新按钮未出现且长时间无记录，仍按超时处理（并在超时信息附带最后观察到的状态）。
9. 下载：脚本内 `await import('node:fs/promises')`，`fetch(href)`；响应非 2xx、空文件或前两字节不是 `PK` → `failed('下载阿里巴巴导出文件失败：…')`；否则写入 `${outDir}/alibaba-orders-${period}.xlsx`，返回 `{ status: 'ok', downloads: [{ path, name }] }`。
10. 任意步骤遇到页面登录重定向/登录错误关键词 → `login_required`，消息固定为“阿里巴巴登录已失效，请在环境中重新登录”。

### 5.4 纯决策函数（`alibabaOrdersPure.ts`）

与 `jstOrdersPure.ts` 同样保持无依赖、可被 `Function.prototype.toString` 嵌入脚本或直接单测：

- `classifyAlibabaExportStatus(status)` → `'ready' | 'failed' | 'pending'`。
- `parseAlibabaExportResponse(text)` → `{ ok, createdAtMs, error }`（校验 mtop JSON、`ret`、`data.data` 时间戳）。
- `selectAlibabaExportRecord(rows, createdAtMs, toleranceMs = 15000)` → 匹配申请时间与 `createdAtMs` 相差不超过容差的记录行或 `null`。
- `isLoginErrorMessage(message)` → 判断登录/会话失效关键词；页面步骤内联一份等价判断函数（在 `page.evaluate` 回调中不可引用外部函数）。

### 5.5 入库与展示

- 不需要新迁移、新列映射或新解析器：现有 `runner.ts` 的 `.xlsx` 分支读取第一个工作表、表头作为动态列、跳过全空行后调用 `writeCollectionRows` 写入 `alibaba_orders_data`；原始 `.xlsx` 经 `importRawFile` 保存在 `raw/<账期>/alibaba-orders/account-<账号id>/…`。
- 数据管理页“数据表”自动出现「阿里巴巴订单明细」（50 列）；“原始报表”来源显示 `alibaba-orders`。
- 采集管理页自动出现第二行「阿里巴巴-订单明细」，配置弹窗默认预选「阿里巴巴」分类，采集成功后显示写入行数。

## 6. 验证

- 单元测试：
  - `periodRange.test.ts`：自然月首末日/闰年/非法账期。
  - `alibabaItems.test.ts`：元数据（id/name/categoryHint/tableName/tableTitle/空参数）、`BUILTIN_COLLECTION_ITEMS` 含两项且顺序为 `jst-orders`、`alibaba-orders`；脚本内容含目标 URL、账期起止日期、步骤名、`__WB_RESULT__` 且可 `new AsyncFunction` 解析；纯函数（导出状态分类、导出响应解析、记录选择、登录关键词）。
  - 脚本行为（fake page 按 `step` 分发 + fake fetch/importModule）：成功流程（搜索→导出→记录由导出中变导出成功→下载写入文件与返回值、task.finish 调用一次）；登录失效（probe 与搜索错误两种）；搜索失败/超时；创建导出任务接口失败（含 toast 提示）；导出记录失败状态；记录等待超时；下载非 zip/非 2xx；验证传给 startSearch 的日期是账期首末日、传给记录的 createdAt 与导出响应时间戳格式化一致。
  - 更新现有会受内置采集项新增影响的测试断言（如 `app.test.ts` 的 items/latestRuns 列表等）。
- 回归：`npm test`、`npm run typecheck`、`npm run build` 全部通过。
- 真机验证（实现阶段）：用生成的 `alibaba-orders` 脚本通过 `ego-browser nodejs` 对账号「日发万单」执行一次 2026-11 采集，确认 `__WB_RESULT__` 返回 `ok`、下载文件为 498 行/50 列且为 2026-11 下单订单；用 `readSheetRows` 与 `writeCollectionRows` 在临时库验证动态表写入；注意实际站点两次导出间隔提示 5 分钟，因此验证时尽量复用已有导出或只触发一次新导出。

## 7. 风险与约束

- 1688 的导出记录“申请时间”只精确到秒，且与导出接口返回的毫秒时间戳可能存在约 1 秒偏差；脚本按 ±15 秒时间窗口匹配本次导出任务，避免因秒级取整偏差一直等不到记录。若页面调整导出弹窗/记录格式，脚本的 DOM 步骤需同步校准（与聚水潭脚本一样的维护方式）。
- 「导出当前条件」依赖页面当前已生效的查询条件（`searchedParams`），因此脚本必须等搜索完成后再点击导出；脚本通过 `searchedParams` 校验确认已生效。
- 页面提示两次导出间隔需 5 分钟以上，触发失败时脚本会带回页面提示文案，交由用户稍后重试。
- 导出为订单商品行级明细（一单多商品多行），同一订单号在表中可能重复出现，列按 1688 原样保存，不做聚合。
