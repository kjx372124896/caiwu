# 淘宝对账工作台改版设计：自动采集 + 数据管理 + 财务统计

日期：2026-12-18
状态：待确认（本文件取代 2026-12-17 设计文档中关于界面结构、账号类型与手动导入的部分；技术栈、环境根目录、本地存储、对账口径等约束沿用）

## 1. 背景与这次改版

M1 已交付可运行的第一版：账号与环境管理、档案、手动导入聚水潭 Excel、对账项框架与“每店月度销售额与支出”。但工作台的最终形态是：**在软件里一键让 EGO 浏览器用各账号已登录的环境自动下载报表、采集数据，数据入库，再做财务统计**，手工作“导入文件”不是目标路径。

这次改版把重心整体转向“自动采集 + 统计”：

1. 账号分类完全由用户管理（增、删、改名、定义字段与关联），不再写死“聚水潭 / 店铺 / 采购支付宝”。
2. 新增“采集管理”：每个采集项指定哪些账号采什么，点一下自动完成下载/采集、入库、解析；具体采集项（针对聚水潭、支付宝、1688 的自动化脚本）由开发侧用真实账号逐项调试后加入。
3. 新增“数据管理”：查看、筛选、查询采集到的原始报表与解析后的数据。
4. 新增“财务统计”：合并多种数据源，按“X年X月 + 店铺”输出各项业务汇总；统计口径以插件式的“统计项”逐项开发。
5. 界面改为左侧导航栏：账号管理 / 采集管理 / 数据管理 / 财务统计。
6. 去掉手动导入页面与旧“档案”表单；M1 的手动导入解析逻辑转为采集项的下游解析器。

## 2. 目标 / 非目标 / 反目标

**目标**
- 用户能在界面里定义自己的账号分类及字段、分类间关联，并在分类下新增账号（自动在 `profileRoot` 下建 EGO 环境目录）。
- 用户能在“采集管理”看到已注册的采集项，为每项绑定账号分类并勾选参与账号、填写参数（如账期），点击“一键采集”，逐项自动执行并看到每项成功 / 失败 / 需重新登录。
- 采集产物（原始报表文件、抓取到的结构化数据）自动进入本机数据库；原始文件按内容去重、按账期分版本保留。
- 用户能在“数据管理”中按采集项 / 数据集 / 账期查询数据行、查看原始文件清单与采集运行记录。
- 用户能在“财务统计”选择账期（可进一步筛选店铺），运行启用的统计项，看到按店铺汇总的指标表与异常；异常保留人工处理状态。
- 采集项、统计项都以代码插件注册表扩展；界面不出现任何写死的对账/采集类型分支。

**非目标（本版不做）**
- 不做网页点击步骤的可视化配置器；采集脚本是代码插件。
- 不做定时自动采集（只做手动一键触发；表结构预留批次时间字段）。
- 不做云端同步、多人协作、权限系统。
- 不做 Excel 导出（统计结果先页面展示；导出列入后续）。

**反目标（做了就算失败）**
- 存储任何账号密码，或由软件替用户登录。
- 把财务数据上传到任何外部服务。
- 修改业务系统里的数据（只读、只下载）。
- 把某个网站或某个账号分类的规则写死在界面或表结构里。

## 3. 约束

- Windows 10+，单机，Node 24 / npm，仓库 `F:\淘宝工作台`，Electron ≥ 38 + electron-vite + React + TypeScript + `node:sqlite` + Zod + ExcelJS + Vitest（沿用 M1）。
- EGO 自动化只用 `ego-browser` CLI（子进程调用 `ego-browser nodejs`，脚本从 stdin 传入），不引入 Playwright 等其他浏览器库。已实测的 EGO 能力（v2.3.1 指南）：`createTaskSpace(name, { profileId })` 在指定 profile 下建任务空间、`page.goto/fill/click/snapshot/evaluate/fetch`、`page.waitForEvent("download")` + `download.saveAs(绝对路径)`、`page.fetch(url, { saveAs })`、`task.finish({ keep: [] })`。
- 金额一律以“分”为单位的整数存储、计算，界面显示两位小数。
- 不存储任何账号密码；登录由人在 EGO 环境中完成。
- 财务数据只存本机（应用数据目录 `userData` 与 `profileRoot`），不联网上传。
- 所有账号环境目录都在设置项 `profileRoot` 这一个根目录下，由应用创建，目录名匹配 `^[a-z0-9][a-z0-9-]*$`。
- 账号分类、采集项、统计项全部由注册/用户数据驱动，不在界面或数据库层写死类型分支。
- 未与真实样本确认的业务口径必须作为统计项参数或显式规则项，不埋在代码里。

