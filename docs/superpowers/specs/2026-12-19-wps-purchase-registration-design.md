# WPS 采购登记采集设计

日期：2026-12-19
状态：已确认

## 1. 目标

- 调整内置账号分类：删除内置「采购支付宝」分类；新增内置「WPS」分类（环境目录前缀 `wps`，排在「阿里巴巴」之后）。
- 「WPS」分类下只有一个**内置固定 WPS 账号**，拥有独立 EGO profile；默认打开页面为金山文档登录页；账号不能新增、删除或改名，退出/切换账号均在 profile 内操作；WPS 分类下用户能新增/删除的只有在线表格。
- 账号管理里为内置 WPS 账号绑定多份金山文档在线表格链接，每份链接关联一个现有「店铺账号」分类下的店铺。
- 新增采集项 `wps-purchase-registration`「WPS-采购登记」，数据表为 `采购登记明细`。
- 采集项的配置弹窗按表格维护映射：勾选要采集的店铺表格 → 指定采购子表 → 指定表头行号（默认第 1 行）→ 把 5 个采集字段映射到该子表的表头：
  `日期`、`子订单编号`、`采购单号`、`登记采购金额`、`登记退款金额`。
- 子表名和表头列名通过 WPS 内置账号的独立 EGO profile 实时读取金山文档获得；配置保存后复用，除非用户主动刷新或表格有变动，否则不重复读取。
- 采集时按所选账期（`YYYY-MM`）筛选 `日期` 列所在月份的行，全部保留（不合并、不去重），统一转换为固定字段写入同一张数据表；数据表固定字段为 `店铺`、`日期`、`子订单编号`、`采购单号`、`登记采购金额`、`登记退款金额`（`店铺` 取绑定店铺账号的名称），数据同时归属到对应店铺账号。

## 2. 非目标

- 不实现采购登记与支付宝/1688 的核对统计项。
- 不接入金山文档开放平台 API；数据读取走 EGO 浏览器登录态（方案 A）。
- 不为每份在线表格创建单独的 EGO profile / 账号；也不允许 WPS 采集使用其他账号/EGO 环境。
- 允许在 WPS 分类下新增或删除账号、或把 WPS 登录环境与其他账号混用。
- 不改变现有聚水潭、1688、店铺余额采集项及手动导入流程。

## 3. 方案选择

### 3.1 读取金山文档数据

| 方案 | 说明 | 取舍 |
| --- | --- | --- |
| **A（已确认）** | EGO profile 打开金山文档页面，在页面上下文调用网页自身接口读取子表名、表头行与单元格数据 | 沿用现有采集脚本体系，速度快、可读大表、复用登录态；依赖网页接口，改版时需调整适配 |
| B | 打开页面读取 DOM / 模拟复制粘贴 | 虚拟滚动会漏行、慢、易失效 |
| C | 金山文档开放平台 API | 需要企业应用凭证和单独授权，无法复用 EGO 登录态 |

### 3.2 采集运行粒度

考虑过两种：

1. 每个 WPS 账号一次运行，脚本遍历全部勾选表格，下载多个文件。
2. **每份勾选的店铺表格一次运行（已选）**：运行记录与原始文件归属到对应店铺账号，执行时始终使用内置 WPS 账号的独立 profile。

选择 2：原始文件、数据行天然归属到店铺账号（`账号编号` = 店铺账号），单个店铺失败不影响其他店铺，重试也按店铺独立。

### 3.3 配置存储

- 表格链接与店铺的绑定：新建本机 SQLite 表 `wps_spreadsheets`（WPS 账号与多份链接是一对多，不适合塞进账号字段）。
- 采集项映射（勾选哪些表格、子表、表头行号、5 个字段映射）：存入现有 `collection_bindings.params_json`，由采集项自己的 zod schema 校验，沿用现有绑定保存通道。

## 4. 设计

### 4.1 内置分类调整（含本机 SQLite 迁移）

`src/core/accounts/categories.ts`：

- `BUILTIN_CATEGORIES` 顺序改为：
  1. `builtin-category-jst` 聚水潭（`jst`）
  2. `builtin-category-store` 店铺账号（`store`）
  3. `builtin-category-alibaba` 阿里巴巴（`alibaba`）
  4. `builtin-category-wps` WPS（`wps`）
