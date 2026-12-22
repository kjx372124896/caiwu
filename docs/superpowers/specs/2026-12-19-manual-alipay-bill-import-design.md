# 支付宝账单手动导入设计

> **架构说明（2026-12-22 单机版迁移后）**：项目现已改为纯单机 Electron 桌面端 + 本机 SQLite（`node:sqlite`），渲染进程通过 preload 暴露的 IPC 直接调用主进程，不再有独立服务端、PostgreSQL、HTTP 接口、登录页/会话或登录守卫。本文档写于迁移之前，文中出现的 Fastify、PostgreSQL、`/api/...` HTTP 接口、服务端、登录守卫、`src/server/**` 等均属**历史设计背景**，仅供追溯；当前架构与实现请以 `docs/superpowers/specs/2026-12-22-sqlite-standalone-architecture-design.md` 为准。

日期：2026-12-19
状态：已确认

## 1. 目标

在「数据管理 → 数据表」中新增两张预置数据表，通过手动导入支付宝导出的账务明细 CSV 写入服务端 PostgreSQL：

- `store-alipay-bill` 店铺支付宝账单（表名 `店铺支付宝账单`），样例：`20886427316302000156_202611_账务明细_1.csv`。
- `procurement-alipay-bill` 采购支付宝账单（表名 `采购支付宝账单`），样例：`20889805834192210156_202611_账务明细_1.csv`。

导入入口：选中这两张表之一后点击「导入账单」，弹出导入弹窗；弹窗区域支持**直接拖入文件（可多文件）**，也支持**点击打开系统文件选择框（可多选）**，逐个上传并显示每个文件的结果。

## 2. 非目标

- 不新增采集项、采集绑定或 EGO 脚本；不进入采集管理页。
- 不做统计项改动、不做支付宝账单与订单的自动核对。
- 不修改现有聚水潭/1688/店铺账号余额采集的上传协议与行为。

## 3. 实测 CSV 结构

- 编码：GB18030/GBK（需自动兼容 UTF-8）。
- 前 4 行 `#` 元信息：`#账号：[20886427316302000156]`、`#起始日期：[2026年11月01日 00:00:00]   终止日期：[2026年12月01日 00:00:00]`。
- 第 5 行表头（12 列）：`账务流水号,业务流水号,商户订单号,商品名称,发生时间,对方账号,收入金额（+元）,支出金额（-元）,账户余额（元）,交易渠道,业务类型,备注`。
- 数据行逗号分隔、无引号包裹，许多文本字段末尾带 Tab（如 `1570854945065821200\t`），解析时去除字段首尾 Tab/空白；空字段存 NULL。
- 末尾 `#---账务明细列表结束---`、`#支出合计…`、`#收入合计…`、`#导出时间…` 行忽略。两个样例分别为 526 行和 244 行。

## 4. 设计

### 4.1 纯解析与数据集定义（`src/core/imports/`）

- `alipayBill.ts`：
  - `ALIPAY_BILL_HEADERS`：固定 12 列。
  - `decodeAlipayBillBytes(bytes)`：有 UTF-8 BOM 时按 UTF-8；否则先严格尝试 UTF-8，失败或结果不含中文表头时用 `gb18030` 解码。
  - `parseAlipayBillCsv(text, fileName?)`：解析 `#` 元信息中的支付宝账号与起始日期 → 账期 `YYYY-MM`；缺失时回退文件名 `账号_YYYYMM_...`；仍无法识别则抛错。校验表头 12 列完全一致；跳过空行与 `#` 行；支持带引号字段的 CSV 切分；列数不符的行记入 `parseErrors` 并跳过；返回 `{ rows, parseErrors, accountId, period, startAt, endAt, exportedAt }`，每行是 `{ [表头]: string | null }`，金额/流水号原样文本。
- `manualDatasets.ts`：`BUILTIN_MANUAL_DATASETS` 两项（id/title/tableName/description/columns = 12 列表头），`getManualDataset(id)`。

### 4.2 服务端

> 注（历史设计）：迁移后 `src/server/**` 已删除，同等逻辑位于 `src/core/**` 并由主进程通过 IPC 暴露；以下路径与接口仅作历史参考。