## 4. 关键决策

| 议题 | 选项 | 结论 |
| --- | --- | --- |
| 改版方式 | 在 M1 代码上重构 vs 从零重写 | **在 M1 上重构**：数据库/迁移、金额、profile 目录、EGO CLI 适配、原始文件版本化、表格读取与解析、对账运行/异常合并等基础设施直接演化；界面、账号模型、导入页重做。 |
| 账号分类模型 | A 纯分组标签 vs B 带字段与关联的类型 | 用户选 **B**：分类可定义字段与分类间关联（如 店铺 → 店铺支付宝 一对一；店铺 → 采购支付宝 多对一；采购支付宝 → 1688 一对一）。采集项与统计项可沿关联找到账号。 |
| 统计定义方式 | A 统计项插件 vs B 界面可配置汇总 vs C 混合 | 用户选 **A**：统计项由开发侧按业务口径逐项开发、用真实数据调试；界面只做账期/店铺选择和结果展示。 |
| 采集项形态 | 界面配置网页步骤 vs 代码插件 | **代码插件**：每个采集项是一段 EGO 自动化脚本 + 解析器 + 数据集定义，逐项调试加入；界面负责绑定账号与参数、触发与展示状态。 |
| 采集并发 | 并行多账号 vs 串行 | **V1 串行**：EGO 同一浏览器实例、同一 profile 只应有一个任务空间在操作，串行最稳、日志清晰；预留并发参数以后再说。 |
| 旧数据迁移 | 保留 M1 表数据 vs 新基线 | 本机 `data.db` 目前各业务表均为 0 行（仅 1 条设置）；**新 schema 作为新的迁移基线**，旧表不再使用。 |

## 5. 总体架构

```
src/core/                 业务核心，不依赖 Electron，Vitest 直测
  db/                     连接、迁移、事务（沿用）
  money.ts                金额（沿用）
  accounts/               分类、字段、关联、账号、登录状态（重写）
  profiles/               profileRoot 目录管理与 ego-browser CLI 适配（沿用并扩展）
  collection/             采集项注册表、EGO 脚本运行时、批次执行器
    items/                各采集项插件（逐项添加）
  data/                   原始文件版本化（沿用）、数据集注册表与查询
  statistics/             统计项注册表、运行器、异常合并（由 M1 reconciliations 演化）
    items/                各统计项插件
  app.ts                  门面：renderer 经 IPC 只调用它
src/shared/               channels.ts、api.ts（类型化 WorkbenchApi）
src/main/                 窗口 + IPC 注册，薄
src/preload/              window.workbench 桥
src/renderer/             React：左侧导航壳 + 四个页面
```

## 6. 账号与环境模型（方案 B）

### 6.1 概念

- **分类（category）**：用户自定义，如“聚水潭”“店铺”“店铺支付宝”“采购支付宝”。有名称、排序、可选的**环境目录前缀**（英文小写字母/数字/连字符，如 `jst`、`store`、`proc`，默认 `acct`），用于生成 EGO 环境目录名。
- **分类字段（field）**：分类下定义的文本字段（V1 只做文本类型，如店铺分类的 `店铺名`、店铺支付宝分类的 `支付宝名称`）。每个字段有 key（自动生成或用户填英文短名）、中文标签。
- **分类关联（relation）**：从一个分类指向另一个分类的关系，声明两端基数：`one` 或 `many`。例子：
  - 店铺 →（一对一）→ 店铺支付宝：每个店铺关联且仅关联一个店铺支付宝。
  - 店铺 →（一对一）→ 采购支付宝：每个店铺关联一个采购支付宝；从采购支付宝看是多个店铺（即“多个店铺共用一个采购支付宝”）。
  - 采购支付宝 →（一对一）→ 1688 号。
