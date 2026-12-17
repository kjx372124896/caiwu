# M1 实施计划：应用骨架、账号与环境、首条对账竖切

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交付一个可运行的 Windows 桌面应用第一版：在软件内管理账号与 EGO 环境（新增账号即建 profile 目录），维护店铺/支付宝/1688/运营档案，导入聚水潭订单与售后明细，运行“每店月度销售额与支出”对账项并查看结果与异常。

**Architecture:** Electron + React + TypeScript 单仓库；所有业务逻辑放在不依赖 Electron 的 `src/core/`（用 `node:sqlite` 存本机、Vitest 测试），`src/main` 只做窗口与 IPC，`src/preload` 暴露类型化 `window.workbench` API，`src/renderer` 是 React 页面。账号类型用注册表声明，对账项用插件接口注册。

**Tech Stack:** Electron ≥ 38、electron-vite、React、TypeScript、`node:sqlite`、ExcelJS、Zod、Vitest、Testing Library。

**Spec:** `docs/superpowers/specs/2026-12-17-taobao-finance-reconciliation-design.md`

## Global Constraints

- 运行环境 Windows 10+，单机；工具链为已安装的 Node 24 / npm 12；包管理器用 `npm`。
- EGO 自动化只用 `ego-browser` CLI（通过子进程调用），不引入 Playwright 或其他浏览器库。
- 金额一律以“分”为单位的整数存储和计算；显示格式为两位小数。
- 不存储任何账号密码；登录由人在 EGO 中完成。
- 财务数据只存本机（应用数据目录与设置的环境根目录），不上传任何外部服务。
- 所有账号环境目录都在设置项 `profileRoot` 这一个根目录下，由应用创建，命名匹配 `^[a-z0-9][a-z0-9-]*$`。
- 账号类型和对账项必须通过注册表扩展，不在界面或数据库层写死类型分支。
- 未与样本确认的口径必须做成对账项参数，不埋在代码里。
- 执行环境是 Windows + Git Bash；测试命令都在仓库根目录 `F:\淘宝工作台` 下运行。

## Review Focus

1. **金额格式多样**（千分位、`¥`/`￥`、负数、三位小数）：`parseYuanToCents` 应正确解析合法格式并对非法格式抛错，不能静默截断或四舍五入出错。→ Task 2 测试。
2. **EGO 命令不可用或未登录**：新增账号仍须成功建档并建成目录，状态为“待登录”，不能留下无目录的半截档案。→ Task 6 测试。
3. **重复导入同一文件 / 修正版重导**：相同内容不产生新版本；新版本使旧版本退出计算，对账只读当前版本。→ Task 8、Task 11 测试。
4. **重跑对账**：人工标注的“已处理/已忽略”和备注不能丢；本次不再出现的异常标为已关闭但不删除；再次出现时恢复打开且保留人工状态。→ Task 10 测试。
5. **报表里的店铺名带空格或不在档案中**：前后空格能匹配到店铺；档案中不存在的店铺要报错并跳过该行，不能写入脏数据或让整批失败。→ Task 9 测试。

---

### Task 1: 项目脚手架与测试基线

**Files:**
- Create: `package.json`、`tsconfig.json`、`electron.vite.config.ts`、`vitest.config.ts`、`.gitignore`
- Create: `src/core/info.ts`、`src/core/info.test.ts`
- Create: `src/main/index.ts`、`src/preload/index.ts`、`src/renderer/index.html`、`src/renderer/src/main.tsx`、`src/renderer/src/App.tsx`

**Interfaces:**
- Consumes: 无
- Produces: `APP_INFO`（`{ id: 'taobao-workbench', name: '淘宝对账工作台' }`，来自 `src/core/info.ts`）；npm 脚本 `test`、`build`、`dev`。

- [ ] **Step 1: 初始化仓库与依赖**

在 `F:\淘宝工作台` 执行（先 `git init`）：

```bash
npm init -y
npm install react react-dom exceljs zod
npm install -D electron electron-vite vite @vitejs/plugin-react typescript vitest @types/node @types/react @types/react-dom jsdom @testing-library/react @testing-library/user-event @testing-library/jest-dom electron-builder
```

`package.json` 设 `"type": "module"`，脚本：`"dev": "electron-vite dev"`、`"build": "electron-vite build"`、`"test": "vitest run"`、`"typecheck": "tsc --noEmit"`。`.gitignore` 含 `node_modules/`、`out/`、`dist/`。

`electron.vite.config.ts`：`main`、`preload` 用 `externalizeDepsPlugin()`，`renderer` 用 `@vitejs/plugin-react`。
`tsconfig.json`：`strict: true`、`target: ES2022`、`module: ESNext`、`moduleResolution: Bundler`、`jsx: react-jsx`、`types: ["node"]`、`skipLibCheck: true`、`noEmit: true`。
`vitest.config.ts`：`test.environment: 'node'`，`include: ['src/**/*.test.ts', 'src/**/*.test.tsx']`。

- [ ] **Step 2: 写基线测试**

`src/core/info.ts` 先只导出空对象 `export const APP_INFO = {} as { id: string; name: string }`，写 `src/core/info.test.ts`：

```ts
import { describe, expect, it } from 'vitest'
import { APP_INFO } from './info'

describe('APP_INFO', () => {
  it('names the workbench', () => {
    expect(APP_INFO).toEqual({ id: 'taobao-workbench', name: '淘宝对账工作台' })
  })
})
```

- [ ] **Step 3: 运行测试确认失败，再补全实现**

Run: `npm test -- src/core/info.test.ts` → FAIL（`{}` 不等于期望）。把 `APP_INFO` 改为期望值后重跑 → PASS。

- [ ] **Step 4: 最小 Electron 外壳**

`src/main/index.ts`：`app.whenReady()` 后创建 `BrowserWindow`（`preload: join(__dirname, '../preload/index.js')`，`contextIsolation: true`，`nodeIntegration: false`），开发态加载 `process.env.ELECTRON_RENDERER_URL`，否则加载 `../renderer/index.html`。
`src/preload/index.ts`：暂空（`export {}`）。
`src/renderer/index.html` + `src/renderer/src/main.tsx` + `App.tsx`：页面显示标题“淘宝对账工作台”。

- [ ] **Step 5: 验证构建并提交**

Run: `npm run build` → 退出码 0 且生成 `out/main`、`out/preload`、`out/renderer`。Run: `npm test` → PASS。

```bash
git add -A && git commit -m "chore: scaffold electron-vite react typescript project" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 2: 金额工具

**Files:**
- Create: `src/core/money.ts`、`src/core/money.test.ts`

**Interfaces:**
- Consumes: 无
- Produces:
  - `parseYuanToCents(input: string | number): number`（抛 `MoneyParseError`）
  - `formatCents(cents: number): string`
  - `class MoneyParseError extends Error`

- [ ] **Step 1: 写失败测试**

```ts
import { describe, expect, it } from 'vitest'
import { formatCents, MoneyParseError, parseYuanToCents } from './money'

describe('parseYuanToCents', () => {
  it.each([
    ['1,234.50', 123450],
    ['¥12.3', 1230],
    ['￥12.30', 1230],
    [' -0.05 ', -5],
    ['100', 10000],
    [19.99, 1999],
    [0, 0],
  ])('parses %p to %p', (input, expected) => {
    expect(parseYuanToCents(input)).toBe(expected)
  })

  it.each(['', 'abc', '1.234', '1,23.4', '--1'])('rejects %p', (input) => {
    expect(() => parseYuanToCents(input)).toThrow(MoneyParseError)
  })
})

