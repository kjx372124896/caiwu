# PostgreSQL 服务端架构设计（仅采集到的业务数据入库）

日期：2026-12-19
状态：待确认

## 1. 背景与目标

当前应用是单机 Electron 桌面应用，全部数据存在本机 `%APPDATA%\taobao-workbench\data.db`（SQLite，`node:sqlite` 同步 API），
原始报表文件存在本机 `raw/` 目录，EGO 浏览器 profile 存在本机环境根目录。

本次调整目标：

1. **只有采集到的业务数据表进入服务器上的 PostgreSQL**：即每个采集项写入的动态数据表（如 `聚水潭订单明细`、`阿里巴巴订单明细` 及后续新增采集项的数据表）。
2. 新增独立 Node 服务端程序，独占 PostgreSQL 访问；服务端负责动态数据表的建表/加列/入库、数据查询与统计计算；桌面端通过 HTTP 接口访问，不直接连接数据库。
3. 服务端 PostgreSQL 中所有表名、字段名使用中文；SQL 中统一双引号转义。
4. **除采集业务数据外，其余应用数据全部保留在本机 SQLite `data.db`（现有 v7 schema 不变）**：账号、分类、字段、关联、EGO 环境、
   采集绑定、统计绑定、采集批次与采集记录、统计运行/结果/异常、本机设置等都不写入 PostgreSQL，现有本机同步服务代码保持不变。
5. 采集执行留在桌面端（EGO 浏览器和脚本必须在本机运行），下载的文件上传服务端归档并解析写入动态数据表。
6. 财务统计项 `store-sales-expense` 改为读取动态数据表 `聚水潭订单明细`：服务端负责在 PostgreSQL 上计算并返回结果，桌面端把运行/结果/异常照旧写入本机 SQLite。
7. 提供现有本机 `data.db` 中动态业务数据（原始文件与动态数据表）的一次性导入工具，避免历史采集数据丢失。

## 2. 范围

### 2.1 目标（In scope）

- 新增 `src/server` 服务端：登录鉴权、PostgreSQL 访问、迁移、原始文件存储与解析、动态数据表入库、数据查询、统计计算接口。
- 服务端 PostgreSQL 中建立：登录/迁移等系统表、动态数据表所需的最小元数据（原始文件版本登记、数据表列元数据）以及各动态数据表本身。
- 服务端持久化表名、字段名全部改为中文（含系统表、元数据表、动态数据表及其系统列）。
- 桌面端主进程保留 `WorkbenchApp` 对外接口（供 IPC/渲染层调用）；账号/分类/关联/绑定/采集记录/统计记录继续使用本机 SQLite 同步实现，只把“数据表入库、数据表查询、原始文件列表/下载、统计计算”改为调用服务端 API。
- 桌面端新增服务端地址配置与登录界面（用户名/密码），登录令牌保存在主进程。
- 采集下载的原始文件上传到服务端存储（服务器磁盘），数据管理页的“原始报表”对所有人可见；“在文件夹中显示”改为先从服务端下载到本机缓存再定位。
- 统计项 `store-sales-expense` 改为读取动态数据表 `聚水潭订单明细`（服务端计算，结果仍存本机 SQLite）。
- 本机 `data.db` 中动态业务数据（`raw_files`、`collection_item_tables`、动态数据表）到 PostgreSQL 的一次性导入脚本（含原始文件迁入服务端数据目录）。

### 2.2 非目标（Out of scope）

- 不做网页版前端；桌面端仍是 Electron。
- 不把账号/分类/关联/EGO profile、采集绑定、统计绑定、采集批次/记录、统计运行/结果/异常搬到服务端，也不写入 PostgreSQL。
- 不做角色/细粒度权限（所有已登录用户权限相同）、不做图形化用户管理界面；提供简单的命令行用户管理工具（新建、停用、重置密码、修改显示名称），初始管理员也可用环境变量种子创建。
- 不新增售后/退款动态采集项；新统计项只读订单明细，不再做售后退款扣减与孤立退款异常（移除 `includeRefunds` 参数），后续新增售后采集项时再扩展。
- 不保证旧固定表 `jst_orders` / `jst_refunds` 中的历史数据继续出现在财务统计中；历史账期如需统计，用新采集流程重新采集该账期。
- 不做离线模式、不做定时采集、不做 Excel 导出。
- 不改字段取值枚举（如 `queued` / `running` / `success` / `failed` / `login_required` 等仍保持原值），只要求 PostgreSQL 中表名和字段名为中文。

### 2.3 反目标（Anti-goals）

- 不把 PostgreSQL 地址/账号密码放到桌面端，不允许桌面端直连 5432。
- 不保留服务端 SQLite 与 PostgreSQL 双写，不在服务端继续使用 SQLite。
- 不把账号、EGO 环境、采集/统计历史等非采集业务数据写入服务端 PostgreSQL。
- 服务端数据库中不残留英文物理表名、字段名（动态采集表头映射规则见 §5）。