- 删除原有 `builtin-category-purchase-alipay` 配置。
- `seedBuiltInCategories` 启动时**直接删除**名为「采购支付宝」的分类（含旧 id `builtin-category-purchase-alipay`），并同步清理本机 SQLite 中依赖它的记录，避免外键/悬空引用：
  - 删除该分类下的账号（`accounts`）及其 `account_field_values`；
  - 删除涉及这些账号的 `account_links`、`wps_spreadsheets` 绑定；
  - 删除该分类的 `category_fields` 及对应 `account_field_values`；
  - 删除涉及该分类的 `category_relations` 及对应 `account_links`；
  - `collection_bindings.category_id` 指向该分类时置空，并从 `account_ids_json` 中移除已删账号；
  - `stat_bindings.store_category_id` 指向该分类时置空；
  - 最后删除分类本身。
  - **不删除磁盘上的 EGO 环境目录**（数据库记录清理后目录保留，避免误删浏览器数据）。
- 若已有用户自建的「WPS」分类，按现有“按名称复用”逻辑保留原 ID/数据并标记为内置。
- 确保内置 WPS 账号存在（固定 id `builtin-wps-account`、名称 `WPS`、分类为 WPS、独立 profile 目录名 `WPS`、`default_login_url` 为金山文档登录页）：
  - 启动时若不存在则创建账号记录；profile 目录在首次打开环境时按现有 EGO profile 初始化流程创建并登记，登录状态初始为 `待登录`。
  - 该账号不可新增、不可删除、不可改名、不可修改默认登录页；后端拒绝相关操作，界面也不提供入口。
  - 后端拒绝在 WPS 分类下创建其他账号；WPS 分类下可新增/删除的只有在线表格绑定。
  - WPS 的退出/切换账号由用户在打开的 WPS profile 窗口内自行操作。

本机 SQLite 迁移 v8 同时包含：

```sql
ALTER TABLE collection_runs ADD COLUMN executor_account_id TEXT;
```

已有运行记录该列为 NULL；`CollectionRun` 增加 `executorAccountId: string | null`。普通采集项该列可为空或与 `account_id` 相同；WPS 采集项写入实际执行所用的 WPS 账号 id（`builtin-wps-account`），供“打开环境登录”定位正确的 EGO profile。

### 4.2 本机 SQLite：WPS 在线表格绑定

新增迁移 v8：

```sql
CREATE TABLE wps_spreadsheets (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  store_account_id TEXT NOT NULL UNIQUE REFERENCES accounts(id),
  url TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_wps_spreadsheets_account_url ON wps_spreadsheets(account_id, url);
```

规则：

- `account_id` 固定为内置 WPS 账号；`store_account_id` 必须是「店铺账号」分类下的账号。
- 一个店铺只能绑定一份在线表格（`store_account_id` 全局唯一，符合“一个店铺一份在线表格”）；同一 WPS 账号下不能重复绑定同一 URL。
- URL 必须是 `http://` 或 `https://`，主机名以 `kdocs.cn` 结尾（金山文档）；保存前去掉首尾空白。
- 删除店铺账号时，若仍被 `wps_spreadsheets` 引用，拒绝删除并提示先解除 WPS 在线表格绑定（与现有“仍被采集项勾选”的保护方式一致）。
- 内置 WPS 账号不可删除；删除的只有在线表格绑定本身。删除绑定后，已保存的采集项映射保留但标记为失效；配置弹窗提示，采集时给出明确错误。

服务层 `createWpsSpreadsheetService(db, ...)`（`src/core/accounts/wpsSpreadsheets.ts`）提供：

- `list(filter?: { accountId?: string })`
- `replaceForAccount(accountId, entries: { id?: string; storeAccountId: string; url: string }[])`：校验后事务内全量替换该账号的绑定（保留已有 id 的创建时间，按提交顺序写 `sort_order`）。

### 4.3 账号管理界面

- WPS 分类页面不显示「新增账号」按钮，也不允许账号的编辑/删除操作；只显示内置 WPS 账号这一条固定环境记录（名称、默认登录页、登录状态、环境目录名），保留「打开环境」「刷新登录状态」。
- 该环境行下方（或「在线表格」管理弹窗）维护绑定的在线表格列表：
  - 每行：在线表格链接输入框 + 店铺下拉（选项来自「店铺账号」分类下的账号）+ 删除按钮；
  - 「＋ 新增在线表格」按钮；
  - 保存调用 `replaceForAccount(WPS_ACCOUNT_ID, entries)`；只增删改在线表格，不涉及账号本身。
