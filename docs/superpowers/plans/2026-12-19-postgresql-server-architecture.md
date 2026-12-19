# PostgreSQL 仅业务数据入库 + 服务端实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 新增独立 Node 服务端与 PostgreSQL，只存储采集到的动态业务数据表（聚水潭订单明细、阿里巴巴订单明细等）及最小支撑元数据；账号、EGO、绑定、采集与统计历史继续留在本机 SQLite，桌面端通过 HTTP 与服务端交互，并把财务统计改为读取动态数据表。

**Architecture:** 桌面端保留现有 Electron 主进程与同步 SQLite 服务，只把“原始文件上传入库、数据表/原始文件查询、统计计算”替换为调用新的 Fastify 服务端；服务端独占 PostgreSQL（schema `工作台`，全中文表名/字段名），负责原始文件版本登记、动态数据表建表/加列/写入与统计计算，不保存账号/绑定/历史记录。登录与令牌保存在桌面端本地并随请求发送 Bearer Token。

**Tech Stack:** Node 24 + TypeScript + Electron + React（本机 SQLite `node:sqlite`）；服务端 Fastify + `@fastify/multipart` + `pg`（node-postgres）+ PostgreSQL 16（Docker Compose）；Vitest；zod；exceljs；tsx（服务端运行/CLI）。

**Spec:** `docs/superpowers/specs/2026-12-19-postgresql-server-architecture-design.md`

## Global Constraints

- 服务端 PostgreSQL 使用 schema `工作台`；所有表名、字段名、索引名使用中文，SQL 中统一双引号转义（`quoteIdent`）。本机 SQLite `data.db` 保持迁移 v7 现有英文 schema 与同步实现，不改名。
- PostgreSQL 标识符最长 63 字节（UTF-8 汉字 3 字节）；动态表名需匹配 `/^[\u4e00-\u9fff][\u4e00-\u9fff0-9]*$/` 且 ≤63 字节；动态表头不符合中文/长度/无控制字符/不重名规则时映射为 `列1`、`列2`…，原始表头保存在 `采集数据表列.原始表头`，接口返回行以原始表头为键。
- 服务端 PostgreSQL 只存：`数据库迁移记录`、`用户`、`登录会话`、`原始文件`、`采集数据表`、`采集数据表列`、各动态业务数据表（如 `聚水潭订单明细`、`阿里巴巴订单明细`）。账号/分类/关联/EGO/绑定/采集批次与记录/统计运行结果异常全部只在桌面端本机 SQLite。
- 动态列物理类型一律 `text`；写入转换：`null`/`undefined` → NULL，有限数字 → 十进制字符串，布尔 → `'1'`/`'0'`，字符串原样，对象/数组 → `JSON.stringify`。
- 桌面端不保存 PostgreSQL 连接串、不直连 5432；只通过服务端 HTTP API 访问数据。服务端原始文件目录为 `WB_DATA_DIR/raw`，上传大小上限默认 100 MB。
- 枚举值（`queued`/`running`/`success`/`failed`/`login_required`、`pending`/`done`/`failed` 等）保持现有值不变，仅表名/字段名中文化。
- 新采集项表名改为中文：`jst-orders` → `聚水潭订单明细`，`alibaba-orders` → `阿里巴巴订单明细`；动态表系统列为 `行序号`、`原始文件编号`、`账号编号`、`账期`。
- 服务端新代码放在 `src/server`；仅本机 SQLite 使用的旧模块（`src/core/collection/tables.ts`、`src/core/imports/rawFiles.ts`、`src/core/data/datasets.ts` 的本地实现等）保留不删，避免无谓破坏现有测试。
- 每个任务只 `git add` 该任务“Files”列出的文件/测试；当前工作区有其他未提交改动，不要批量 `git add -A`。
- 测试数据库：`WB_TEST_DATABASE_URL` 默认 `postgres://workbench:workbench@localhost:5432/workbench_test`，必须先 `docker compose up -d postgres`。

## Review Focus

- 动态表头的异常输入（纯英文、控制字符、与系统列同名、超过 63 字节、重复）必须映射到 `列N` 且保留原始表头，查询结果仍以原始表头为键——测试见 Task 2、Task 4。
- 同账号同账期重复采集：内容相同复用原 `原始文件` 并覆盖该文件的行；内容变化生成新当前版本、旧版本 `是否当前=false` 且查询不可见——测试见 Task 3、Task 4。
- 统计金额列的空值、带 `¥`/千分位、负数、非数字文本：空值按 0，无法解析的行跳过并生成 `invalid_amount` 异常，不使整次统计崩溃——测试见 Task 5。
- 服务端 401 / 网络失败发生在采集上传或统计计算中：本地 `collection_runs` / `statistics_runs` 仍要落一条失败记录并给出中文信息；桌面端收到 401 清空令牌回登录界面——测试见 Task 7、Task 9、Task 10。
- 旧库导入遇到目标库已有业务数据、原始文件缺失或 `来源/账号编号` 含路径穿越时必须拒绝或报错，且发生在写入前——测试见 Task 3、Task 11。

---

### Task 1: 服务端基础（测试库、PgDb、中文迁移、登录鉴权）

**Files:**
- Modify: `package.json`（新增依赖 `fastify`、`@fastify/multipart`、`pg`；devDependencies `@types/pg`、`tsx`；scripts `server:dev`、`server:start`、`server:user`、`db:up`）
- Modify: `package-lock.json`（`npm install` 自动更新）
- Create: `docker-compose.yml`
- Create: `src/server/db/pgDb.ts`
- Create: `src/server/db/migrations.ts`
- Create: `src/server/db/testDb.ts`
- Create: `src/server/auth/password.ts`
- Create: `src/server/auth/auth.ts`
- Create: `src/server/app.ts`
- Create: `src/server/index.ts`
- Create: `src/server/cli/user.ts`
- Test: `src/server/db/migrations.test.ts`
- Test: `src/server/app.auth.test.ts`

**Interfaces:**
- Produces:
  - `quoteIdent(name: string): string`
  - `interface PgDb { query<R extends QueryResultRow = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: R[]; rowCount: number | null }>; queryRows<R extends Record<string, unknown> = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<R[]>; withTransaction<T>(fn: (tx: PgDb) => Promise<T>): Promise<T> }`
  - `createPgPool(connectionString: string, schema?: string): Pool`（连接时 `SET search_path TO <quoted schema>`，默认 `工作台`）
  - `createPgDb(pool: Pool): PgDb`
  - `runMigrations(db: PgDb): Promise<void>`
  - `createTestPgDb(): Promise<{ db: PgDb; schema: string; cleanup(): Promise<void> }>`
  - `hashPassword(password: string): Promise<string>`；`verifyPassword(password: string, stored: string): Promise<boolean>`
  - `createAuthService(db: PgDb, opts?: { now?: () => Date; newId?: () => string; sessionTtlDays?: number })` 返回 `{ login(username, password): Promise<LoginResult>; logout(token: string): Promise<void>; authenticate(token: string): Promise<AuthUser>; ensureAdmin(username: string, password: string): Promise<void> }`
  - `createServer(opts: { db: PgDb; dataDir: string; items?: CollectionItem[]; now?: () => Date; newId?: () => string; sessionTtlDays?: number }): FastifyInstance`
  - `LoginResult = { token: string; expiresAt: string; user: { id: string; username: string; displayName: string } }`

- [ ] **Step 1: 添加依赖、docker-compose 与服务端脚本**

`docker-compose.yml`：

```yaml
services:
  postgres:
    image: postgres:16
    environment:
      POSTGRES_USER: workbench
      POSTGRES_PASSWORD: workbench
      POSTGRES_DB: workbench
    ports:
      - "5432:5432"
    volumes:
      - wb-pg:/var/lib/postgresql/data
volumes:
  wb-pg:
```

`package.json` scripts 增加：`"db:up": "docker compose up -d postgres"`、`"server:dev": "tsx src/server/index.ts"`、`"server:start": "tsx src/server/index.ts"`、`"server:user": "tsx src/server/cli/user.ts"`。
测试库 `workbench_test` 在测试辅助里用管理员连接自动 `CREATE DATABASE workbench_test`（若不存在）或由 `docker-compose` 初始化脚本创建；采用前者，避免额外初始化脚本。

- [ ] **Step 2: 写迁移失败测试**

`src/server/db/migrations.test.ts`：

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { runMigrations } from './migrations'
import { createTestPgDb } from './testDb'

let ctx: Awaited<ReturnType<typeof createTestPgDb>>
beforeAll(async () => { ctx = await createTestPgDb() })
afterAll(async () => { await ctx.cleanup() })