## 3. 约束

- EGO lite 的 profile 和自动化脚本只能在采集人的电脑上运行，服务端无法代跑采集。
- 本机 `data.db` 保留现有 v7 schema（英文表名/字段名）与同步服务实现，不做改名迁移；EGO profile 目录在本机环境根目录。
- PostgreSQL 标识符最长 **63 字节**（UTF-8 下一个汉字 3 字节，约 21 个汉字）；超长标识符会被静默截断，因此必须做长度校验与映射。
- 未加双引号的 ASCII 标识符会被 PostgreSQL 折叠为小写；中文标识符对大小写不敏感，但所有 SQL 统一用双引号转义，避免大小写与保留字问题。
- `pg` 驱动返回 `bigint`、`COUNT(*)` 为字符串，服务层要显式转 `Number`。
- 原始文件可能较大（Excel），上传接口需支持流式/多段上传并配置大小上限（默认 100 MB）。
- 多台电脑的账号编号是各自本机生成的 UUID；服务端只作快照字段，不校验其存在性。
- 为支持“只查当前版本”和动态表查询，服务端必须保留最小元数据（原始文件版本登记、数据表列元数据）；登录鉴权与数据库迁移记录也属于服务端自身系统表，不随本机 SQLite。

## 4. 方案选择

- 备选 A（选定）：桌面端 + 独立 Node 服务端 + PostgreSQL。服务端独占数据库与数据表写入/查询/计算；桌面端保留全部本地能力并通过 HTTP 调服务端。
- 备选 B（否）：桌面端直连 PostgreSQL。实现最少，但每台电脑都要保存数据库密码、直接暴露 5432 端口、无法支持多客户端鉴权与服务端集中入库，且已确认需要服务端。
- 备选 C（否）：纯网页端 + 本机采集代理。EGO 仍必须本机运行，等于三端重写，收益不大。

## 5. 中文命名规则

服务端 PostgreSQL（schema `工作台`）的持久化标识符（schema、表、字段、索引）全部使用中文，SQL 中统一写作 `"表名"."字段名"`（`quoteIdent` 转义双引号）。
本机 SQLite `data.db` 保留现有英文 schema 与迁移，不做中文改名。

- Schema：`工作台`。连接池启动时设置 `search_path`，全部表建在该 schema 下。
- 表名：中文名词短语，如 `原始文件`、`采集数据表`、`聚水潭订单明细`。
- 字段名：
  - 主键统一叫 `编号`（UUID 文本）；自增主键叫 `行序号` 或 `编号`（`bigint GENERATED ALWAYS AS IDENTITY`）；
  - 外键叫 `xx编号`（如 `采集项编号`、`用户编号`）；
  - 时间字段 `xx时间`，类型 `timestamptz`；布尔字段 `是否xx`；
  - 多值参数/列表存 `jsonb`，内部 JSON 键沿用现有 TS 协议字段，不要求 JSON 内部键中文化。
- 枚举值（状态、类型等）沿用现有英文值，只做列名中文化。
- 动态采集数据表：
  - 表名由采集项声明为中文表名（校验正则 `/^[\u4e00-\u9fff][\u4e00-\u9fff0-9]*$/`，UTF-8 不超过 63 字节，全库唯一）：
    - `jst-orders` → `聚水潭订单明细`（原 `jst_orders_data`）
    - `alibaba-orders` → `阿里巴巴订单明细`（原 `alibaba_orders_data`）
  - 系统列固定为：`行序号`、`原始文件编号`、`账号编号`、`账期`。
  - 采集表头（JSON 键）到物理列名的映射：
    1. 原始表头非空、不含 NUL/控制字符、至少包含一个汉字、UTF-8 ≤63 字节、不与系统列或已有物理列重名 → 物理列名直接用原始表头。
    2. 否则（纯英文、含非法字符、超长、重名）→ 物理列名生成 `列1`、`列2`…（取当前表未使用的下一个序号），原始表头仍作为界面显示名保存在元数据 `采集数据表列.原始表头`。
    3. 后续批次出现相同原始表头时复用已有映射；出现新表头时追加新列（`ALTER TABLE ... ADD COLUMN "物理列名" text`）。
  - 动态列物理类型一律 `text`（见 §7.4），元数据 `类型提示` 记 `数字` / `文本`，仅作显示与统计提示，不影响存储。
  - 接口返回数据行时以 `原始表头` 为 JSON 键，保持现有数据管理页字段显示不变。

## 6. 总体架构

