import { mkdirSync } from 'node:fs'
import { createServer } from './app'
import { createAuthService } from './auth/auth'
import { loadEnvFile, loadServerConfig } from './config'
import { runMigrations } from './db/migrations'
import { createPgDb, createPgPool, ensureSchema } from './db/pgDb'

loadEnvFile()

async function main(): Promise<void> {
  const { host, port, databaseUrl, dataDir, sessionTtlDays: ttlDays, adminUsername, adminPassword } =
    loadServerConfig()
  mkdirSync(dataDir, { recursive: true })

  await ensureSchema(databaseUrl, '工作台')
  const pool = createPgPool(databaseUrl)
  const db = createPgDb(pool)
  await runMigrations(db)

  const auth = createAuthService(db, { sessionTtlDays: ttlDays })
  const count = await db.queryRows<{ n: string | number }>(`SELECT COUNT(*) AS n FROM "用户"`)
  if (Number(count[0]?.n ?? 0) === 0) {
    if (!adminUsername || !adminPassword) {
      throw new Error(
        '首次启动需在 .env 中设置 WB_ADMIN_USERNAME 和 WB_ADMIN_PASSWORD，或运行 npm run server:user -- create ...',
      )
    }
    await auth.ensureAdmin(adminUsername, adminPassword)
  }

  const app = createServer({ db, dataDir, sessionTtlDays: ttlDays })
  await app.listen({ host, port })
  console.log(`服务端已启动：http://${host}:${port}`)
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
})
