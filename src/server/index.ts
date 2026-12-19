import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { createServer } from './app'
import { createAuthService } from './auth/auth'
import { runMigrations } from './db/migrations'
import { createPgDb, createPgPool, ensureSchema } from './db/pgDb'

async function main(): Promise<void> {
  const host = process.env.WB_SERVER_HOST ?? '0.0.0.0'
  const port = Number(process.env.WB_SERVER_PORT ?? '4321')
  const databaseUrl = process.env.WB_DATABASE_URL
  if (!databaseUrl) throw new Error('缺少环境变量 WB_DATABASE_URL')
  if (!Number.isFinite(port) || port <= 0) throw new Error(`无效的 WB_SERVER_PORT：${process.env.WB_SERVER_PORT}`)
  const dataDir = resolve(process.env.WB_DATA_DIR ?? './data')
  mkdirSync(dataDir, { recursive: true })
  const ttlDays = process.env.WB_SESSION_TTL_DAYS ? Number(process.env.WB_SESSION_TTL_DAYS) : undefined

  await ensureSchema(databaseUrl, '工作台')
  const pool = createPgPool(databaseUrl)
  const db = createPgDb(pool)
  await runMigrations(db)

  const auth = createAuthService(db, { sessionTtlDays: ttlDays })
  const count = await db.queryRows<{ n: string | number }>(`SELECT COUNT(*) AS n FROM "用户"`)
  if (Number(count[0]?.n ?? 0) === 0) {
    const username = process.env.WB_ADMIN_USERNAME
    const password = process.env.WB_ADMIN_PASSWORD
    if (!username || !password) {
      throw new Error(
        '首次启动需设置 WB_ADMIN_USERNAME 和 WB_ADMIN_PASSWORD，或运行 npm run server:user -- create ...',
      )
    }
    await auth.ensureAdmin(username, password)
  }

  const app = createServer({ db, dataDir, sessionTtlDays: ttlDays })
  await app.listen({ host, port })
  console.log(`服务端已启动：http://${host}:${port}`)
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
})