```
每台电脑的 Electron 桌面端
├─ 渲染层 React（页面基本不变，新增连接/登录界面）
├─ 本机 SQLite data.db：账号/分类/关联/绑定/采集批次与记录/统计绑定与运行结果/设置
├─ 本机 EGO profile 目录、本地配置、原始文件下载缓存
├─ 主进程 WorkbenchApp
│   ├─ 本机能力：账号/分类/关联、EGO profile/浏览器、采集脚本执行、本地采集与统计记录（现有同步 SQLite 服务）
│   ├─ 采集/统计编排（本地绑定解析、队列、上传、调用服务端计算）
│   └─ ServerApiClient（HTTP + Bearer Token）
└─ 服务端 Node 程序（一台服务器）
    ├─ HTTP API（登录鉴权、原始文件上传、数据表查询、统计计算）
    ├─ 原始文件存储（服务器数据目录 raw/）与解析入库
    ├─ 动态数据表建表/加列/写入、统计项计算
    ├─ 迁移管理、会话
    └─ PostgreSQL（schema 工作台：中文表名/字段名的系统表、元数据表、动态业务数据表）
```

职责划分：

| 能力 | 桌面端主进程（本机） | 服务端（PostgreSQL） |
| --- | --- | --- |
| 账号/分类/字段/关联、账号字段值/关联、EGO profile | ✅ 本机 SQLite/目录 | ❌ |
| 采集绑定、统计绑定 | ✅ 本机 SQLite | ❌ |
| 采集脚本生成与执行、本地任务队列 | ✅ | ❌ |
| 采集批次与采集记录、统计运行/结果/异常 | ✅ 本机 SQLite | ❌ |
| 原始文件存储、版本登记、解析入库、动态数据表写入 | 上传 | ✅ |
| 数据表元数据、数据表查询、原始文件列表/下载 | 调 API | ✅ |
| 统计计算（读动态数据表） | 传参数与本机店铺列表、保存结果 | ✅ 计算并返回 |
| 登录用户与会话 | 保存登录令牌 | ✅ |
| 环境根目录、服务端地址 | ✅ 本地配置 | ❌ |

## 7. 数据库设计

### 7.1 本机数据（SQLite `data.db`，不写入 PostgreSQL）

继续使用现有迁移 v7 schema 与同步服务，全部非采集业务数据都在这里：

- 账号与配置：`settings`、`account_categories`、`category_fields`、`category_relations`、`accounts`、`account_field_values`、`account_links`。
- 绑定：`collection_bindings`、`stat_bindings`（引用本机账号/分类编号，因此留在本机）。
- 采集历史：`collection_batches`、`collection_runs`（含批次、记录、参数、日志、原始文件编号列表、行数、解析错误等）。
- 统计历史：`statistics_runs`、`statistics_results`、`statistics_exceptions`（新统计结果仍写这些表，页面逻辑不变）。
- 旧数据（迁到服务端后不再读写，保留作本机备份）：`raw_files`、`collection_item_tables`、旧动态数据表（`jst_orders_data` / `alibaba_orders_data`）、旧固定表（`jst_orders` / `jst_refunds`）。
- EGO profile 目录在环境根目录下，仍由现有 `profiles/dirs.ts`、`egoCli`、`profileBrowser` 管理。

### 7.2 服务端系统表（PostgreSQL，schema `工作台`）

连接：`pg.Pool`；每个请求/事务使用参数化查询，动态标识符来自服务端元数据而非客户端输入。
时间统一用 `timestamptz`，在 API 边界转 ISO 字符串；`jsonb` 字段由 `pg` 直接序列化/解析；`bigint` 返回值转 `Number`。

| 表名 | 字段 |
| --- | --- |
| `数据库迁移记录` | `版本 integer PRIMARY KEY`, `名称 text NOT NULL`, `应用时间 timestamptz NOT NULL` |
| `用户` | `编号 text PRIMARY KEY`, `用户名 text NOT NULL UNIQUE`, `显示名称 text NOT NULL DEFAULT ''`, `密码哈希 text NOT NULL`, `是否停用 boolean NOT NULL DEFAULT false`, `创建时间 timestamptz NOT NULL`, `更新时间 timestamptz NOT NULL` |
| `登录会话` | `令牌哈希 text PRIMARY KEY`, `用户编号 text NOT NULL REFERENCES 用户(编号) ON DELETE CASCADE`, `创建时间 timestamptz NOT NULL`, `过期时间 timestamptz NOT NULL`；索引 `用户编号` |

### 7.3 动态数据表元数据与原始文件登记

