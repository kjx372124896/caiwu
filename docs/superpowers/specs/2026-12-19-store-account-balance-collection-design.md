# 店铺账号账户余额采集项设计

日期：2026-12-19
状态：已确认

## 1. 目标

在采集管理页新增第三个内置采集项 `store-account-balance`（店铺账号-账户余额），
在账号的 EGO profile 中依次抓取账期（`YYYY-MM`，自然月）的三项期末余额并写入一张动态数据表：

1. 千牛「资金管理 → 聚合结算账户 → 月汇总」页（`https://myseller.taobao.com/home.htm/whale-accountant/pay/capital/home?active=fund_month`）的**期末余额**。
2. 阿里妈妈万相台「账户明细」页（`https://one.alimama.com/index.html#!/account/detail?...`）按交易日期筛选账期后，最新一条流水的**操作后余额**。
3. 千牛「账户明细 → 保证金账户 → 保证金流水 → 现金账单」页（外层页面内嵌 `https://jibu.taobao.com/?onlybill=true&nolayout=true#/home`）按完成时间筛选账期后，最新一条流水的**现金总余额**。

## 2. 非目标

- 不改运行器、服务端入库协议与数据管理页；不新增统计项。
- 不抓取明细流水、充值记录或优惠券数据。
- 不处理多店铺账号聚合；每个账号每账期一行。

## 3. 现场实测结论（2026-12-19）

- 三个页面均可在已登录的 EGO profile 中直接打开；保证金内容在外层页面的跨域 iframe（`jibu.taobao.com`）内，直接打开同一 iframe 地址即可操作同一页面，避免跨域 iframe 访问。
- **聚合结算账户**：页面是 React SPA；点击「起始日期」输入框弹出 Next Design 月份范围选择器（`.next-date-picker2-overlay`，两个年份面板，`td[title="YYYY-MM"]`，头部双箭头按年翻页）。选定 `2026-11 ~ 2026-11` 后点「搜索」，表格行 `202611 | 24 | 1,629.37 | 8 | 13,460.40 | 16 | 4639.95`；期末余额为 `4639.95`。空账期表格行显示「没有数据」；月账单次月 10 日产出，查询区间最多 1 个月。
- **万相台**：直接访问哈希路由 `#/account/detail?currentPage=1&cashStart=YYYY-MM-01&cashEnd=YYYY-MM-DD` 即按「交易日期」过滤（实测 2026-10 返回 10 月数据）。表格按记账时间倒序，首行 2026-11 的操作后余额为 `￥10,433.15`。查询区间不能超过 1 年（提示「起止时间不可超过1年」）；无数据时页面显示「暂无相关数据」。
- **保证金**：日期为 Next Design 日范围选择器（`input[placeholder="开始"]` / `input[placeholder="结束"]`，`td[title="YYYY-MM-DD"]`，头部单箭头逐月翻页、双箭头逐年翻页）。选定 `2026-11-01 ~ 2026-11-30` 点「搜索」后，首行 2026-11-20 的现金总余额为 `500.00`（单元格文本含「明细」按钮文字，需剥离）。空账期表格行显示「没有数据」。

## 4. 方案选择

- **选定方案：沿用现有「脚本写 JSON 行数组文件 + `downloads` 上传」协议。**
  脚本把三行结果写成 `${outDir}/store-account-balance-${period}.json`（内容为 `[{ ... }]`），
  返回 `{ status: 'ok', downloads: [{ path, name }] }`；运行器与服务端已有的 `.json` 解析/动态表入库原样复用，
  并保留原始文件供追溯。
- 备选（未选）：把 `ScriptResult.data` 内联传给运行器并新增服务端接口——需要改桌面端运行器、上传接口与测试，且丢失原始文件记录。

失败策略：任一来源失败（登录失效、页面结构异常、金额无法解析等）即本次运行整体失败并说明来源与原因，不写入残缺行；
任一页面登录态失效统一返回 `login_required`，消息「店铺账号登录已失效，请在环境中重新登录」。

