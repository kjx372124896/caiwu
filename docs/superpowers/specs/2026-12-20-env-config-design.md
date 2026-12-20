# 环境变量统一由 .env 文件控制 设计

日期：2026-12-20

## 意图

服务端、用户管理 CLI、数据库测试原先各自直接读取 `process.env.WB_*`，启动前需手工设置环境变量。
整改后所有配置变量集中在根目录 `.env` 文件中，代码通过唯一的配置模块读取，不再散落 `process.env`。

## 范围

- 纳入：`WB_SERVER_HOST`、`WB_SERVER_PORT`、`WB_DATABASE_URL`、`WB_DATA_DIR`、`WB_SESSION_TTL_DAYS`、
  `WB_ADMIN_USERNAME`、`WB_ADMIN_PASSWORD`、`WB_TEST_DATABASE_URL`。
- 不纳入：electron-vite 自动注入的 `ELECTRON_RENDERER_URL`、系统变量 `ProgramFiles` / `LOCALAPPDATA` 等；
  桌面端服务端地址仍保存在本机 `config.json`。

## 方案

- 根目录提交 `.env.example`（全部变量、开发默认值、说明）；本地 `.env` 由它复制而来，列入 `.gitignore`。
- 新增 `src/server/config.ts`：
  - `loadEnvFile()`：使用 Node 内置 `process.loadEnvFile()` 读取当前工作目录 `.env`，文件不存在时跳过；
    已存在的系统环境变量优先于文件内容。
  - `loadServerConfig()`：解析并校验服务端配置，集中默认值与错误信息。
  - `requireDatabaseUrl()`：CLI 使用的数据库连接串读取。
  - `testDatabaseUrl()`：测试库连接串读取，保留原默认值。
- `src/server/index.ts`、`src/server/cli/user.ts` 启动时先调用 `loadEnvFile()`；
  `vitest.config.ts` 通过 `setupFiles`（`src/test/setupEnv.ts`）让测试同样自动加载 `.env`。
- 更新 `README.md` 的启动步骤与环境变量说明。

## 取舍

- 不使用 `--env-file` 脚本参数或新增 `dotenv` 依赖：内置 `process.loadEnvFile()` 零依赖，且对
  `tsx`、`vitest`、直接运行入口都一致生效。