- **账号（account）**：属于一个分类；有名称、字段值、关联到的其他账号、一个 EGO 环境目录名、登录状态（`pending_login` 待登录 / `ready` 已就绪 / `expired` 登录失效）。
- **环境目录**：新增账号时在 `profileRoot` 下创建目录，命名 `<prefix>-<6位随机>`（如 `jst-a1b2c3`），前缀取所属分类的 `profilePrefix`。创建后尽力调用 `ego-browser nodejs` 的 `profiles()` 检查该 id 是否已被 EGO 识别，识别则状态 `ready`，否则 `pending_login`；EGO 不可用不阻塞建档。

### 6.2 数据表

```sql
account_categories(
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, profile_prefix TEXT NOT NULL DEFAULT 'acct',
  sort_order INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
category_fields(
  id TEXT PRIMARY KEY, category_id TEXT NOT NULL REFERENCES account_categories(id),
  key TEXT NOT NULL, label TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE(category_id, key)
);
category_relations(
  id TEXT PRIMARY KEY, name TEXT NOT NULL,
  from_category_id TEXT NOT NULL REFERENCES account_categories(id),
  to_category_id TEXT NOT NULL REFERENCES account_categories(id),
  from_cardinality TEXT NOT NULL CHECK(from_cardinality IN ('one','many')),
  to_cardinality TEXT NOT NULL CHECK(to_cardinality IN ('one','many')),
  created_at INTEGER NOT NULL
);
accounts(
  id TEXT PRIMARY KEY, category_id TEXT NOT NULL REFERENCES account_categories(id),
  name TEXT NOT NULL, profile_dir_name TEXT NOT NULL UNIQUE,
  login_status TEXT NOT NULL DEFAULT 'pending_login' CHECK(login_status IN ('pending_login','ready','expired')),
  note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
account_field_values(account_id TEXT NOT NULL REFERENCES accounts(id), field_id TEXT NOT NULL REFERENCES category_fields(id),
  value TEXT NOT NULL, PRIMARY KEY(account_id, field_id));
account_links(relation_id TEXT NOT NULL REFERENCES category_relations(id),
  from_account_id TEXT NOT NULL REFERENCES accounts(id), to_account_id TEXT NOT NULL REFERENCES accounts(id),
  PRIMARY KEY(relation_id, from_account_id, to_account_id));
```

完整性规则（服务层校验，表上触发器可选）：
- 关联的 `from_account_id` 必须属于 `from_category_id`，`to_account_id` 必须属于 `to_category_id`，且两者不能是同一账号。
- `from_cardinality='one'` 时，同一 `(relation_id, from_account_id)` 至多一条 link；`to_cardinality='one'` 时同一 `(relation_id, to_account_id)` 至多一条 link。
- 删除分类：仍有账号、仍被关联定义引用、或被任何采集项绑定为账号来源时拒绝并给出中文原因。
- 删除分类字段：先删字段值。
- 删除账号：仍被采集项勾选或被关联引用时拒绝（V1 不做归档/软删，直接拒绝并提示先解除）。
- 重命名分类 / 字段标签不影响任何 id 引用；改 `profilePrefix` 只影响之后新建的账号目录。

### 6.3 变更操作（都经 `WorkbenchApi`）

- 分类：`categories.list / create / rename / updateProfilePrefix / remove`
- 字段：`categoryFields.listByCategory / create / update / remove`
- 关联：`relations.list / create / update / remove`
- 账号：`accounts.list({ categoryId? })`（每项含字段值、按关联分组的目标账号摘要）、`accounts.create({ categoryId, name, fields?, links? })`、`accounts.rename / updateFields / setLinks / remove`、`accounts.refreshLoginStatus(accountId)`（调用 `profiles()` 更新状态）、`accounts.openEnv(accountId)`（在系统文件管理器中打开环境目录）。
- 新增账号时按 `links` 一次性校验并写入关联；`setLinks(accountId, relationId, toAccountIds)` 也执行同样的基数校验。

