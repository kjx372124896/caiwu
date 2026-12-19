# 阿里巴巴（1688）订单导出采集项 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在采集管理新增第二个内置采集项 `alibaba-orders`：在 1688「已买到的货品」页面按下单时间筛选账期月份，使用「导出当前条件」导出全部订单 Excel 并复用现有 xlsx 入库流程写入 `alibaba_orders_data`。

**Architecture:** 新采集项由 `alibabaOrders.ts` 声明元数据、`alibabaOrdersScript.ts` 生成 EGO 脚本：脚本通过页面自身的 `orderListService` 完成账期搜索，点击可见的导出按钮，读取本次导出申请时间并轮询可见导出记录，再用 Node `fetch` 下载签名 xlsx 到 `ctx.outDir`；决策逻辑放在可单测的 `alibabaOrdersPure.ts`，账期区间复用新的共享 `periodRange.ts`。

**Tech Stack:** Electron + React 19 + TypeScript + `node:sqlite` + exceljs + zod + vitest；脚本经 `ego-browser nodejs` 执行。

**Spec:** `docs/superpowers/specs/2026-12-19-alibaba-order-export-collection-design.md`

## Global Constraints

- 不改数据管理页、财务统计页、采集管理页、运行器与数据库迁移；复用现有 `.xlsx` 入库与动态表能力。
- 采集 URL：`https://air.1688.com/app/ctf-page/trade-order-list/buyer-order-list.html`；登录失效消息固定：`阿里巴巴登录已失效，请在环境中重新登录`。
- 下单时间范围为账期自然月 `YYYY-MM-01 00:00:00` ~ 当月最后一天 `23:59:59`（页面筛选表单传 `YYYY-MM-DD` 起止日期）。
- 仅操作页面中可见（`getBoundingClientRect()` 宽高 > 0）的按钮/记录行，避免点到页头/页脚重复组件中的隐藏副本。
- 文件名 `alibaba-orders-${period}.xlsx`；下载后校验响应成功、非空且前两字节为 `PK`。
- 采集项：`id: 'alibaba-orders'`、`name: '阿里巴巴-订单明细'`、`categoryHint: '阿里巴巴'`、`tableName: 'alibaba_orders_data'`、`tableTitle: '阿里巴巴订单明细'`、`paramFields: []`、`paramsSchema: z.object({})`。
- 脚本结束前尽力 `await task.finish({ keep: [] })`。
- 不自动 git commit（用户未要求）。

## Review Focus

- 页面重复组件：页头/页脚各有一份 `DIALOG-EXPORT`，隐藏副本的按钮必须被忽略；只点击可见按钮并读取可见导出记录行。
- 导出条件生效：必须先等 `searchedParams` 的起止日期等于目标账期后再点击导出；搜索未生效/出错要失败而不是导出默认全部订单。
- 导出任务识别：以 `buyerExportOrder` 响应 `data.data` 毫秒时间戳格式化的 `YYYY-MM-DD HH:mm:ss` 匹配导出记录“申请时间”，旧记录/导出中/失败状态要正确区分。
- 下载安全：签名 URL 返回非 2xx、空文件或非 zip 内容（如 HTML 错误页）时失败且不写文件。
- 等待超时：探测、搜索、创建导出任务、等待导出记录任一超时都返回 `failed` 且仍调用 `task.finish`；登录失效类错误归为 `login_required`。

---

### Task 1: 共享账期区间与纯决策函数

**Files:**
- Create: `src/core/collection/items/periodRange.ts`
- Create: `src/core/collection/items/periodRange.test.ts`
- Modify: `src/core/collection/items/jstExportConfig.ts`
- Create: `src/core/collection/items/alibabaOrdersPure.ts`
- Create: `src/core/collection/items/alibabaOrdersPure.test.ts`

**Interfaces:**
- Produces (`periodRange.ts`):
  - `MonthPeriodRange { period: string; startDate: string; endDate: string; startDateTime: string; endDateTime: string }`
  - `monthPeriodRange(period: string): MonthPeriodRange`：校验 `/^\d{4}-(0[1-9]|1[0-2])$/`，否则 `throw new Error('无效的账期：' + period)`；`startDate = YYYY-MM-01`、`endDate = YYYY-MM-<月末>`（`new Date(Date.UTC(year, month, 0)).getUTCDate()`）、`startDateTime = startDate + ' 00:00:00'`、`endDateTime = endDate + ' 23:59:59'`。
  - `paymentPeriodRange(period)`（`jstExportConfig.ts`）改为返回 `{ start: r.startDateTime, end: r.endDateTime }`（签名/行为不变）。