| 表名 | 字段 |
| --- | --- |
| `原始文件` | `序号 bigint GENERATED ALWAYS AS IDENTITY`, `编号 text PRIMARY KEY`, `存储路径 text NOT NULL`（相对服务端数据目录的路径）, `原始文件名 text NOT NULL DEFAULT ''`, `哈希 text NOT NULL`, `来源 text NOT NULL`, `账期 text NOT NULL`, `所属类型 text NOT NULL CHECK (所属类型 IN ('account'))`, `所属编号 text NOT NULL`（本机账号编号快照）, `所属名称 text NOT NULL DEFAULT ''`（账号名称快照）, `版本批次编号 text NOT NULL`, `是否当前 boolean NOT NULL DEFAULT true`, `解析状态 text NOT NULL DEFAULT 'pending' CHECK (解析状态 IN ('pending','done','failed'))`, `采集时间 timestamptz NOT NULL`, `上传用户编号 text`; UNIQUE(`来源`,`账期`,`所属类型`,`所属编号`,`哈希`) |
| `采集数据表` | `序号 bigint GENERATED ALWAYS AS IDENTITY`, `采集项编号 text PRIMARY KEY`, `表名 text NOT NULL UNIQUE`, `标题 text NOT NULL`, `更新时间 timestamptz NOT NULL` |
| `采集数据表列` | `采集项编号 text NOT NULL REFERENCES 采集数据表(采集项编号) ON DELETE CASCADE`, `列序号 integer NOT NULL`, `原始表头 text NOT NULL`, `物理列名 text NOT NULL`, `类型提示 text NOT NULL DEFAULT '文本'`, PRIMARY KEY(`采集项编号`,`列序号`), UNIQUE(`采集项编号`,`物理列名`) |

- `原始文件` 是动态数据表的版本与溯源登记：数据查询按 `是否当前 = true` 过滤，去重/换版依赖它；原始文件本体存在服务端数据目录 `raw/`。
- `采集数据表` / `采集数据表列` 是动态表的中文表名与列映射元数据，服务端建表、加列、查询、统计列解析都依赖它。

### 7.4 动态采集数据表

模板（每个采集项一张）：

```sql
CREATE TABLE "工作台"."聚水潭订单明细" (
  "行序号" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "原始文件编号" text NOT NULL,
  "账号编号" text NOT NULL,
  "账期" text NOT NULL,
  -- 以下为采集表头映射出来的数据列，全部为 text
  "内部订单号" text,
  ...
);
CREATE INDEX ON "工作台"."聚水潭订单明细" ("原始文件编号");
CREATE INDEX ON "工作台"."聚水潭订单明细" ("账期");
```

- 写入值转换：`null`/`undefined` → NULL；有限数字 → 十进制字符串；布尔 → `'1'`/`'0'`；字符串原样；对象/数组 → `JSON.stringify`。
- 列类型一律 `text` 的原因：同一列在不同批次可能出现数字与文本混杂、空串或带格式文本，强类型列会导致整批写入失败；`采集数据表列.类型提示` 记录首个非空值推断的 `数字`/`文本`（数字或纯数字字符串记 `数字`），供界面和统计使用。
- 去重与版本：沿用现有语义。按 (`来源`,`账期`,`所属类型`,`所属编号`,`哈希`) 找已有原始文件：命中则复用该记录并重新解析、覆盖该原始文件对应的数据行；未命中则将同范围旧的当前版本 `是否当前 = false`，插入新当前版本，再删除该原始文件编号旧行并写入新行。
- 数据表查询（服务端）：
  - 表名、列名只从 `采集数据表` / `采集数据表列` 读取并校验后拼入 SQL；
  - 过滤 `JOIN 原始文件 rf ON rf."编号" = t."原始文件编号" WHERE rf."是否当前" = true`；
  - 账期条件 `t."账期" = $n`；关键词/过滤列 `CAST(t."物理列名" AS text) ILIKE $n`（大小写不敏感）；
  - 排序 `ORDER BY t."行序号" DESC LIMIT $n OFFSET $n`；`COUNT(*)` 转数字；返回行键用 `原始表头`。

### 7.5 统计项 `store-sales-expense` 改读动态数据表

统计分析在服务端基于 PostgreSQL 计算，结果不落服务端表：服务端把 `StatResult` 返回给桌面端，由桌面端照旧写入本机 `statistics_runs` / `statistics_results` / `statistics_exceptions`。

- 数据来源：`聚水潭订单明细` 关联 `原始文件`，条件 `rf."是否当前" = true AND rf."账期" = $1`（当前统计账期）。
  数据表或所需列尚不存在时，本次统计计算返回错误，桌面端按现有逻辑记录一条失败运行（错误信息说明缺少的表或列，如“数据表「聚水潭订单明细」缺少列：卖家实收”）。
- 列映射通过统计绑定参数配置（本机 SQLite `stat_bindings`），默认值对应 `DEFAULT_JST_EXPORT_FIELDS`；运行时用 `采集数据表列` 将原始表头解析为实际物理列名（解析失败即提示缺少列）：

  | 参数 key | 界面标签 | 默认值 | 含义 |
  | --- | --- | --- | --- |
  | `storeColumn` | 店铺列 | `店铺名称` | 店铺归属匹配列 |
  | `orderNoColumn` | 订单号列 | `内部订单号` | 订单号列（用于订单数去重与异常定位） |
  | `salesColumn` | 销售额列 | `卖家实收` | 计入销售额的金额列 |
  | `expenseColumn` | 支出列 | 空字符串 | 计入支出的金额列；留空表示支出按 0 |