## 7. 采集引擎

### 7.1 采集项插件接口

新增采集项 = 在 `src/core/collection/items/` 加一个文件并在 `items/index.ts` 注册。接口（`CollectionItem`）：

```ts
interface CollectionItem {
  id: string;                 // kebab-case，如 'jst-orders'
  name: string;               // 如 '聚水潭-订单明细'
  description: string;        // 采什么、产出什么
  categoryHint: string;       // 建议绑定的分类名称，仅作界面默认提示（如 '聚水潭'），不作为写死逻辑
  paramsSchema: z.ZodType;    // 本采集项持久化的附加参数（不含账期；账期由运行器校验后注入 params）
  buildScript(ctx: ScriptContext): string;   // 生成在 ego-browser nodejs 中运行的完整 ES module 脚本
  parse?(raw: RawFileInput, ctx: ParseContext): ParsedOutput;   // 解析下载的原始文件 → 数据集行
  datasets: DatasetDef[];     // 本采集项产出的数据集（0 个或多个）
}

interface ScriptContext {
  itemId: string; accountId: string; accountName: string; profileDirName: string;
  params: Record<string, unknown>;         // 已过 zod 校验（含 period）
  fields: Record<string, string>;          // 账号字段值
  links: { relationId: string; relationName: string; accounts: { id: string; name: string; fields: Record<string,string> }[] }[];
  outDir: string;                          // 本次运行专属的绝对临时目录（正斜杠），脚本把下载的文件存到这里
  taskSpaceName: string;                   // 运行器给定，形如 `wb-<itemId>-<runId>`
}

interface ParsedOutput {
  rows?: { datasetId: string; rows: Record<string, unknown>[] }[];  // 写入该采集项声明的数据集表
  errors?: { rowNumber?: number; message: string }[];              // 解析错误（入库到运行记录）
}
```

- `buildScript` 注入的脚本约定：使用 `createTaskSpace(taskSpaceName, { profileId: profileDirName })`，操作页面，必要时 `page.waitForEvent("download")` + `download.saveAs(outDir + '/<文件名>')`，或 `page.fetch(url, { saveAs })`，或 `page.evaluate()` 抓取结构化数据；结束前必须调用 `task.finish({ keep: [] })`（失败路径在 try/finally 中也尽力 finish）。
- 脚本通过 stdout 的最后一行标记向宿主回报结果：`__WB_RESULT__` 后跟一行 JSON：
  `{ "status": "ok" | "login_required" | "failed", "message": "可选中文说明", "downloads": [{ "path": "绝对路径", "name": "文件名" }], "data": 可选任意 JSON }`
  - `login_required`：脚本检测到登录页 / 会话失效（各采集项脚本自行判断，如出现登录表单或跳转到登录 URL）。
  - 宿主在 `outDir` 中收到且存在于 `downloads` 列表里的文件才入库；`data` 非空时交给 `parse`（若定义了）或作为 `data` 数据集直接入库。
- 运行时（`src/core/collection/runtime.ts`）：`runItemScript(item, ctx)` 以 `spawn('ego-browser', ['nodejs'])` 启动（无 shell），把 `buildScript(ctx)` 写入 stdin，收集 stdout/stderr，默认超时 10 分钟（可被项覆盖），解析最后一行 `__WB_RESULT__`。非零退出、超时、无结果标记均视为 `failed` 并带 stderr 摘要。此模块与 EGO CLI 适配层共用 `EgoCliError` 风格错误类型，测试用注入的假 spawn 驱动。

### 7.2 采集项绑定配置

`collection_bindings(item_id TEXT PRIMARY KEY, category_id TEXT REFERENCES account_categories(id), account_ids_json TEXT NOT NULL DEFAULT '[]', params_json TEXT NOT NULL DEFAULT '{}', enabled INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL)`

