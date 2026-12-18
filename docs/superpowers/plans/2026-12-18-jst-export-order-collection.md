# 聚水潭订单改走 exportOrder 页面采集 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `jst-orders` 采集改为在 EGO profile 中操作聚水潭「订单导出」页面：采集前自动统一导出字段、按付款时间筛自然月、触发异步导出并下载 Excel，主进程把 Excel 解析成行对象写入 `jst_orders_data`。

**Architecture:** 脚本（`jstOrdersScript.ts`）通过 `page.evaluate` 在页面 DOM 内完成字段配置/筛选/导出/下载，经 `__WB_RESULT__` 返回下载的 Excel 路径；`runner.ts` 按扩展名分发 `.json`（现有）与 `.xlsx`（新增，复用 `readSheetRows`）入库。

**Tech Stack:** Electron + React + TypeScript + `node:sqlite` + exceljs + zod + vitest；脚本经 `ego-browser nodejs` 执行。

**Spec:** `docs/superpowers/specs/2026-12-18-jst-export-order-collection-design.md`

## Global Constraints

- 不改数据管理页、统计页、旧固定表；不做售后采集；不删除 ERP 导出记录；不绕过页面导出改用其他接口。
- 采集 URL：`https://gyl.scm121.com/channel/my/exportOrder`；字段维护页：`https://gyl.scm121.com/app/order/export/exportfldmap.aspx`；导出记录页：`https://gyl.scm121.com/app/common/export/export_log.aspx`。
- 登录失效消息固定：`聚水潭登录已失效，请在环境中重新登录`。
- 付款时间范围固定为自然月闭区间：`YYYY-MM-01 00:00:00` 到当月最后一天 `23:59:59`（如 2026-11 → `2026-11-01 00:00:00` ~ `2026-11-30 23:59:59`）。
- 默认导出字段清单（29 个，顺序即表头顺序）：`内部订单号, 线上订单号, 店铺编号, 店铺名称, 平台站点, 付款日期, 状态, 快递公司, 快递单号, 省份, 城市, 区县, 买家留言, 订单备注, 旗帜, 确认收货时间, 买家实付金额, 卖家实收金额, 子订单编号, 线上子订单编号, 商品编码, 商品名称, 颜色及规格, 数量, 子订单状态, 店铺款式编码, 店铺商品编码, 买家实付, 卖家实收`。
- 原始文件保留下载到的真实文件（预期 `.xlsx`）存入 raw；解析失败时 `parse_status = 'failed'`、不写行。
- 脚本结束前尽力 `await task.finish({ keep: [] })`。
- 不自动 git commit（用户未要求）。

## Review Focus

- 付款时间月末与闰年：2026-02 → `2026-02-28 23:59:59`，2028-02 → `2028-02-29 23:59:59`，非法账期抛 `无效的账期`。
- 导出字段解析：空/全空白回退默认清单；逗号/中文逗号/分号/换行分隔；去重保序；不存在或无权限字段使采集失败并列出字段名。
- 非 JSON/Excel 或损坏的 xlsx 下载：原始文件 `parse_status='failed'`、不写行；仅表头无数据 → 成功 0 行；工作表尾部空行不入库。
- 异步导出失败/超时：状态“生成文件失败/已取消”或超时 → `failed` 且不写库；导出前已存在的旧导出记录（基线 auto_id）不能被当成本次结果。
- 登录失效时返回 `login_required`，且 `task.finish` 仍被调用；页面强制字段（内部订单号/线上订单号/平台站点）不会导致字段校验误报失败。

---

### Task 1: 导出字段配置与账期区间工具

**Files:**
- Create: `src/core/collection/items/jstExportConfig.ts`
- Create: `src/core/collection/items/jstExportConfig.test.ts`
- Modify: `src/core/collection/items/jstOrders.ts`
- Modify: `src/core/collection/items/jstItems.test.ts`（元数据部分）

