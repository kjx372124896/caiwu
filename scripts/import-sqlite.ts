import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { runMigrations } from '../src/server/db/migrations'
import { createPgDb, createPgPool, ensureSchema } from '../src/server/db/pgDb'
import { importLegacySqlite } from '../src/server/import/importSqlite'

const USAGE =
  '用法：tsx scripts/import-sqlite.ts --sqlite <path> --raw-dir <path> --database-url <url> --data-dir <path>'

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (!arg.startsWith('--')) throw new Error(`未知参数：${arg}`)
    const value = argv[index + 1]
    if (value === undefined || value.startsWith('--')) throw new Error(`参数缺少值：${arg}`)
    out[arg.slice(2)] = value
    index += 1
  }
  return out
}

async function main(): Promise<void> {
  let args: Record<string, string>
  try {
    args = parseArgs(process.argv.slice(2))
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    console.error(USAGE)
    process.exit(1)
  }
  const sqlitePath = args.sqlite
  const rawDir = args['raw-dir']
  const databaseUrl = args['database-url']
  const dataDirArg = args['data-dir']
  if (!sqlitePath || !rawDir || !databaseUrl || !dataDirArg) {
    console.error(USAGE)
    process.exit(1)
  }
  const dataDir = resolve(dataDirArg)
  mkdirSync(dataDir, { recursive: true })

  await ensureSchema(databaseUrl, '工作台')
  const pool = createPgPool(databaseUrl)
  try {
    const db = createPgDb(pool)
    await runMigrations(db)
    const summary = await importLegacySqlite({
      sqlitePath: resolve(sqlitePath),
      rawDir: resolve(rawDir),
      dataDir,
      db,
    })
    console.log(
      `导入完成：原始文件 ${summary.rawFiles} 条，数据表 ${summary.tables.length > 0 ? summary.tables.join('、') : '无'}，数据行 ${summary.rows} 条`,
    )
  } finally {
    await pool.end()
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
})