- 若没有「店铺账号」分类下的账号，显示提示“请先在店铺账号分类中创建店铺账号”。
- 内置 WPS 账号拥有独立 EGO profile，默认登录页为金山文档登录页；所有在线表格共用此 profile。后端拒绝在 WPS 分类下新增账号、删除/改名/修改默认登录页内置 WPS 账号。

### 4.4 新采集项定义

`src/core/collection/items/wpsPurchaseRegistration.ts`（注册到 `BUILTIN_COLLECTION_ITEMS`）：

- `id: 'wps-purchase-registration'`
- `name: 'WPS-采购登记'`
- `description`: 说明通过金山文档在线表格采集采购登记，按日期筛选账期并统一为 6 个字段。
- `categoryHint: 'WPS'`
- `tableName: '采购登记明细'`，`tableTitle: '采购登记明细'`
- `paramFields: []`（映射配置由专用配置界面维护，不通过通用文本参数）
- 固定字段常量：

```ts
export const WPS_PURCHASE_FIELDS = [
  { key: 'date', label: '日期', column: '日期' },
  { key: 'subOrderNo', label: '子订单编号', column: '子订单编号' },
  { key: 'purchaseNo', label: '采购单号', column: '采购单号' },
  { key: 'purchaseAmount', label: '登记采购金额', column: '登记采购金额' },
  { key: 'refundAmount', label: '登记退款金额', column: '登记退款金额' },
] as const
```

- `fixedColumns: ['店铺', '日期', '子订单编号', '采购单号', '登记采购金额', '登记退款金额']`（`CollectionItem` 新增可选字段）：服务端建表/写元数据时始终保证这 6 列存在，即使该次采集 0 行。`店铺` 列由采集脚本按绑定的店铺账号名称写入每行。
- `paramsSchema` 结构（保存在 `collection_bindings.params_json`）：

```ts
{
  tables: Array<{
    spreadsheetId: string            // wps_spreadsheets.id
    sheetName: string                // 采购子表名
    headerRow: number                // 1 起始，默认 1
    columns: {
      date: string
      subOrderNo: string
      purchaseNo: string
      purchaseAmount: string
      refundAmount: string
    }
  }>
}
```

校验：`tables` 至少 1 项；`spreadsheetId` 不重复；`headerRow` 为正整数；5 个映射值均非空（去首尾空白）；保存时 `spreadsheetId` 必须仍存在于 `wps_spreadsheets`。

### 4.5 实时读取子表与表头

- 在 `ego-browser nodejs` 中**只能使用内置 WPS 账号的独立 profile** 打开已绑定的金山文档链接；不使用其他账号或 EGO 环境：
  - 检测登录跳转/登录页 → 返回 `login_required`，界面提示“请先打开 WPS 环境登录”。
  - 调用页面上下文中的金山文档内部接口获取工作簿子表列表；
  - 指定子表与表头行号后，返回该行非空单元格文本作为表头候选列（按列顺序返回；重名列取第一个匹配）。
- 新增 IPC / preload / `WorkbenchApp` / `WorkbenchApi` 方法：
  - `collection.inspectWpsSpreadsheet({ spreadsheetId, sheetName?, headerRow? })`
    - 不传 `sheetName`：返回 `{ sheets: string[] }`
    - 传 `sheetName`：返回 `{ columns: string[] }`（读取 `headerRow`，默认 1）
  - 内部固定使用内置 WPS 账号的 profile；该调用使用较短超时（60 秒），不创建采集批次/运行记录。
- 只在用户操作时触发：勾选表格后点击“读取子表”、选择子表/修改表头行号后点击“读取表头”、或点击“刷新”。**打开配置弹窗时不自动读取**，直接显示已保存的配置。

### 4.6 采集项配置界面