**Interfaces:**
- Produces (from `jstExportConfig.ts`):
  - `DEFAULT_JST_EXPORT_FIELDS: readonly string[]`（上述 29 个字段，顺序一致）
  - `DEFAULT_JST_EXPORT_FIELDS_TEXT: string` = `DEFAULT_JST_EXPORT_FIELDS.join(',')`
  - `parseExportFields(raw: string | null | undefined): string[]`：按 `/[,，;；\n]+/` 切分、trim、去空、去重保序；结果为空时返回 `[...DEFAULT_JST_EXPORT_FIELDS]`
  - `paymentPeriodRange(period: string): { start: string; end: string }`：校验 `/^\d{4}-(0[1-9]|1[0-2])$/`，否则 `throw new Error('无效的账期：' + period)`；`start = \`${period}-01 00:00:00\``，`end = \`${period}-<当月最后一天> 23:59:59\``（`new Date(Date.UTC(year, month, 0)).getUTCDate()` 取月末）
- `jstOrdersItem`（`jstOrders.ts`）：
  - `description` 改为面向页面导出的描述（含“导出订单页面”与“付款时间”）
  - `paramFields: [{ key: 'exportFields', label: '导出字段（逗号分隔）', kind: 'text', default: DEFAULT_JST_EXPORT_FIELDS_TEXT }]`
  - `paramsSchema = z.object({ exportFields: z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), z.string().trim().default(DEFAULT_JST_EXPORT_FIELDS_TEXT)) })`（缺省或全空白输入都得到默认清单文本）

- [ ] **Step 1: 写失败测试** `jstExportConfig.test.ts`：
  - `DEFAULT_JST_EXPORT_FIELDS` 长度为 29、以 `内部订单号` 开头、含 `卖家实收`；`DEFAULT_JST_EXPORT_FIELDS_TEXT` 等于逗号连接。
  - `parseExportFields('内部订单号，店铺名称; 数量\n店铺名称, ,')` → `['内部订单号','店铺名称','数量']`；`parseExportFields('  ')`、`parseExportFields(undefined)` → 默认清单副本。
  - `paymentPeriodRange('2026-11')` → `{ start: '2026-11-01 00:00:00', end: '2026-11-30 23:59:59' }`；`2026-02` → `2026-02-28`；`2028-02` → `2028-02-29`；`2026-12` → `2026-12-31`；非法 `'2026-13'` / `'abc'` 抛 `/无效的账期/`。
  - 更新 `jstItems.test.ts` 元数据用例：`paramFields` 含 `exportFields` 默认值；`paramsSchema.parse({})` 为 `{ exportFields: DEFAULT_JST_EXPORT_FIELDS_TEXT }`；自定义值 trim 后保留；`paramsSchema.parse({ exportFields: '   ' })` 回退为默认清单文本；`description` 含“导出”。
- [ ] **Step 2: 运行** `npx vitest run src/core/collection/items/jstExportConfig.test.ts src/core/collection/items/jstItems.test.ts` 确认失败（模块/字段不存在）。
- [ ] **Step 3: 实现** `jstExportConfig.ts` 与 `jstOrders.ts` 改动。
- [ ] **Step 4: 运行** 同 Step 2 确认通过。

### Task 2: Runner 支持 Excel（xlsx）下载入库

**Files:**
- Modify: `src/core/collection/runner.ts`（`ingestJson` 附近 510-563 行）
- Modify: `src/core/collection/runner.test.ts`

**Interfaces:**
- Consumes: `readSheetRows(filePath: string): Promise<Record<string, CellValue>[]>`（`src/core/imports/sheet.ts`，`CellValue = string | number | Date | null`）。
- 行为：`executeRun` 的 download 入库按 `rawFile.path` 小写扩展名分发：
  - `.json` → 现有 `parseJsonRows` 流程不变；
  - `.xlsx` → `await readSheetRows(rawFile.path)`；过滤“所有值都为 `null`”的行；其余行原样作为 `rows`；`errors = []`；然后走现有 `writeCollectionRows` + `parse_status='done'` + `rowCounts[item.id] += rows.length` 与日志；
  - 其他扩展名 → `markFailed()` 并返回 `解析失败：不支持的文件格式：<ext>`（无扩展名显示 `未知`）；
  - 读取/解析异常 → `markFailed()` 并返回 `解析失败：<message>`（与现有 JSON 失败一致，保留该 raw_file 旧行不动的现有语义）。
- `readFileSync` 只用于 `.json` 分支。