- 每个采集项一条绑定：`category_id` 是账号来源分类（用户从自己的分类里选；创建时界面默认预选名称等于 `categoryHint` 的分类，没有则留空），`account_ids_json` 是勾选的账号 id 列表（空数组 = 该分类全部账号，界面显示为“全部”），`params_json` 是该采集项除账期外的持久参数（按 `paramsSchema` 去掉 `period` 后的部分，界面按 schema 动态渲染控件：布尔→复选框、数字→数字框、字符串→文本）。
- 绑定存在但 `category_id` 为空 → 采集时报错“未绑定账号分类”。

### 7.3 运行与批次

```sql
collection_batches(id TEXT PRIMARY KEY, period TEXT NOT NULL, started_at INTEGER NOT NULL, finished_at INTEGER);
collection_runs(
  id TEXT PRIMARY KEY, batch_id TEXT NOT NULL REFERENCES collection_batches(id),
  item_id TEXT NOT NULL, account_id TEXT NOT NULL, account_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('queued','running','success','failed','login_required')),
  message TEXT NOT NULL DEFAULT '', log_text TEXT NOT NULL DEFAULT '',
  raw_file_ids_json TEXT NOT NULL DEFAULT '[]', row_counts_json TEXT NOT NULL DEFAULT '{}',
  parse_errors_json TEXT NOT NULL DEFAULT '[]',
  started_at INTEGER, finished_at INTEGER
);
```

运行器 `runCollection({ period, itemIds? })`：
1. 校验 `period`（`YYYY-MM`）与每个启用采集项的 `paramsSchema`。
2. 展开任务列表：对每个 `enabled=1` 且有绑定的采集项 × 绑定的账号（`account_ids` 为空取该分类全部账号）生成一个 run（`queued`），建 batch。
3. 串行执行每个 run：置 `running` → 调 `runItemScript` → 对每个下载文件调用 `importRawFile`（`period`、`source = itemId`、`ownerType='account'`、`ownerId=accountId`，沿用 sha256 去重与 `is_current` 版本化）→ 对每个新入库的当前版本原始文件调 `item.parse`（或其 `data`）→ 写数据集 → 更新 run 为 `success` / `login_required` / `failed`、消息、日志、`raw_file_ids`、行数、解析错误。
4. 解析出错不推翻下载成功的状态：下载入库成功但解析有错误 → run 仍 `success`，`parse_errors_json` 记录；脚本失败 → `failed`。
5. 批次结束写 `finished_at`。`cancelBatch(batchId)` 在当前 run 结束后停止后续（置剩余 `queued` 为跳过说明）。

进度回报：`collection.getBatch(batchId)` 返回批次 + 各 run；渲染层在批次进行中每 1 秒轮询一次（不做推送）。

### 7.4 一键采集

“采集管理”页顶部按钮 **一键采集**：输入/选择账期（默认上月 `YYYY-MM`）→ 调 `collection.run({ period })` 立即返回 `batchId` → 页面展示批次行：采集项 / 账号 / 状态 / 耗时 / 说明 / 解析行数 / 错误数；`login_required` 行给出“打开环境登录”按钮（调 `accounts.openEnv`），登录后可对失败行点“重试该项”（`collection.retryRun(runId)` 用同一批次、同一参数新建一个 run 并执行）。所有 run 结束后批次标记完成。

## 8. 数据层与数据管理

### 8.1 原始文件（沿用 M1）

`raw_files(id, period, source, owner_type, owner_id, original_name, stored_path, sha256, size_bytes, imported_at, parse_status, is_current)`。采集下载的文件经 `importRawFile` 落盘到 `rawRoot/<period>/<source>/account-<id>/<时间戳>-<文件名>`，同内容去重返回既有记录；同 `(period, source, owner, 文件名)` 新内容使旧版本 `is_current=0`。

### 8.2 数据集

