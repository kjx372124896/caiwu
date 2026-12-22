# 单机版 SQLite 架构设计

日期：2026-12-22
状态：待评审

## 1. 背景与意图

当前项目是「Electron 桌面端 + 独立 Node（Fastify）服务端 + PostgreSQL」架构：

- 本机 Electron 主进程打开 `data.db`（SQLite），只保存账号分类、自定义字段、账号、采集绑定/批次/运行记录、统计绑定/运行/异常、WPS 在线表格和历史旧表。
- 独立服务端独占 PostgreSQL schema `工作台`，保存全部业务数据（原始文件、动态业务数据表、手动导入表、支付宝账号映射、手工对账匹配）、登录用户/会话、统计计算与三个对账接口。
- 桌面端通过 HTTP/JSON + Bearer 令牌访问服务端，首次启动需要填写服务端地址并登录。

本次目标是把项目改成**纯单机版**：

- 不再有独立服务端进程、HTTP API、登录/用户/会话，也不需要 PostgreSQL 与 Docker。
- 所有数据都在本机：一个 SQLite 文件 `data.db` 保存全部结构化数据，原始文件保存在本机数据目录 `raw/` 下。
- 业务数据表名和表头保持中文（沿用现有 PostgreSQL 的中文动态表设计：表名如 `聚水潭订单明细`，业务列直接使用中文原始表头）。
- 保留桌面端现有账号、分类、绑定、历史运行记录等本机数据，不丢失本机已有的 9 个账号、4 个采集绑定、48 条采集运行记录、4 份 WPS 在线表格等。
- 保留现有功能：账号管理、采集管理、数据管理（含手动导入支付宝账单与账号映射）、财务统计（含每店销售额支出、聚水潭对账、支付宝对账、采购对账及手工匹配）。

## 2. 目标 / 非目标 / 反目标

**目标**

- Electron 主进程直接读写本机 SQLite 和本机文件系统，完成采集入库、数据查询、手动导入、统计计算、三个对账与手工匹配的全部业务逻辑；渲染进程继续通过现有 IPC 协议调用主进程。
- 删除 `src/server/**`、`src/core/server/**`、`src/shared/serverApi.ts` 及所有服务端依赖/脚本/配置。
- 去掉登录页、登录态、令牌存储（`session.bin`、`safeStorage`）、`serverUrl` 配置、401 自动登出逻辑；应用启动后直接进入主界面。
- 业务数据表（原始文件、采集数据表、采集数据表列、动态业务表、支付宝账单账号映射、手工匹配表）延续 PostgreSQL 版本的中文表名与中文表头。
- 现有本机 `data.db` 通过新增迁移升级，账号/分类/绑定/运行记录/WPS 绑定等已有数据原样保留。
- 所有测试改用临时文件或内存 SQLite，不再依赖 Docker/PostgreSQL；`npm test`、`npm run typecheck`、`npm run build` 均可离线通过。

**非目标**

- 不做多端同步、局域网共享、多用户权限或远程登录。
- 不把账号/分类/采集绑定/运行记录/统计绑定等现有本机内部表改成中文（它们继续沿用现有英文表名，只在应用内部使用，不在数据管理页出现）；业务表与业务表头为中文。
- 不从旧 PostgreSQL 迁回业务数据：进入本设计前，本机 PostgreSQL 业务表已被清空，只余系统表；无需编写 PostgreSQL → SQLite 迁移脚本。
- 不迁移旧 `data.db` 中遗留的实验性表数据（`jst_orders_data`、`jst_orders`、`jst_refunds` 及旧的 `raw_files` / `collection_item_tables`）；这些表保留为历史存档、不再写入或读取，也不出现在数据管理页。
- 不改变采集项的 EGO 自动化脚本逻辑、采集脚本输出协议、前端页面业务交互和统计口径。
- 不实现旧服务端部署能力（Docker、systemd、反向代理、pg_dump 备份、`server:*` 命令、`import:sqlite`）。

**反目标**