## 5. 设计

### 5.1 采集项元数据（`src/core/collection/items/storeAccountBalance.ts`）

- `id: 'store-account-balance'`
- `name: '店铺账号-账户余额'`
- `description`：说明抓取三个页面的期末余额。
- `categoryHint: '店铺账号'`（配置弹窗默认预选内置「店铺账号」分类）
- `tableName: '店铺账号余额'`，`tableTitle: '店铺账号余额'`
- `paramFields: []`，`paramsSchema: z.object({})`（账期由运行器注入 `params.period`）
- 在 `src/core/collection/items/index.ts` 的 `BUILTIN_COLLECTION_ITEMS` 中注册为第三项。

### 5.2 输出行（一行）

| 列 | 值示例 | 说明 |
| --- | --- | --- |
| `店铺账号` | `德国Orymia欧瑞米亚品质生活` | `ctx.accountName` |
| `月份` | `2026-11` | 账期（系统列 `账期` 不在数据管理页展示，另存业务列便于查看） |
| `聚合结算账户期末余额` | `4639.95` | 去除 `￥`/千分位，保留页面小数文本 |
| `万相台期末余额` | `10433.15` | 同上 |
| `保证金期末余额` | `500.00` | 同上 |

### 5.3 脚本流程（`storeAccountBalanceScript.ts`）

配置包含 `taskSpaceName/profileDirName/accountName/period/outDir/fileNameBase = store-account-balance-${period}`、
三个 URL、`monthStart/monthEnd/fallbackStart`、`loginMessage` 与轮询参数。单个 task space、单个 Page，按顺序 `goto`：

1. **聚合结算账户**：打开月汇总页 → 轮询页面就绪（起始/结束日期输入框与「搜索」按钮）；点击起始日期输入框，在月份范围面板逐年翻到目标年份并依次点击 `YYYY-MM` 两次选中同月起止 → 点「搜索」→ 读取表头（含「期末余额」）与数据行（首列 6 位年月），由纯函数按 `YYYYMM` 取下期末余额。
   - `-` / `--` → 失败「账期 `<period>` 的期末余额暂未提供」；无该月行 → 失败「未找到账期 `<period>` 的月汇总记录（月账单于次月10日产出）」。
2. **万相台**：打开带 `cashStart=账期首日&cashEnd=账期末日` 的账户明细页 → 轮询表头「记账时间」与数据行或「暂无相关数据」→ 纯函数筛选交易日期在区间内的行，按记账时间倒序取最新一行操作后余额。
   - 账期内无流水 → 用 `fallbackStart`（`账期末日` 往前 364 天，保证不超过 1 年限制）到 `账期末日` 重新打开并取最新一行余额；仍无数据 → 失败「万相台：未找到账期 `<period>` 及之前一年内的交易记录」。
3. **保证金**：打开 `jibu.taobao.com` 现金账单页 → 轮询就绪（开始/结束输入框与表头「完成时间」）→ 点击「开始」输入框，用日范围面板翻到目标年月并点击起始日期，再点击结束日期 → 点「搜索」→ 轮询表头与数据行或空状态 → 纯函数筛选完成时间在区间内的行，按完成时间倒序取最新一行现金总余额；无流水时按与万相台相同的 `fallbackStart` 重选日期重搜一次，仍无数据则失败。
4. 三项成功后写 JSON 行文件并返回 `downloads`；`finally` 中尽力 `task.finish({ keep: [] })`。
5. `page.evaluate` 步骤按 `step` 分发：`probeSettlement`、`pickSettlementMonth`、`searchSettlement`、`readSettlement`、`readWanxiangtai`、`probeDeposit`、`pickDepositRange`、`searchDeposit`、`readDeposit`。登录检测：URL/标题命中 `login.taobao.com|login.alimama.com|passport|/login` 或页面存在登录表单（`#fm-login-id`、`input[name="fm-login-id"]`、`input[name="loginId"]`、`input[name="login-password"]`）即 `login_required`。