describe('formatCents', () => {
  it.each([[123450, '1234.50'], [0, '0.00'], [-5, '-0.05'], [1999, '19.99']])('formats %p as %p', (cents, text) => {
    expect(formatCents(cents)).toBe(text)
  })
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/core/money.test.ts` → FAIL（模块不存在）。

- [ ] **Step 3: 实现 `src/core/money.ts`**

字符串：去空白与 `¥`/`￥`、去合法千分位（仅允许 `^\d{1,3}(,\d{3})*(\.\d{1,2})?$` 或 `^-?...`），按整数分拼装，不经浮点。数字：`Math.round(input * 100)` 后校验 `|input*100 - round| < 1e-6`，否则抛错。`formatCents` 用除法和取余拼字符串，负数单独处理，不经浮点除 100 格式化。

- [ ] **Step 4: 运行测试确认通过**

Run: `npm test -- src/core/money.test.ts` → PASS。

- [ ] **Step 5: 提交**

```bash
git add src/core/money.ts src/core/money.test.ts && git commit -m "feat: add yuan/cents money helpers" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 3: 数据库与迁移

**Files:**
- Create: `src/core/db/database.ts`、`src/core/db/schema.ts`、`src/core/db/database.test.ts`

**Interfaces:**
- Consumes: 无
- Produces:
  - `type Db = DatabaseSync`（来自 `node:sqlite`）
  - `openDatabase(path: string): Db`（文件路径时开启 `PRAGMA journal_mode = WAL`、`PRAGMA foreign_keys = ON`）
  - `migrate(db: Db): void`（建 `schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)`，按版本号顺序在事务中应用 `MIGRATIONS`）
  - `transaction<T>(db: Db, fn: () => T): T`（异常时回滚并重抛）

- [ ] **Step 1: 写失败测试**

```ts
import { describe, expect, it } from 'vitest'
import { migrate, openDatabase, transaction } from './database'

describe('database', () => {
  it('applies migrations idempotently and creates M1 tables', () => {
    const db = openDatabase(':memory:')
    migrate(db)
    migrate(db)
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((r) => r.name)
    for (const t of ['settings', 'accounts', 'stores', 'alipay_accounts', 'procurement_account_stores', 'accounts_1688', 'operators', 'raw_files', 'jst_orders', 'jst_refunds', 'reconciliation_runs', 'reconciliation_results', 'exceptions'])
      expect(tables).toContain(t)
    const rows = db.prepare('SELECT version FROM schema_migrations').all() as { version: number }[]
    expect(rows.map((r) => r.version)).toEqual([1])
  })

  it('rolls back a failed transaction', () => {
    const db = openDatabase(':memory:')
    migrate(db)
    expect(() => transaction(db, () => { db.exec("INSERT INTO settings(key, value) VALUES ('a', '1')"); throw new Error('boom') })).toThrow('boom')
    expect(db.prepare('SELECT COUNT(*) AS n FROM settings').get()).toEqual({ n: 0 })
  })
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/core/db/database.test.ts` → FAIL（模块不存在）。

- [ ] **Step 3: 实现迁移**

`src/core/db/schema.ts` 导出 `MIGRATIONS: { version: number; sql: string }[]`，版本 1 的 SQL 创建上述全部表，列定义如下（其余表见各任务说明，本迁移一次建全）：

```sql
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE accounts (
  id TEXT PRIMARY KEY, type TEXT NOT NULL, name TEXT NOT NULL,
  fields_json TEXT NOT NULL DEFAULT '{}', profile_dir TEXT NOT NULL UNIQUE,
  profile_id TEXT, login_status TEXT NOT NULL DEFAULT 'pending_login',
  last_used_at TEXT, archived_at TEXT, created_at TEXT NOT NULL);
CREATE TABLE stores (
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE,
  store_account_id TEXT NOT NULL UNIQUE REFERENCES accounts(id),
  jst_account_id TEXT REFERENCES accounts(id),
  enabled INTEGER NOT NULL DEFAULT 1, note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
CREATE TABLE alipay_accounts (
  id TEXT PRIMARY KEY, name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('store','procurement')),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  store_id TEXT REFERENCES stores(id), created_at TEXT NOT NULL);
CREATE UNIQUE INDEX idx_alipay_store ON alipay_accounts(store_id) WHERE kind='store';
CREATE UNIQUE INDEX idx_alipay_proc_account ON alipay_accounts(account_id) WHERE kind='procurement';
CREATE TABLE procurement_account_stores (
  alipay_account_id TEXT NOT NULL REFERENCES alipay_accounts(id) ON DELETE CASCADE,
  store_id TEXT NOT NULL REFERENCES stores(id), PRIMARY KEY (alipay_account_id, store_id));
CREATE TABLE accounts_1688 (
  id TEXT PRIMARY KEY, name TEXT NOT NULL,
  alipay_account_id TEXT NOT NULL UNIQUE REFERENCES alipay_accounts(id), created_at TEXT NOT NULL);
CREATE TABLE operators (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL);
CREATE TABLE raw_files (
  id TEXT PRIMARY KEY, path TEXT NOT NULL, sha256 TEXT NOT NULL, source TEXT NOT NULL,
  period TEXT NOT NULL, owner_type TEXT NOT NULL, owner_id TEXT NOT NULL,
  batch_id TEXT NOT NULL, is_current INTEGER NOT NULL DEFAULT 1,
  parse_status TEXT NOT NULL DEFAULT 'pending', imported_at TEXT NOT NULL,
  UNIQUE(source, period, owner_type, owner_id, sha256));
CREATE TABLE jst_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT, raw_file_id TEXT NOT NULL REFERENCES raw_files(id),
  store_id TEXT NOT NULL REFERENCES stores(id), order_no TEXT NOT NULL, biz_date TEXT NOT NULL,
  amount_cents INTEGER NOT NULL, expense_cents INTEGER NOT NULL DEFAULT 0, raw_json TEXT NOT NULL);
CREATE TABLE jst_refunds (
  id INTEGER PRIMARY KEY AUTOINCREMENT, raw_file_id TEXT NOT NULL REFERENCES raw_files(id),
  store_id TEXT NOT NULL REFERENCES stores(id), order_no TEXT NOT NULL, biz_date TEXT NOT NULL,
  amount_cents INTEGER NOT NULL, raw_json TEXT NOT NULL);
CREATE TABLE reconciliation_runs (
  id TEXT PRIMARY KEY, item_id TEXT NOT NULL, period TEXT NOT NULL, params_json TEXT NOT NULL,
  input_raw_file_ids_json TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL, error TEXT,
  details_json TEXT NOT NULL DEFAULT '[]', started_at TEXT NOT NULL, finished_at TEXT);
CREATE TABLE reconciliation_results (
  id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL REFERENCES reconciliation_runs(id),
  store_id TEXT, metric_key TEXT NOT NULL, label TEXT NOT NULL, value_cents INTEGER NOT NULL, note TEXT);
CREATE TABLE exceptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, biz_key TEXT NOT NULL UNIQUE, item_id TEXT NOT NULL,
  period TEXT NOT NULL, type TEXT NOT NULL, store_id TEXT, ref_key TEXT NOT NULL,
  amount_cents INTEGER, message TEXT NOT NULL, is_open INTEGER NOT NULL DEFAULT 1,
  first_run_id TEXT NOT NULL, last_run_id TEXT NOT NULL,
  disposition TEXT NOT NULL DEFAULT 'pending', note TEXT NOT NULL DEFAULT '',
  handled_by TEXT, handled_at TEXT);
CREATE INDEX idx_exceptions_scope ON exceptions(item_id, period, is_open);
```

`database.ts` 用 `node:sqlite` 的 `DatabaseSync`，全部 SQL 用位置参数 `?`（不用命名参数）。注意 `node:sqlite` 返回 null 原型对象，测试里比较前可 `{ ...row }`。

- [ ] **Step 4: 运行测试确认通过**

Run: `npm test -- src/core/db/database.test.ts` → PASS。

- [ ] **Step 5: 提交**

```bash
git add src/core/db && git commit -m "feat: add sqlite database and initial schema migration" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 4: 账号类型注册表

**Files:**
- Create: `src/core/accounts/types.ts`、`src/core/accounts/registry.ts`、`src/core/accounts/registry.test.ts`

**Interfaces:**
- Consumes: 无
- Produces: `AccountFieldDef`、`AccountTypeDef`、`AccountTypeRegistry`、`createAccountTypeRegistry()`、`BUILTIN_ACCOUNT_TYPES`、`UnknownAccountTypeError`、`AccountFieldsError`。

```ts
export interface AccountFieldDef { key: string; label: string; required: boolean }
export interface AccountTypeDef { type: string; label: string; profilePrefix: string; fields: AccountFieldDef[] }
export interface AccountTypeRegistry {
  list(): AccountTypeDef[]
  get(type: string): AccountTypeDef
  register(def: AccountTypeDef): void
  validateFields(type: string, fields: Record<string, string>): Record<string, string>
}
```

- [ ] **Step 1: 写失败测试**

```ts
import { describe, expect, it } from 'vitest'
import { createAccountTypeRegistry } from './registry'

describe('account type registry', () => {
  it('ships jst, store and procurement types', () => {
    const r = createAccountTypeRegistry()
    expect(r.list().map((t) => t.type)).toEqual(['jst', 'store', 'procurement'])
    expect(r.list().map((t) => t.profilePrefix)).toEqual(['jst', 'store', 'proc'])
  })

  it('accepts a new type registered at runtime and validates its fields', () => {
    const r = createAccountTypeRegistry()
    r.register({ type: 'supplier', label: '供应商', profilePrefix: 'sup', fields: [{ key: 'contact', label: '联系人', required: true }] })
    expect(r.get('supplier').label).toBe('供应商')
    expect(r.validateFields('supplier', { contact: ' 张三 ' })).toEqual({ contact: '张三' })
    expect(() => r.validateFields('supplier', {})).toThrow(/contact/)
    expect(() => r.register({ type: 'supplier', label: 'x', profilePrefix: 'x', fields: [] })).toThrow(/already/)
    expect(() => r.get('nope')).toThrow(/unknown/i)
  })
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/core/accounts/registry.test.ts` → FAIL。

- [ ] **Step 3: 实现注册表与三个内置类型**

内置类型的 `fields` 均为 `[{ key: 'remark', label: '备注', required: false }]`；label 依次为 `聚水潭账号`、`店铺`、`采购支付宝`。`validateFields` 去掉所有值首尾空白，缺少必填项时抛 `AccountFieldsError`（message 含缺失 key 列表）。

- [ ] **Step 4: 运行测试确认通过并提交**

Run: `npm test -- src/core/accounts/registry.test.ts` → PASS。

```bash
git add src/core/accounts && git commit -m "feat: add extensible account type registry" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 5: 环境目录管理与 EGO profile 列表适配

**Files:**
- Create: `src/core/profiles/dirs.ts`、`src/core/profiles/dirs.test.ts`、`src/core/profiles/egoCli.ts`、`src/core/profiles/egoCli.test.ts`

**Interfaces:**
- Consumes: 无
- Produces:
  - `profileDirName(prefix: string, name: string, id: string): string`
  - `createProfileDir(root: string, dirName: string): string`（返回绝对路径；目标已存在抛 `ProfileDirExistsError`；`dirName` 不匹配 `^[a-z0-9][a-z0-9-]*$` 抛 `InvalidProfileDirError`）
  - `removeProfileDir(root: string, dirName: string): void`（先做同样校验）
  - `interface EgoProfile { id: string; name: string; isDefault: boolean }`
  - `interface EgoCli { listProfiles(): Promise<EgoProfile[]> }`
  - `createEgoCli(opts?: { command?: string; timeoutMs?: number; spawnImpl?: typeof import('node:child_process').spawn }): EgoCli`
  - `class EgoCliError extends Error`

- [ ] **Step 1: 写失败测试**

`dirs.test.ts`：

```ts
import { mkdtempSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProfileDir, profileDirName, removeProfileDir } from './dirs'

describe('profile dirs', () => {
  it('builds a safe unique dir name', () => {
    expect(profileDirName('store', 'HongJiangChi 商行', 'a1b2c3d4e5')).toBe('store-hongjiangchi-a1b2c3')
    expect(profileDirName('jst', '聚水潭一号', 'abc123xyz')).toBe('jst-acct-abc123')
  })
  it('creates under root, refuses existing, and removes', () => {
    const root = mkdtempSync(join(tmpdir(), 'prof-'))
    const dir = createProfileDir(root, 'jst-01-abcdef')
    expect(existsSync(dir)).toBe(true)
    expect(readdirSync(root)).toEqual(['jst-01-abcdef'])
    expect(() => createProfileDir(root, 'jst-01-abcdef')).toThrow(/exists/i)
    expect(() => createProfileDir(root, '../escape')).toThrow(/invalid/i)
    removeProfileDir(root, 'jst-01-abcdef')
    expect(existsSync(dir)).toBe(false)
  })
})
```

`egoCli.test.ts`（用 `PassThrough` 伪造子进程，记录写入 stdin 的脚本）：

```ts
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { createEgoCli, EgoCliError } from './egoCli'

function fakeSpawn(out: string, code = 0) {
  const calls: { command: string; args: string[] }[] = []
  let stdin = ''
  const spawnImpl = ((command: string, args: string[]) => {
    calls.push({ command, args })
    const child: any = new EventEmitter()
    child.stdin = new PassThrough()
    child.stdin.on('data', (d: Buffer) => { stdin += d.toString() })
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.kill = () => {}
    setImmediate(() => { child.stdout.write(out); child.emit('close', code) })
    return child
  }) as any
  return { spawnImpl, calls, stdin: () => stdin }
}

it('lists profiles from the marked output line', async () => {
  const f = fakeSpawn('boot log\n__EGO_PROFILES__[{"id":"store-a","name":"店铺A","isDefault":false}]\n')
  const ego = createEgoCli({ spawnImpl: f.spawnImpl })
  expect(await ego.listProfiles()).toEqual([{ id: 'store-a', name: '店铺A', isDefault: false }])
  expect(f.calls[0]).toMatchObject({ command: 'ego-browser', args: ['nodejs'] })
  expect(f.stdin()).toContain('profiles()')
})

it('rejects with EgoCliError on non-zero exit, missing marker or bad json', async () => {
  await expect(createEgoCli({ spawnImpl: fakeSpawn('', 1).spawnImpl }).listProfiles()).rejects.toBeInstanceOf(EgoCliError)
  await expect(createEgoCli({ spawnImpl: fakeSpawn('nothing here\n').spawnImpl }).listProfiles()).rejects.toBeInstanceOf(EgoCliError)
  await expect(createEgoCli({ spawnImpl: fakeSpawn('__EGO_PROFILES__not-json\n').spawnImpl }).listProfiles()).rejects.toBeInstanceOf(EgoCliError)
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/core/profiles` → FAIL。

- [ ] **Step 3: 实现**

`profileDirName`：前缀小写；slug 取 `name` 中 ASCII 字母数字（转小写，连续其它字符并成一个 `-`，去首尾 `-`），为空用 `acct`；拼 `${prefix}-${slug}-${id.slice(0, 6).toLowerCase()}`，总长截到 64（保留尾部 `-${id6}`）。
`egoCli.listProfiles`：子进程 stdin 写入 `.mjs` 脚本 `console.log("__EGO_PROFILES__" + JSON.stringify(await profiles()))`，收集 stdout/stderr，超时 `timeoutMs`（默认 20000）后 `child.kill()` 并 reject；关闭码非 0 reject（message 含 stderr 摘要）；取 stdout 最后一行以 `__EGO_PROFILES__` 开头的行的剩余部分 `JSON.parse`，校验为数组，否则 reject。

- [ ] **Step 4: 运行测试确认通过并提交**

Run: `npm test -- src/core/profiles` → PASS。

```bash
git add src/core/profiles && git commit -m "feat: add profile directory management and ego cli adapter" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 6: 账号服务

**Files:**
- Create: `src/core/accounts/service.ts`、`src/core/accounts/service.test.ts`

**Interfaces:**
- Consumes: Task 3 的 `Db`、`transaction`；Task 4 的 `AccountTypeRegistry`；Task 5 的 `profileDirName`、`createProfileDir`、`removeProfileDir`、`EgoCli`、`EgoCliError`。
- Produces:

```ts
export type LoginStatus = 'pending_login' | 'ready' | 'expired'
export interface Account {
  id: string; type: string; name: string; fields: Record<string, string>
  profileDir: string; profileId: string | null; loginStatus: LoginStatus
  lastUsedAt: string | null; archivedAt: string | null; createdAt: string
}
export interface AccountService {
  create(input: { type: string; name: string; fields?: Record<string, string> }): Promise<Account>
  list(opts?: { includeArchived?: boolean }): Account[]
  get(id: string): Account
  rename(id: string, name: string): void
  archive(id: string): void
  remove(id: string, opts?: { deleteDir?: boolean }): void
}
export function createAccountService(db: Db, deps: {
  registry: AccountTypeRegistry; profileRoot: () => string; ego: EgoCli
  now?: () => Date; newId?: () => string
}): AccountService
```

- [ ] **Step 1: 写失败测试**

用 `openDatabase(':memory:')` + `migrate`、临时目录作 `profileRoot`、`fakeEgo(profiles: EgoProfile[] | Error)`、固定 `newId`。覆盖：

```ts
it('creates account row and profile dir; stays pending_login when profile not visible yet', async () => {
  const acc = await svc.create({ type: 'jst', name: '聚水潭一号' })
  expect(acc.loginStatus).toBe('pending_login')
  expect(acc.profileDir).toBe('jst-acct-abcdef')
  expect(existsSync(join(root, acc.profileDir))).toBe(true)
})
it('becomes ready when ego lists a profile with the same dir name', async () => {
  const acc = await svc.create({ type: 'store', name: 'HongJiangChi' })
  // ego 返回 [{ id: 'store-hongjiangchi-abcdef', name: 'HongJiangChi', isDefault: false }]
  expect(acc.loginStatus).toBe('ready')
  expect(acc.profileId).toBe('store-hongjiangchi-abcdef')
})
it('still creates the account when ego cli fails', async () => {
  // ego.listProfiles 抛 EgoCliError
  const acc = await svc.create({ type: 'procurement', name: '采购一号' })
  expect(acc.loginStatus).toBe('pending_login')
})
it('writes no row when the profile dir cannot be created', async () => {
  // 先 mkdir(root/jst-acct-abcdef)，再 create -> rejects，list() 为空
})
it('archive hides from default list; remove deletes dir only when asked', async () => { /* ... */ })
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/core/accounts/service.test.ts` → FAIL。

- [ ] **Step 3: 实现**

`create`：trim 校验 `name` 非空（空则抛 `Error('name is required')`）→ `registry.validateFields` → `id = newId()`（默认 `randomUUID()`，测试可用 `'abcdef...'` 形式）→ `profileDirName(def.profilePrefix, name, id)` → `createProfileDir(profileRoot(), dir)`（失败直接抛出，不写库）→ 插入 `accounts`（`login_status = 'pending_login'`）→ `try { const ps = await ego.listProfiles(); const hit = ps.find(p => p.id === dir); if (hit) 更新 profile_id/login_status='ready' } catch (e) { if (!(e instanceof EgoCliError)) throw e }` → 返回 `get(id)`。若更新/读取意外失败，调用 `removeProfileDir` 清理目录后重抛。
`remove`：`deleteDir` 为真时 `removeProfileDir(root, profileDir)`，再删行；默认只删行保留目录。
行 ↔ `Account` 映射写一个 `rowToAccount` 私有函数（`fields_json` ↔ `fields`）。

- [ ] **Step 4: 运行测试确认通过并提交**

Run: `npm test -- src/core/accounts/service.test.ts` → PASS。

```bash
git add src/core/accounts && git commit -m "feat: add account service creating profile directories" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 7: 档案服务（店铺、支付宝、1688、运营）

**Files:**
- Create: `src/core/records/service.ts`、`src/core/records/service.test.ts`

**Interfaces:**
- Consumes: `Db`、`transaction`、`migrate`。
- Produces:

```ts
export interface Store { id: string; name: string; storeAccountId: string; jstAccountId: string | null; enabled: boolean; note: string }
export interface AlipayAccount { id: string; name: string; kind: 'store' | 'procurement'; accountId: string; storeId: string | null }
export interface ProcurementLink { alipayAccountId: string; alipayName: string; accountId: string; account1688: { id: string; name: string }; storeIds: string[] }
export interface RecordsService {
  createStore(input: { name: string; storeAccountId: string; jstAccountId?: string | null; note?: string }): Store
  listStores(): Store[]
  createStoreAlipay(input: { storeId: string; name: string }): AlipayAccount
  createProcurement(input: { accountId: string; alipayName: string; account1688Name: string; storeIds: string[] }): ProcurementLink
  listProcurementAlipays(): ProcurementLink[]
  createOperator(name: string): { id: string; name: string }
  listOperators(): { id: string; name: string }[]
}
export function createRecordsService(db: Db, deps?: { newId?: () => string }): RecordsService
```

- [ ] **Step 1: 写失败测试**

在测试里直接插入类型为 `store` / `jst` / `procurement` 的 `accounts` 行作夹具。覆盖：建店铺成功并列出；`storeAccountId` 不是 `store` 类型账号或已被别的店铺使用 → 抛错；`jstAccountId` 不是 `jst` 类型 → 抛错；建店铺支付宝后 `accountId` 等于店铺的 `storeAccountId`，同一店铺第二次建 → 抛错；`createProcurement` 传入多个 `storeIds` 后 `listProcurementAlipays()` 返回含这些店铺的链接、1688 账号名正确，同一采购账号再建 → 抛错，某个店铺 id 不存在 → 抛错且整体回滚（无残留 alipay/1688/关联行）；运营新增与列出、重名 → 抛错。

示例断言：

```ts
const p = svc.createProcurement({ accountId: procAcc, alipayName: '采购支付宝A', account1688Name: '1688-A', storeIds: [s1.id, s2.id] })
expect(svc.listProcurementAlipays()).toEqual([{ ...p, storeIds: [s1.id, s2.id] }])
expect(svc.listProcurementAlipays()[0].account1688.name).toBe('1688-A')
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/core/records/service.test.ts` → FAIL。

- [ ] **Step 3: 实现**

错误统一用 `Error` 加清晰中文消息（不要求自定义类）。`createProcurement` 在一个 `transaction` 内依次插 `alipay_accounts(kind='procurement')`、`accounts_1688`、`procurement_account_stores`。

- [ ] **Step 4: 运行测试确认通过并提交**

Run: `npm test -- src/core/records/service.test.ts` → PASS。

```bash
git add src/core/records && git commit -m "feat: add store, alipay, 1688 and operator records service" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 8: 原始文件导入与版本化

**Files:**
- Create: `src/core/imports/rawFiles.ts`、`src/core/imports/rawFiles.test.ts`

**Interfaces:**
- Consumes: `Db`、`transaction`。
- Produces:

```ts
export interface RawFile {
  id: string; path: string; sha256: string; source: string; period: string
  ownerType: 'account' | 'store'; ownerId: string; batchId: string
  isCurrent: boolean; parseStatus: 'pending' | 'done' | 'failed'; importedAt: string
}
export function importRawFile(db: Db, input: {
  sourceFile: string; rawRoot: string; source: 'jst_order' | 'jst_refund'
  period: string; ownerType: 'account' | 'store'; ownerId: string
}, deps?: { now?: () => Date; newId?: () => string }): RawFile
```

- [ ] **Step 1: 写失败测试**

在临时目录放两个内容不同的源文件 a.xlsx、b.xlsx（内容任意文本即可）。覆盖：首次导入复制到 `rawRoot/<period>/<source>/<ownerType>-<ownerId>/` 下且 `isCurrent=true`、`parseStatus='pending'`；同内容再导返回同一 `id` 且不复制新文件、只有一个 current；导 b.xlsx 后旧行 `isCurrent=false` 且文件仍在、新行 current；重复导入 a.xlsx 时因 a 内容已被导入过（同 sha 记录存在）返回旧记录且不改变当前版本（仍为 b）；`period` 非 `YYYY-MM`（如 `2026-13`、`2026-1`）抛错；`sourceFile` 不存在抛错。

```ts
expect(() => importRawFile(db, { ...base, period: '2026-13' })).toThrow(/period/i)
const second = importRawFile(db, { ...base, sourceFile: fileB })
expect(second.isCurrent).toBe(true)
expect(listAll(db).filter((f) => f.isCurrent).map((f) => f.id)).toEqual([second.id])
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/core/imports/rawFiles.test.ts` → FAIL。

- [ ] **Step 3: 实现**

读文件字节算 `sha256`（`node:crypto`）；查同 `(source, period, owner_type, owner_id, sha256)` 记录，存在直接返回（映射后）。否则复制到 `join(rawRoot, period, source, `${ownerType}-${ownerId}`, `${Date.now()}-${basename}`)`（先 `mkdirSync(dir, { recursive: true })`、`copyFileSync`），再在事务里把同作用域 `is_current=0` 并插入新行（`batchId = newId()`）。

- [ ] **Step 4: 运行测试确认通过并提交**

Run: `npm test -- src/core/imports/rawFiles.test.ts` → PASS。

```bash
git add src/core/imports && git commit -m "feat: add versioned raw file import" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 9: 表格读取与聚水潭订单/售后解析入库

**Files:**
- Create: `src/core/imports/sheet.ts`、`src/core/imports/jstParser.ts`、`src/core/imports/importJst.ts` 及各自 `.test.ts`

**Interfaces:**
- Consumes: `Db`、`transaction`、`parseYuanToCents`、`RawFile` 表。
- Produces:

```ts
// sheet.ts
export type CellValue = string | number | null
export async function readSheetRows(filePath: string, sheetName?: string): Promise<Record<string, CellValue>[]>
// 第一行为表头（trim 后作 key，跳过空表头列），其余行转为对象；字符串 trim；Date 转 'YYYY-MM-DD HH:mm:ss'；富文本拼接；公式取 result；布尔转 'TRUE'/'FALSE'

// jstParser.ts
export interface JstColumnMapping { storeColumn: string; orderNoColumn: string; dateColumn: string; amountColumn: string; expenseColumn?: string }
export interface JstRowRecord { rowNumber: number; storeName: string; orderNo: string; bizDate: string; amountCents: number; expenseCents: number; raw: Record<string, CellValue> }
export interface JstParseResult { records: JstRowRecord[]; errors: { rowNumber: number; message: string }[] }
export function parseJstRows(rows: Record<string, CellValue>[], mapping: JstColumnMapping): JstParseResult

// importJst.ts
export interface ImportJstInput { rawFileId: string; kind: 'order' | 'refund'; rows: Record<string, CellValue>[]; mapping: JstColumnMapping }
export interface ImportJstResult { inserted: number; errors: { rowNumber: number; message: string }[] }
export function importJstRecords(db: Db, input: ImportJstInput): ImportJstResult
```

- [ ] **Step 1: 写失败测试**

`sheet.test.ts`：用 `ExcelJS.Workbook` 在临时目录生成 xlsx（表头 `店铺`, `订单编号`, `金额`，一行数据含数字与字符串），断言 `readSheetRows` 返回 `[{ '店铺': '联调店', '订单编号': 'TB001', '金额': 123.45 }]`。

`jstParser.test.ts`：

```ts
const mapping = { storeColumn: '店铺', orderNoColumn: '订单编号', dateColumn: '付款时间', amountColumn: '实付金额' }
it('parses rows and normalizes date/amount', () => {
  const r = parseJstRows([
    { 店铺: ' 联调店 ', 订单编号: 'TB001', 付款时间: '2026/11/3 10:05:00', 实付金额: '1,234.50' },
    { 店铺: '联调店', 订单编号: 'TB002', 付款时间: new Date(2026, 10, 4, 9, 0, 0), 实付金额: 20 },
    { 店铺: '联调店', 订单编号: '', 付款时间: '2026-11-05', 实付金额: '10' },
    { 店铺: '联调店', 订单编号: 'TB003', 付款时间: 'not-a-date', 实付金额: '10' },
    { 店铺: '联调店', 订单编号: 'TB004', 付款时间: '2026-11-06', 实付金额: '1.234' },
  ], mapping)
  expect(r.records.map((x) => [x.storeName, x.orderNo, x.bizDate, x.amountCents])).toEqual([
    ['联调店', 'TB001', '2026-11-03', 123450], ['联调店', 'TB002', '2026-11-04', 2000],
  ])
  expect(r.errors.map((e) => e.rowNumber)).toEqual([3, 4, 5])
})
it('reads optional expenseColumn (defaults 0)', () => {
  const r = parseJstRows([{ ...validRow, 运费: '8.00' }], { ...mapping, expenseColumn: '运费' })
  expect(r.records[0].expenseCents).toBe(800)
})
```

`importJst.test.ts`：在测试里用 `migrate` + 插入两条 `accounts`（type store）+ 对应 `stores`（名 `联调店`）+ `raw_files`（source `jst_order`，period `2026-11`）+ 对应 `jstAccountId` 等夹具，覆盖：订单导入成功插入 `jst_orders`（含 `store_id`、`expense_cents`、`raw_json`）且 `raw_files.parse_status='done'`；店铺名前后带空格能匹配；未知店铺行进 `errors`（message 含店铺名）且不插入、其它行仍插入；`kind='refund'` 写 `jst_refunds`；`rawFile.source` 与 `kind` 不符抛错；对同一 `rawFileId` 再次导入先清掉旧行再插入（不重复）。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/core/imports` → FAIL。

- [ ] **Step 3: 实现**

- 日期归一 `toBizDate(v: CellValue): string | null`：接受 `Date` 实例（用本地年月日）、Excel 序列号（数字，用 Excel 纪元 1899-12-30 换算）、字符串 `YYYY-M-D` / `YYYY/M/D` / `YYYY-MM-DD HH:mm:ss` / `YYYY/M/D HH:mm:ss`（正则取年月日并校验是真实日期），输出 `YYYY-MM-DD`。
- `parseJstRows` 逐行（`rowNumber` 从 2 开始，对应 Excel 行号）：店铺名 trim 为空、订单号为空、日期非法、金额解析失败各记一条 error 并跳过该行。
- `importJstRecords`：校验 raw_file 存在且 `source === (kind === 'order' ? 'jst_order' : 'jst_refund')`；查 `stores.name` 建 `名称→id` 映射；`parseJstRows`；未知店铺记 error；事务内 `DELETE FROM jst_orders/jst_refunds WHERE raw_file_id = ?` 后插入；最后 `UPDATE raw_files SET parse_status='done' WHERE id=?`。

- [ ] **Step 4: 运行测试确认通过并提交**

Run: `npm test -- src/core/imports` → PASS。

```bash
git add src/core/imports && git commit -m "feat: add sheet reader and jushuitan order/refund import" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 10: 对账框架（接口、注册表、运行器、异常合并）

**Files:**
- Create: `src/core/reconciliations/types.ts`、`registry.ts`、`runner.ts`、`runner.test.ts`

**Interfaces:**
- Consumes: `Db`、`transaction`、Zod、`Store`（来自 `src/core/records/service.ts`）。
- Produces:

```ts
export interface PeriodContext { period: string; db: Db; stores: Store[]; log(msg: string): void }
export interface Metric { storeId: string | null; key: string; label: string; valueCents: number; note?: string }
export interface ExceptionInput { type: string; storeId: string | null; refKey: string; amountCents: number | null; message: string }
export interface ItemResult { metrics: Metric[]; details: Record<string, string | number | null>[]; exceptions: ExceptionInput[]; inputRawFileIds?: string[] }
export interface ReconciliationItem<P = unknown> {
  id: string; name: string; paramsSchema: ZodType<P>
  run(ctx: PeriodContext, params: P): Promise<ItemResult> | ItemResult
}
export interface ReconciliationRegistry { register(item: ReconciliationItem<any>): void; get(id: string): ReconciliationItem<any>; list(): { id: string; name: string }[] }
export function createReconciliationRegistry(): ReconciliationRegistry

export function runReconciliation(db: Db, item: ReconciliationItem<any>, input: { period: string; params: unknown }, deps?: { now?: () => Date; newId?: () => string }): { runId: string; result: ItemResult }
export type Disposition = 'pending' | 'handled' | 'ignored'
export interface ExceptionRow { id: number; bizKey: string; itemId: string; period: string; type: string; storeId: string | null; refKey: string; amountCents: number | null; message: string; isOpen: boolean; disposition: Disposition; note: string; handledBy: string | null; handledAt: string | null }
export function setExceptionDisposition(db: Db, exceptionId: number, input: { disposition: Disposition; note?: string; handledBy?: string }, now?: () => Date): void
export interface LatestRun { runId: string; status: 'success' | 'failed'; startedAt: string; metrics: Metric[]; details: Record<string, string | number | null>[]; exceptions: ExceptionRow[] }
export function getLatestRun(db: Db, itemId: string, period: string): LatestRun | null
```

- [ ] **Step 1: 写失败测试**

`runner.test.ts` 用假的 `ReconciliationItem`（参数 `{ flag: z.boolean().default(true) }`，返回预置 metrics/details/exceptions）。覆盖：

```ts
it('stores metrics, details and exceptions; re-run merges by biz_key', () => {
  const item = fakeItem([exA, exB])
  const r1 = runReconciliation(db, item, { period: '2026-11', params: {} })
  const rows = getLatestRun(db, 'fake', '2026-11')!.exceptions
  setExceptionDisposition(db, rows[0].id, { disposition: 'handled', note: '已核实', handledBy: '财务小王' })
  // 第二次：exA 仍在（金额变化）、exB 消失、exC 新增
  item.next([{ ...exA, amountCents: 999 }, exC])
  runReconciliation(db, item, { period: '2026-11', params: {} })
  const after = getLatestRun(db, 'fake', '2026-11')!.exceptions
  const a = after.find((e) => e.refKey === 'A')!
  expect(a.isOpen && a.disposition === 'handled' && a.note === '已核实' && a.amountCents === 999).toBe(true)
  expect(after.find((e) => e.refKey === 'B')!.isOpen).toBe(false)
  expect(after.find((e) => e.refKey === 'C')!.disposition).toBe('pending')
  // 第三次 exB 再次出现：重新打开且 disposition 仍保留
  item.next([exA, exB])
  runReconciliation(db, item, { period: '2026-11', params: {} })
  expect(getLatestRun(db, 'fake', '2026-11')!.exceptions.find((e) => e.refKey === 'B')!.isOpen).toBe(true)
})
```

另外测：首次运行 `getLatestRun` 的 metrics 与 details 正确、status `success`；item 抛错时记录一条 `status='failed'` 的运行并重抛，且 `getLatestRun` 仍返回上一次成功的运行（`getLatestRun` 只取 `status='success'` 的最新一次）；参数非法（`{ flag: 'x' }`）抛 ZodError 且不写运行记录；`biz_key` 形如 `fake|2026-11|<type>|<storeId 或 ->|<refKey>`。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/core/reconciliations/runner.test.ts` → FAIL。

- [ ] **Step 3: 实现**

- `runReconciliation`：校验 `period` 正则 `^\d{4}-(0[1-9]|1[0-2])$`，`paramsSchema.parse(input.params)`；`stores` 从 `records` 表读；创建 run 行前先执行 item？约定：先插一条 `status='failed'` 占位不可取——直接调用 `item.run`，抛错时插入 `status='failed'` 运行行（含 error）后重抛；成功则在一个事务里插 run（`status='success'`、`details_json`、`input_raw_file_ids_json`、`finished_at`）、插 `reconciliation_results`、按 `biz_key` upsert 异常（存在则更新 `message/amount_cents/store_id/type/last_run_id` 并 `is_open=1`，保留 `disposition/note/handled_*`；不存在则插 `first_run_id=last_run_id=runId`）、把本 `item_id + period` 下 `is_open=1` 且不在本次 `biz_key` 集合中的异常置 `is_open=0`。
- `getLatestRun`：取该 `item_id + period` 最新一条 `status='success'` 的运行（没有返回 `null`）；`metrics` 来自该 run 的 `reconciliation_results`，`details` 来自 `details_json`，`exceptions` 返回该 `item_id + period` 下的**全部**异常行（含已关闭），按 `is_open DESC, id` 排序。
- `setExceptionDisposition`：更新 `disposition` 与 `handled_at`；`input.note` 提供时更新 `note`，未提供则保留原值；`input.handledBy` 提供时更新 `handled_by`。

- [ ] **Step 4: 运行测试确认通过并提交**

Run: `npm test -- src/core/reconciliations/runner.test.ts` → PASS。

```bash
git add src/core/reconciliations && git commit -m "feat: add reconciliation framework with exception merge" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 11: 首条对账项 `store-sales-expense`

**Files:**
- Create: `src/core/reconciliations/items/storeSalesExpense.ts`、`storeSalesExpense.test.ts`、`README.md`（口径说明）
- Modify: 无（注册在 Task 12 的门面里）

**Interfaces:**
- Consumes: Task 10 的 `ReconciliationItem`、`PeriodContext`、`ItemResult`。
- Produces: `storeSalesExpenseItem: ReconciliationItem<{ includeRefunds: boolean }>`，`id = 'store-sales-expense'`，`name = '每店月度销售额与支出'`。

- [ ] **Step 1: 写失败测试**

夹具：两店铺（联调店、乌琦商行），`raw_files` 中 2026-11 订单文件 current、2026-10 订单文件 current、2026-11 售后文件 current、以及一份 2026-11 订单旧版本 `is_current=0`。订单：联调店 11 月 1000.00 + 200.00（其中第二笔 expense 15.00）、旧版本 500.00（不应计入）；乌琦商行 11 月 300.00；2026-10 的 999.00 不计。售后：联调店 11 月对 TB001 退款 100.00；联调店 11 月对 TB999（无对应订单）退款 50.00；乌琦商行 11 月对 W001 退款 30.00。断言：

```ts
const ctx: PeriodContext = { period: '2026-11', db, stores, log: () => {} }
const res = storeSalesExpenseItem.run(ctx, { includeRefunds: true }) as ItemResult // 若实现为 async 则 await
const m = (storeId: string, key: string) => res.metrics.find((x) => x.storeId === storeId && x.key === key)!.valueCents
expect(m(shop1, 'sales_cents')).toBe(1000_00 + 200_00 - 100_00)      // 110000
expect(m(shop1, 'expense_cents')).toBe(15_00)
expect(m(shop1, 'net_cents')).toBe(110000 - 1500)
expect(m(shop2, 'sales_cents')).toBe(300_00 - 30_00)
expect(res.exceptions).toEqual([{ type: 'orphan_refund', storeId: shop1, refKey: `${shop1}:TB999`, amountCents: 5000, message: '售后退款未找到对应订单：TB999' }])
expect(res.details).toHaveLength(2)
expect(res.inputRawFileIds).toContain(currentOrderFileId)
expect(res.inputRawFileIds).not.toContain(oldOrderFileId)
```

再测：`includeRefunds: false` 时联调店 `sales_cents = 120000`、销售指标说明/详情中退款为 0；`run`.length 的 metrics 含三个 key 且 label 为 `销售额`、`支出`、`净额`。测试里若 `run` 是同步实现，用 `await Promise.resolve(...)` 或明确约定为 `async`：**约定 `run` 返回 `Promise<ItemResult>`**，测试统一 `await`。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/core/reconciliations/items` → FAIL。

- [ ] **Step 3: 实现**

- `paramsSchema = z.object({ includeRefunds: z.boolean().default(true) })`。
- 只读当前版本：`jst_orders o JOIN raw_files rf ON rf.id = o.raw_file_id WHERE rf.source='jst_order' AND rf.is_current=1 AND rf.period=?`；售后同理 `jst_refunds` + `rf.source='jst_refund'`。
- 对 `ctx.stores` 中每个店铺输出三条指标（`storeId` 为店铺 id）：`sales_cents`（销售额）= Σ订单 `amount_cents` −（`includeRefunds` 时 Σ退款 `amount_cents`，否则 0）；`expense_cents`（支出）= Σ订单 `expense_cents`；`net_cents`（净额）= 销售额 − 支出。
- `details` 每店一行，字段固定为 `{ storeId, storeName, orderCount, orderSalesCents, refundCount, refundCents, expenseCents, salesCents, netCents }`。
- 异常：同一店铺内售后 `order_no` 在本次订单集合中找不到对应订单 → `orphan_refund`（如上测试）。同一 `(storeId, orderNo)` 多条退款合并成一条异常，`amountCents` 为合计、`refKey` 仍为 `${storeId}:${orderNo}`。
- `inputRawFileIds`：本次读取到的全部 current 原始文件 id（订单 + 售后，`includeRefunds=false` 时不含售后）。
- `README.md`：写明以上口径为当前默认假设（订单金额列、支出列、退款扣减），待真实样本确认后调整，参数在界面暴露。

- [ ] **Step 4: 运行测试确认通过并提交**

Run: `npm test -- src/core/reconciliations/items` → PASS。

```bash
git add src/core/reconciliations/items && git commit -m "feat: add store sales and expense reconciliation item" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 12: 应用门面、IPC、preload 与共享 API 类型

**Files:**
- Create: `src/core/app.ts`、`src/core/app.test.ts`
- Create: `src/shared/api.ts`
- Modify: `src/main/index.ts`、`src/preload/index.ts`

**Interfaces:**
- Consumes: Task 3~11 全部模块。
- Produces:

```ts
// src/core/app.ts
export interface WorkbenchApp {
  settings: { getProfileRoot(): string; setProfileRoot(path: string): void }
  accountTypes: { list(): AccountTypeDef[] }
  accounts: AccountService
  records: RecordsService
  imports: {
    importJstFile(input: { filePath: string; kind: 'order' | 'refund'; period: string; jstAccountId: string; mapping: JstColumnMapping }): Promise<{ rawFile: RawFile; inserted: number; errors: { rowNumber: number; message: string }[] }>
  }
  reconciliations: {
    list(): { id: string; name: string }[]
    run(input: { itemId: string; period: string; params: unknown }): { runId: string }
    latest(itemId: string, period: string): LatestRun | null
  }
  exceptions: { setDisposition(id: number, input: { disposition: Disposition; note?: string; handledBy?: string }): void }
  dataDir(): string
  close(): void
}
export function createWorkbenchApp(options: {
  dataDir: string; defaultProfileRoot: string; ego?: EgoCli; now?: () => Date; newId?: () => string
}): WorkbenchApp
// 打开 dataDir/data.db 并 migrate；rawRoot = dataDir/raw；profileRoot 优先取 settings 表 'profile_root'，无则用 defaultProfileRoot 并写入；注册 storeSalesExpenseItem；accountTypes.list 来自注册表
// importJstFile：校验 jstAccountId 是 type 'jst' 的账号；importRawFile(source = kind==='order'?'jst_order':'jst_refund', ownerType 'account', ownerId jstAccountId)；readSheetRows(input.filePath)；importJstRecords；失败时把 raw_files.parse_status 置 'failed' 后重抛

// src/shared/api.ts —— 渲染进程通过 window.workbench 调用的完全同构 API（全部返回 Promise，数据为可结构化克隆的纯对象）
export interface WorkbenchApi {
  settings: { getProfileRoot(): Promise<string>; setProfileRoot(p: string): Promise<void> }
  accountTypes: { list(): Promise<AccountTypeDef[]> }
  accounts: {
    list(includeArchived?: boolean): Promise<Account[]>
    create(input: { type: string; name: string; fields?: Record<string, string> }): Promise<Account>
    rename(id: string, name: string): Promise<void>
    archive(id: string): Promise<void>
    remove(id: string, opts?: { deleteDir?: boolean }): Promise<void>
    openEnv(id: string): Promise<void>            // 仅主进程实现：shell.openPath(profileRoot/profileDir)
  }
  records: {
    listStores(): Promise<Store[]>; createStore(input: Parameters<RecordsService['createStore']>[0]): Promise<Store>
    createStoreAlipay(input: { storeId: string; name: string }): Promise<AlipayAccount>
    listProcurementAlipays(): Promise<ProcurementLink[]>; createProcurement(input: Parameters<RecordsService['createProcurement']>[0]): Promise<ProcurementLink>
    listOperators(): Promise<{ id: string; name: string }[]>; createOperator(name: string): Promise<{ id: string; name: string }>
  }
  imports: {
    pickFile(): Promise<string | null>            // 仅主进程实现：dialog.showOpenDialog 过滤 xlsx/xls/csv，取消返回 null
    importJstFile(input: Parameters<WorkbenchApp['imports']['importJstFile']>[0]): Promise<Awaited<ReturnType<WorkbenchApp['imports']['importJstFile']>>>
  }
  reconciliations: {
    list(): Promise<{ id: string; name: string }[]>
    run(input: { itemId: string; period: string; params: unknown }): Promise<{ runId: string }>
    latest(itemId: string, period: string): Promise<LatestRun | null>
  }
  exceptions: { setDisposition(id: number, input: { disposition: Disposition; note?: string; handledBy?: string }): Promise<void> }
}
```

- [ ] **Step 1: 写失败测试 `src/core/app.test.ts`**

用临时 `dataDir`、临时 `defaultProfileRoot`、假 `EgoCli`、固定 `newId`。覆盖：`settings.getProfileRoot()` 初始等于 `defaultProfileRoot` 且 `setProfileRoot(other)` 后重新 `createWorkbenchApp` 仍返回 `other`；在 app 上建 jst 账号 + store 账号 → `records.createStore` → 用 ExcelJS 生成订单 xlsx → `imports.importJstFile` 成功返回 `inserted: 1`（文件会被复制到 `dataDir/raw/...`）→ `reconciliations.run({ itemId: 'store-sales-expense', period: '2026-11', params: {} })` → `latest` 中该店 `sales_cents` 等于订单金额；`reconciliations.list()` 含 `store-sales-expense`；`exceptions.setDisposition` 可调用；`jstAccountId` 传成 store 类型账号时 `importJstFile` reject；解析失败时 raw_file `parse_status` 为 `failed`。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/core/app.test.ts` → FAIL。

- [ ] **Step 3: 实现门面与 IPC**

`createWorkbenchApp` 按 Interfaces 组装各服务。`src/main/ipc.ts`（新文件，放 `registerIpc(ipcMain, app: WorkbenchApp, extras: { openPath(p: string): Promise<void>; pickFile(): Promise<string | null> })`），所有通道以 `wb:` 开头，每个通道 `ipcMain.handle('wb:<domain>:<method>', (_e, ...args) => ...)`，直接转发到 app 或 extras；`openEnv(id)` 取账号 `profile_dir` 拼 `profileRoot` 调 `openPath`。`src/main/index.ts` 用 `app.getPath('userData')` 作 `dataDir`、`join(process.env.LOCALAPPDATA!, 'Citro Labs', 'ego lite', 'User Data')` 作 `defaultProfileRoot`，创建 `WorkbenchApp` 并调用 `registerIpc`（`openPath` 用 `shell.openPath`，`pickFile` 用 `dialog.showOpenDialog`）。`src/preload/index.ts` 用 `contextBridge.exposeInMainWorld('workbench', ...)` 暴露与 `WorkbenchApi` 同形的对象（每个方法 `ipcRenderer.invoke('wb:...', ...)`）。

- [ ] **Step 4: 运行测试确认通过并提交**

Run: `npm test -- src/core/app.test.ts` → PASS。Run: `npm run typecheck` → 0 错误。

```bash
git add src/core/app.ts src/core/app.test.ts src/shared src/main src/preload && git commit -m "feat: add workbench facade, ipc bridge and preload api" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 13: 渲染层外壳与“账号与环境”页

**Files:**
- Create: `src/renderer/src/env.d.ts`、`src/renderer/src/pages/AccountsPage.tsx`、`src/renderer/src/pages/AccountsPage.test.tsx`
- Modify: `src/renderer/src/App.tsx`、`src/renderer/src/main.tsx`

**Interfaces:**
- Consumes: `src/shared/api.ts` 的 `WorkbenchApi`（运行时通过 `window.workbench` 访问，仅用 `accountTypes.list`、`accounts.list/create/rename/archive/remove/openEnv`、`settings.getProfileRoot/setProfileRoot`）。
- Produces: `App`（顶部标签：账号与环境 / 档案 / 导入 / 对账，非默认页暂为占位 `<div>开发中</div>`）；`AccountsPage` 默认导出组件。

- [ ] **Step 1: 写失败测试 `AccountsPage.test.tsx`**

```tsx
// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import AccountsPage from './AccountsPage'

const accounts = [{ id: 'a1', type: 'jst', name: '聚水潭一号', fields: {}, profileDir: 'jst-acct-a1a2a3', profileId: null, loginStatus: 'pending_login', lastUsedAt: null, archivedAt: null, createdAt: '2026-12-17T00:00:00.000Z' }]
afterEach(() => { vi.restoreAllMocks() })

it('lists accounts and creates a new one', async () => {
  const create = vi.fn().mockResolvedValue({ ...accounts[0], id: 'a2', type: 'store', name: '新店铺', profileDir: 'store-xin-a2a2a2' })
  const list = vi.fn().mockResolvedValueOnce(accounts).mockResolvedValueOnce([...accounts, { ...accounts[0], id: 'a2', type: 'store', name: '新店铺', profileDir: 'store-xin-a2a2a2' }])
  ;(window as any).workbench = {
    accountTypes: { list: vi.fn().mockResolvedValue([{ type: 'jst', label: '聚水潭账号', profilePrefix: 'jst', fields: [] }, { type: 'store', label: '店铺', profilePrefix: 'store', fields: [] }]) },
    accounts: { list, create, openEnv: vi.fn(), rename: vi.fn(), archive: vi.fn(), remove: vi.fn() },
    settings: { getProfileRoot: vi.fn().mockResolvedValue('D:/EGO'), setProfileRoot: vi.fn() },
  }
  render(<AccountsPage />)
  expect(await screen.findByText('聚水潭一号')).toBeInTheDocument()
  expect(screen.getByText('待登录')).toBeInTheDocument()
  expect(screen.getByText('D:/EGO')).toBeInTheDocument()
  await userEvent.selectOptions(screen.getByLabelText('账号类型'), 'store')
  await userEvent.type(screen.getByLabelText('名称'), '新店铺')
  await userEvent.click(screen.getByRole('button', { name: '新增' }))
  await waitFor(() => expect(create).toHaveBeenCalledWith({ type: 'store', name: '新店铺', fields: {} }))
  expect(await screen.findByText('新店铺')).toBeInTheDocument()
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/renderer` → FAIL。

- [ ] **Step 3: 实现页面**

`env.d.ts` 声明 `interface Window { workbench: WorkbenchApi }`。`AccountsPage`：挂载时并行取 `settings.getProfileRoot()`、`accountTypes.list()`、`accounts.list(true)`；顶部显示环境根目录；新增表单（`<label>账号类型` 下拉、`<label>名称` 输入、按钮“新增”，提交后重新拉取列表）；列表按账号类型分组，每行显示名称、`profileDir`、登录状态中文（`pending_login`→待登录、`ready`→已就绪、`expired`→登录失效）、按钮“打开环境”（调 `openEnv(id)`）。`App.tsx` 提供四个标签按钮切换页面。

- [ ] **Step 4: 运行测试确认通过并提交**

Run: `npm test -- src/renderer` → PASS。Run: `npm run typecheck` → 0 错误。

```bash
git add src/renderer && git commit -m "feat: add app shell and accounts environments page" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 14: “档案”“导入”“对账”三页

**Files:**
- Create: `src/renderer/src/pages/RecordsPage.tsx`、`ImportPage.tsx`、`ReconciliationPage.tsx`、`ReconciliationPage.test.tsx`
- Modify: `src/renderer/src/App.tsx`

**Interfaces:**
- Consumes: `window.workbench` 的 `records.*`、`imports.*`、`reconciliations.*`、`exceptions.setDisposition`、`accounts.list`、`accountTypes.list`。
- Produces: 三个默认导出组件，接入 `App.tsx` 的标签切换。

- [ ] **Step 1: 写失败测试 `ReconciliationPage.test.tsx`**

用与 Task 13 相同的 `window.workbench` 打桩方式：`reconciliations.list` 返回 `[{ id: 'store-sales-expense', name: '每店月度销售额与支出' }]`；`latest` 返回一次运行，含 metric `{ storeId: 's1', key: 'sales_cents', label: '销售额', valueCents: 110000 }`、一条异常 `{ id: 7, bizKey: 'k', itemId: 'store-sales-expense', period: '2026-11', type: 'orphan_refund', storeId: 's1', refKey: 's1:TB999', amountCents: 5000, message: '售后退款未找到对应订单：TB999', isOpen: true, disposition: 'pending', note: '', handledBy: null, handledAt: null }`；`run` 返回 `{ runId: 'r1' }`；`exceptions.setDisposition` 返回 undefined。断言：渲染后显示指标值 `¥1100.00`（用 `formatCents` 加 `¥` 前缀）和异常文案；填写账期后点“运行”会以 `{ itemId: 'store-sales-expense', period, params: { includeRefunds: true } }` 调用 `run`；点异常的“已处理”按钮会调用 `setDisposition(7, { disposition: 'handled' })`。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- src/renderer` → FAIL。

- [ ] **Step 3: 实现三页**

- `RecordsPage`：三个区块——店铺（表格 + 新建表单：名称、店铺账号下拉[类型 store]、所属聚水潭账号下拉[类型 jst，可空]、按钮“新建店铺”；每行有“创建店铺支付宝”按钮及输入框调 `createStoreAlipay`）；采购（新建表单：采购账号下拉[类型 procurement]、采购支付宝名称、1688 账号名、共用店铺多选框 → `createProcurement`；列表展示每个采购的店铺名）；运营（输入 + 新增、列表）。
- `ImportPage`：表单——聚水潭账号下拉（类型 jst）、报表类型（订单明细 `order` / 售后明细 `refund`）、账期输入（默认上个月 `YYYY-MM`）、文件路径输入 + “选择文件”按钮（`imports.pickFile()`）、列映射输入（店铺列、订单号列、日期列、金额列、支出列[可空]）、按钮“导入并解析”；结果区显示 `inserted` 与 `errors` 列表。
- `ReconciliationPage`：挂载取 `reconciliations.list()`；账期输入默认上个月；对账项下拉；复选框“扣减售后退款”（`includeRefunds`，默认勾选）；按钮“运行”调用 `run` 后调用 `latest` 刷新；结果区：按指标 key 分组、每行显示 `label` 与 `¥${formatCents(valueCents)}`（`storeId` 映射为店铺名，取不到则显示 id），详情表；异常列表显示 `message`、金额、状态，每行按钮“已处理”“已忽略”“待处理”调用 `exceptions.setDisposition(id, { disposition })` 后刷新。
- 默认账期用 `new Date()` 的上一个月格式化为 `YYYY-MM`（放在 `src/renderer/src/utils.ts` 的 `lastMonth(now?: Date): string`，供两页共用），并写 `src/renderer/src/utils.test.ts` 断言 `lastMonth(new Date(2026, 0, 15)) === '2025-12'`、`lastMonth(new Date(2026, 2, 31)) === '2026-02'`。

- [ ] **Step 4: 运行测试确认通过并提交**

Run: `npm test` → 全部 PASS。Run: `npm run typecheck` → 0 错误。Run: `npm run build` → 退出码 0。

```bash
git add src/renderer && git commit -m "feat: add records, import and reconciliation pages" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 15: 使用说明与人工验收

**Files:**
- Create: `README.md`

**Interfaces:**
- Consumes: 全部已完成模块
- Produces: 仓库说明文档

- [ ] **Step 1: 写 `README.md`**

内容：环境要求（Windows 10+、Node 24、已安装 `ego-browser`）、安装与启动（`npm install`、`npm run dev`）、测试（`npm test`）、构建（`npm run build`）、M1 已实现功能与操作步骤（新增账号 → 打开环境登录 → 建店铺档案 → 导入聚水潭报表 → 运行对账项）、口径尚待样本确认事项（指向 `src/core/reconciliations/items/README.md`）、尚未实现（自动采集引擎、支付宝/采购核对、Excel 导出，见设计文档第 6 节）。

- [ ] **Step 2: 最终验证**

Run: `npm test` → 全部 PASS。Run: `npm run typecheck` → 0 错误。Run: `npm run build` → 退出码 0。人工：`npm run dev` 启动后能看到窗口、四个标签可切换；“新增”一个聚水潭账号后，设置的根目录下出现 `jst-acct-xxxxxx` 文件夹（此步依赖本机 EGO，若 `profiles()` 未识别新目录，记录现象供后续验证）。

- [ ] **Step 3: 提交**

```bash
git add README.md && git commit -m "docs: add M1 readme and usage notes" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```
