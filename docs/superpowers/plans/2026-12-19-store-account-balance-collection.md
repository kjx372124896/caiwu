# 店铺账号账户余额采集项实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:test-driven-development per task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 新增第三个内置采集项 `store-account-balance`，一次采集写入某店铺账号某账期的聚合结算账户/万相台/保证金三个期末余额。

**Architecture:** 采集脚本在账号的 EGO profile 中依次操作千牛聚合结算账户月汇总页、阿里妈妈万相台账户明细页、保证金 jibu 现金账单页，把结果写成 1 行对象的 JSON 文件交给现有 `downloads` 上传协议入库（服务端与运行器零改动）。页面解析决策提炼为可嵌入、可单测的纯函数。

**Tech Stack:** TypeScript、zod、vitest、EGO browser（`ego-browser nodejs` 脚本）。

**Spec:** `docs/superpowers/specs/2026-12-19-store-account-balance-collection-design.md`

## Global Constraints

- 动态表名必须符合中文表名规则（以中文开头，仅中文/数字，≤63 字节）：`店铺账号余额`。
- 金额列写成去 `￥`/千分位的数字文本：`4639.95` / `10433.15` / `500.00`。
- 纯函数不得引用模块级变量、不得使用模板字符串（会被 `Function.prototype.toString` 嵌入脚本）。
- 登录失效统一消息：`店铺账号登录已失效，请在环境中重新登录`。
- 脚本协议：`__WB_RESULT__` + JSON 输出到 stdout 一行；`finally` 中尽力 `task.finish({ keep: [] })`。

## Review Focus

- 账期为当前月份或月账单未产出月份时，月汇总页显示「没有数据」或余额 `-`：必须明确失败而不是写入 0/空余额。
- 万相台/保证金账期无流水时，回退查询起点必须不早于 1 年（万相台提示「起止时间不可超过1年」）。
- 金额单元格带尾随文字（`500.00明细`）或千分位/货币符号：必须解析为纯数字文本，不得解析失败或错位。
- 任一页面登录态失效：返回 `login_required`，不得把登录页当普通页面解析出错误余额。
- 日期范围选择器需要跨年翻页时：必须真的选中账期起止日期并校验输入框值，否则会读到默认区间的数据。

---

### Task 1: 纯解析与决策函数

**Files:**
- Create: `src/core/collection/items/storeAccountBalancePure.ts`
- Test: `src/core/collection/items/storeAccountBalance.test.ts`（纯函数部分）

**Interfaces:**
- Produces:
  - `normalizeMoney(value: unknown): string | null`
  - `parseTableDateTime(value: unknown): number | null`
  - `lookbackStartDate(endDate: string): string`
  - `selectSettlementBalance(headers: unknown, rows: unknown, period: string): { ok: boolean; balance: string | null; error: string }`
  - `selectLatestBalance(headers: unknown, rows: unknown, dateHeader: string, balanceHeader: string, dateCol: number, balanceCol: number, timeHeader: string, timeCol: number, startDate: string, endDate: string): { ok: boolean; balance: string | null; matched: number; total: number; error: string }`

- [ ] 写失败测试：金额解析、时间解析、回退日期（含闰年）、结算月汇总行选择（命中/`-`/无行/缺列）、最新余额选择（按时间倒序取首行、区间过滤、越界行、空表、非法金额）。
- [ ] 运行 `npx vitest run src/core/collection/items/storeAccountBalance.test.ts` 确认失败。
- [ ] 实现 `storeAccountBalancePure.ts` 使测试通过。
- [ ] 运行测试确认通过。

### Task 2: 脚本生成器

**Files:**
- Create: `src/core/collection/items/storeAccountBalanceScript.ts`
- Test: `src/core/collection/items/storeAccountBalance.test.ts`（脚本行为部分，fake page 按 step 分发）

**Interfaces:**
- Consumes: Task 1 的纯函数。
- Produces: `buildStoreAccountBalanceScript(ctx: ScriptContext): string`，步骤名 `probeSettlement` / `pickSettlementMonth` / `searchSettlement` / `readSettlement` / `readWanxiangtai` / `probeDeposit` / `pickDepositRange` / `searchDeposit` / `readDeposit`。

- [ ] 写失败测试：成功流程写入 `${outDir}/store-account-balance-2026-11.json`（含 `店铺账号`/`月份`/三个余额）、处理 `probe->pick->search->read` 顺序、登录态、聚合无行、万相台/保证金空数据回退（调用第二次 goto 使用 `lookbackStartDate`）、回退仍空失败、`task.finish` 调用。
- [ ] 运行测试确认失败。
- [ ] 实现脚本生成器（内嵌 stepFn：登录检测、Next Design 月/日范围选择器操作、表格读取）。
- [ ] 运行测试确认通过。

### Task 3: 采集项注册与既有测试更新

**Files:**
- Create: `src/core/collection/items/storeAccountBalance.ts`
- Modify: `src/core/collection/items/index.ts`
- Modify tests: `src/core/collection/items/alibabaItems.test.ts`、`src/core/collection/items/jstItems.test.ts`、`src/core/app.test.ts`、`src/main/ipc.test.ts`

- [ ] 写元数据与注册断言测试（id/name/categoryHint/tableName/tableTitle/paramsSchema、三项顺序）。
- [ ] 实现采集项并注册到 `BUILTIN_COLLECTION_ITEMS`。
- [ ] 更新受影响的列表断言。
- [ ] 运行 `npm test`、`npm run typecheck`、`npm run build` 全部通过。

### Task 4: 真机验证

- [ ] 用生成的脚本在已登录 EGO profile 中执行 2026-11 采集，核对返回 JSON 三个余额为 `4639.95` / `10433.15` / `500.00`。
- [ ] 验证 JSON 行可被现有服务端/解析逻辑入库（或本地解析校验）；确认 `task.finish` 清理任务空间。
- [ ] 更新 `README.md` 采集项说明与设计文档引用。