- [ ] **Step 1: 写失败测试** `runner.test.ts` 新增 `describe('xlsx downloads')`（用 `ExcelJS.Workbook` 写临时文件，复用现有 harness/`makeDemoItem`）：
  1. 表头 `['内部订单号','店铺','金额','备注']`，数据行 `[1,'联调店',1100.5,null]`、全空行 `[]`、`[2,'乌琦商行',0,'x']`：run 成功；数据表 2 行（空行跳过）；`rowCounts.demo === 2`；`collection_item_tables.columns_json` 为 4 个中文列；查询值保留数字/文本/null；raw 文件路径以 `.xlsx` 结尾且 `parse_status='done'`；log 含 `写入 2 行`。
  2. 仅表头无数据行：run 成功、写入 0 行、表存在且日志 `写入 0 行`。
  3. 坏 xlsx（`.xlsx` 文件写入纯文本 `'not excel'`）：run `failed`、message 以 `解析失败：` 开头、raw `parse_status='failed'`、不建表不写行。
  4. 不支持扩展名（`report.csv`）：run `failed`、message 含 `解析失败：不支持的文件格式`。
- [ ] **Step 2: 运行** `npx vitest run src/core/collection/runner.test.ts` 确认新增用例失败。
- [ ] **Step 3: 实现** `runner.ts` 分发与 xlsx 入库逻辑（抽出 `ingestDownload`，`.json` 与 `.xlsx` 共用写入/日志/错误收尾）。
- [ ] **Step 4: 运行** 同 Step 2 确认全部通过（含原有 JSON 用例）。

### Task 3: 重写 jstOrdersScript（exportOrder 页面流程）

**Files:**
- Modify: `src/core/collection/items/jstOrdersScript.ts`
- Modify: `src/core/collection/items/jstItems.test.ts`（替换旧的接口脚本行为测试）

**Interfaces:**
- Consumes: Task 1 的 `parseExportFields`、`paymentPeriodRange`、`DEFAULT_JST_EXPORT_FIELDS_TEXT`；`ScriptContext`（`params.exportFields` 可选，缺省/空用默认清单）。
- Produces: `buildJstOrdersScript(ctx: ScriptContext): string`，生成遵循 `__WB_RESULT__` 协议的脚本，下载文件名 `jst-orders-${period}<ext>`（`ext` 取自 `download.suggestedFilename()` 的扩展名，缺省 `.xlsx`），保存路径 `${outDir}/jst-orders-${period}<ext>`。
- 脚本约定（供单测与真实页面共用）：`page.evaluate(fn, arg)` 的 `arg` 带 `step` 字段，各步骤为：
  - `step: 'probeExportOrder'` → 返回 `{ ready: boolean, loginRequired: boolean, url: string }`
  - `step: 'readExportLogs'` → 返回 `{ ok: boolean, records: { autoId: string; status: string; remark: string }[] , error?: string }`
  - `step: 'applyExportFields', fields: string[]` → 在 `exportfldmap.aspx` 上勾选/排序字段并覆盖保存当前模板；返回 `{ ok: boolean, missing: string[]; forbidden: string[]; error?: string }`（保存并重载后读回校验；`missing` = 页面上找不到的字段，`forbidden` = 存在但无导出权限的字段）
  - `step: 'applyPayDateFilter', start: string, end: string` → 在筛选 iframe 切付款时间、填起止并查询；返回 `{ ok: boolean, count?: number, error?: string }`
  - `step: 'triggerExport'` → 触发「导出所有符合条件的订单」并自动确认弹窗；返回 `{ ok: boolean, error?: string }`（等待“导出任务创建成功”提示；出现“导出前请设置查询条件！”等提示视为失败）
  - `step: 'startDownload', autoId: string` → 在导出记录页点击该行的“下载”（配合 `page.waitForEvent('download')` 捕获文件），返回 `{ ok: boolean, error?: string }`
- 协议常量：确认/消息关键词、轮询间隔 `3000ms`、导出记录等待上限 `300000ms`、登录检测关键词沿用 `/login|passport|sso|登录/i` 与页面标题含“订单导出/导出订单”。