it('creates Chinese tables, columns and records migration version', async () => {
  await runMigrations(ctx.db)
  const tables = await ctx.db.queryRows<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = $1`,
    [ctx.schema],
  )
  expect(tables.map((t) => t.table_name)).toEqual(
    expect.arrayContaining(['数据库迁移记录', '用户', '登录会话', '原始文件', '采集数据表', '采集数据表列']),
  )
  const cols = await ctx.db.queryRows<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = '用户'`,
    [ctx.schema],
  )
  expect(cols.map((c) => c.column_name)).toEqual(
    expect.arrayContaining(['编号', '用户名', '显示名称', '密码哈希', '是否停用', '创建时间', '更新时间']),
  )
  const versions = await ctx.db.queryRows<{ 版本: number }>(`SELECT "版本" FROM "数据库迁移记录"`)
  expect(versions.map((r) => Number(r.版本))).toEqual([1])
  await runMigrations(ctx.db)
  const again = await ctx.db.queryRows<{ 版本: number }>(`SELECT "版本" FROM "数据库迁移记录"`)
  expect(again).toHaveLength(1)
})
```

- [ ] **Step 3: 运行测试确认失败**

Run: `npm test -- src/server/db/migrations.test.ts`
Expected: FAIL（模块不存在 / 无法连接，如报连接失败先 `npm run db:up`）。

- [ ] **Step 4: 实现 PgDb、测试库与迁移**

`src/server/db/pgDb.ts`：
- `quoteIdent` 与现有实现一致：`'"' + name.replace(/"/g, '""') + '"'`。
- `createPgPool(connectionString, schema = '工作台')`：`new Pool({ connectionString, max: 10 })`，`pool.on('connect', (client) => { void client.query(\`SET search_path TO ${quoteIdent(schema)}\`) })`。
- `createPgDb(pool)`：`query` 调用 `pool.query`；`withTransaction` 从 pool 取专用 client，执行 `BEGIN` → 以 `createPgDb(client)`（client 也有 `query`/`release`）执行 `fn` → `COMMIT`，异常 `ROLLBACK` 后抛出，`finally release()`。`queryRows` 返回 `res.rows`。

`src/server/db/testDb.ts`：
- 读取 `process.env.WB_TEST_DATABASE_URL ?? 'postgres://workbench:workbench@localhost:5432/workbench_test'`。
- 先连维护库 `postgres://workbench:workbench@localhost:5432/postgres` 尝试 `CREATE DATABASE workbench_test`（捕获已存在错误 42P04），结束连接。
- 生成 `schema = 'test_' + randomUUID().replace(/-/g, '').slice(0, 12)`，在管理连接上 `CREATE SCHEMA ${quoteIdent(schema)}`；创建 pool（`options: \`-c search_path=${schema}\`` 或 connect 时 SET）并 `createPgDb`；`runMigrations(db)`；`cleanup` 执行 `DROP SCHEMA ... CASCADE` 后 `pool.end()`。

`src/server/db/migrations.ts`：
- `MIGRATIONS: { version: number; name: string; sql: string }[]`，version 1 名为 `中文基线`，SQL 创建以下表（全部双引号中文标识符）：

```sql
CREATE TABLE "数据库迁移记录" (
  "版本" integer PRIMARY KEY,
  "名称" text NOT NULL,
  "应用时间" timestamptz NOT NULL
);
CREATE TABLE "用户" (
  "编号" text PRIMARY KEY,
  "用户名" text NOT NULL UNIQUE,
  "显示名称" text NOT NULL DEFAULT '',
  "密码哈希" text NOT NULL,
  "是否停用" boolean NOT NULL DEFAULT false,
  "创建时间" timestamptz NOT NULL,
  "更新时间" timestamptz NOT NULL
);
CREATE TABLE "登录会话" (
  "令牌哈希" text PRIMARY KEY,
  "用户编号" text NOT NULL REFERENCES "用户"("编号") ON DELETE CASCADE,
  "创建时间" timestamptz NOT NULL,
  "过期时间" timestamptz NOT NULL
);
CREATE INDEX "登录会话_用户编号_idx" ON "登录会话" ("用户编号");
CREATE TABLE "原始文件" (
  "序号" bigint GENERATED ALWAYS AS IDENTITY,
  "编号" text PRIMARY KEY,
  "存储路径" text NOT NULL,
  "原始文件名" text NOT NULL DEFAULT '',
  "哈希" text NOT NULL,
  "来源" text NOT NULL,
  "账期" text NOT NULL,
  "所属类型" text NOT NULL CHECK ("所属类型" IN ('account')),
  "所属编号" text NOT NULL,
  "所属名称" text NOT NULL DEFAULT '',
  "版本批次编号" text NOT NULL,
  "是否当前" boolean NOT NULL DEFAULT true,
  "解析状态" text NOT NULL DEFAULT 'pending' CHECK ("解析状态" IN ('pending','done','failed')),
  "采集时间" timestamptz NOT NULL,
  "上传用户编号" text,
  UNIQUE ("来源","账期","所属类型","所属编号","哈希")
);
CREATE TABLE "采集数据表" (
  "序号" bigint GENERATED ALWAYS AS IDENTITY,
  "采集项编号" text PRIMARY KEY,
  "表名" text NOT NULL UNIQUE,
  "标题" text NOT NULL,
  "更新时间" timestamptz NOT NULL
);
CREATE TABLE "采集数据表列" (
  "采集项编号" text NOT NULL REFERENCES "采集数据表"("采集项编号") ON DELETE CASCADE,
  "列序号" integer NOT NULL,
  "原始表头" text NOT NULL,
  "物理列名" text NOT NULL,
  "类型提示" text NOT NULL DEFAULT '文本',
  PRIMARY KEY ("采集项编号","列序号"),
  UNIQUE ("采集项编号","物理列名")
);
```

- `runMigrations`：`CREATE TABLE IF NOT EXISTS "数据库迁移记录" ...`；查 `COALESCE(MAX("版本"),0)`；对每个未应用迁移在事务内执行 SQL 并插入记录（`名称`、`new Date().toISOString()`）。

- [ ] **Step 5: 实现密码、鉴权与 Fastify 骨架，使迁移与认证测试通过**

`src/server/auth/password.ts`：用 `node:crypto` `scryptSync`（N=16384,r=8,p=1，64 字节，16 字节随机盐）生成 `scrypt$16384$8$1$<salt base64>$<hash base64>`；`verifyPassword` 解析参数并用 `timingSafeEqual` 比较。异步 API 用 `Promise.resolve` 包装同步实现即可。

`src/server/auth/auth.ts`：
- `login`：按 `用户名` 查用户，`是否停用=true` 或密码不符 → 抛 `new Error('用户名或密码错误')`（带 `status = 401` 属性或由路由映射 401）；生成 `token = randomBytes(32).toString('base64url')`，`令牌哈希 = sha256hex(token)`；插入 `登录会话`（过期时间 = now + ttl 天，默认 7）；返回 `{ token, expiresAt, user }`。
- `authenticate(token)`：无/未知令牌/过期/用户停用 → 抛 401；返回 `{ id, username, displayName }`。
- `logout(token)`：删除会话。
- `ensureAdmin(username, password)`：若 `用户` 表为空则插入管理员（`显示名称='管理员'`，`是否停用=false`，`newId` 生成编号）。

`src/server/app.ts`：
- `createServer` 注册 `GET /api/health`（无鉴权，返回 `{ ok: true, version: '1.0.0' }` 可直接返回对象，不套 `result`）与认证路由：
  - `POST /api/auth/login` 成功 `{ result: { token, expiresAt, user } }`，凭证错误 401 `{ error: { code: 'UNAUTHORIZED', message: '用户名或密码错误' } }`。
  - `POST /api/auth/logout`、`GET /api/auth/me` 需要 `Authorization: Bearer <token>`；写一个 Fastify `preHandler`（或 `app.decorateRequest`）解析并调用 `authenticate`，把 `{ userId, username, displayName }` 放到 `request.user`，失败返回 401 `未登录或登录已过期`。
- 统一错误处理：自定义 `HttpError(status, code, message)`；路由抛 `HttpError` 按其状态和 `{ error: { code, message } }` 返回；其余错误 500 `{ error: { code: 'INTERNAL', message } }`。
- 导出 `createServer` 返回 Fastify 实例，测试用 `app.inject`，生产用 `app.listen({ host, port })`。

`src/server/index.ts`：读 env（`WB_SERVER_HOST/PORT`、`WB_DATABASE_URL`、`WB_DATA_DIR`、`WB_ADMIN_USERNAME/PASSWORD`、`WB_SESSION_TTL_DAYS`）；`createPgPool` → `createPgDb` → `runMigrations` → `ensureAdmin`（若用户表为空且缺 env 则启动报错：`首次启动需设置 WB_ADMIN_USERNAME 和 WB_ADMIN_PASSWORD，或运行 npm run server:user -- create ...`）→ `createServer` → listen。

`src/server/cli/user.ts`：解析 `create | disable | enable | reset-password | rename` 参数（`--username`、`--password`、`--display-name`、`--new-name`），连 `WB_DATABASE_URL` 后直接 SQL 操作 `用户` 表（create 用 `hashPassword`），输出中文结果；未知命令退出码 1。

- [ ] **Step 6: 写认证路由测试并实现到通过**

`src/server/app.auth.test.ts`：用 `createTestPgDb` + `createServer({ db, dataDir: mkdtempSync(...) })`。
- `POST /api/auth/login` 正确凭证 → 200，`result.token` 非空、`result.user.username`；错误密码 → 401 且 message `用户名或密码错误`。
- `GET /api/auth/me` 带 `Authorization: Bearer <token>` → 200 返回 user；不带/假 token → 401。
- `POST /api/auth/logout` 后复用原 token 调 `me` → 401。
- 直接查 `登录会话`：`令牌哈希` 不等于明文 token，且等于 `sha256hex(token)`。
- 停用用户登录 → 401。

Run: `npm test -- src/server/db/migrations.test.ts src/server/app.auth.test.ts` → PASS。

- [ ] **Step 7: Commit**

```bash
git add package.json package-lock.json docker-compose.yml src/server/db/pgDb.ts src/server/db/migrations.ts src/server/db/testDb.ts src/server/db/migrations.test.ts src/server/auth/password.ts src/server/auth/auth.ts src/server/app.ts src/server/app.auth.test.ts src/server/index.ts src/server/cli/user.ts
git commit -m "feat: add PostgreSQL server foundation with Chinese schema and auth"
```

---

### Task 2: 动态数据表中文命名规则与服务端写入

**Files:**
- Create: `src/server/data/tableNaming.ts`
- Create: `src/server/data/tables.ts`
- Modify: `src/core/collection/items/jstOrders.ts`（`tableName: '聚水潭订单明细'`）
- Modify: `src/core/collection/items/alibabaOrders.ts`（`tableName: '阿里巴巴订单明细'`）
- Modify: `src/core/collection/types.ts`（`tableName` 注释改为中文表名规则）
- Test: `src/server/data/tableNaming.test.ts`
- Test: `src/server/data/tables.test.ts`
- Test: `src/core/collection/items/jstItems.test.ts`、`src/core/collection/items/alibabaItems.test.ts`（更新 tableName 断言）

**Interfaces:**
- Consumes: `PgDb`、`quoteIdent`、`createTestPgDb`（Task 1）、`register`/`write` 所需类型
- Produces:
  - `SYSTEM_COLUMNS = ['行序号','原始文件编号','账号编号','账期'] as const`
  - `interface DynamicColumnMeta { 原始表头: string; 物理列名: string; 类型提示: '数字' | '文本' }`
  - `assertValidDynamicTableName(name: string): void`（正则 + ≤63 字节，否则抛 `数据表名不合法：...`）
  - `isDirectColumnName(header: string, tableName: string): boolean`（非空、无 NUL/控制字符、含 `/[\u4e00-\u9fff]/`、≤63 字节、非系统列、非表名保留）
  - `planDynamicColumns(headers: string[], existing: DynamicColumnMeta[], samples: Record<string, unknown>[]): { columns: DynamicColumnMeta[]; added: DynamicColumnMeta[] }`
  - `toDbText(value: unknown): string | null`
  - `inferTypeHint(value: unknown): '数字' | '文本'`（有限 number 或匹配 `/^-?\d+(\.\d+)?$/` 的字符串 → `数字`）
  - `writeCollectionRows(db: PgDb, input: { itemId: string; tableName: string; title: string; rawFileId: string; accountId: string; period: string; rows: Record<string, unknown>[]; now: string }): Promise<{ itemId: string; tableName: string; title: string; columns: DynamicColumnMeta[]; updatedAt: string }>`
  - `getCollectionTableMeta(db: PgDb, itemId: string): Promise<{ itemId; tableName; title; columns: DynamicColumnMeta[]; updatedAt } | null>`
  - `listCollectionTables(db: PgDb): Promise<Array<{ itemId; tableName; title; columns: DynamicColumnMeta[]; updatedAt }>>`

- [ ] **Step 1: 更新内置采集项中文表名并写命名规则测试**

`tableNaming.test.ts` 断言：

```ts
expect(isDirectColumnName('内部订单号', '聚水潭订单明细')).toBe(true)
expect(isDirectColumnName('SKU', '聚水潭订单明细')).toBe(false)
expect(isDirectColumnName('账期', '聚水潭订单明细')).toBe(false) // 系统列
expect(isDirectColumnName('一'.repeat(22), '聚水潭订单明细')).toBe(false) // 66 字节 > 63
expect(isDirectColumnName('a\u0000b', '聚水潭订单明细')).toBe(false)
const plan = planDynamicColumns(
  ['内部订单号', 'SKU', '账期', '超长列'.repeat(6)],
  [{ 原始表头: '内部订单号', 物理列名: '内部订单号', 类型提示: '文本' }],
  [{ 内部订单号: 12, SKU: 'abc', 账期: '2026-11', ['超长列'.repeat(6)]: 1 }],
)
expect(plan.columns.map((c) => [c.原始表头, c.物理列名, c.类型提示])).toEqual([
  ['内部订单号', '内部订单号', '文本'],
  ['SKU', '列1', '文本'],
  ['账期', '列2', '文本'],
  ['超长列'.repeat(6), '列3', '数字'],
])
expect(toDbText(12.5)).toBe('12.5')
expect(toDbText(null)).toBeNull()
expect(toDbText(true)).toBe('1')
expect(toDbText({ a: 1 })).toBe('{"a":1}')
```

同时把 `jstOrders.ts` / `alibabaOrders.ts` 的 `tableName` 改为中文并更新 `jstItems.test.ts`、`alibabaItems.test.ts` 中的期望值（`聚水潭订单明细`、`阿里巴巴订单明细`）。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/server/data/tableNaming.test.ts src/core/collection/items/jstItems.test.ts src/core/collection/items/alibabaItems.test.ts`
Expected: FAIL（模块不存在/断言不一致）。

- [ ] **Step 3: 实现 `tableNaming.ts`**

- `assertValidDynamicTableName`：`/^[\u4e00-\u9fff][\u4e00-\u9fff0-9]*$/` 且 `Buffer.byteLength(name, 'utf8') <= 63`，错误信息 `数据表名不合法：${name}`。
- `isDirectColumnName`：`header !== ''`，不含 `\0`，不含控制字符 `/[\u0000-\u001f\u007f]/`，含至少一个汉字 `/[\u4e00-\u9fff]/`，`Buffer.byteLength(header,'utf8') <= 63`，不在 `SYSTEM_COLUMNS` 中，不等于 `tableName`。
- `planDynamicColumns`：保留 `existing` 顺序与类型提示；按 `samples` 中行顺序收集新表头（跳过已有原始表头）；对每个新表头：满足 `isDirectColumnName` 且物理列名未被 existing 占用 → 用原始表头；否则从 `列1` 起找下一个未占用物理列名（占用集合包含系统列、existing 物理列、本次已分配）；类型提示取该表头首个非 Null 值的 `inferTypeHint`，全部为空则 `文本`。
- `toDbText`：规则见 Global Constraints；对象/数组 `JSON.stringify`（`undefined`/NaN/Infinity → null，JSON.stringify 失败抛错）。
- `inferTypeHint`：有限 number → `数字`；字符串去空格后匹配 `/^-?\d+(\.\d+)?$/` → `数字`；其余 → `文本`。

- [ ] **Step 4: 写服务端动态表写入测试**

`src/server/data/tables.test.ts`（用 `createTestPgDb`）：

```ts
// 首次写入：建表 + 元数据 + 值转 text + 系统列
const meta = await writeCollectionRows(db, {
  itemId: 'jst-orders', tableName: '聚水潭订单明细', title: '聚水潭订单明细',
  rawFileId: 'rf-1', accountId: 'acc-1', period: '2026-11', now: '2026-12-19T00:00:00.000Z',
  rows: [
    { 内部订单号: 2450750, 店铺名称: '联调店', 卖家实收: 12.5, 备注: null, SKU: 'A1' },
    { 内部订单号: 2450609, 店铺名称: '测试店', 卖家实收: 0, 备注: '取消', SKU: 'A2' },
  ],
})
expect(meta.columns).toEqual([
  { 原始表头: '内部订单号', 物理列名: '内部订单号', 类型提示: '数字' },
  { 原始表头: '店铺名称', 物理列名: '店铺名称', 类型提示: '文本' },
  { 原始表头: '卖家实收', 物理列名: '卖家实收', 类型提示: '数字' },
  { 原始表头: '备注', 物理列名: '备注', 类型提示: '文本' },
  { 原始表头: 'SKU', 物理列名: '列1', 类型提示: '文本' },
])
const cols = await db.queryRows<{ column_name: string }>(
  `SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = '聚水潭订单明细' ORDER BY ordinal_position`,
)
expect(cols.map((c) => c.column_name)).toEqual(['行序号','原始文件编号','账号编号','账期','内部订单号','店铺名称','卖家实收','备注','列1'])
const rows = await db.queryRows(`SELECT * FROM "聚水潭订单明细" ORDER BY "行序号"`)
expect(rows[0]).toMatchObject({ 原始文件编号: 'rf-1', 账号编号: 'acc-1', 账期: '2026-11', 内部订单号: '2450750', 卖家实收: '12.5', 备注: null, 列1: 'A1' })
```

继续断言：
- 再写同一 `rawFileId` 的新行会先删旧行再插入（行数不累加）；
- 写入另一个 `rawFileId` 且带新表头 `买家实付金额` → `ALTER TABLE ADD COLUMN`，`采集数据表列` 追加一行；
- `getCollectionTableMeta` / `listCollectionTables` 返回一致；
- 非法表名（`jst_orders_data`）抛 `数据表名不合法`。

- [ ] **Step 5: 实现 `src/server/data/tables.ts` 并运行测试至通过**

实现要点：
- 元数据读取：`SELECT "采集项编号","表名","标题","更新时间" FROM "采集数据表"`；列读取按 `列序号` 排序，映射中文列名。
- `writeCollectionRows` 在 `db.withTransaction` 内：
  1. `assertValidDynamicTableName`；若已有 meta 且 `tableName` 不同 → 抛 `采集项 ${itemId} 的数据表配置不一致：已有 ${existing.tableName}，本次 ${input.tableName}`。
  2. `CREATE TABLE IF NOT EXISTS ${quoteIdent(tableName)} ("行序号" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, "原始文件编号" text NOT NULL, "账号编号" text NOT NULL, "账期" text NOT NULL)`；查询 `information_schema.columns`（`table_schema = current_schema() AND table_name = $1`）得到现有列名；对 `planDynamicColumns` 返回的新增列执行 `ALTER TABLE ${qi} ADD COLUMN ${qi(物理列名)} text`。
  3. upsert `采集数据表`（`ON CONFLICT ("采集项编号") DO UPDATE SET "表名" = EXCLUDED."表名", "标题" = EXCLUDED."标题", "更新时间" = EXCLUDED."更新时间"`）；删除并重插 `采集数据表列`（按列序号 1..n）。
  4. `DELETE FROM ${qi(tableName)} WHERE "原始文件编号" = $1`。
  5. 分批（如每批 200 行）多值 INSERT：列为 `原始文件编号,账号编号,账期,...物理列名`，占位符 `$1..$n`，值用 `toDbText`。
- `now` 以 ISO 字符串写入 `timestamptz`。

Run: `npm test -- src/server/data/tableNaming.test.ts src/server/data/tables.test.ts` → PASS。

- [ ] **Step 6: Commit**

```bash
git add src/server/data/tableNaming.ts src/server/data/tableNaming.test.ts src/server/data/tables.ts src/server/data/tables.test.ts src/core/collection/items/jstOrders.ts src/core/collection/items/alibabaOrders.ts src/core/collection/types.ts src/core/collection/items/jstItems.test.ts src/core/collection/items/alibabaItems.test.ts
git commit -m "feat: add Chinese dynamic table naming and PostgreSQL ingestion writer"
```

---

### Task 3: 原始文件上传、版本切换、解析入库与账号数据检查

**Files:**
- Create: `src/core/collection/rowParsing.ts`（从 `src/core/collection/tables.ts` 抽出纯函数 `parseJsonRows`，`tables.ts` 改为 re-export，保持旧测试通过）
- Create: `src/server/data/rawFiles.ts`
- Modify: `src/server/app.ts`（注册 multipart 与 `/api/raw-files`、`/api/data/hasAccountData`、下载路由）
- Test: `src/server/data/rawFiles.test.ts`
- Test: `src/server/app.dataUpload.test.ts`

**Interfaces:**
- Consumes: `PgDb`、`writeCollectionRows`（Task 2）、`parseJsonRows`、`readSheetRows`、`parseExportFields`、`createCollectionRegistry`/`BUILTIN_COLLECTION_ITEMS`
- Produces:
  - `interface RawFileRecord { id: string; path: string; sha256: string; source: string; period: string; ownerType: 'account'; ownerId: string; ownerName: string; batchId: string; isCurrent: boolean; parseStatus: 'pending'|'done'|'failed'; importedAt: string }`
  - `interface IngestRawFileResult { rawFile: RawFileRecord; parseStatus: 'pending'|'done'|'failed'; rowCount: number; parseErrors: { rowNumber?: number; message: string }[]; failure: string | null; tableName: string; columnCount: number }`
  - `importRawFileAndIngest(db: PgDb, registry: CollectionRegistry, input: { sourceFile: string; source: string; period: string; ownerType: 'account'; ownerId: string; ownerName: string; uploadUserId: string | null; params: Record<string, unknown> }, deps: { dataDir: string; now?: () => Date; newId?: () => string }): Promise<IngestRawFileResult>`
  - `hasAccountData(db: PgDb, accountId: string): Promise<boolean>`
  - `getRawFileDownload(db: PgDb, dataDir: string, id: string): Promise<{ absolutePath: string; fileName: string }>`

- [ ] **Step 1: 写原始文件入库测试**

`rawFiles.test.ts` 用测试 PG + 真实内置注册表（`createCollectionRegistry` + `BUILTIN_COLLECTION_ITEMS`）与临时 `dataDir`：

1. 上传 JSON 文件 `[{ 内部订单号: 2450750, 店铺名称: '联调店', 卖家实收: 12.5, SKU: 'A1' }]`，`source='jst-orders'`、`period='2026-11'`、`ownerId='acc-1'`、`ownerName='二组'`、`uploadUserId='u-1'`：
   - 返回 `parseStatus='done'`、`rowCount=1`、`failure=null`、`tableName='聚水潭订单明细'`、`columnCount=4`、`rawFile.isCurrent=true`、`rawFile.ownerName='二组'`；
   - `rawFile.path` 形如 `raw/2026-11/jst-orders/account-acc-1/<ms>-<8位>-data.json`（相对路径，无盘符）；磁盘 `join(dataDir, rawFile.path)` 存在且内容一致；
   - 数据库 `原始文件` 有 `上传用户编号='u-1'`，动态表有 1 行且 `卖家实收='12.5'`、`列1='A1'`。
2. 同样内容再上传：返回同一 `rawFile.id`，`原始文件` 仍只有 1 条，动态表仍 1 行（覆盖写入）。
3. 新内容再上传：生成新 `rawFile.id`，旧记录 `是否当前=false`，新记录 `是否当前=true`；动态表当前行数量为新文件行数，旧行被新 rawFileId 替换（旧 raw 文件行仍存在但由查询按当前过滤）。
4. 坏 JSON（`{bad`）→ 返回 `failure` 以 `解析失败：` 开头、`parseStatus='failed'`，`原始文件.解析状态='failed'`，动态表不新增行。
5. 行数组含非对象元素 → `parseErrors=[{ rowNumber: 2, message: '不是对象' }]`，其余行正常入库、`failure=null`。
6. `.xlsx`：用 ExcelJS 构造表头含 `店铺名称,内部订单号,卖家实收` 的文件与 `params={ exportFields: '店铺名称,内部订单号,卖家实收' }` 成功；缺少配置字段时 `failure` 含 `导出文件列与配置的导出字段不一致：缺少`。
7. `ownerId='../x'` 或 `source='a/b'` 抛错 `Invalid ...`。
8. `hasAccountData(db, 'acc-1')` 为 true，未知账号 false。

`app.dataUpload.test.ts`：启动 `createServer({ db, dataDir })`，登录拿到 token，用自行构造的 multipart 请求体（boundary 拼接各字段与文件）`POST /api/raw-files` 200 返回 `{ result }` 与上述字段；`POST /api/data/hasAccountData` 返回 `{ result: { hasData } }`；`GET /api/raw-files/:id/download` 返回文件字节且 `Content-Disposition` 含 UTF-8 文件名；未带 token 上传 → 401。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/server/data/rawFiles.test.ts src/server/app.dataUpload.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现 `rowParsing.ts` 与 `rawFiles.ts`**

- `rowParsing.ts`：把 `parseJsonRows` 原样迁出并导出；`tables.ts` 中删除原实现并 `export { parseJsonRows } from './rowParsing'`（保留类型 `ParsedJsonRows` 到 rowParsing 并 re-export）。
- `rawFiles.ts`：
  - 校验 `period` 匹配 `/^\d{4}-(0[1-2]\d|1[0-2])$/`（沿用原正则 `/^\d{4}-(0[1-9]|1[0-2])$/`）；`source`、`ownerId` 不得为 `.`、含 `..`、`/`、`\`、`\0`；`ownerName` 缺失按空串。
  - 读取文件字节算 sha256；按 `(来源,账期,所属类型,所属编号,哈希)` 查 `原始文件`：命中则复用该记录（不切换版本、不复制文件）并重新解析/覆盖该 `原始文件编号` 的行；未命中则 `UPDATE "原始文件" SET "是否当前"=false WHERE 来源/账期/所属类型/所属编号 AND "是否当前"=true`，把文件复制到 `dataDir/raw/<period>/<source>/account-<ownerId>/<ms>-<newId().slice(0,8)>-<safeFileName>`（`safeFileName` 取 `basename` 并去掉控制字符），`版本批次编号 = newId()`，插入新记录（`采集时间 = now`，`解析状态='pending'`）；复制/写库失败清理新文件。
  - 解析（对命中的旧记录也执行）：
    - 扩展名 `.json` 用 `parseJsonRows(text)`；解析异常（坏 JSON/非数组）→ 标记 `解析状态='failed'`，返回 `failure: '解析失败：' + message`，`rowCount=0`。
    - `.xlsx` 用 `await readSheetRows(path)` 过滤全空行；若采集项 `paramFields` 含 `exportFields`，用 `item.paramsSchema.parse(input.params)` 后 `parseExportFields(params.exportFields)` 校验首行表头覆盖全部字段，缺列返回 `解析失败：导出文件列与配置的导出字段不一致：缺少 ${missing.join('、')}` 并标记 failed。
    - 其他扩展名 → `解析失败：不支持的文件格式：${ext || '未知'}`。
  - 调用 `writeCollectionRows(db, { itemId: item.id, tableName: item.tableName, title: item.tableTitle, rawFileId, accountId: ownerId, period, rows, now })`，成功更新 `解析状态='done'`，返回 `rowCount = rows.length`、`parseErrors`、`columnCount = meta.columns.length`。写表抛错 → 标记 failed，`failure = '解析失败：' + message`，`rowCount=0`。
  - `rawFile.path` 返回相对路径；`listRawFiles` 与下载函数也在本文件实现（查询 `原始文件` 按 `采集时间 DESC, 序号 DESC`，返回 camelCase 字段）。
  - `getRawFileDownload`：查 `原始文件` 得存储路径与原始文件名；`resolve(dataDir)` 下校验绝对路径在 `dataDir` 内；不存在抛 `原始文件不存在：${id}`。

- [ ] **Step 4: 注册上传/下载路由并通过测试**

`src/server/app.ts`：注册 `@fastify/multipart`（`limits: { fileSize: 100 * 1024 * 1024 }`，单文件）；`POST /api/raw-files` 需鉴权，从 `request.file()` 读文件流写入 `dataDir/tmp/<newId()>`，读取字段 `itemId/period/accountId/accountName/params/fileName`（`params` JSON.parse 失败 → 400 `参数格式错误`），调用 `importRawFileAndIngest`，`finally` 删除临时文件；成功返回 `{ result }`，失败按 `HttpError`。注册 `POST /api/data/hasAccountData` 与 `GET /api/raw-files/:id/download`（设置 `Content-Type: application/octet-stream`、`Content-Disposition: attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`，`Reply.sendFile` 或用 `createReadStream` `reply.send`）。`createServer` 内部创建 `registry`（传入 `items ?? BUILTIN_COLLECTION_ITEMS`）。

Run: `npm test -- src/server/data/rawFiles.test.ts src/server/app.dataUpload.test.ts` → PASS。

- [ ] **Step 5: Commit**

```bash
git add src/core/collection/rowParsing.ts src/core/collection/tables.ts src/server/data/rawFiles.ts src/server/data/rawFiles.test.ts src/server/app.ts src/server/app.dataUpload.test.ts
git commit -m "feat: ingest uploaded raw files into Chinese dynamic tables"
```

---

### Task 4: 服务端数据表查询与原始文件列表接口

**Files:**
- Create: `src/server/data/datasets.ts`
- Modify: `src/server/app.ts`（注册 `data/datasets`、`data/queryDataset`、`data/listRawFiles`）
- Test: `src/server/data/datasets.test.ts`
- Test: `src/server/app.dataQuery.test.ts`

**Interfaces:**
- Consumes: `PgDb`、`采集数据表`/`采集数据表列`/`原始文件`、`writeCollectionRows`/`importRawFileAndIngest`、`DatasetDef`/`DatasetQueryInput`/`DatasetQueryResult`/`RawFileInfo` 类型（从 `src/core/data/datasets.ts` type-only 导入或复制到 `src/shared/dataTypes.ts`；本计划选择在 `src/server/data/datasets.ts` 定义并导出同名接口，`src/shared/serverApi.ts` 由 Task 6 复用）
- Produces:
  - `listServerDatasets(db: PgDb): Promise<DatasetDef[]>`（`id=itemId`、`title`、`itemId`、`table=表名`、`columns` 为 `原始表头` → `{ key: 原始表头, label: 原始表头, kind: 'text' }`）
  - `listServerRawFiles(db: PgDb, filter?: { period?: string; source?: string }): Promise<RawFileInfo[]>`（字段 camelCase：`id, path, sha256, source, period, ownerType, ownerId, ownerName, batchId, isCurrent, parseStatus, importedAt`）
  - `queryServerDataset(db: PgDb, input: { datasetId: string } & DatasetQueryInput): Promise<DatasetQueryResult>`
    - `DatasetDef = { id: string; title: string; itemId: string; table: string; columns: { key: string; label: string; kind: 'text' }[] }`
    - `DatasetQueryInput = { period?: string; keyword?: string; filters?: Record<string, string>; limit?: number; offset?: number }`
    - `DatasetQueryResult = { columns: { key: string; label: string; kind: 'text' }[]; rows: Record<string, string | null>[]; total: number }`

- [ ] **Step 1: 写查询测试**

`datasets.test.ts`（PG 测试库 + `importRawFileAndIngest` 造数据）断言：
- 成功入库后 `listServerDatasets` 返回一项，`id='jst-orders'`、`title='聚水潭订单明细'`、`table='聚水潭订单明细'`，columns 键为原始表头（含 `SKU` 而非 `列1`）。
- `queryServerDataset` 返回行键为原始表头、值均为字符串或 null（`内部订单号:'2450750'`、`列1` 对应的 `SKU:'A1'` 显示为 `SKU: 'A1'`）。
- 版本过滤：旧版本行不出现；账期过滤 `period`；关键词 `keyword='abc'` 能匹配值 `ABC`（ILIKE）；`filters` 按表头过滤；`limit=1, offset=1` 与 `total` 正确；按 `行序号 DESC` 排序。
- 未知过滤列抛 `未知过滤列：x`；未知 datasetId 抛 `数据表不存在：x`。
- `listServerRawFiles` 支持 `period/source` 过滤，`ownerName` 来自 `原始文件.所属名称`，按采集时间倒序。

`app.dataQuery.test.ts`：登录后分别 POST `/api/data/datasets`、`/api/data/queryDataset`、`/api/data/listRawFiles`，断言 `{ result }` 结构与鉴权 401。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/server/data/datasets.test.ts src/server/app.dataQuery.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现 `datasets.ts` 并注册路由**

- 查询 SQL：从 `采集数据表` 按 `采集项编号` 取 `表名/标题` 与 `采集数据表列`（按 `列序号`）得到 `(原始表头, 物理列名)` 映射；构造：
  ```sql
  SELECT t."物理列名" AS "原始表头", ...
  FROM "表名" t JOIN "原始文件" rf ON rf."编号" = t."原始文件编号"
  WHERE rf."是否当前" = true [AND t."账期" = $n] [AND (CAST(t.<q> AS text) ILIKE $n OR ...)] [AND CAST(t.<q> AS text) ILIKE $n]
  ORDER BY t."行序号" DESC LIMIT $n OFFSET $n
  ```
  `COUNT(*)` 独立查询同 WHERE（不带 order/limit）；limit 默认 100、最大 500（沿用现有 normalize 规则）；offset ≥ 0；参数值 `$n` 递增；`filters` 键必须在原始表头集合内否则 `未知过滤列：${key}`；未知表/列不拼入 SQL。
- 路由：

```ts
app.post('/api/data/datasets', protectedHandler, async () => ({ result: await listServerDatasets db }))
app.post('/api/data/queryDataset', protectedHandler, async (req) => ({ result: await queryServerDataset(db, req.body) }))
app.post('/api/data/listRawFiles', protectedHandler, async (req) => ({ result: await listServerRawFiles(db, req.body ?? {}) }))
```

Role of `protectedHandler`: Task 1 中定义的鉴权 preHandler 复用于这些路由。

Run: `npm test -- src/server/data/datasets.test.ts src/server/app.dataQuery.test.ts` → PASS。

- [ ] **Step 4: Commit**

```bash
git add src/server/data/datasets.ts src/server/data/datasets.test.ts src/server/app.ts src/server/app.dataQuery.test.ts
git commit -m "feat: add server dataset query and raw file listing APIs"
```

---

### Task 5: 统计项改读动态表 + 服务端统计计算接口

**Files:**
- Modify: `src/core/statistics/types.ts`（新增 `StatQueryable { queryRows<R extends Record<string, unknown>>(sql: string, params?: unknown[]): Promise<R[]> }`；`StatContext.db` 改为 `StatQueryable | Db`，保留旧本机 SQLite 测试的 `Db` 兼容；统计项使用 `queryRows` 时先断言 `'queryRows' in ctx.db`）
- Create: `src/server/statistics/compute.ts`
- Modify: `src/core/statistics/items/storeSalesExpense.ts`（重写为读 `聚水潭订单明细`）
- Modify: `src/server/app.ts`（注册 `POST /api/statistics/compute`）
- Test: `src/core/statistics/items/storeSalesExpense.test.ts`（改为 PG 测试库）
- Test: `src/server/app.statistics.test.ts`
- Modify: `src/core/statistics/items/README.md`（口径说明）

**Interfaces:**
- Consumes: `PgDb.queryRows`、`parseYuanToCents`、`StatItem`/`StatResult`/`StoreAccount`
- Produces:
  - `computeStatisticItem(db: PgDb, item: StatItem<any>, input: { period: string; params: unknown; stores: StoreAccount[] }, deps?: { now?: () => Date; newId?: () => string }): Promise<StatResult>`（校验 period `/^\d{4}-(0[1-9]|1[0-2])$/` 与 `item.paramsSchema.parse(params)`，构造 `ctx = { period, db, stores, log: () => {} }`，`await item.run(ctx, parsed)`）
  - `storeSalesExpenseItem` 新参数 schema：

```ts
export type StoreSalesExpenseParams = {
  storeColumn: string
  orderNoColumn: string
  salesColumn: string
  expenseColumn: string
}
paramsSchema = z.object({
  storeColumn: z.string().default('店铺名称'),
  orderNoColumn: z.string().default('内部订单号'),
  salesColumn: z.string().default('卖家实收'),
  expenseColumn: z.string().default(''),
})
paramFields = [
  { key: 'storeColumn', label: '店铺列', kind: 'text', default: '店铺名称' },
  { key: 'orderNoColumn', label: '订单号列', kind: 'text', default: '内部订单号' },
  { key: 'salesColumn', label: '销售额列', kind: 'text', default: '卖家实收' },
  { key: 'expenseColumn', label: '支出列', kind: 'text', default: '' },
]
```

- [ ] **Step 1: 重写统计项测试（PG）**

`storeSalesExpense.test.ts` 使用 `createTestPgDb` 与 `writeCollectionRows`：先建 `原始文件` 行（直接 INSERT 中文表，字段 `编号/存储路径/哈希/来源/账期/所属类型/所属编号/所属名称/版本批次编号/是否当前/解析状态/采集时间`）和动态表行（`writeCollectionRows`，`itemId='jst-orders'`、`tableName='聚水潭订单明细'`、`title='聚水潭订单明细'`）。
断言：
- 元数据：id/name/description=`按聚水潭订单明细（动态数据表）计算每店销售额、支出与净额`/paramFields/paramsSchema 默认值。
- 数据：当前账期两份当前原始文件（联调店 A1 卖家实收 100、A2 50；测试店 T1 200 另带空格 `'  测试店  '` T2 30；幽灵店 B1 700；同店同订单号第二条行用于订单数去重）；旧版本原始文件与其他账期行不计入。
  - 默认参数（支出列为空）：联调店 `{ sales_cents: 15000, expense_cents: 0, net_cents: 15000 }`、测试店 `{ 23000, 0, 23000 }`、无单店 0；详情 `orderCount` 按内部订单号去重（联调店 2、测试店 2）、`refundCount=0`、`refundCents=0`、`orderSalesCents=salesCents`、`storeName` 来自 stores；`unknown_store` 异常 `{ type:'unknown_store', storeId:null, refKey:'幽灵店', message:'未找到店铺账号：幽灵店' }`。
  - 自定义列映射：表中额外列 `支出` 与 `卖家实收金额`，参数改为 `salesColumn:'卖家实收金额', expenseColumn:'支出'` → 指标按新列计算。
  - 缺列：传 `salesColumn:'不存在列'` → `await expect(computeStatisticItem(...)).rejects.toThrow('数据表「聚水潭订单明细」缺少列：不存在列')`；空库（无 `采集数据表` 记录）→ rejects `数据表「聚水潭订单明细」尚未创建，请先采集聚水潭订单明细`。
  - 非法金额：某行 `卖家实收='abc'` → 跳过该行；异常 `{ type:'invalid_amount', storeId:'s1'|null, refKey:String(行序号), message:'金额格式错误：卖家实收 = abc' }`；空值/`''` 按 0 不报错；`'¥1,000.50'` 按 100050 分、`'-20'` 按 -2000 分计入（`parseYuanToCents` 已支持 `¥/￥`、千分位与负号）。
  - 异常排序：先按 stores 顺序、再 refKey；unknown_store 最后。

`app.statistics.test.ts`：登录后 `POST /api/statistics/compute` 不存在的 itemId → 404/400；成功返回 `{ result: { metrics, details, exceptions } }`；缺表错误返回 `{ error: { message: ... } }` 状态 400。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/core/statistics/items/storeSalesExpense.test.ts src/server/app.statistics.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现 `compute.ts` 与重写统计项**

`storeSalesExpense.ts` 内部：先取 `const queryable = (() => { if (!('queryRows' in ctx.db)) throw new Error('统计项需要 PostgreSQL 查询接口'); return ctx.db })()`，后续元数据与数据查询都用 `queryable.queryRows`。
- 常量 `TABLE_TITLE = '聚水潭订单明细'`、`ITEM_ID = 'jst-orders'`。
- 查元数据：
  ```ts
  const metaRows = await ctx.db.queryRows<{ 表名: string }>(
    `SELECT "表名" FROM "采集数据表" WHERE "采集项编号" = $1`, [ITEM_ID])
  if (metaRows.length === 0) throw new Error(`数据表「${TABLE_TITLE}」尚未创建，请先采集${TABLE_TITLE}`)
  const tableName = metaRows[0].表名
  const colRows = await ctx.db.queryRows<{ 原始表头: string; 物理列名: string }>(
    `SELECT "原始表头", "物理列名" FROM "采集数据表列" WHERE "采集项编号" = $1 ORDER BY "列序号"`, [ITEM_ID])
  const physical = new Map(colRows.map((r) => [r.原始表头, r.物理列名]))
  const resolveColumn = (header: string, label: string): string => {
    const name = physical.get(header)
    if (!name) throw new Error(`数据表「${TABLE_TITLE}」缺少列：${header}`)
    return name
  }
  ```
  `storeColumn/orderNoColumn/salesColumn` 非空且必须解析成功；`expenseColumn` 为空时支出列 SQL 用 `NULL::text`，非空则解析。
- 查询行：`SELECT t."行序号" AS row_no, t.${qi(storePhys)} AS store_name, t.${qi(orderPhys)} AS order_no, t.${qi(salesPhys)} AS sales_amount, <exp> AS expense_amount FROM ${qi(tableName)} t JOIN "原始文件" rf ON rf."编号" = t."原始文件编号" WHERE rf."是否当前" = true AND rf."账期" = $1 ORDER BY t."行序号"`。
- 计算：金额解析函数 `parseAmount(raw)`：`raw === null || String(raw).trim() === ''` → 0；否则 `parseYuanToCents(raw)`，抛错返回 `{ ok:false }`。任一金额解析失败 → 推入 `invalid_amount` 异常（`refKey = String(row_no)`；已匹配 store 时 `storeId = store.id`、`storeName` 不存；`message = \`金额格式错误：${columnLabel} = ${raw}\``），跳过该行；未知店铺行只进 `unknownStoreNames`，不解析金额。订单号去重集合 `Set<string>`（trim 后非空 `orderNo` 加入）；空订单号行仍计入金额但订单数不加。指标/详情结构按 §7.5 规格；异常排序复用旧逻辑（store 顺序 → refKey 字典序 → unknown_store 最后按店名排序）。
- `compute.ts`：`run` 兼容同步/异步返回值（`await item.run(ctx, parsed)`）；`ctx.db` 传入 `{ queryRows: (sql, params) => db.queryRows(sql, params) }`。路由 `POST /api/statistics/compute`：校验 body 存在 `itemId`/`period`/`stores`；从 `BUILTIN_STAT_ITEMS`（或 `createStatisticsRegistry`）找 item，不存在抛 `HttpError(404, 'NOT_FOUND', '统计项不存在：...')`；调用 `computeStatisticItem`，返回 `{ result }`；所有业务错误 400 `{ error: { message } }`。
- 更新 `src/core/statistics/items/README.md`：新数据来源、参数、口径、异常类型、待真实样本确认事项（列默认值与订单数去重），删除旧退款口径描述。

Run: `npm test -- src/core/statistics/items/storeSalesExpense.test.ts src/server/app.statistics.test.ts` → PASS。

- [ ] **Step 4: Commit**

```bash
git add src/core/statistics/types.ts src/server/statistics/compute.ts src/core/statistics/items/storeSalesExpense.ts src/core/statistics/items/storeSalesExpense.test.ts src/core/statistics/items/README.md src/server/app.ts src/server/app.statistics.test.ts
git commit -m "feat: compute store sales statistics from dynamic PostgreSQL table"
```

---

### Task 6: 共享服务端 API 类型与桌面端 ServerApiClient

**Files:**
- Create: `src/shared/serverApi.ts`
- Create: `src/core/server/client.ts`
- Test: `src/core/server/client.test.ts`

**Interfaces:**
- Consumes: `fetch`/`FormData`/`Blob`（Node 24 全局）、`node:fs`、`node:stream/promises`
- Produces:
  - `interface AuthUser { id: string; username: string; displayName: string }`
  - `interface LoginResult { token: string; expiresAt: string; user: AuthUser }`
  - `interface IngestRawFileInput { itemId: string; period: string; accountId: string; accountName: string; params: Record<string, unknown>; filePath: string; fileName: string }`
  - `interface IngestRawFileResult { rawFile: { id: string; path: string; sha256: string; source: string; period: string; ownerType: 'account'; ownerId: string; ownerName: string; batchId: string; isCurrent: boolean; parseStatus: 'pending'|'done'|'failed'; importedAt: string }; parseStatus: 'pending'|'done'|'failed'; rowCount: number; parseErrors: { rowNumber?: number; message: string }[]; failure: string | null; tableName: string; columnCount: number }`
  - `type RawFileIngestor = (input: IngestRawFileInput) => Promise<IngestRawFileResult>`（Task 9 使用）
  - `interface ServerApiClient { health(): Promise<{ ok: boolean; version: string }>; login(input: { username: string; password: string }): Promise<LoginResult>; logout(): Promise<void>; me(): Promise<AuthUser>; ingestRawFile(input: IngestRawFileInput): Promise<IngestRawFileResult>; downloadRawFile(id: string, destDir: string): Promise<string>; datasets(): Promise<DatasetDef[]>; queryDataset(input: { datasetId: string } & DatasetQueryInput): Promise<DatasetQueryResult>; listRawFiles(filter?: { period?: string; source?: string }): Promise<RawFileInfo[]>; hasAccountData(accountId: string): Promise<boolean>; computeStatistic(input: { itemId: string; period: string; params: Record<string, unknown>; stores: { id: string; name: string }[] }): Promise<StatResult> }`
  - `class ServerApiError extends Error { code: string; status: number }`
  - `createServerApiClient(opts: { baseUrl: string; token?: string | null; fetchImpl?: typeof fetch; onUnauthorized?: () => void }): ServerApiClient`

- [ ] **Step 1: 写客户端测试**

`src/core/server/client.test.ts` 用 `fetchImpl: vi.fn()`：
- `queryDataset` 断言请求 `POST http://srv/api/data/queryDataset`、`Authorization: Bearer t`、`Content-Type: application/json`、body 为 JSON；返回 `{ result: { columns: [], rows: [], total: 0 } }` 时方法返回 `result`。
- 错误响应 `{ error: { code: 'BAD', message: '坏了' } }` 状态 400 → 抛 `ServerApiError`，`message==='坏了'`、`code==='BAD'`、`status===400`。
- 401 → 抛错并调用 `onUnauthorized` 一次。
- `login` 不带 Authorization 头。
- `ingestRawFile`：用临时文件，断言 `init.method==='POST'`、URL `/api/raw-files`、`body instanceof FormData`，`body.get('itemId')`/`get('accountName')` 等字段正确、`get('file')` 存在；`params` 字段为 `JSON.stringify(params)`。
- `downloadRawFile`：mock `Response` 带 `content-disposition: attachment; filename*=UTF-8''%E8%AE%A2%E5%8D%95.json` 与 body 字节；断言写入 `destDir/订单.json` 且返回该绝对路径；无 header 时回退 `${id}.bin`。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/core/server/client.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现 `serverApi.ts` 与 `client.ts`**

- `serverApi.ts` 导出上述类型与 `ServerApiClient`；`DatasetDef` 等可直接从 `src/core/data/datasets.ts` 以 `import type` 复用（保持渲染层不入包 Node 代码），`StatResult` 从 `src/core/statistics/types.ts` 复用。
- `client.ts`：
  - `requestJson<T>(path, init)`：拼接 `baseUrl.replace(/\/+$/, '') + path`；带 `Authorization`（有 token 时）和 `Content-Type: application/json`；`res.status === 401` 调 `onUnauthorized?.()`；解析 JSON，非 2xx 或 body.error 抛 `ServerApiError(res.status, error.code ?? 'ERROR', error.message ?? ...)`；成功返回 `body.result as T`。
  - `ingestRawFile`：`readFile(input.filePath)` → `new Blob([bytes])`；`FormData` 字段 `file`（Blob，`fileName`）、`itemId`、`period`、`accountId`、`accountName`、`params`（JSON 字符串）、`fileName`；不手动设置 Content-Type。
  - `downloadRawFile`：`fetch(url, { headers: { Authorization } })` 检查状态/401；从 `content-disposition` 解析 `filename*=UTF-8''...`（decodeURIComponent）或引号 filename，回退 `${id}.bin`；`mkdirSync(destDir,{recursive:true})`；`pipeline(Readable.fromWeb(res.body as any), createWriteStream(destPath))`；返回 `resolve(destPath)`。

Run: `npm test -- src/core/server/client.test.ts` → PASS。

- [ ] **Step 4: Commit**

```bash
git add src/shared/serverApi.ts src/core/server/client.ts src/core/server/client.test.ts
git commit -m "feat: add desktop server API client"
```

---

### Task 7: 桌面端本地配置、登录鉴权与登录界面

**Files:**
- Create: `src/core/settings/localConfig.ts`
- Modify: `src/core/app.ts`（本地配置/令牌/`auth` 域、服务端客户端注入点）
- Modify: `src/shared/api.ts`、`src/shared/channels.ts`、`src/preload/index.ts`、`src/main/ipc.ts`、`src/main/index.ts`
- Create: `src/renderer/src/components/LoginScreen.tsx`
- Modify: `src/renderer/src/App.tsx`
- Modify: `src/renderer/src/App.test.tsx`、`src/main/ipc.test.ts`、`src/core/app.test.ts`
- Test: `src/core/app.auth.test.ts`
- Test: `src/renderer/src/components/LoginScreen.test.tsx`

**Interfaces:**
- Consumes: `ServerApiClient`（Task 6）、`AuthUser`/`LoginResult`（`src/shared/serverApi.ts`）
- Produces:
  - `interface LocalConfig { serverUrl: string; profileRoot: string }`
  - `readLocalConfig(filePath: string): LocalConfig | null` / `writeLocalConfig(filePath: string, config: LocalConfig): void`（JSON 读写，缺字段按空串/缺省处理）
  - `interface TokenStore { get(): string | null; set(token: string | null): void }`
  - `createWorkbenchApp` options 新增：`tokenStore?: TokenStore`、`serverClientFactory?: (opts: { baseUrl: string; token: string | null; onUnauthorized: () => void }) => ServerApiClient`（默认用 `createServerApiClient`）
  - `WorkbenchApp.auth`: `status(): Promise<{ serverUrl: string; loggedIn: boolean; user: AuthUser | null }>`；`login(input: { serverUrl?: string; username: string; password: string }): Promise<AuthUser>`；`logout(): Promise<void>`
  - `WorkbenchApp.settings` 改读写 `<dataDir>/config.json`；测试默认 profileRoot 仍取 `defaultProfileRoot`
  - `WorkbenchApi.auth` 同签名；新增 IPC 通道 `wb:auth:status`、`wb:auth:login`、`wb:auth:logout`（`EXPECTED_TREE` 增加 `auth: ['status','login','logout']`，通道总数 44 → 47）

- [ ] **Step 1: 写桌面端鉴权测试**

`src/core/app.auth.test.ts`：`openApp` 注入 `tokenStore`（内存实现）、`serverClientFactory`（记录 `baseUrl/token`，返回 fake client，`login` 返回固定 token/用户，`me` 返回用户或抛错，`logout` 记录）。断言：
- 初始 `auth.status()` → `{ serverUrl: '', loggedIn: false, user: null }`，`settings.getProfileRoot()` 返回默认值。
- `login({ serverUrl: ' http://srv:4321/ ', username: 'admin', password: 'pw' })` → 规范化 `serverUrl='http://srv:4321'` 传给 factory；成功后 tokenStore 有 token、config.json 写入 serverUrl/profileRoot、返回用户。
- 再次 `status()` → `loggedIn: true`、`user` 填充；factory 收到保存的 token。
- `logout()` 调 fake client logout、tokenStore 清空、`status()` → false。
- 错误凭证 login 抛错，不写入 token/serverUrl。
- `setProfileRoot` 仍持久化到 config.json（重新 `openApp` 后读取一致）。

`src/renderer/src/App.test.tsx`：更新 `stubWorkbench` 增加 `auth` stub（默认 `status` 返回已登录用户 `{ id:'u1', username:'admin', displayName:'管理员' }`）；新增测试：
- `status` 返回未登录 → 显示登录表单（服务端地址输入、用户名、密码、连接按钮）；填写提交调用 `window.workbench.auth.login({ serverUrl, username, password })`；成功后显示主导航且侧栏显示 `管理员`。
- 已登录状态点击“退出登录” → 调 `auth.logout` → 显示登录表单。

`src/main/ipc.test.ts` 更新 `EXPECTED_TREE` 与通道数量，补 `auth` 三个通道注册断言。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/core/app.auth.test.ts src/renderer/src/App.test.tsx src/main/ipc.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现本地配置、鉴权域与 IPC**

- `localConfig.ts`：`readLocalConfig` 读失败/不存在返回 `null`；`writeLocalConfig` 确保目录存在并 `writeFileSync(JSON.stringify(config, null, 2))`。
- `src/core/app.ts`：
  - 若 options 未提供 `tokenStore`，使用内存实现（仅测试/无 Electron）；Electron 主进程在 `src/main/index.ts` 创建基于 `safeStorage` 的文件令牌存储：读 `session.bin` 不存在返回 null；`safeStorage.isEncryptionAvailable()` 为 false 时 `set` 抛 `当前系统不支持安全存储，无法保存登录状态`，`get` 返回 null；可用时 `encryptString`/`decryptString` 读写二进制文件。
  - `configPath = join(dataDir, 'config.json')`；`getProfileRoot`：config 中有 `profileRoot` 用之，否则 default；`setProfileRoot` 校验非空、`resolve`、`mkdirSync` 后写 config（保留 serverUrl）。
  - 维护 `activeClient: ServerApiClient | null`、`activeUser: AuthUser | null`。`getServerClient()`：若 activeClient 为空，取 config.serverUrl 与 tokenStore.get()；缺一抛 `未登录，请先连接服务端`；用 factory 创建（`onUnauthorized` 清空 tokenStore、activeClient/activeUser 置空）。
  - `auth.status()`：无 serverUrl 或无 token → `{ serverUrl, loggedIn: false, user: null }`；有 token 时调 `me()`，成功赋 user 返回 loggedIn true，401/错误清空 token 返回 false（不抛错）。注意 `status` 调用 `me` 会经 factory；测试 fake 需支持。
  - `auth.login`：`serverUrl = (input.serverUrl ?? config.serverUrl).trim().replace(/\/+$/,'')`，校验 `http:`/`https:` URL，否则抛 `服务端地址必须是 http:// 或 https:// 开头的有效网址`；临时无 token client 调 `login`；成功后写 config.serverUrl、tokenStore.set(token)、设置 activeClient（带 token）与 activeUser，返回 user。
  - `auth.logout`：有 client 时 best-effort `logout()`；清空 tokenStore/active/用户。
  - 后续 Task 8–10 使用的服务端客户端统一从 `getServerClient()` 获取。
- `src/shared/api.ts` 增加 `auth`；`channels.ts` 增加 `auth`；`preload/index.ts` 增加 `auth` 调用；`main/ipc.ts` 增加三个 `handle`；`main/index.ts` 传入 `tokenStore`（safeStorage 文件实现）。
- `LoginScreen.tsx`：props `{ initialServerUrl: string; onLogin(input): Promise<AuthUser> }`；表单 `服务端地址`（默认 `initialServerUrl`）、`用户名`、`密码`、`连接` 按钮；错误展示 `role="alert"`；提交中禁用按钮；成功后由 App 处理状态。`App.tsx`：启动调 `auth.status()`；加载中显示占位；未登录显示 `<LoginScreen>`；已登录渲染现有布局，侧栏 footer 增加 `当前用户：${user.displayName || user.username}` 与 `退出登录` 按钮（调 `auth.logout` 后重置状态并重新 `status`）。

Run: `npm test -- src/core/app.auth.test.ts src/renderer/src/App.test.tsx src/renderer/src/components/LoginScreen.test.tsx src/main/ipc.test.ts` → PASS。

- [ ] **Step 4: Commit**

```bash
git add src/core/settings/localConfig.ts src/core/app.ts src/core/app.auth.test.ts src/core/app.test.ts src/shared/api.ts src/shared/channels.ts src/preload/index.ts src/main/ipc.ts src/main/ipc.test.ts src/main/index.ts src/renderer/src/components/LoginScreen.tsx src/renderer/src/components/LoginScreen.test.tsx src/renderer/src/App.tsx src/renderer/src/App.test.tsx
git commit -m "feat: add desktop server login and local config"
```

---

### Task 8: 桌面端数据管理改为服务端接口

**Files:**
- Modify: `src/core/app.ts`（`data` 域改调 server client；`revealRawFile` 下载缓存）
- Modify: `src/core/app.test.ts`（数据相关断言改为 fake server client）
- Modify: `src/main/ipc.ts`（`revealRawFile` 异步）
- Test: `src/core/app.data.test.ts`

**Interfaces:**
- Consumes: `ServerApiClient`（Task 6/7 的 `getServerClient()`）、`DatasetDef`/`DatasetQueryInput`/`DatasetQueryResult`/`RawFileInfo` 类型
- Produces:
  - `WorkbenchApp.data`:
    - `datasets(): Promise<DatasetDef[]>`
    - `queryDataset(input: { datasetId: string } & DatasetQueryInput): Promise<DatasetQueryResult>`
    - `listRawFiles(filter?: { period?: string; source?: string }): Promise<RawFileInfo[]>`
    - `revealRawFile(id: string): Promise<string>`（下载到 `<dataDir>/raw-cache/<id>/` 后返回本地绝对路径；`main/ipc.ts` 的 handler 等待后调用 `extras.showItemInFolder(path)`；`src/shared/api.ts` 仍暴露 `revealRawFile(): Promise<void>`）

**具体实现约定：**
- `WorkbenchApp` 接口中 `data.datasets` 等改为返回 `Promise`（`src/core/app.ts` 与 `src/main/ipc.ts` 类型、`src/shared/api.ts` 已为 Promise）。
- `app.data.datasets()` → `getServerClient().datasets()`；`queryDataset(input)` → `getServerClient().queryDataset(input)`；`listRawFiles(filter)` → `getServerClient().listRawFiles(filter)`；`revealRawFile(id)` → `getServerClient().downloadRawFile(id, join(dataDir, 'raw-cache', id))` 返回路径。
- `ipc.ts` 的 `revealRawFile` handler：`async (id) => { const p = await app.data.revealRawFile(id); extras.showItemInFolder(p) }`；`WorkbenchApp.data.revealRawFile` 类型改成 `Promise<string>`，`src/shared/api.ts` 保持 `Promise<void>`（preload 类型不变）。

- [ ] **Step 1: 写数据域测试**

`src/core/app.data.test.ts`：注入已登录 fake server client，断言 `datasets/queryDataset/listRawFiles` 透传参数与返回值；未登录时调用抛出 `未登录，请先连接服务端`；`revealRawFile('rf-1')` 调 fake `downloadRawFile('rf-1', join(dataDir,'raw-cache','rf-1'))` 并返回路径。更新 `app.test.ts` 中原有 data 测试（原用本地 SQLite 数据）删除或改为上述 fake 断言；`ipc.test.ts` 中 `revealRawFile` 断言等待异步后 `showItemInFolder` 收到返回路径。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/core/app.data.test.ts src/core/app.test.ts src/main/ipc.test.ts`
Expected: FAIL。

- [ ] **Step 3: 修改 `app.ts` 与 `ipc.ts` 并通过测试**

Run: `npm test -- src/core/app.data.test.ts src/core/app.test.ts src/main/ipc.test.ts` → PASS。

- [ ] **Step 4: Commit**

```bash
git add src/core/app.ts src/core/app.test.ts src/core/app.data.test.ts src/main/ipc.ts src/main/ipc.test.ts
git commit -m "feat: route desktop data management through server API"
```

---

### Task 9: 采集入库改为上传服务端（保留本地运行/批次记录）

**Files:**
- Modify: `src/core/collection/runner.ts`（移除 `rawRoot` 本地入库，改为注入 `ingest: RawFileIngestor`）
- Modify: `src/core/collection/runner.test.ts`
- Modify: `src/core/accounts/accounts.ts`（`remove` 增加可选 `hasCollectedData` 依赖）
- Modify: `src/core/accounts/accounts.test.ts`
- Modify: `src/core/app.ts`（注入 ingest 适配器与服务端账号数据检查）
- Modify: `src/core/app.test.ts`
- Test: `src/core/app.collection.test.ts`

**Interfaces:**
- Consumes: `RawFileIngestor`/`IngestRawFileResult`（Task 6）、`getServerClient()`（Task 7）
- Produces:
  - `createCollectionRunner(db: Db, deps: { registry: CollectionRegistry; tmpRoot: string; runScript: (item: CollectionItem, ctx: ScriptContext) => Promise<ScriptResult>; ingest: RawFileIngestor; now?: () => Date; newId?: () => string }): CollectionRunner`（删除 `rawRoot` 依赖）
  - `createAccountService` deps 增加 `hasCollectedData?: (accountId: string) => Promise<boolean>`
  - 运行结果映射：每次上传返回 `{ rawFile: { id }, parseStatus, rowCount, parseErrors, failure, tableName, columnCount }`；runner 把 `rawFile.id` 加入本机 `collection_runs.raw_file_ids_json`、`rowCounts`、`parseErrors` 累加；无 failure 时日志追加 `数据表 ${tableName} 写入 ${rowCount} 行（${columnCount} 个字段）`；有 failure 时本次运行 `status='failed'`、`message=failure`；`ingest` 抛错视为 `入库失败：${message}`。多个 download 中只要有一个 failure，运行结束状态为 failed（沿用原逻辑：首个 failure 作为 message，后续仍继续尝试其余下载？保留原逻辑：循环全部下载，`failure ??= parseFailure`）。
  - 扩展名/表头校验/JSON 解析全部由服务端完成；runner 只做下载路径在 outDir 内且存在的校验。

- [ ] **Step 1: 更新 runner 测试**

重写 `src/core/collection/runner.test.ts` 的入库相关断言为 fake `ingest`：
- 成功脚本下载 `report.json` → `ingest` 被调用且参数 `{ itemId, period, accountId: 账号编号, accountName: 账号名称, params: 解析后的参数, filePath: 下载绝对路径, fileName: 'report.json' }`；fake 返回 `{ rawFile: { id: 'rf-100' }, parseStatus: 'done', rowCount: 2, parseErrors: [{ rowNumber: 2, message: '不是对象' }], failure: null, tableName: '演示数据', columnCount: 3 }`；断言本机 `collection_runs` 记录 `status='success'`、`row_counts_json='{"demo":2}'`、`raw_file_ids_json='["rf-100"]'`、`parse_errors_json` 含该错误、`log_text` 含 `数据表 演示数据 写入 2 行（3 个字段）`。
- fake 返回 `failure:'解析失败：JSON 解析失败'`、`parseStatus:'failed'` → 运行 `status='failed'`、`message` 为该信息、`raw_file_ids_json` 仍含 id。
- fake `ingest` reject `new Error('网络错误')` → 运行 `status='failed'`、`message` 含 `入库失败：网络错误`。
- 下载路径超出 outDir → `ingest` 不被调用，运行失败信息为 `下载路径超出输出目录：...`。
- `retryRun`、`cancelBatch`、`latestRuns`、`getBatch`、`listBatches` 本地行为保持不变（保留原测试断言）。

`src/core/app.collection.test.ts`：注入已登录 fake server client（`ingestRawFile` fake）跑完整 `runItem`，断言上传结果写入本机 `collection_runs`、`getBatch`/`listBatches`/`latestRuns` 可读；未登录时运行记录失败信息含 `未登录`（或 `runItem` 调用前置报错——按现有行为 `executeRun` 捕获为失败记录，测试接受任一但需固定实现：建议 `executeRun` 捕获 `ingest` 抛错记失败，因此未登录时 run 状态 failed 且 message 含 `未登录`）；删除账号时 fake `hasAccountData: true` 拒绝删除（信息 `账号已有采集数据，不能删除`），false 时正常删除本地账号（保留 EGO/绑定检查测试）。

`accounts.test.ts` 新增 `hasCollectedData` 用例。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/core/collection/runner.test.ts src/core/accounts/accounts.test.ts src/core/app.collection.test.ts`
Expected: FAIL。

- [ ] **Step 3: 修改 `runner.ts`、`accounts.ts`、`app.ts`**

- `runner.ts`：
  - 删除 `importRawFile`、`writeCollectionRows`、`readFileSync`、`readSheetRows`、`parseJsonRows`、`parseExportFields`、`extname` 等本地解析/入库引用；保留 `validateDownloads`、队列/重试/取消/本地 SQLite 读写。
  - `ingestDownload` 改为接收 `accountName: string`（`executeRun` 调用处传 `account.name`），核心为：
    ```ts
    const ingestFile = async (download: { path: string; name: string }): Promise<string | null> => {
      try {
        const result = await deps.ingest({
          itemId: item.id, period, accountId, accountName,
          params, filePath: download.path, fileName: download.name,
        })
        rawFileIds.push(result.rawFile.id)
        parseErrors.push(...result.parseErrors)
        if (result.failure) return result.failure
        rowCounts[item.id] = (rowCounts[item.id] ?? 0) + result.rowCount
        logLines.push(`数据表 ${result.tableName} 写入 ${result.rowCount} 行（${result.columnCount} 个字段）`)
        return null
      } catch (err) {
        return `入库失败：${errorMessage(err)}`
      }
    }
    ```
  - 在 `executeRun` 校验下载后循环 `ingestFile`，维护 `failure ??=`。
- `accounts.ts` `remove`：绑定检查后，`if (deps.hasCollectedData && await deps.hasCollectedData(id)) throw new Error('账号已有采集数据，不能删除')`（在 EGO 删除之前）。
- `app.ts`：创建 runner 时注入 `ingest: (input) => getServerClient().ingestRawFile(input)`（返回 `IngestRawFileResult`，结构与 `RawFileIngestResult` 一致：含 `rawFile` 对象；runner 使用 `result.rawFile.id`，Task 6 类型已定义）；`createAccountService` 注入 `hasCollectedData: (id) => getServerClient().hasAccountData(id)`；旧 `rawRoot` 不再传 runner（保留 `dataDir` 本地目录）。

Run: `npm test -- src/core/collection/runner.test.ts src/core/accounts/accounts.test.ts src/core/app.collection.test.ts src/core/app.test.ts` → PASS。

- [ ] **Step 4: Commit**

```bash
git add src/core/collection/runner.ts src/core/collection/runner.test.ts src/core/accounts/accounts.ts src/core/accounts/accounts.test.ts src/core/app.ts src/core/app.test.ts src/core/app.collection.test.ts
git commit -m "feat: upload collected files to server while keeping local run history"
```

---

### Task 10: 财务统计改为服务端计算、本地保存结果

**Files:**
- Modify: `src/core/statistics/runner.ts`（接受 `compute` 注入，本地持久化不变）
- Modify: `src/core/statistics/runner.test.ts`
- Modify: `src/core/app.ts`（`runStatistics` 解析本机绑定账号并调服务端 `computeStatistic`）
- Modify: `src/core/app.test.ts`
- Test: `src/core/app.statistics.test.ts`

**Interfaces:**
- Consumes: `ServerApiClient.computeStatistic`（Task 6/7）、本地 `stat_bindings` 与账号服务
- Produces:
  - `type StatCompute = (input: { itemId: string; period: string; params: unknown; stores: StoreAccount[] }) => Promise<StatResult>`
  - `runStatistic(db: Db, item: StatItem<any>, input: { period: string; params: unknown; stores: StoreAccount[] }, deps: { compute: StatCompute; now?: () => Date; newId?: () => string }): Promise<{ runId: string; result: StatResult }>`
    - 校验 period / `item.paramsSchema.parse(input.params)`；调用 `deps.compute({ itemId: item.id, period, params: parsed, stores: input.stores })`；抛错时在本机 SQLite `statistics_runs` 写 `status='failed'`、`error=message` 后重新抛出（保持现有行为）；成功时在本地事务写 `statistics_runs`、`statistics_results`、`statistics_exceptions`（保留现有去重/人工处置/消除逻辑，SQL 仍是本机 SQLite 英文表名）。
  - `getLatestStatRun`、`setExceptionDisposition` 不变。

- [ ] **Step 1: 重写 `statistics/runner.test.ts` 与新增 `app.statistics.test.ts`**

`runner.test.ts`（本地内存 SQLite）：
- fake compute 返回 `{ metrics, details, exceptions }` → `runStatistic` 写入 `statistics_runs/success`、结果行、异常；`getLatestStatRun` 返回相同数据。
- fake compute reject `Error('数据表「聚水潭订单明细」缺少列：卖家实收')` → `runStatistic` rejects，并且本地 `statistics_runs` 新增一条 `status='failed'`、`error` 为该信息。
- 无效 `period` 或参数校验失败 → 不调用 compute、记录 failed run（保持现有行为）。
- 重跑仍存在的异常保留人工处置、不再出现的标记消除（沿用现有测试用例逻辑）。

`app.statistics.test.ts`：本机 SQLite 建分类/账号/统计绑定（`storeAddress` 账号），fake server client `computeStatistic` 记录入参；`app.statistics.run({ period })` 断言：
- 对每个启用且有店铺分类的绑定调用一次 `computeStatistic`，入参 `{ itemId, period, params: 解析后的参数, stores: 该分类下本机账号[{id,name}] }`；
- 返回 `runIds`，本机 `statistics.latest(itemId, period)` 可读到结果；
- 某项 compute 抛错时仍继续运行其他项，失败项在本机产生失败运行记录；
- 未登录时抛出/记录错误（按现有 `runStatistics` 逻辑：`runStatistic` 捕获 compute 错误写失败运行，不中断其他项）。

更新 `app.test.ts` 中旧的统计测试（原先依赖本地 SQLite 订单表）为 fake 断言或删除重复部分。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/core/statistics/runner.test.ts src/core/app.statistics.test.ts src/core/app.test.ts`
Expected: FAIL。

- [ ] **Step 3: 修改 `runner.ts` 与 `app.ts`**

- `runner.ts`：实现上述签名；保留本地 SQLite 写库/异常匹配代码，删除 `StatContext` 构造与 `item.run` 调用。
- `app.ts` `runStatistics`：遍历本机 `statisticsBindings.list()`，对启用且 `storeCategoryId` 非空的绑定：用 `accounts.list({ categoryId }).map(a => ({ id: a.id, name: a.name }))` 得到 stores；调用 `runStatistic(db, item, { period, params: binding.params, stores }, { compute: (input) => getServerClient().computeStatistic(input), now, newId })`，外层 `try/catch` 捕获后继续下一项（`runStatistic` 内部负责参数校验与把 compute 失败写成一条本机 failed 运行并重新抛出）。
- 更新 `src/core/statistics/items/index.ts` / registry 无需改动；`StatContext.db` 类型已在 Task 5 改为 `StatQueryable`。

Run: `npm test -- src/core/statistics/runner.test.ts src/core/app.statistics.test.ts src/core/app.test.ts` → PASS。

- [ ] **Step 4: Commit**

```bash
git add src/core/statistics/runner.ts src/core/statistics/runner.test.ts src/core/app.ts src/core/app.test.ts src/core/app.statistics.test.ts
git commit -m "feat: compute statistics on server and persist results locally"
```

---

### Task 11: 旧 SQLite 动态业务数据导入脚本

**Files:**
- Create: `src/server/import/importSqlite.ts`
- Create: `scripts/import-sqlite.ts`
- Test: `src/server/import/importSqlite.test.ts`

**Interfaces:**
- Consumes: `PgDb`、`runMigrations`、`writeCollectionRows`、`assertValidDynamicTableName`、`planDynamicColumns`/`toDbText`（Task 2）、`node:sqlite` `DatabaseSync`（只读打开旧库）
- Produces:
  - `importLegacySqlite(input: { sqlitePath: string; rawDir: string; dataDir: string; db: PgDb; now?: () => Date }): Promise<{ rawFiles: number; tables: string[]; rows: number }>`
  - CLI：`tsx scripts/import-sqlite.ts --sqlite <path> --raw-dir <path> --database-url <url> --data-dir <path>`

- [ ] **Step 1: 写导入测试**

`src/server/import/importSqlite.test.ts`：
- 在临时目录用现有 `openDatabase`+`migrate` 建旧 v7 SQLite：插入 account（`id='acc-1', name='二组'`）、raw_files（`id='rf-1', path=<old raw 绝对路径>, sha256='h1', source='jst-orders', period='2026-11', owner_type='account', owner_id='acc-1', batch_id='b-1', is_current=1, parse_status='done', imported_at=...`）、用旧 `writeCollectionRows`（本地 SQLite 版）写入 `tableName:'jst_orders_data', title:'聚水潭订单明细'`，行 `[{ 内部订单号: 2450750, 店铺名称: '联调店', 卖家实收: 12.5, SKU: 'A1' }]`；把原始文件写到 `rawDir/2026-11/jst-orders/account-acc-1/report.json`，旧 path 指向拷贝前路径（`/old/raw/.../report.json`，测试验证仅用 basename + 目录结构定位）。
- 在 PG 测试库（已执行迁移、无业务数据）运行 `importLegacySqlite`：
  - `原始文件` 有 1 行，`编号='rf-1'`、`所属名称='二组'`、`存储路径` 为 `raw/2026-11/jst-orders/account-acc-1/report.json` 且 `join(dataDir, 存储路径)` 文件存在内容一致；`版本批次编号='b-1'`、`是否当前=true`、`解析状态='done'`。
  - `采集数据表` 有一行 `采集项编号='jst-orders'`、`表名='聚水潭订单明细'`、`标题='聚水潭订单明细'`；`采集数据表列` 4 行（`SKU` 映射为 `列1`）。
  - 动态表 `"聚水潭订单明细"` 有 1 行：`原始文件编号='rf-1'`、`账号编号='acc-1'`、`账期='2026-11'`、`内部订单号='2450750'`、`卖家实收='12.5'`、`列1='A1'`。
- 再次运行 → 拒绝并抛错 `目标数据库已有业务数据，拒绝导入`；若目标库预置一条 `原始文件` 同样拒绝。
- 原始文件缺失 → 抛错包含 `原始文件不存在`（且不留下 `原始文件` 行）。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/server/import/importSqlite.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现导入逻辑与 CLI**

`importSqlite.ts`：
1. 用只读 `new DatabaseSync(sqlitePath, { readOnly: true })` 打开旧库（结束后关闭）。
2. 检查 `源表存在`：若 PG `SELECT COUNT(*) FROM "原始文件"` > 0 或 `"采集数据表"` > 0 或 `to_regclass('"聚水潭订单明细"')`/`to_regclass('"阿里巴巴订单明细"')` 非空 → 抛 `目标数据库已有业务数据，拒绝导入`。
3. 读旧 `accounts`（id→name）与 `raw_files`（全量，按 `rowid`），对每条：
   - 旧文件名 `basename(old.path)`；按 `join(rawDir, period, source, `${owner_type}-${owner_id}`, 文件名)` 找源文件，不存在抛 `原始文件不存在：${src}`；
   - 相对路径 `raw/${period}/${source}/account-${owner_id}/${文件名}`（`raw/<period>/<source>/account-<owner_id>/<basename>`，与 upload 约定一致）；在 `dataDir` 下创建目录并复制；插入 PG `原始文件`（保留 `编号/哈希/来源/账期/所属类型/所属编号/版本批次编号=batch_id/是否当前/解析状态/采集时间/上传用户编号 NULL`，`所属名称` 取旧 accounts 名，缺省空串）。
4. 读旧 `collection_item_tables`（`item_id, table_name, title, columns_json`），按映射 `jst_orders_data → 聚水潭订单明细`、`alibaba_orders_data → 阿里巴巴订单明细`（未知表名直接用 `assertValidDynamicTableName` 校验或抛错），解析 `columns_json` 得表头列表；读旧动态表全部行 `SELECT * FROM "<old table>" ORDER BY "_wb_row_id"`；按 `raw_file_id` 分组（保持行顺序），对每组调用 `writeCollectionRows(db, { itemId, tableName: 中文表名, title, rawFileId, accountId: row['_wb_account_id'], period: row['_wb_period'], rows: 去掉系统列并只保留 columns 键后的对象, now: now().toISOString() })`；累计行数。注意先创建/写入；同一表的第一次调用会建立元数据。
5. 返回 summary；所有原始文件复制/插入放在失败时清理已复制文件（尽力而为）。

`scripts/import-sqlite.ts`：解析参数（缺参数打印用法并退出 1）；`createPgPool(databaseUrl)` → `createPgDb` → `runMigrations` → `importLegacySqlite` → 打印 `导入完成：原始文件 N 条，数据表 ...，数据行 N 条`；错误打印到 stderr 退出 1。

Run: `npm test -- src/server/import/importSqlite.test.ts` → PASS。

- [ ] **Step 4: Commit**

```bash
git add src/server/import/importSqlite.ts src/server/import/importSqlite.test.ts scripts/import-sqlite.ts
git commit -m "feat: add one-time SQLite dynamic data importer"
```

---

### Task 12: 文档更新与全量验证

**Files:**
- Modify: `README.md`
- Modify: `src/core/statistics/items/README.md`（若 Task 5 未完整覆盖则补全）
- Modify: `package.json`（如脚本/依赖有缺漏补齐）
- Test: 运行全量 `npm test`、`npm run typecheck`、`npm run build`

**Steps:**
- [ ] **Step 1: 更新 README**

覆盖：
- 环境要求新增 Node 24、Docker（开发/测试 PostgreSQL 16）、`docker compose up -d postgres`；
- 脚本表增加 `npm run server:dev`、`npm run server:user -- ...`、`db:up`；
- “数据存放位置”改为：本机 SQLite `data.db` 保存账号/分类/关联/EGO/绑定/采集批次与记录/统计运行结果/设置；服务器 PostgreSQL（schema `工作台`，中文表名/字段名）只保存 `原始文件`、`采集数据表`、`采集数据表列` 与动态数据表（`聚水潭订单明细`、`阿里巴巴订单明细`）；原始文件本体存服务端 `WB_DATA_DIR/raw`，本机 `raw-cache` 仅下载缓存；
- 页面说明更新：数据管理读取服务端接口；财务统计改读 `聚水潭订单明细`（说明列参数默认值与限制：不再扣减售后退款、历史旧固定表不再参与统计）；
- “如何新增采集项”更新：`tableName` 改为中文表名规则（如 `聚水潭订单明细`），服务端入库、原始文件上传协议；
- 导入章节：说明旧 `data.db` 仅动态业务数据用 `scripts/import-sqlite.ts` 导入服务器，账号/绑定/历史留在本机；
- “尚未实现”移除“财务统计按新数据表重做”；
- “服务端部署”补充：服务端环境变量（`WB_SERVER_HOST/PORT`、`WB_DATABASE_URL`、`WB_DATA_DIR`、`WB_ADMIN_*`）、`npm run server:dev`/`server:user`、健康检查 `/api/health`、备份方式（`pg_dump` + 备份 `WB_DATA_DIR/raw` 同一时间点）、内网 HTTP / 公网 HTTPS 反向代理说明。

- [ ] **Step 2: 运行全量验证**

Run: `npm test`（先 `docker compose up -d postgres`）
Expected: 全部通过（包括原有本地 SQLite 测试与新增 PG 测试）。

Run: `npm run typecheck`
Expected: 0 错误。

Run: `npm run build`
Expected: 退出码 0。

- [ ] **Step 3: Commit**

```bash
git add README.md src/core/statistics/items/README.md package.json package-lock.json
git commit -m "docs: document PostgreSQL server architecture and update usage"
```