- Produces (`alibabaOrdersPure.ts`，同样遵守 `jstOrdersPure.ts` 顶部注释的约束：函数必须无外部依赖、无模板字符串，便于 `Function.prototype.toString` 嵌入脚本):
  - `classifyAlibabaExportStatus(status: unknown): 'failed' | 'ready' | 'pending'`：先判 `/失败|取消|异常/` → `failed`，再判 `/成功|已完成|完成/` → `ready`，否则 `pending`。
  - `parseAlibabaExportResponse(text: unknown): { ok: boolean; createdAtMs: number | null; error: string }`：JSON 解析；取 `ret[0]` 字符串，须以 `SUCCESS` 开头；`data.data` 为纯数字字符串（容忍 number）时 `ok: true, createdAtMs: Number(...)`；否则 `ok: false`，`error` 取 `ret[0]` 中 `::` 之后文本或 `msg`/`message`/解析异常说明，无消息时 `'导出接口响应无效'`。
  - `selectAlibabaExportRecord<T extends { createdAt?: unknown }>(rows: T[] | null | undefined, createdAt: string): T | null`：返回第一行 `String(row.createdAt || '').trim() === createdAt` 的行，否则 `null`。
  - `isLoginErrorMessage(message: unknown): boolean`：`/登录|会话|令牌|未授权|session|token|passport/i.test(String(message || ''))`。

- [ ] **Step 1: 写失败测试** `periodRange.test.ts`：`2026-11` → `{ period:'2026-11', startDate:'2026-11-01', endDate:'2026-11-30', startDateTime:'2026-11-01 00:00:00', endDateTime:'2026-11-30 23:59:59' }`；`2026-02` 止于 28 日；`2028-02` 止于 29 日；`2026-12` 止于 31 日；`2026-13`/`abc` 抛 `/无效的账期/`。
- [ ] **Step 2: 写失败测试** `alibabaOrdersPure.test.ts`：状态分类五种文本；`parseAlibabaExportResponse` 成功响应 `{"api":"mtop","data":{"data":"1797659787740"},"ret":["SUCCESS::调用成功"]}` → `{ ok:true, createdAtMs:1797659787740, error:'' }`；失败 `ret:["FAIL_BIZ::两次导出间隔需5分钟以上"]` → `ok:false` 且 `error` 含该文案；非法 JSON/缺 data → `ok:false`；`selectAlibabaExportRecord` 命中与未命中；`isLoginErrorMessage` 对 `'SESSION_EXPIRED'`/`'登录已失效'` 为 true、`'网络错误'` 为 false。
- [ ] **Step 3: 运行** `npx vitest run src/core/collection/items/periodRange.test.ts src/core/collection/items/alibabaOrdersPure.test.ts` 确认失败。
- [ ] **Step 4: 实现** 上述两个模块并改 `jstExportConfig.ts` 委托 `monthPeriodRange`；运行 Step 3 命令确认通过，同时 `npx vitest run src/core/collection/items/jstExportConfig.test.ts` 通过。

### Task 2: 阿里巴巴采集项与脚本

**Files:**
- Create: `src/core/collection/items/alibabaOrdersScript.ts`
- Create: `src/core/collection/items/alibabaOrders.ts`
- Create: `src/core/collection/items/alibabaItems.test.ts`
- Modify: `src/core/collection/items/index.ts`