- 指标与口径沿用现有统计项结构：
  - 店铺归属：`店铺列` 值去首尾空格后与桌面端传来的 `stores[].name.trim()` 精确匹配；匹配不到的行不计入任何店铺指标，店名去重后每个输出一条 `unknown_store` 异常（`storeId: null`，`refKey: 店名`，`message: 未找到店铺账号：<店名>`）。
  - 金额解析：用现有 `parseYuanToCents` 把元转为分；空值/NULL 按 0；无法解析时跳过该行并输出 `invalid_amount` 异常（`refKey` 为数据行 `行序号`，已匹配店铺带 `storeId`，`message: 金额格式错误：<列标签> = <原始值>`）。
  - 指标：每店输出 `sales_cents`（销售额 = Σ 销售额列）、`expense_cents`（支出 = Σ 支出列）、`net_cents`（净额 = 销售额 − 支出），顺序按 `stores`。
  - 详情行保持现有字段结构 `{ storeId, storeName, orderCount, orderSalesCents, refundCount, refundCents, expenseCents, salesCents, netCents }`；`orderCount` 为该店非空 `订单号列` 的去重数量；`refundCount`/`refundCents` 恒为 0（保留字段避免统计页表头与渲染改动），`orderSalesCents = salesCents`。
  - 不再产生 `orphan_refund`、不再读取 `jst_refunds`；`includeRefunds` 参数与 `paramFields` 中的对应项移除；旧统计结果与异常数据原样保留在本机 SQLite。
  - 统计项名称保持“每店月度销售额与支出”，描述改为“按聚水潭订单明细（动态数据表）计算每店销售额、支出与净额”。
- 默认列映射与订单数去重口径属于待真实样本确认的默认假设；实现时同步更新 `src/core/statistics/items/README.md` 的说明与调整方法。

## 8. 服务端设计（`src/server`）

- 运行时：Node 24、TypeScript；HTTP 框架建议 Fastify（内置 JSON 校验与 multipart 支持）；数据库驱动 `node-postgres`（`pg`）；密码/令牌用 `node:crypto`。
- 配置（环境变量）：
  - `WB_SERVER_HOST`（默认 `0.0.0.0`）、`WB_SERVER_PORT`（默认 4321）
  - `WB_DATABASE_URL`（`postgres://user:pass@host:5432/taobao_workbench`）
  - `WB_DATA_DIR`（服务端数据目录，原始文件放其下 `raw/`，上传临时文件放 `tmp/`）
  - `WB_ADMIN_USERNAME` / `WB_ADMIN_PASSWORD`：`用户` 表为空时创建初始管理员；两者缺省时启动报错并提示设置或使用命令行建用户
  - `WB_SESSION_TTL_DAYS`（默认 7）
- 用户管理命令行：`npm run server:user -- create|disable|enable|reset-password|rename`，直接连接 `WB_DATABASE_URL` 操作 `用户` 表（密码同样用 scrypt 哈希），不经过 HTTP。
- 迁移：服务端启动时在 `工作台` schema 中建表并执行待应用迁移，记录到 `数据库迁移记录`；首个迁移即 §7.2–§7.4 基线（表结构 + 动态表由采集项首次入库时创建）。
- 服务端复用 `src/core/collection/items` 与 `src/core/statistics/items` 的注册表：采集项的 `tableName`/`tableTitle`/参数校验用于动态表入库；统计项的 `run` 在服务端对 PostgreSQL 计算。采集脚本仍由桌面端生成与执行。
- 错误响应：`{ "error": { "code": "…", "message": "中文错误信息" } }`，业务校验错误用 400，未登录/过期 401，不存在 404，冲突 409。

### 8.1 接口约定

除健康检查外，所有请求需 `Authorization: Bearer <令牌>`。
领域方法采用 RPC 风格：`POST /api/<领域>/<方法>`，请求体为参数对象，成功返回 `{ "result": … }`，`result` 结构与现有 TS 返回值一致（camelCase 协议不变）。

- `GET /api/health` → `{ ok: true, version }`
- `POST /api/auth/login` `{ username, password }` → `{ token, expiresAt, user: { id, username, displayName } }`
- `POST /api/auth/logout`；`GET /api/auth/me`
- `data`：
  - `POST /api/raw-files`（multipart 上传：`file` + 字段 `itemId`、`period`、`accountId`、`accountName`、`params`（JSON 字符串）、`fileName`）→ 完成原始文件登记/版本切换/解析/动态表写入，返回
    `{ rawFile: RawFileInfo, parseStatus, rowCount, parseErrors, failure, tableName, columnCount }`
  - `GET /api/raw-files/:id/download` → 原始文件二进制流（含 `Content-Disposition` 文件名）
  - `data/datasets` `{}` → 数据表列表（来自 `采集数据表`/`采集数据表列`）
  - `data/queryDataset` `{ datasetId, period?, keyword?, filters?, limit?, offset? }` → 现有 `DatasetQueryResult` 结构
  - `data/listRawFiles` `{ period?, source? }` → 现有 `RawFileInfo[]` 结构
  - `data/hasAccountData` `{ accountId }` → `{ hasData: boolean }`（判断 `原始文件` 是否存在 `所属编号 = accountId` 的记录，用于本机账号删除保护）
