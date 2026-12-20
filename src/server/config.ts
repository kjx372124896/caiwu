import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

export const DEFAULT_TEST_DATABASE_URL = 'postgres://workbench:workbench@localhost:5433/workbench_test'

export interface ServerConfig {
  host: string
  port: number
  databaseUrl: string
  dataDir: string
  sessionTtlDays?: number
  adminUsername?: string
  adminPassword?: string
}

/** 读取当前工作目录下的 .env；文件不存在时跳过，已有的系统环境变量优先。 */
export function loadEnvFile(path: string = resolve(process.cwd(), '.env')): void {
  if (!existsSync(path)) return
  process.loadEnvFile(path)
}

function parsePositiveNumber(name: string, raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) throw new Error(`无效的 ${name}：${raw}`)
  return value
}

export function requireDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const databaseUrl = env.WB_DATABASE_URL
  if (!databaseUrl) throw new Error('缺少环境变量 WB_DATABASE_URL（请在 .env 中配置，参考 .env.example）')
  return databaseUrl
}

export function loadServerConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const databaseUrl = requireDatabaseUrl(env)
  const port = parsePositiveNumber('WB_SERVER_PORT', env.WB_SERVER_PORT ?? '4321') as number
  const sessionTtlDays = parsePositiveNumber('WB_SESSION_TTL_DAYS', env.WB_SESSION_TTL_DAYS)
  return {
    host: env.WB_SERVER_HOST || '0.0.0.0',
    port,
    databaseUrl,
    dataDir: resolve(env.WB_DATA_DIR || './data'),
    sessionTtlDays,
    adminUsername: env.WB_ADMIN_USERNAME || undefined,
    adminPassword: env.WB_ADMIN_PASSWORD || undefined,
  }
}

export function testDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return env.WB_TEST_DATABASE_URL || DEFAULT_TEST_DATABASE_URL
}