- 不允许为了省事在 Electron 主进程里偷偷启动一个本地 HTTP 服务端、保留登录流程或继续依赖 PostgreSQL。
- 不允许丢失现有 `data.db` 中已有账号、绑定与历史运行记录。
- 不允许把业务数据模型退回到 PostgreSQL 之前的旧英文表设计（缺少动态列元数据、账号映射、手工匹配等）。

## 3. 备选方案

| 方案 | 内容 | 结论 |
| --- | --- | --- |
| A（已选） | 单进程内嵌 SQLite：保留现有本机 `data.db` 并增量迁移；主进程直接提供业务数据层；新增中文业务表；删除服务端与登录 | 采用。改动集中在数据访问层与清理工作，满足单机、本地、中文业务表要求，且保留现有本机数据 |
| B | 整库全中文：把账号、分类、绑定、运行记录等所有本机表与列也改成中文，并迁移旧 `data.db` 数据 | 不采用。要重写所有本地 SQL 与测试，回归风险与工作量明显更大；用户确认选择方案 A |
| C | 固定中文行表：业务行统一存 `采集数据行`（JSON），不动态建表 | 不采用。数据库里看不到中文业务列，排查需 JSON 函数，且偏离现有动态中文表设计与前端/统计预期 |

## 4. 架构

```text
Renderer (React)
   │  window.workbench.*  (preload contextBridge)
   ▼
IPC (main/ipc.ts → WorkbenchApp)
   │
   ▼
WorkbenchApp (src/core/app.ts) —— 单进程、全部同步/异步本地调用
   ├─ 本地 SQLite data.db（node:sqlite DatabaseSync）：
   │    · 现有运营表：账号/分类/绑定/采集批次/运行记录/统计绑定/运行/异常/WPS 表格
   │    · 新增中文业务表：原始文件、采集数据表、采集数据表列、
   │      支付宝账单账号映射、手工支付宝匹配(+订单)、手工登记匹配(+订单)
   │    · 动态中文业务表：聚水潭订单明细、阿里巴巴订单明细、店铺账号余额、
   │      采购登记明细、店铺支付宝账单、采购支付宝账单 等
   ├─ 本机文件系统（Electron userData）：
   │    · data.db
   │    · raw/<账期>/<来源>/account-<账号编号>/<时间戳>-<id前8位>-<安全文件名>
   │    · tmp/collect/<runId>/（采集临时目录，结束后清理）
   │    · tmp/manual-import/<uuid>/（手动导入临时目录，结束后清理）
   │    · config.json（只保留 profileRoot；兼容读取旧文件并忽略 serverUrl）
   ├─ EGO CLI / profile 管理（保持不变）
   └─ 统计项、对账纯逻辑与本地数据访问
```

- 数据目录仍是 Electron `app.getPath('userData')`（Windows 默认 `%APPDATA%\taobao-workbench`）。
- 删除 `session.bin`、`raw-cache/` 概念：`data.revealRawFile` 直接在系统中定位本机 `raw/` 下的文件，不再下载/复制缓存。
- 不再需要 `src/server/config.ts` / `.env` 加载；应用运行期不读取服务端环境变量。

## 5. 数据库设计（SQLite `data.db`）

### 5.1 迁移

在本机 SQLite 迁移列表（`src/core/db/schema.ts`，当前到 v12）后追加新迁移（如 v13 创建中文业务表与元数据表），通过现有 `migrate()` 在 `openDatabase` 后自动执行。现有 v1–v12 表结构不动。

新增表（与 PostgreSQL 服务端 schema 语义一致，SQLite 类型/约束调整）：