- `statistics`：
  - `statistics/compute` `{ itemId, period, params, stores: [{ id, name }] }` → `{ result: StatResult }`（在服务端计算，不持久化；参数不合法、缺表/缺列、计算异常返回错误，由桌面端记失败运行）

### 8.2 登录鉴权与审计

- 密码用 `scrypt` + 随机盐存储，格式 `scrypt$N$r$p$盐$哈希`；登录成功生成 32 字节随机令牌，数据库只存 `SHA-256(令牌)` 于 `登录会话`。
- 令牌过期或用户停用返回 401；桌面端收到 401 清空本地令牌并回到登录界面。
- 服务端不实现细粒度权限；所有登录用户等价。部署在公网时建议置于 HTTPS 反向代理后。
- 审计字段自动取当前登录用户，不信任客户端传入：原始文件入库时 `原始文件.上传用户编号` 取令牌对应用户。
- 网络假设：首期内网/专网环境使用明文 HTTP；跨公网部署必须经 HTTPS 反向代理，桌面端使用系统证书库校验证书。本期不提供自定义 CA 证书配置界面。

### 8.3 原始文件与入库

- 存储路径：`<WB_DATA_DIR>/raw/<账期>/<来源>/account-<账号编号>/<毫秒时间戳>-<文件编号前8位>-<安全文件名>`；数据库 `存储路径` 存相对 `WB_DATA_DIR` 的路径（正斜杠），不存绝对路径。
- 上传校验：`来源`、`账号编号` 作为路径段不得含 `..`、`/`、`\`、NUL；文件名取 `basename` 并剔除控制字符；`params` 用采集项 `paramsSchema` 校验；旧文件保留在磁盘（历史版本）。
- 入库流程（服务端）：计算 SHA-256 → 查重/版本切换 → 写文件与 `原始文件` 记录 → 解析：
  - `.json`：内容须为行对象数组，非对象元素记行级解析错误并跳过，空数组合法；
  - `.xlsx`：复用 `readSheetRows`，过滤全空行；采集项有 `exportFields` 参数时校验表头覆盖全部配置字段；
  - 不支持的扩展名、坏 JSON、表头不一致：原始文件 `解析状态 = 'failed'`，返回 `failure` 信息；
  - 解析成功后：同步动态数据表结构（建表/加列/更新 `采集数据表列` 元数据），事务内删除该原始文件编号旧行、批量插入新行（分块多值 INSERT）、更新 `原始文件.解析状态 = 'done'`。
- 返回的 `rawFile.path` 为服务端相对路径；桌面端“在文件夹中显示”通过下载接口取回 `userData/raw-cache/<编号>/<原始文件名>` 后定位。
- 并发：不使用服务端采集锁。桌面端本地“同一时间只允许一个采集任务运行”限制保持；不同电脑/账号可并发采集，原始文件按 `(来源,账期,账号编号,哈希)` 去重，不同账号互不影响，同账号内容变化生成新当前版本，内容相同复用原记录。

## 9. 桌面端设计

### 9.1 本地配置与登录

- 本地配置文件 `<userData>/config.json`：`{ "serverUrl": "http://…", "profileRoot": "…" }`。
- 登录令牌保存在主进程 `<userData>/session.bin`，使用 Electron `safeStorage` 加密；`safeStorage` 不可用时提示无法保存登录状态（不降级明文）。
- 启动流程：渲染层调用 `auth.status` → 未配置服务端或未登录时显示新的连接/登录界面（服务端地址、用户名、密码）→ 主进程调 `/api/auth/login` 保存令牌 → 进入主界面；侧栏底部增加当前用户与“退出登录”入口。任一 API 返回 401 时主进程清除令牌，渲染层回登录界面。
- `WorkbenchApi` 新增：
  - `auth`: `status()` → `{ serverUrl, loggedIn, user }`、`login({ serverUrl?, username, password })`、`logout()`
  - 现有 `settings.getProfileRoot/setProfileRoot` 保持本地读写。
- 现有页面与其余 IPC 通道签名保持不变（本来全部返回 Promise）；`ipcMain.handle` 改为 `async` 包装。

### 9.2 WorkbenchApp 拆分

- `ServerApiClient`：`fetch` 实现登录、令牌附带、错误解包为 `Error(message)`（附 code）、401 通知；对应服务端 data / statistics 接口。
- **本机 SQLite 服务（保持现有同步实现）**：
  - settings、分类/字段/关联、账号管理（含 EGO profile 创建/打开/删除/刷新登录状态）、采集绑定、统计绑定；
  - 采集批次与采集记录、统计运行/结果/异常；统计查询（`latest`、异常处置）仍读本机 SQLite。
- **改为调用服务端的方法**：
  - 数据管理：`data.datasets`、`data.queryDataset`、`data.listRawFiles` 转发服务端；`data.revealRawFile` 通过服务端下载接口取回本机缓存并定位；
  - 采集入库：采集运行器原来调用本机 `importRawFile` + `writeCollectionRows` 的步骤，改为上传每个下载文件到 `POST /api/raw-files`，用返回的 `rawFile`/`rowCount`/`parseErrors`/`failure` 写入本机 `collection_runs` 对应字段；
  - 统计计算：对每个启用的本机统计绑定，解析本机店铺分类账号为 `stores`，调 `statistics/compute` 拿到 `StatResult`，再按现有逻辑写本机 `statistics_runs`/`statistics_results`/`statistics_exceptions`；
  - 账号删除保护：除本地绑定检查与 EGO 删除外，先调 `data.hasAccountData(accountId)`，有采集数据则拒绝删除（信息“账号已有采集数据，不能删除”）。
- 账号归属本机：账号/分类/关联/EGO/绑定的所有操作只在本机数据库与 EGO 目录完成，不调用服务端（账号删除保护除外）。
- 采集编排（主进程，保持现有队列/重试/取消逻辑）：
  1. `runItem(itemId, { period })`：读取本机绑定与参数 → 解析本机账号 → 创建本机 `collection_batches`/`collection_runs`；
  2. 顺序执行每个条目：更新本机运行状态 `running` → 生成 `ScriptContext` 并执行脚本（复用现有 `runEgoScript`）；
  3. 校验下载路径位于 outDir 且存在 → 逐个上传 `POST /api/raw-files`（携带 itemId/period/账号编号/账号名称/params/文件名）；上传/解析失败按现有规则汇总为失败信息，原始文件编号与行数累计；
  4. 按现有形式回写本机 `collection_runs`（状态/信息/日志/原始文件编号列表/行数/解析错误/结束时间）与批次结束时间；`retryRun`、`cancelBatch`、`latestRuns`、`getBatch`、`listBatches` 全部沿用本机 SQLite 实现。
- 统计编排（主进程）：
  1. `statistics.run(period)`：读取本机 `stat_bindings` 中已启用且有店铺分类的绑定 → 取该分类下本机账号作为 `stores` → 逐项调服务端 `statistics/compute`；单项失败记录失败运行、不影响其他项（沿用现有逻辑）；
  2. `statistics.latest(itemId, period)`：读本机 `statistics_runs/results/exceptions`（逻辑不变）；
  3. `statistics.saveBinding`：本地校验分类存在后写本机 `stat_bindings`。

## 10. 数据层改造要点

- 本机 SQLite 同步服务（accounts、categories、collection bindings、collection runner 的本地记录读写、statistics bindings/runner 的本地结果读写）保持现有实现，只需替换其中的外部数据调用点：
  - `runner.ts` 的 `importRawFile` / `ingestDownload` 的 `writeCollectionRows` → 服务端上传 API；
  - `datasets.ts` 的 `listCollectionDatasets` / `queryDataset` / `listRawFiles` / `getRawFilePath` → 服务端 data API（`getRawFilePath` 改为下载缓存）；
  - `statistics/runner.ts` 的 `item.run(ctx, params)` → 服务端 `statistics/compute`，失败与结果持久化仍在本地；
  - `accounts.ts` 的 `remove` 增加服务端 `hasAccountData` 检查。
- 服务端新增 `tables.ts`（中文动态表建表/加列/入库/列映射）、`datasets.ts`（查询）、`rawFiles.ts`（上传登记/版本/解析）与统计计算入口，统一使用 `PgDb` 接口（`query`、`withTransaction(client => …)`，事务在专用连接上执行 `BEGIN/COMMIT/ROLLBACK`）。
- 服务端 SQL 从 SQLite 风格改写为 PostgreSQL：`?` → `$1..$n`；`INSERT … ON CONFLICT … excluded.x` → `EXCLUDED."列"`；`rowid` 排序 → `行序号`/`序号`；`AUTOINCREMENT` → `GENERATED ALWAYS AS IDENTITY`；`PRAGMA table_info`/`sqlite_master` → `information_schema.columns` / `to_regclass`；`LIKE` → `ILIKE`；布尔用 `true/false`；`CAST(… AS TEXT)` 保留；`COUNT(*)`/`bigint` 转 `Number`。
- 统计项 `StatContext.db` 改为 `PgDb`（服务端异步查询），`storeSalesExpense` 改为按 §7.5 从 `聚水潭订单明细` 查询（中文表名/列名、`$1` 占位符、列名经 `采集数据表列` 解析），金额解析复用 `money.ts`；运行参数校验/写本机结果仍由桌面端负责，服务端只返回 `StatResult`。
- 动态数据列以 `text` 入库后，数据管理页接口返回的列值均为字符串（界面本来就按原始值显示，`null` 为空），列元数据带 `类型提示`。

## 11. 测试与本地开发

- 本地开发/测试依赖真实 PostgreSQL：仓库增加 `docker-compose.yml`（PostgreSQL 16，暴露 5432，含 dev/test 库），服务端脚本建议 `npm run server:dev` / `server:build` / `server:start`。
- 测试环境变量 `WB_TEST_DATABASE_URL`；测试辅助函数为每个测试文件创建独立临时 schema（随机英文名）、在该 schema 应用迁移、结束时删除 schema；测试间用截断表/独立 schema 隔离。
- 本机 SQLite 测试（账号、分类、绑定、采集记录与统计持久化）继续使用内存 SQLite；桌面端采集/统计编排测试使用内存假 `ServerApiClient` 验证上传、失败汇总、统计结果落本地等流程。
- 服务端路由测试用 Fastify `inject` 覆盖：登录/401、原始文件上传/去重/版本/坏文件/`hasAccountData`、动态表中文列映射与查询、统计计算接口。
- 统计项测试覆盖：从 `聚水潭订单明细` 读取当前账期、忽略历史版本原始文件与其他账期、列映射参数与缺列报错、店铺精确匹配与 `unknown_store`、金额解析与 `invalid_amount`、支出列留空、订单数去重、`refundCount/refundCents` 恒为 0。
- 渲染层测试保持 mock `window.workbench`，补充登录/连接界面与退出登录测试。
- 导入脚本测试：构造 v7 结构的小型 SQLite 夹具 + 临时原始文件目录，验证动态数据表与原始文件导入结果（账号/绑定/历史表不导入）。

## 12. 现有数据导入（一次性工具）

- 脚本 `scripts/import-sqlite.ts`：参数 `--sqlite <data.db>`、`--raw-dir <本机 raw 目录>`、`--database-url <PG>`、`--data-dir <服务端数据目录>`。
- 执行位置与顺序：先把旧本机 `data.db` 与 `raw/` 目录拷贝到服务器，在服务器上停掉服务端进程后运行脚本；脚本自行应用 §7 迁移（与服务器共用迁移模块），再导入数据，导入完成后再启动服务端。允许导入到已由服务端初始化过（仅有管理员用户等种子数据）的库。
- 防误操作：若目标库已存在业务数据（`原始文件`、`采集数据表` 任一表非空，或已存在动态数据表）则拒绝执行，需人工确认清空后重跑。
- 只处理一份旧 SQLite 库（当前单机应用的数据）；多台电脑各自的旧库不在本次合并范围内。
- **只导入采集业务数据**，其余本机数据（账号/分类/绑定/采集批次与记录/统计运行结果/旧固定表）不导入、继续保留在各自本机 SQLite：
  - `raw_files` → `原始文件`：`所属名称` 从旧库 `accounts` 按 `owner_id` 查名称填入（查不到留空），`存储路径` 改为相对服务端数据目录的路径；保留原 UUID、哈希、版本、解析状态、采集时间、版本批次编号；
  - 复制 `raw-dir` 下所有原始文件到服务端数据目录 `raw/<账期>/<来源>/account-<账号编号>/`（保留原文件名与目录结构）；
  - `collection_item_tables` → `采集数据表` / `采集数据表列`：`jst_orders_data` → `聚水潭订单明细`，`alibaba_orders_data` → `阿里巴巴订单明细`，列名按 §5 生成并写入 `采集数据表列`；
  - 动态数据表按新表名/系统列重建并迁移全部行（`_wb_row_id` → `行序号`，`_wb_raw_file_id` → `原始文件编号`，`_wb_account_id` → `账号编号`，`_wb_period` → `账期`，其余列按映射改为 `text`）；
  - 不迁移 `用户`/`登录会话`（由命令行/管理员环境变量单独创建）。

## 13. 部署与运维

- 部署单元：一台服务器运行 Node 服务端 + PostgreSQL；服务端无状态（原始文件与数据库在服务端目录/库中），可由进程守护工具托管。
- 配置通过环境变量提供（§8）；`GET /api/health` 用于健康检查。
- 备份：`pg_dump` 数据库 + 备份 `WB_DATA_DIR/raw`；两者需保持同一时间点。
- 升级：服务端启动自动执行迁移；客户端与服务端协议版本兼容由迁移设计保证，破坏性变更需同步升级桌面端。
- 桌面端发布：首次启动配置服务端地址并登录；本机保留账号/分类/绑定/采集与统计记录 SQLite 数据、EGO 环境、本地配置与原始文件缓存（这些本机数据由各机自行备份）。

## 14. 留给实现者的决定

- HTTP 框架最终选型（推荐 Fastify）与服务端构建/运行方式（esbuild/tsx 等）。
- `docker-compose.yml` 的具体镜像版本与初始化脚本。
- 登录界面样式与文案位置（沿用现有 Modal/卡片风格）。
- 服务端日志格式与请求 ID 方案。
- 除上表列出的索引外的性能调优索引。