**Interfaces:**
- `alibabaOrdersItem: CollectionItem`（`alibabaOrders.ts`），`buildScript: buildAlibabaOrdersScript`；元数据按 Global Constraints。
- `buildAlibabaOrdersScript(ctx: ScriptContext): string`（`alibabaOrdersScript.ts`）：
  - 配置：`period`、`startDate`/`endDate`（`monthPeriodRange(period)`）、`outDir`、`fileNameBase: 'alibaba-orders-' + period`、`orderListUrl`、`loginMessage`、步骤页名 `'p1'`。轮询/超时默认值：`probeIntervalMs: 1000`、`probeTimeoutMs: 30000`、`searchPollIntervalMs: 500`、`searchWaitLimitMs: 60000`、`exportRequestPollIntervalMs: 300`、`exportRequestWaitLimitMs: 15000`、`exportRecordPollIntervalMs: 3000`、`exportRecordWaitLimitMs: 300000`；这些键允许通过 `ctx.params` 传入正整数覆盖（仅供测试压缩等待时间，`paramsSchema` 不保留未知键）。
  - 脚本顶层嵌入纯函数 `formatLocalDateTime`（复用 `jstOrdersPure`）、`parseAlibabaExportResponse`、`classifyAlibabaExportStatus`、`selectAlibabaExportRecord`、`isLoginErrorMessage` 的源码，`runStep` 通过 `page.evaluate(fn, arg)` 调用下列 `arg.step`：
    - `probeOrdersPage` → `{ ready: boolean; loginRequired: boolean; url: string; title: string }`：深遍历 shadow DOM 找含 `orderListService.searchOrders` 的组件与可见「导出当前条件」按钮；URL `/login|passport|sso/i` 或标题含“登录”时 `loginRequired: true`。
    - `installHooks` → `{ ok: true }`：初始化 `window.__wbAlibaba = { exportResponse: null, toast: '' }`，包装 XHR `open/send`：请求体含 `OrderExportDataLineService.buyerExportOrder` 时在 `load`/`error` 写入 `window.__wbAlibaba.exportResponse = { done: true, status, responseText, error }`；包装 `window.Quark.Toast.fail` 记录最后失败文案到 `window.__wbAlibaba.toast`。
    - `startSearch`（`arg.startDate`, `arg.endDate`）→ `{ ok: boolean; error?: string }`：找 `orderListService`，调用 `changeParams({ orderDate: null, startDate, endDate })` 后启动 `searchOrders()`（不 await），把 `{ done, error, total, searched }` 写入 `window.__wbAlibaba.search`（`searched` 判定 `searchedParams.startDate/endDate` 等于目标日期）。
    - `readSearchResult` → `{ done: boolean; error: string; total: number; searched: boolean }`。
    - `openExportDialog` → `{ ok: boolean; error?: string }`：点击可见「导出当前条件」，再在页面内轮询最多 5 秒等待可见「生成新报表」按钮出现。
    - `clickGenerateExport` → `{ ok: boolean; error?: string }`：清空 `exportResponse`/`toast`，点击可见「生成新报表」。
    - `readExportRequest` → `{ done: boolean; status: number; responseText: string; error: string; toast: string }`。
    - `refreshAndReadRecords` → `{ dialogVisible: boolean; rows: { createdAt: string; finishedAt: string; status: string; href: string }[] }`：若找到可见「刷新」按钮则点击并等待 1000ms，再读取可见 `.export-record-tr` 行（单元格 `q-table-td` 依次为申请时间/导出完成时间/导出状态/操作链接）。
  - 脚本流程：探测直至 ready/loginRequired/超时 → `installHooks` → `startSearch` → 轮询 `readSearchResult` 至 done（校验 `searched` 与日期）→ `openExportDialog` → `clickGenerateExport` → 轮询 `readExportRequest` 取响应，解析成功得到 `createdAt = formatLocalDateTime(new Date(createdAtMs))` → 轮询 `refreshAndReadRecords`（间隔 `exportRecordPollIntervalMs`，上限 `exportRecordWaitLimitMs`）用 `selectAlibabaExportRecord(rows, createdAt)` 找本次记录并按状态分类；ready 且有 href 后 `const fsp = await import('node:fs/promises')`、`await fetch(href)` 下载并校验 `res.ok`、`bytes.length > 0`、`bytes[0]===0x50 && bytes[1]===0x4b`，写入 `${outDir}/${fileNameBase}.xlsx`，返回 `{ status:'ok', downloads:[{ path, name }] }`。
  - 失败/需登录：探针 `loginRequired` 或错误文案命中 `isLoginErrorMessage` → `{ status:'login_required', message: CFG.loginMessage, downloads: [] }`；其余明确消息如 `阿里巴巴订单页面加载超时`、`阿里巴巴订单查询失败：…`、`阿里巴巴订单查询超时`、`打开阿里巴巴导出弹窗失败：…`、`创建阿里巴巴导出任务失败：…`（优先响应 `ret` 文案，其次 toast）、`创建阿里巴巴导出任务超时`、`阿里巴巴导出失败：<状态>`、`等待阿里巴巴导出任务超时（… 秒）`、`下载阿里巴巴导出文件失败：…`；所有路径 `finally` 调用 `task.finish({ keep: [] })` 后输出 `__WB_RESULT__`。
  - `index.ts` 导出 `alibabaOrdersItem` 并把 `BUILTIN_COLLECTION_ITEMS` 更新为 `[jstOrdersItem, alibabaOrdersItem]`。