- [ ] **Step 1: 写失败测试** `jstItems.test.ts`：
  - 脚本字符串用例：包含 `https://gyl.scm121.com/channel/my/exportOrder`、`exportfldmap.aspx`、`export_log.aspx`、`pay_date`、`付款时间`、`2026-11-01 00:00:00`、`2026-11-30 23:59:59`、配置中的字段名、`jst-orders-2026-11`、`__WB_RESULT__`；不包含 `detail_order.aspx`；`new AsyncFunction(script)` 不抛错。
  - 行为用例（用 fake page + `executeScript`，`evaluate(fn, arg)` 按 `arg.step` 分发；fake 提供 `goto/url/title/evaluate/waitForEvent/finish` 等最小方法）：
    1. 成功：probe ready → applyExportFields ok → readExportLogs 返回基线 `[{autoId:'old-1',...}]` → applyPayDateFilter ok → triggerExport ok → 之后 readExportLogs 返回 `old-1` + 新记录 `new-2` 状态 `下载完成` → startDownload ok → fake download 触发 `waitForEvent('download')`，`suggestedFilename()` 返回 `订单导出_2026-11.xlsx`，`saveAs()` 记录目标路径；断言输出 `ok`、downloads 名 `jst-orders-2026-11.xlsx`、路径在 `ctx.outDir`、`task.finish` 调用 1 次、visited URL 含 exportOrder/exportfldmap/export_log；断言 applyExportFields 收到 `fields` = 默认清单；applyPayDateFilter 收到 `start/end`。
    2. 旧记录不被误认：readExportLogs 返回基线旧记录 + 一条状态为 `生成文件失败` 的新记录 → 输出 `failed` 且 message 含 `生成文件失败` 或 `导出失败`；download 未被调用。
    3. 字段缺失/无权限：applyExportFields 返回 `{ ok: false, missing: [], forbidden: ['手机'], error: '' }` → `failed`，message 含 `手机` 与 `导出字段`；不再 goto 导出页。
    4. 登录失效：probe 返回 `{ ready: false, loginRequired: true, url: 'https://passport.scm121.com/login' }` → `login_required` + 固定登录消息，`task.finish` 调用 1 次。
    5. 筛选或导出失败：applyPayDateFilter 返回 `{ ok: false, error: '查询超时' }` → `failed` 含 `查询超时`；triggerExport 返回 `{ ok: false, error: '导出前请设置查询条件！' }` → `failed` 含该消息。
    6. 自定义 `params.exportFields = '内部订单号，店铺名称;数量'` → applyExportFields 收到 `['内部订单号','店铺名称','数量']`。
- [ ] **Step 2: 运行** `npx vitest run src/core/collection/items/jstItems.test.ts` 确认失败。
- [ ] **Step 3: 实现 `jstOrdersScript.ts`**：按 Interfaces 的步骤实现（页面内 DOM 逻辑写在 `page.evaluate` 回调里；切换 iframe 用递归查找 `contentDocument.location.href` 含 `order/filter/filter.aspx` / `order/export/exportorder.aspx` 的文档；步骤间用 `await new Promise(r => setTimeout(r, ms))` 控制短轮询，首轮立即执行，成功路径不额外等待；导出前先读基线 `auto_id`，之后只接受不在基线中的新记录；任何步骤失败/超时立即返回 failed；`finally` 中 `task.finish({ keep: [] })`）。
- [ ] **Step 4: 运行** 同 Step 2 确认全部通过。

### Task 4: 真实环境验证与选择器校准

**Files:**
- Modify: `src/core/collection/items/jstOrdersScript.ts`（按真实页面校准 DOM 选择器/等待条件）
- Modify: `src/core/collection/items/jstItems.test.ts`（若步骤接口/返回值有调整同步更新）

**说明：** 用账号「二组」的 EGO profile（`acct-acct-522273`）在真实站点跑通一次 `jst-orders` 2026-11 采集。该步骤会覆盖该账号 ERP 导出字段模板（默认清单与其当前勾选一致）并在导出记录里新增一条导出记录（不删除）。