- 结构化数据落在插件声明的**强类型表**（迁移里建表，如沿用 `jst_orders`、`jst_refunds`，新增 `alipay_bills` 等由后续采集项带迁移加入）。行上带 `raw_file_id`（来源版本）、`account_id`（采集用的账号）、`period`、`biz_date`、`store_name`（报表里的店铺名文本）等便于过滤的列。
- **店铺归属规则**：解析入库时**不**把行绑定到店铺账号，只保留报表里的 `store_name` 文本（去首尾空格）。归属在统计项运行时解析：把 `store_name` 与该统计项绑定的店铺分类下各账号的 `name`（去首尾空格）精确匹配，得到 `store_account_id`。匹配不到任何店铺账号的行不参与指标计算，并为涉及的每个 `(store_name)` 生成一条 `unknown_store` 异常（文案“未找到店铺账号：<店名>”，`refKey = 店名`，不含金额）。这样换绑店铺分类或新增店铺账号不需要重新采集；数据管理里始终能看到未匹配的原始行。
- `DatasetDef` 描述符（代码注册表 `datasets/index.ts`，由各采集项汇总）：

```ts
interface DatasetDef {
  id: string;                 // 如 'jst-orders'
  title: string;              // 如 '聚水潭订单明细'
  itemId: string;             // 产出它的采集项
  table: string;
  columns: { key: string; label: string; kind: 'text' | 'number' | 'money' | 'date' | 'datetime' }[];
  periodColumn: string;       // 关联 raw_files.period 或表内 period 列，用于按账期过滤
}
```

- 通用查询 `data.queryDataset({ datasetId, period?, filters?: Record<string,string>, limit?, offset? })`：只返回 `is_current=1` 原始文件关联的行；`filters` 按列等值/包含匹配文本；返回 `{ columns, rows, total }`。金额列以“分”返回，由界面格式化为 `¥x.xx`。

### 8.3 数据管理页

三个子视图（页内切换）：
- **数据集**：左侧数据集列表（按采集项分组）；右侧选账期（默认全部）+ 关键词过滤 + 表格分页展示；表头用 `columns.label`，金额按两位小数，`raw_file_id` 可点查看来源文件信息。
- **原始报表**：列表 `data.listRawFiles({ period?, source? })`：账期、来源采集项、所属账号、文件名、大小、采集时间、是否当前版本、解析状态；提供“在文件夹中显示”。
- **采集记录**：批次列表与每个批次的 run 明细（同 7.4 的批次视图，可回看历史批次失败原因与日志）。

## 9. 财务统计

### 9.1 统计项插件接口（由 M1 对账项演化）

```ts
interface StatItem {
  id: string;                 // 如 'store-sales-expense'
  name: string;               // 如 '每店月度销售额与支出'
  description: string;
  paramsSchema: z.ZodType;    // 如 { includeRefunds: z.boolean().default(true) }
  run(ctx: StatContext): Promise<StatResult>;
}
interface StatContext { period: string; params: Record<string, unknown>; db: Db; storeFilter?: string /* storeId */ ; }
interface StatResult {
  metrics: { storeId: string; storeName?: string; key: string; label: string; valueCents: number; note?: string }[];
  details?: Record<string, unknown>[];
  exceptions?: { type: string; storeId?: string | null; refKey: string; amountCents?: number | null; message: string }[];
}
```

- 统计项读取 §8.2 的数据集表（只读 `is_current=1` 的当前版本数据）；“店铺”维度来自 `stat_bindings` 绑定的店铺分类下的账号（见 §9.2），统计项自身不感知分类 id。
- 统计运行沿用 M1 的合并语义：`statistics_runs` / `statistics_results` / `statistics_exceptions`；异常以稳定 `biz_key = itemId|period|type|storeId-or-'-'|refKey` 合并，重跑保留人工 `disposition`（pending/handled/ignored）/`note`/`handled_by`，本次不再出现的旧异常关闭（`is_open=0`）不删除，再次出现时重新打开并保留人工状态。
- 首个移植的统计项：`store-sales-expense`（每店月度销售额与支出）——由 M1 的 `storeSalesExpenseItem` 改为读数据集表（按 §8.2 店铺归属规则把 `store_name` 解析为店铺账号；店铺维度 = 绑定的店铺分类下全部账号，无数据的店铺记 0；未匹配的店铺名出 `unknown_store` 异常），并沿用原有售后退款匹配口径（只扣减同店能匹配到订单的退款，孤儿退款出 `orphan_refund` 异常不扣减）。

### 9.2 统计项的店铺维度来源