- 不再显示通用的「分类 / 账号」选择；固定使用内置 WPS 账号。
- 列出已绑定的在线表格：复选框 + 店铺名称 + 链接 + 已保存配置摘要（子表名 / 表头行号）。
- 勾选某份表格后展开该表格的映射区：
  - 「子表」下拉（来自实时读取；已有保存值时直接显示保存值，并保留在选项中）；
  - 「表头行号」数字输入，默认 `1`；
  - 5 个字段各一个下拉：`日期`、`子订单编号`、`采购单号`、`登记采购金额`、`登记退款金额`，选项来自实时读取的表头；已保存值直接回显；
  - 「读取子表 / 刷新」与「读取表头 / 刷新」按钮。
- 保存后写入 `collection_bindings.params_json`；再次打开直接回显，无需重新读取。
- 若已保存的 `spreadsheetId` 已被解绑、或保存的子表/表头不再存在于最新读取结果中，界面显示警告提示，允许用户重新选择或取消勾选。

### 4.7 采集执行

#### 运行展开

`collection/runner.ts` 对 WPS 采集项按 `params.tables` 展开运行队列：

- 每份选中的表格生成一条 `collection_runs`：
  - `account_id` / `account_name` = 对应**店铺账号**（用于数据归属与运行展示）；
  - `executor_account_id` = 内置 WPS 账号 id；实际执行固定使用该 WPS 账号的 `profile_dir_name`，不允许使用其他 EGO 环境；
  - 运行参数包含 `period`、表格 URL、`sheetName`、`headerRow`、`columns`、店铺账号 id 与店铺名称。
- 其他采集项保持原有“每个账号一条运行”的行为。
- 文本/JSON 输出参数结构扩展：`ScriptContext` 保持不变，脚本通过 `params` 获取本次表格配置；`profileDirName` 为 WPS 账号的目录名。
- 采集页“打开环境登录”使用 `run.executorAccountId ?? run.accountId` 打开正确的 EGO 环境，即 WPS 独立 profile（默认页为金山文档登录页）；WPS 账号退出/切换在打开的 profile 内完成。
- 重试 `retryRun`：按运行记录的店铺账号在当前绑定配置中查找对应表格映射并重建运行；若表格已解绑或配置缺失，返回明确失败信息。

#### 采集脚本

`wpsPurchaseRegistrationScript.ts` + 纯函数 `wpsPurchasePure.ts`：

1. 用内置 WPS 账号的独立 profile 打开表格链接；未登录/跳转登录页 → `login_required`（“WPS 登录已失效，请在 WPS 环境中重新登录”）。
2. 读取目标子表数据；子表不存在 → 失败并提示子表名。
3. 按 `headerRow`（1 起始）定位表头行，去除单元格首尾空白后精确匹配 5 个配置的表头；任一缺失 → 失败并列出缺失表头名。
4. 从表头下一行开始读取：
   - 全空行跳过；
   - 解析配置的「日期」列，仅保留 `YYYY-MM` 等于当前账期的行；
   - 常见日期格式（`YYYY-MM-DD`、`YYYY/M/D`、带时间、Excel 日期序列值）归一化为 `YYYY-MM-DD`；
   - 日期为空或无法解析的行跳过并计入日志提示；
   - 其余字段保留单元格显示文本并去首尾空白；
   - 所有符合的行全部保留，不合并、不去重。
5. 每行前加 `店铺` = 绑定的店铺账号名称，按固定 key 输出行对象数组 JSON（`店铺`、`日期`、`子订单编号`、`采购单号`、`登记采购金额`、`登记退款金额`）到 `outDir` 并返回 `downloads`。

日志/消息包含店铺名称与表格名称，便于界面区分是哪家店铺失败。

#### 入库

- 复用现有 `POST /api/raw-files` + `.json` 解析与 `writeCollectionRows`：
  - 来源 `wps-purchase-registration`，账期 `period`，`ownerId` = 店铺账号 id，`ownerName` = 店铺名称；
  - 同一店铺、同一账期、内容相同的文件幂等；内容变化则生成新的当前版本（旧版本历史）。
- 服务端 `writeCollectionRows` 接收 `fixedColumns`，列元数据始终包含 6 个固定列；未采集到行时也建表并显示这 6 列。
- 数据管理页自动出现 `采购登记明细` 表；多店铺数据合并在同一张表，业务列固定为 `店铺`、`日期`、`子订单编号`、`采购单号`、`登记采购金额`、`登记退款金额`，通过 `店铺` 列区分店铺；系统列 `账号编号`、`账期`、`原始文件编号` 保持原有规则。

