# 支付宝账单手动导入实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:test-driven-development per task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在数据管理页为「店铺支付宝账单」「采购支付宝账单」两张预置表提供拖拽/多选文件弹窗导入，解析 GB18030 CSV 并入库 PostgreSQL。

**Architecture:** 核心纯函数解析支付宝账务明细 CSV；服务端复用现有原始文件版本与动态表写入逻辑，新增 `/api/manual-imports`；桌面端经 IPC 传文件字节到主进程临时文件后上传服务端；渲染端弹窗支持拖拽与多选。

**Tech Stack:** TypeScript、zod（无新增）、Fastify multipart、PostgreSQL、Electron IPC、React、vitest。

**Spec:** `docs/superpowers/specs/2026-12-19-manual-alipay-bill-import-design.md`

## Global Constraints

- 表名/表标题：`店铺支付宝账单`、`采购支付宝账单`（符合中文表名规则）。
- 业务列严格为 12 个原始表头；空字段 NULL，金额/流水号保留原始文本。
- 编码自动识别 GB18030 与 UTF-8；忽略 `#` 行；去除字段首尾 Tab/空白。
- 账期优先取 `#起始日期`，账号优先取 `#账号`，缺失回退文件名 `账号_YYYYMM_...`。
- 不改变现有采集上传 `/api/raw-files` 行为。

## Tasks

### Task 1: CSV 解析与手动数据集定义（`src/core/imports/alipayBill.ts`、`manualDatasets.ts`）
- [ ] 写纯函数测试（编码、元信息、表头校验、Tab 清理、空值、列数错误、引号、文件名回退）。
- [ ] 实现使测试通过。

### Task 2: 服务端手动导入（`rawFiles.ts` 重构抽取、`app.ts` 路由、`datasets.ts` 合并预置表）
- [ ] 写 PG 集成测试：默认列表含两张手动表；上传小 CSV 入库；查询；重复导入；新版本；400 错误。
- [ ] 实现并使测试通过。

### Task 3: 桌面端 API/IPC 与渲染端弹窗
- [ ] 更新 shared API/channels/client/app/main/preload，补 client 与 ipc 测试。
- [ ] 实现 `ImportBillModal` 与 `DataPage`「导入账单」入口，补 DataPage 测试。

### Task 4: 回归与真机验证
- [ ] `npm test`、`npm run typecheck`、`npm run build`。
- [ ] 用两份真实 CSV 通过接口验证 526 / 244 行入库并更新 README。