统计项不知道用户的分类 id，因此加一张配置表：`stat_bindings(stat_item_id TEXT PRIMARY KEY, store_category_id TEXT REFERENCES account_categories(id), enabled INTEGER NOT NULL DEFAULT 1, params_json TEXT NOT NULL DEFAULT '{}')`。“财务统计”页面为每个统计项提供“店铺分类”下拉（默认预选名为 `店铺` 的分类）与参数控件（由 `paramsSchema` 驱动：布尔 → 复选框，数字 → 数字框，字符串 → 文本）。店铺列表 = 该分类下的账号（`storeId = 账号 id`，`storeName = 账号名称`）。

### 9.3 异常处理

沿用 M1：异常行可标记 已处理 / 已忽略 / 待处理，写备注；重跑统计不丢人工状态。

### 9.4 财务统计页

- 顶部：**账期**（`YYYY-MM`，默认上月）+ **店铺** 下拉（全部店铺 / 某一家，选项来自店铺绑定分类下的账号）。
- 中部：启用的统计项卡片列表；每个卡片：标题、参数控件、异常数徽标。
- 按钮 **运行统计**：`statistics.run({ period })`（异步，串行跑所有启用且已绑定店铺分类的统计项，返回各统计项本次 run id；单项失败记录为该统计项的 failed run 不影响其它项）；完成后展示：
  - 每店汇总表：行为店铺（或单店），列为各统计项输出的指标（`label` 作列头，金额 `¥x.xx`）；统计项总是计算绑定店铺分类下全部店铺，“店铺”下拉只过滤显示（选定店铺时显示该店行，异常区显示该店异常与 `storeId` 为空的未归属异常）；
  - 每个统计项的详情区（中文表头、`*Cents` 格式化为金额）与异常列表（文案、金额、处理状态与三个处理按钮）。
- 无数据时明确显示“该账期暂无已采集数据，请先到采集管理执行采集”。

## 10. UI 布局（左侧导航）

```
┌────────────┬──────────────────────────────────────────────┐
│ 淘宝对账工作台 │                                               │
│            │                主内容区                        │
│ ▸ 账号管理  │                                               │
│   采集管理  │                                               │
│   数据管理  │                                               │
│   财务统计  │                                               │
│            │                                               │
│ 环境根目录：… │                                               │
└────────────┴──────────────────────────────────────────────┘
```

- **账号管理**：页内两个区块（上下或标签切换）：
  - *分类与关联*：左列分类列表 + “新增分类”；右列选中分类的编辑区：名称、环境目录前缀、字段列表（增删改：标签 + key）、参与该分类的关联列表（新建关联：名称、对方分类、我方基数、对方基数）。删除分类/字段/关联带确认与失败原因提示。
  - *账号*：按分类分组的账号列表（名称、字段值、关联账号、登录状态、环境目录名）；“新增账号”表单：选分类 → 填名称 → 动态渲染该分类字段 → 选填关联账号（下拉按关联的对方分类账号）→ 提交后创环境目录；行内按钮：打开环境、刷新登录状态、编辑、删除。
- **采集管理**：顶部账期输入 + “一键采集”；采集项列表：名称/说明、绑定账号分类下拉、参与账号多选（默认全选）、按 `paramsSchema` 渲染的参数控件、启用开关；下方批次结果表（进行中轮询刷新）+ 历史批次。
- **数据管理**：页内三个子标签 数据集 / 原始报表 / 采集记录（见 8.3）。
- **财务统计**：见 9.4。

样式沿用现有 `styles.css` 的简洁风格，补充侧栏、卡片、表格、徽标样式。

## 11. 数据存储、迁移与目录

- 数据库位置沿用 `userData/data.db`，迁移 v2 为新基线：`account_categories`、`category_fields`、`category_relations`、`accounts`（新结构）、`account_field_values`、`account_links`、`collection_bindings`、`collection_batches`、`collection_runs`、`raw_files`（沿用，`source`/`owner_type` 语义改为采集项/账号）、`jst_orders`、`jst_refunds`、`stat_bindings`、`statistics_runs`、`statistics_results`、`statistics_exceptions`、`settings`。M1 的旧表（旧 accounts/stores/alipay_accounts/procurement_account_stores/accounts_1688/operators/reconciliation_*）删除；旧迁移在迁移链中保留，v2 负责 drop 旧表与建新表（本机现有数据为空，无数据损失）。
- 原始文件目录结构沿用 `raw/<账期>/<来源>/account-<账号id>/<时间戳>-<文件名>`。
- 采集脚本临时输出目录：`userData/tmp/collect/<runId>/`，运行结束入库后清理。