## 5. 接口与文件改动概览

- `src/core/accounts/categories.ts`：内置分类调整与采购支付宝清理；确保内置 WPS 账号存在。
- `src/core/accounts/wpsSpreadsheets.ts`（新）：绑定服务与校验。
- `src/core/db/schema.ts`：迁移 v8 新表 `wps_spreadsheets` 与 `collection_runs.executor_account_id`。
- `src/core/accounts/accounts.ts`：禁止在 WPS 分类新增账号、禁止删除/改名/修改内置 WPS 账号；删除店铺账号时检查 WPS 绑定引用。
- `src/core/collection/types.ts`：`CollectionItem` 增加可选 `fixedColumns`。
- `src/core/collection/items/wpsPurchaseRegistration.ts`、`wpsPurchaseRegistrationScript.ts`、`wpsPurchasePure.ts`（新）。
- `src/core/collection/runner.ts`：WPS 表格级运行展开、固定使用内置 WPS profile、运行记录 `executorAccountId`、重试解析。
- `src/core/app.ts`、`src/main/ipc.ts`、`src/preload/index.ts`、`src/shared/api.ts`、`src/shared/channels.ts`、`src/renderer/src/env.d.ts`：新增 WPS 绑定读写与表格元数据读取接口。
- `src/server/data/rawFiles.ts`、`src/server/data/tables.ts`：支持 `fixedColumns`。
- `src/renderer/src/pages/AccountsPage.tsx`：WPS 分类固定环境展示与在线表格绑定管理。
- `src/renderer/src/pages/CollectionPage.tsx`：WPS 专用映射配置区；“打开环境登录”按 `executorAccountId` 打开 WPS 环境。
- 对应单元/界面/服务端测试。

## 6. 错误与边界

- 在 WPS 分类新增账号：`WPS 分类下不能新增账号，只能新增在线表格`。
- 删除/改名/修改内置 WPS 账号：`内置 WPS 账号不能删除`（或其他对应拒绝信息）。
- 采集项未配置 / 未勾选表格：`请先配置 WPS 采购登记表格映射`。
- 在线表格已解绑：`在线表格绑定不存在或已删除，请重新配置`。
- 子表不存在、表头缺失：运行失败，信息包含缺失项。
- 金山文档未登录：`login_required`，界面显示“打开环境登录”（打开 WPS 独立环境）与“重试”。
- 实时读取子表/表头失败或未登录：在配置弹窗内显示错误，不丢失已填写的草稿。
- 账期内 0 条数据：运行成功，写入 0 行，数据表仍保证 6 个固定列存在。
- 一个表格采集失败不影响其他已勾选表格的运行。

## 7. 验证

- 分类：启动后内置分类为 聚水潭 / 店铺账号 / 阿里巴巴 / WPS；旧「采购支付宝」分类及其本机依赖被删除，EGO 目录未被删除；内置 WPS 账号自动存在且不可删除。
- 账号管理：WPS 分类无新增账号入口；可新增/删除多份金山文档链接并分别关联不同店铺；重复店铺、非法链接被拒绝；WPS 环境有独立 profile 和默认金山文档登录页。
- 配置：只能使用内置 WPS 环境读取；实时读取子表与表头成功；保存后重新打开无需重新读取；刷新后更新。
- 采集：按账期只入库当月日期行；5 个采集字段映射正确，写入 `店铺` 及 5 个字段；多店铺写入同一张 `采购登记明细`；0 行时表列完整。
- 登录失效：返回 `login_required`，只能打开 WPS 独立环境登录后重试。
- 自动化：单测、`npm run typecheck`、`npm run build`；真实金山文档链接的人工验证需在实现阶段用实际链接确认内部接口细节。

## 8. 实现注意

金山文档网页内部接口的具体路径/参数尚未在真实链接上验证。实现时先用一份真实可登录的在线表格抓取请求，确认读取子表列表、表头行和单元格数据的接口与分页方式；将数据转换、日期解析、列匹配等决策逻辑放在纯函数模块并用录制样例做单测，页面/接口适配集中在脚本生成器中，改版时只改适配层。