- [ ] **Step 1:** 读取 `ego-browser skill` 指南，用 `ego-browser nodejs` 在 `profileId: 'acct-acct-522273'` 的临时 task space 中逐项验证：导出字段页保存并重载后勾选/顺序与清单一致；筛选 iframe 切付款时间并查询生效；导出确认弹窗与“导出任务创建成功”可被检测；导出记录页新记录状态与“下载”按钮可触发文件下载；确认导出文件的真实扩展名与格式（用 `readSheetRows` 读取表头/行数）。
- [ ] **Step 2:** 按实测结果校准 `jstOrdersScript.ts` 的选择器、确认按钮文字、等待条件与成功后清理（`task.finish({ keep: [] })`），保持 Interfaces 的 step 名称与返回结构不变（只填实页面内 DOM 逻辑）。若真实文件不是 `.xlsx` 导致 `readSheetRows` 无法读取，先停下报告，不要擅自改方案。
- [ ] **Step 3:** 用生成的真实脚本对 2026-11 执行一次完整运行（通过临时文件/`node --experimental-strip-types` 等方式生成脚本后交给 `ego-browser nodejs`），断言 stdout 最后一行 `__WB_RESULT__` 为 `status:'ok'`、downloads 路径存在；用 `readSheetRows` 读取该文件确认表头 = 配置字段、行数 > 0，并把行对象经现有 `writeCollectionRows` 语义可正常入库（可在临时内存库验证）。
- [ ] **Step 4:** 复跑 `npx vitest run src/core/collection/items/jstItems.test.ts src/core/collection/runner.test.ts`、`npm run typecheck`、`npm test` 全部通过；确认没有遗留的 ego task space。

### Task 5: 修复 readSheetRows 读取聚水潭导出 xlsx（CDATA 字符串丢失）

**背景（Task 4 真实导出发现）：** 聚水潭导出的 xlsx 在 `xl/worksheets/sheet1.xml` 中使用 `t="inlineStr"` 且文本包在 `<![CDATA[...]]>` 中（如 `<c r="A1" t="inlineStr" s="1"><is><t><![CDATA[内部订单号]]></t></is></c>`）。ExcelJS 4.4.0 的 saxes 解析会丢弃 CDATA 内容，`readSheetRows` 返回空表头与 `{}` 行，导致动态表建不出业务列。

**Files:**
- Modify: `package.json`（dependencies 增加 `"jszip": "^3.10.1"`，node_modules 已随 exceljs 安装）
- Modify: `src/core/imports/sheet.ts`
- Modify: `src/core/imports/sheet.test.ts`

**Interfaces:**
- `readSheetRows(filePath: string, sheetName?: string): Promise<Record<string, CellValue>[]>` 签名与返回不变。
- 内部新增：读文件 buffer → `JSZip.loadAsync` → 对 `xl/worksheets/*.xml` 与 `xl/sharedStrings.xml` 中的 `<![CDATA[...]]>` 解包为 XML 转义文本（`&`→`&amp;`、`<`→`&lt;`、`>`→`&gt;`）→ 仅在发生替换时 `generateAsync({ type: 'nodebuffer' })` 重新打包 → `wb.xlsx.load(buffer)`；无 CDATA / 非 zip 时直接 `wb.xlsx.load(原始 buffer)`（保持 ExcelJS 原有报错行为）。
- 现有 `sheet.test.ts` 行为全部保持通过。

- [ ] **Step 1: 写失败测试** `sheet.test.ts` 新增：
  1. 用 ExcelJS 写一个普通 xlsx（表头 `['内部订单号','店铺','金额','备注']`、行含中文与 `A&B<C>D` 特殊字符），再用 JSZip 把 `xl/sharedStrings.xml` 各 `<t>...</t>` 内容包成 `<![CDATA[...]]>`；断言 `readSheetRows` 返回正确表头与值（当前实现会得到空/{} → RED）。
  2. inlineStr CDATA 用例：构造/改写 sheet XML 使单元格为 `<c r="A1" t="inlineStr"><is><t><![CDATA[内部订单号]]></t></is></c>` 形式，断言表头与值可读出。
- [ ] **Step 2: 运行** `npx vitest run src/core/imports/sheet.test.ts` 确认新用例失败。
- [ ] **Step 3: 实现** `sheet.ts` 的 CDATA 解包加载逻辑与 `package.json` 的 jszip 依赖。
- [ ] **Step 4: 运行** `npx vitest run src/core/imports/sheet.test.ts` 确认通过；并用临时脚本/vitest 调用 `readSheetRows` 读取真实导出文件 `.superpowers/sdd/2026-12-18-jst-export-order-collection/live-run/out/jst-orders-2026-11.xlsx`，确认返回 542 行且第一行对象键顺序/内容为 29 个默认字段（把命令与输出写入报告，不把工作区文件路径写进单测）。运行 `npm run typecheck` 通过。