### 5.4 纯函数（`storeAccountBalancePure.ts`）

保持无依赖、无模板字符串、可被 `Function.prototype.toString` 嵌入脚本或直接单测：

- `normalizeMoney(value)`：从文本提取首个金额（剥离 `￥`/`¥`/空格/千分位与「明细」等尾随文字），匹配 `^-?\d+(?:\.\d+)?$` 返回字符串，否则 `null`。
- `parseTableDateTime(value)`：`YYYY-MM-DD[ HH:mm:ss]` → 毫秒时间戳，不可解析返回 `null`。
- `lookbackStartDate(endDate)`：`endDate` 往前 364 天的 `YYYY-MM-DD`（用 UTC 日期计算，保证在万相台 1 年限制内）。
- `selectSettlementBalance(headers, rows, period)` → `{ ok, balance, error }`：按表头定位日期列与「期末余额」列，按 `YYYYMM` 匹配行并规范化金额。
- `selectLatestBalance(headers, rows, dateHeaderName, balanceHeaderName, dateColumnFallback, balanceColumnFallback, startDate, endDate)`：
  统一的「按表头定位日期列/余额列 → 过滤日期在闭区间内的行 → 按日期时间倒序取首行 → 规范化余额」，
  返回 `{ ok, balance, matched, total, error }`；无匹配行为 `{ ok: false, balance: null, matched: 0, total, error: '' }`，由脚本决定是否回退查询或报错。
  万相台与保证金各自的表头名与列位置：万相台日期列「交易日期」/时间列「记账时间」（排序用）/余额列「操作后余额」；保证金日期时间列「完成时间」/余额列「现金总余额」。

### 5.5 测试

- `storeAccountBalance.test.ts`：
  - 元数据与注册：`BUILTIN_COLLECTION_ITEMS` 三项且顺序为 `jst-orders`、`alibaba-orders`、`store-account-balance`；表名 `店铺账号余额`；脚本可 `new AsyncFunction` 解析并包含三个 URL、步骤名、`__WB_RESULT__`、账期日期。
  - 纯函数：金额规范化（千分位、￥、负号、「500.00明细」、`-`/乱码返回 null）、回退起始日期（闰年边界）、三个选择函数的正常/空/越界/缺列/非法金额场景。
  - 脚本行为（fake page 按 step 分发 + fake 文件系统）：成功流程写入 JSON（5 个字段值正确）并返回 `ok` 与 download；聚合无行/`-` 失败；万相台账期无流水时按 `fallbackStart` 重试成功、仍无数据失败；保证金无流水回退成功/失败；任一探测或读取检测到登录态 → `login_required` 且不写文件；task.finish 始终调用一次。
- 更新断言内置采集项列表的既有测试：`alibabaItems.test.ts`、`jstItems.test.ts`、`app.test.ts`、`ipc.test.ts`。
- 回归：`npm test`、`npm run typecheck`、`npm run build`。
- 真机验证：用 EGO profile 执行生成的脚本采集 2026-11，确认三个余额与页面截图一致（`4639.95 / 10433.15 / 500.00`），并把生成的 JSON 走现有服务端上传（或解析验证）确认表结构与数据。

## 6. 风险与约束

- 三处页面均为前端 SPA/Next Design 组件；若页面改版需按现有聚水潭/1688 采集项同样的方式校准选择器。
- 万相台只从第一页（每页 20 条，按记账时间倒序）取首行；账期内最新一条流水必然在第一页首行。
- 保证金直接打开内嵌 iframe 地址而非外层千牛页面；若 jibu 站点调整路径需同步更新脚本常量。
- 月账单于次月 10 日产出；在产账前采集上月以外的最近月份可能无月汇总行，脚本会给出明确失败信息。