- `原始文件`：`序号`（INTEGER PRIMARY KEY AUTOINCREMENT）、`编号`（TEXT NOT NULL UNIQUE）、`存储路径`、`原始文件名`、`哈希`、`来源`、`账期`、`所属类型`（CHECK 仅 `account`）、`所属编号`、`所属名称`、`版本批次编号`、`是否当前`（INTEGER 0/1）、`解析状态`（pending/done/failed）、`采集时间`（ISO 文本）、`上传用户编号`（可空；单机版恒为 NULL）、`UNIQUE(来源,账期,所属类型,所属编号,哈希)`。
- `采集数据表`：`序号`（INTEGER PRIMARY KEY AUTOINCREMENT）、`采集项编号`（TEXT NOT NULL UNIQUE）、`表名`（TEXT NOT NULL UNIQUE）、`标题`、`更新时间`。
- `采集数据表列`：`采集项编号`、`列序号`、`原始表头`、`物理列名`、`类型提示`（默认 `文本`），主键 `(采集项编号, 列序号)`，唯一 `(采集项编号, 物理列名)`。
- `支付宝账单账号映射`：主键 `(数据集编号, 账号编号)`，`账号名称`、`更新时间`。
- `手工支付宝匹配`、`手工支付宝匹配订单`、`手工登记匹配`、`手工登记匹配订单`：结构与 PostgreSQL 迁移 v4 一致，订单子表通过 `匹配编号` 外键级联删除（`PRAGMA foreign_keys = ON` 已开启）。`创建人编号` 可空且单机版恒为 NULL。

动态业务表（沿用服务端逻辑，SQLite 方言）：

- 系统列固定为 `行序号`（INTEGER PRIMARY KEY AUTOINCREMENT）、`原始文件编号`、`账号编号`、`账期`，均 TEXT（除行序号）。
- 业务列来自采集文件表头：中文且合法时直接作为物理列名，否则映射为 `列1`、`列2`…；原始表头与物理列名、类型提示记入 `采集数据表列`；新列通过 `ALTER TABLE ... ADD COLUMN ... TEXT` 追加。
- 为每张动态表建立 `原始文件编号` 与 `账期` 索引。
- 写入某原始文件的行前先删除该 `原始文件编号` 的旧行，再插入新行（批量插入）。
- 数据表名规则、物理列名规划（`planDynamicColumns`）、`toDbText`、长度/字符校验继续复用现有 `tableNaming` 逻辑（表名 UTF-8 ≤ 63 字节规则保留）。

### 5.2 与现有本机旧表的共存

- 现有 `raw_files`、`collection_item_tables`、`jst_orders_data` 等旧表与数据继续保留在 `data.db` 中，不删除、不再读写；新业务数据只使用上述中文表。
- 现有 `schema_migrations` 继续作为 SQLite 迁移记录表。

## 6. 数据访问与业务逻辑迁移

把原 `src/server/data` 与 `src/server/statistics` 的数据层迁到 `src/core`（具体文件划分留给实现计划），职责如下：

1. **动态表与元数据服务**（原 `server/data/tables.ts` + `tableNaming.ts`）：建表、加列、写元数据、批量插入、读取表元数据与列元数据，全部使用 SQLite 同步 API 和 `transaction()`。
2. **原始文件入库**（原 `server/data/rawFiles.ts` + `server/import` / `httpError` 校验）：`importRawFileAndIngest`、`importManualBillAndIngest`、`hasAccountData`、`listRawFiles`、`getRawFileDownload` 等迁为本地同步/异步服务：
   - 原始文件保存到 `dataDir/raw/...`（相对路径记录），保留哈希去重与版本切换；
   - 解析规则不变：`.json` 行对象数组；`.xlsx` 复用 `readSheetRows` 并过滤全空行；配置了 `exportFields` 时校验表头；手动导入支付宝 CSV 继续走 `decodeAlipayBillBytes` / `parseAlipayBillCsv` 与账号映射校验；
   - 逐条下载入库失败语义不变（返回 `IngestRawFileResult`，首个失败信息写运行记录）；
   - 直接访问 `dataDir` 下文件并校验路径不越界，不再有服务端上传端点。