- [ ] **Step 1: 写失败测试** `alibabaItems.test.ts`：
  - 元数据与注册：字段值符合 Global Constraints；`BUILTIN_COLLECTION_ITEMS` 顺序为 `['jst-orders','alibaba-orders']`，`listInfo().map(tableName)` 为 `['jst_orders_data','alibaba_orders_data']`；脚本字符串含目标 URL、`2026-11-01`/`2026-11-30`、各 step 名、`__WB_RESULT__`，不含 `detail_order.aspx`，`new AsyncFunction(...)` 可构造。
  - 用 fake page（按 `arg.step` 分发，记录调用参数）、fake `fetch` 与临时 `outDir` 驱动 `executeScript`（AsyncFunction 参数含 `createTaskSpace, console, importModule, fetch`）：
    1. 成功：probe ready → installHooks → startSearch（断言收到 `startDate:'2026-11-01', endDate:'2026-11-30'`）→ readSearchResult 完成 → openExportDialog → clickGenerateExport → readExportRequest 成功响应（时间戳格式化后为 `2026-12-19 13:56:27`）→ refreshAndReadRecords 第一次仅旧记录/导出中、第二次同申请时间行状态“导出成功”且带 href → fetch 返回 `PK` 字节；断言 `result.status==='ok'`、downloads 名 `alibaba-orders-2026-11.xlsx`、路径在 outDir 下、文件已写入且字节一致、`task.finish` 调用 1 次、visited 含 1688 订单页。
    2. 探针 `loginRequired` → `login_required` + 固定消息、`task.finish` 1 次、不调用 startSearch。
    3. 探针始终未就绪（`probeIntervalMs:1, probeTimeoutMs:10`）→ `failed` 含“页面加载超时”。
    4. `readSearchResult` 返回登录类错误（如 `'SESSION_EXPIRED'`）→ `login_required`；普通错误 → `failed` 含“查询失败”与原文；`done:false` 超时（`searchPollIntervalMs:1, searchWaitLimitMs:10`）→ `failed` 含“查询超时”。
    5. `readExportRequest` 返回失败 `ret`（如“两次导出间隔需5分钟以上”）→ `failed` 含该文案；响应解析失败且 toast 有值 → `failed` 含 toast 文案；`done:false` 超时 → `failed` 含“创建阿里巴巴导出任务超时”；`openExportDialog` 返回 `{ok:false,error:'...'}` → `failed` 含该 error。
    6. 记录状态“导出失败” → `failed` 含“阿里巴巴导出失败”；记录始终“导出中”（`exportRecordPollIntervalMs:1, exportRecordWaitLimitMs:15`）→ `failed` 含“等待阿里巴巴导出任务超时”。
    7. 下载：`fetch` 返回 `ok:false` → `failed` 含“下载阿里巴巴导出文件失败”；返回非 `PK` 内容 → `failed` 含“不是有效的 Excel”；且均不写目标文件。
    8. 所有失败路径断言 `task.finish` 调用 1 次。
- [ ] **Step 2: 运行** `npx vitest run src/core/collection/items/alibabaItems.test.ts` 确认失败。
- [ ] **Step 3: 实现** `alibabaOrdersPure` 已在 Task 1 完成，实现 `alibabaOrdersScript.ts`、`alibabaOrders.ts`、注册 `index.ts`。
- [ ] **Step 4: 运行** 同 Step 2 确认通过。

### Task 3: 更新受影响测试与文档

**Files:**
- Modify: `src/core/collection/items/jstItems.test.ts`（built-in collection items 用例）
- Modify: `src/core/app.test.ts`（items/latestRuns 断言）
- Modify: `README.md`（采集管理内置功能、尚未实现）

**Interfaces:**
- 无新接口；只同步既有断言：`jstItems.test.ts` 中 built-in 用例改为断言注册两项且 `listInfo().map(tableName)` 含 `jst_orders_data`、`alibaba_orders_data`；`app.test.ts` 的 `app.collection.items().map(i => i.id)` 改为 `['jst-orders','alibaba-orders']`、tableName/title 列表加入 `['alibaba_orders_data','阿里巴巴订单明细']`、`latestRuns()` 加入 `'alibaba-orders': null`（`datasets()`/`rawFiles` 断言不变，因为未采集）。
- README「内置采集功能」新增 `alibaba-orders` 说明（1688 已买到的货品、下单时间账期、「导出当前条件」、xlsx 入库 `alibaba_orders_data`）；同步更正 `jst-orders` 说明为 exportOrder 页面导出（付款时间）；「尚未实现」中 1688 采购单改为已由阿里巴巴订单采集覆盖（保留支付宝账单未实现）。

- [ ] **Step 1: 更新断言**上述测试文件与 README。
- [ ] **Step 2: 运行** `npx vitest run src/core/collection/items/jstItems.test.ts src/core/app.test.ts` 确认通过。

### Task 4: 全量验证与真机联调

- [ ] **Step 1:** 运行 `npm test`、`npm run typecheck`、`npm run build`，全部通过。
- [ ] **Step 2:** 真机验证：在临时目录生成 `alibaba-orders` 2026-11 脚本（经 `buildAlibabaOrdersScript`），通过 `ego-browser nodejs` 使用 profile `阿里巴巴日发万单` 执行一次；确认输出 `__WB_RESULT__` 为 `status:'ok'`、下载文件存在且为 50 列 / 498 行（2026-11 订单）；用 `readSheetRows` 读取并确认表头/日期格式与 `writeCollectionRows` 语义可写入 `alibaba_orders_data`。若 1688 提示 5 分钟间隔限制，先等待再重试一次并记录实际提示。
- [ ] **Step 3:** 清理临时脚本/文件与探测目录，确认没有遗留 EGO task space；检查 `git status` 只包含本次相关改动（包括新增设计/计划文档）。