- `src/server/data/rawFiles.ts`：抽出共用入库主体 `ingestResolvedFile`，新增 `importManualBillAndIngest(db, { sourceFile, fileName, datasetId, uploadUserId }, deps)`：
  - 校验数据集 id，读取并解析 CSV（解析/表头错误抛 `ValidationError`）；
  - 以 `source = datasetId`、`period` 来自 CSV、`ownerType = 'account'`、`ownerId = 支付宝账号`、`ownerName = 支付宝账号` 复用原始文件登记/版本切换、原始文件落盘与 `writeCollectionRows`（itemId = datasetId、tableName/title = 数据集定义）；
  - 同内容重复导入幂等，不同内容成为新当前版本。
- `src/server/app.ts`：新增 `POST /api/manual-imports`（multipart：`datasetId`、`fileName` + `file`），处理逻辑同 `/api/raw-files`，调用 `importManualBillAndIngest`，返回 `IngestRawFileResult`。
- `src/server/data/datasets.ts`：`listServerDatasets` 把两张预置手动表纳入返回（已导入时用元数据列，未导入时用预置 12 列并带 `manualImport: true`）；`queryServerDataset` 对尚无数据的手动表返回该 12 列、0 行。

### 4.3 桌面端与界面

- 服务端客户端 `ServerApiClient.importManualBill({ datasetId, filePath, fileName })` 读取文件并以 multipart 上传到 `/api/manual-imports`。
- `WorkbenchApp.data.importManualBill` 转发；`WorkbenchApi`/IPC 通道 `wb:data:importManualBill` 接收 `{ datasetId, fileName, bytes: Uint8Array }`，主进程写入 `dataDir/tmp/manual-import/<uuid>/upload.csv` 后调用 app 服务并在 `finally` 清理临时目录。
- 渲染端 `ImportBillModal`：基于现有 `Modal`；拖拽区（`onDragOver/onDrop`，可一次拖入多个 CSV）+ 隐藏 `<input type="file" accept=".csv,text/csv" multiple>`（点击拖拽区打开系统文件选择框，支持多选）；文件列表显示文件名、大小、状态（等待导入 / 导入中 / 导入成功：账期，写入 N 行 / 导入失败：原因）并可移除；「开始导入」顺序上传所有待导入文件，全部完成后通知父组件刷新并重新查询；「关闭」在上传中禁用；非 `.csv` 拖入文件给出提示并忽略。
- `DataPage` 的 `DatasetsView`：选中带 `manualImport` 的数据表时，面板标题栏显示「导入账单」按钮打开弹窗；导入结束后重新加载数据表列表并保持选中该表、重新查询显示数据。

### 4.4 测试

> 注（历史设计）：本节的服务端 / HTTP 接口 / 登录守卫描述已于 2026-12-22 单机版迁移中废弃；当前由 Electron 主进程直接读写本机 SQLite 并通过 IPC 提供同等能力。

- `alipayBill.test.ts`：编码解码（UTF-8、GB18030 字节）、表头校验、元信息解析与文件名回退、尾部 Tab 清理、空值为 null、忽略 `#` 行、列数错误行、引号字段。
- `app.manualImport.test.ts`（PG 测试库）：登录后上传两份小 CSV 到 `/api/manual-imports`，断言结果行数、表元数据与中文列、原始文件来源/所属账号/账期、数据集查询分页与关键词、重复导入幂等、不同内容新版本、非法 CSV/未知数据集返回 400；数据集列表默认包含两张手动表。
- `client.test.ts`：`importManualBill` 以 multipart 提交正确字段并解包结果。
- `ipc.test.ts`：补 `importManualBill` 通道与转发（bytes → 临时文件 → app 调用 → 清理）。
- `DataPage.test.tsx`：选中手动表显示「导入账单」；弹窗中通过文件选择框多选与拖入多文件；开始导入调用 `importManualBill` 并显示成功/失败与行数；导入后刷新列表并重新查询。
- 回归 `npm test`、`npm run typecheck`、`npm run build`；用真实两份 CSV 走服务端接口验证 526 / 244 行入库。