3. **数据管理服务**（原 `server/data/datasets.ts`、`accountMappings.ts`）：数据集列表（含手动导入表预置项）、动态表查询（账期/关键词过滤、分页、`是否当前 = 1`）、支付宝账号映射增删查与回填已有行账号名称。SQLite 中使用 `LIKE` 代替 `ILIKE`，布尔用 `0/1`，占位符从 `$n` 改为 `?`。
4. **统计计算**（原 `server/statistics/compute.ts`）：迁为本地 `computeStatisticItem`，仍负责参数校验与错误包装；统计项 `storeSalesExpense` 的 SQL 改为 SQLite 方言（`?` 占位符、`NULL` 替代 `NULL::text`），其余口径与结果结构不变。`WorkbenchApp.statistics.run` 改为直接调用本地 `compute`，不再走 `getServerClient()`。
5. **三个对账与手工匹配**（原 `server/statistics/alipayReconciliation.ts`、`jstReconciliation.ts`、`procurementReconciliation.ts`）：迁为本地读取 SQLite 动态表/原始文件/手工匹配表，调用现有 `core/statistics` 纯逻辑；手工匹配的保存/删除使用本地事务，`创建人编号` 恒为 NULL。返回结构和异常文案保持不变。
6. **采集运行器**（`src/core/collection/runner.ts`）：`ingest` 回调从 `getServerClient().ingestRawFile` 改为本地入库服务；其余批次/运行记录/日志/重试行为不变。
7. **账号删除保护**：`accounts` 服务的 `hasCollectedData` 改为同步查询本机 `原始文件` 表（`所属编号 = 账号编号`），不再调用服务端接口。
8. **手动导入 IPC**：保留现有“把上传字节写入 `tmp/manual-import/<uuid>/upload.csv` 后调用 `app.data.importManualBill`”的模式，仅把内部服务换成本地实现。

### 6.1 SQLite 方言要点（实现约定）

- `node:sqlite` 的 `DatabaseSync` 为同步 API；连接以 `PRAGMA foreign_keys = ON` 打开。所有涉及多表写入的操作使用现有 `transaction()`。
- 查询：`?` 位置参数；结果统一转换为普通对象（避免 null-prototype 差异给断言/比较带来问题）。
- DDL：`GENERATED ALWAYS AS IDENTITY` → `INTEGER PRIMARY KEY AUTOINCREMENT`；`information_schema.columns` → `PRAGMA table_info(...)`；`ALTER TABLE ADD COLUMN` 不支持 `IF NOT EXISTS`，先查列是否存在；`timestamptz` 用 ISO 字符串文本保存；布尔用 0/1。
- `ON CONFLICT ... DO UPDATE`、`LIMIT/OFFSET`、`COUNT(*)` 正常使用；`LIKE` 大小写行为对中文无影响，英文按 SQLite 默认不区分 ASCII 大小写。
- 统计项 `StatQueryable.queryRows` 保留 Promise 兼容或改为同步返回（实现计划定），确保现有 `storeSalesExpense` 与测试简单适配；报错信息中不再出现 PostgreSQL 字样。
- 移除服务端专用 `ValidationError` / HTTP 状态码包装；本地校验继续抛出带中文信息的 `Error`，经 IPC 原样透传到界面提示。
- 原先所有用户均可读写，现单机版无用户概念；`原始文件.上传用户编号`、`手工*.创建人编号` 保持可空并写 NULL。

## 7. 登录、认证与界面变化

- `WorkbenchApi` / `CHANNELS` / `preload` / `ipc` 中删除 `events.onUnauthorized` 与 `auth` 域（`status/login/logout`）。
- 删除 `src/renderer/src/components/LoginScreen.*`；`App.tsx` 启动后不再检查登录状态，直接渲染侧栏 + 四个页面；侧栏底部去掉「当前用户 / 退出登录」，保留「环境根目录」。
- `main/index.ts` 去掉 `TokenStore`、`session.bin`、`safeStorage`、`AUTH_UNAUTHORIZED_EVENT` 监听；只传 `dataDir`、`defaultProfileRoot` 给 `createWorkbenchApp`。
- `src/core/settings/localConfig.ts` 简化为只关心 `profileRoot`（`serverUrl` 字段可兼容读取但不再写出/使用）；旧 `config.json` 中残留的 `serverUrl` 自动忽略，不影响启动。
- 删除服务端用户管理 CLI（`src/server/cli/user.ts`）、密码哈希/认证模块及对应测试。
- 渲染层其余页面的 IPC 调用签名保持不变（`data.importManualBill` 仍为 `{datasetId,fileName,bytes}`，`data.revealRawFile` 仍返回 void 并定位文件等）。