### 11.1 如何新增一个采集项（给未来的自己/开发说明）

1. 在 `src/core/collection/items/<id>.ts` 实现 `CollectionItem`；脚本用 `buildScript(ctx)` 生成。
2. 如需新数据表，在 `src/core/db/schema.ts` 新迁移里建表。
3. 定义 `datasets`（列中文标签与类型）。
4. 在 `src/core/collection/items/index.ts` 注册；写单元测试：用假 EGO 运行时验证脚本调用上下文、结果解析、`parse` 产出的行。
5. 用真实账号在机器上通过采集管理页调试脚本直至稳定。

### 11.2 如何新增一个统计项

在 `src/core/statistics/items/<id>.ts` 实现 `StatItem` 并注册，测试用内存/临时 SQLite 造数据集行驱动。

## 12. M2 首批范围与后续路线

**M2（下一次实施计划）**
1. 数据库 v2 基线与核心服务：分类/字段/关联/账号服务（含基数校验、删除保护、EGO 目录创建与 `profiles()` 状态刷新）。
2. 采集引擎：采集项接口与注册表、EGO 脚本运行时（stdin 脚本、`__WB_RESULT__` 协议、超时/日志）、批次与串行执行器、重试、原始文件入库衔接、假运行时测试。
3. 数据集注册表与通用查询、数据管理页。
4. 统计框架（由 reconciliation 演化）+ 移植 `store-sales-expense` 统计项 + 财务统计页。
5. 侧栏壳 + 账号管理页（分类/字段/关联/账号全部编辑能力）。
6. 采集管理页（绑定、一键采集、批次进度、需登录提示、重试）。
7. 把 M1 的聚水潭订单/售后解析迁为采集项的 `parse` 函数（对已下载的 xlsx 生效，用手上的样本/内存工作簿测试）。**真实聚水潭网页的 EGO 采集脚本不属于 M2 验收范围**：M2 的采集脚本验收以假运行时/协议测试和样本文件解析测试为准；真实脚本作为 M2 之后的第一个调试项，在有已登录 EGO 环境时用真实账号逐项调试加入（见 §13）。
8. README 重写。

**M2 之后的第一个调试项**：聚水潭订单明细 / 售后明细的真实 EGO 脚本（探测页面、下载导出、登录失效识别），沿用 §11.1 的接入方式。

**M3+（后续逐项）**：真实采集脚本逐项加入（聚水潭订单明细、售后明细、店铺支付宝月度账单、采购支付宝流水、1688 采购单……）；对应解析与数据集；更多统计项（店铺支付宝提现/直通车/余额汇总、采购核对等）；定时采集；Excel 导出。

## 13. 验证项（需要真实环境或用后确认）

1. `ego-browser nodejs` 以 stdin 传入脚本时，`createTaskSpace(name, { profileId })` 能命中 `profileRoot` 下应用创建的目录（`profileId` 是否即目录名）。
2. 在真实聚水潭环境中：`page.waitForEvent("download")` + `download.saveAs()` 能拿到导出的 xlsx；下载是否需要多次点击、导出是否异步生成，逐项调试确定。
3. 登录失效的识别信号（URL 跳转或页面元素）每个站点不同，由该采集项脚本实现。
4. 支付宝账单导出格式与列（待样本）决定 `parse` 与数据集列。
5. 真实账号下的“店铺—店铺支付宝—采购支付宝—1688”关联录入体验（关联下拉是否够用）。

## 14. 技术选择（沿用 M1）

Electron ≥ 38、electron-vite、React、TypeScript、`node:sqlite`、Zod、ExcelJS、Vitest、Testing Library；运行时只用 `ego-browser` CLI 子进程。