## 8. 清理清单

- 删除目录/文件：`src/server/**`、`src/core/server/**`、`src/shared/serverApi.ts`、`scripts/import-sqlite.ts`、`docker-compose.yml`、`src/test/setupEnv.ts`（以及 `vitest.config.ts` 对它的引用）、登录组件与认证相关测试。
- `package.json`：移除依赖 `fastify`、`@fastify/multipart`、`pg`，dev 依赖 `@types/pg`、`tsx`（若不再使用）；移除脚本 `db:up`、`server:dev`、`server:start`、`server:user`、`import:sqlite`。保留 `dev/build/test/typecheck`。
- `.env` / `.env.example`：删除服务端相关变量配置（不再需要 `.env`）；`.gitignore` 保留忽略规则即可。
- 更新 `README.md` 与相关架构说明，移除服务端部署/PostgreSQL/Docker/登录章节，改为单机版数据位置、备份方式（复制 `data.db` + `raw/`）与使用说明；本设计文档作为新的架构记录。

## 9. 测试策略

- 新增基于内存 SQLite（`openDatabase(':memory:')` + `migrate`）与临时 `dataDir` 的数据层测试，覆盖：
  - 迁移 v13 建表与已有旧表共存；动态表建表/加列/元数据/查询；
  - 原始文件入库（JSON/xlsx/手动 CSV、去重/版本切换、失败解析、路径校验）；
  - 支付宝账号映射与回填；数据集列表/查询/分页/过滤；
  - 统计计算（`storeSalesExpense` 改 SQLite 测试）、三个对账与手工匹配的新增/删除/校验；
  - `WorkbenchApp` 采集入库、数据管理、统计运行、账号删除保护等集成路径（用本地 SQLite 替代原 `serverClientFactory` mock）。
- 把原 `src/server` 下仍有价值的测试（rawFiles/tables/datasets/accountMappings/reconciliations/app.*）迁移为 SQLite 本地版本并保留断言；纯认证/HTTP 路由/用户 CLI 测试随代码删除。
- 更新渲染层测试：移除 `LoginScreen` 测试与 `App.test.tsx` 的登录流程断言，验证启动直接进入主界面、侧栏无用户/退出登录；`ipc.test.ts` 移除 auth 频道。
- 验收命令：`npm test` 无需启动任何外部服务即可全绿；`npm run typecheck` 0 错误；`npm run build` 成功。

## 10. 兼容与边界情况

- **已有 `data.db`**：用户目录下现有 `data.db` 升级后保留账号/分类/绑定/采集记录/统计记录/WPS 绑定；新增中文表为空，用户重新采集/导入后产生数据。旧表不删除。
- **已有 `config.json`**：仅 `profileRoot` 生效；旧 `serverUrl` 忽略。首次启动不再出现登录页。
- **旧原始文件**：项目仓库下 `data/raw/` 旧服务端原始文件不迁移；单机版新采集的原始文件写到本机 `userData/raw/`。
- **原始文件显示**：`listRawFiles` 的所属名称取自 `原始文件.所属名称`（入库时写入账号名）；不依赖服务端账号表。
- **编码与路径**：Windows 路径统一 `/` 或平台路径处理；原始文件相对路径以 `raw/` 开头，展示时解析到 `dataDir` 下并校验不越界；文件名做现有 `safeFileName` 清洗。

## 11. 留给实现计划的部分

- 精确的新迁移编号、SQL、模块目录与函数签名（如 `core/data/*` 与 `core/statistics/*` 的拆分方式）。
- 先迁数据层还是先拆登录/服务端的实施顺序与分批提交方式；建议按“SQLite 业务表与数据服务 → WorkbenchApp 接线与登录移除 → 服务端/依赖/文档清理 → 测试补齐与全量验证”分批推进。
- 迁移过程中逐文件改写 SQL 占位符与方言细节、测试断言调整。
