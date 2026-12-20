import { randomUUID } from 'node:crypto'
import { hashPassword } from '../auth/password'
import { loadEnvFile, requireDatabaseUrl } from '../config'
import { runMigrations } from '../db/migrations'
import { createPgDb, createPgPool, ensureSchema } from '../db/pgDb'

loadEnvFile()

function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name)
  if (index === -1) return undefined
  return args[index + 1]
}

function requireFlag(args: string[], name: string): string {
  const value = flag(args, name)
  if (!value) throw new Error(`缺少参数 ${name}`)
  return value
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2)
  if (!command) {
    throw new Error(
      '用法：npm run server:user -- <create|disable|enable|reset-password|rename> --username <用户名> [--password <密码>] [--display-name <显示名称>] [--new-name <新显示名称>]',
    )
  }
  const databaseUrl = requireDatabaseUrl()
  await ensureSchema(databaseUrl, '工作台')
  const pool = createPgPool(databaseUrl)
  const db = createPgDb(pool)
  try {
    await runMigrations(db)
    const username = requireFlag(args, '--username')
    const ts = new Date().toISOString()
    if (command === 'create') {
      const password = requireFlag(args, '--password')
      const displayName = flag(args, '--display-name') ?? username
      await db.query(
        `INSERT INTO "用户" ("编号","用户名","显示名称","密码哈希","是否停用","创建时间","更新时间")
         VALUES ($1,$2,$3,$4,false,$5,$5)`,
        [randomUUID(), username, displayName, await hashPassword(password), ts],
      )
      console.log(`已创建用户：${username}`)
    } else if (command === 'disable' || command === 'enable') {
      const res = await db.query(
        `UPDATE "用户" SET "是否停用" = $1, "更新时间" = $2 WHERE "用户名" = $3`,
        [command === 'disable', ts, username],
      )
      if (!res.rowCount) throw new Error(`用户不存在：${username}`)
      console.log(`已${command === 'disable' ? '停用' : '启用'}用户：${username}`)
    } else if (command === 'reset-password') {
      const password = requireFlag(args, '--password')
      const res = await db.query(
        `UPDATE "用户" SET "密码哈希" = $1, "更新时间" = $2 WHERE "用户名" = $3`,
        [await hashPassword(password), ts, username],
      )
      if (!res.rowCount) throw new Error(`用户不存在：${username}`)
      console.log(`已重置密码：${username}`)
    } else if (command === 'rename') {
      const newName = requireFlag(args, '--new-name')
      const res = await db.query(
        `UPDATE "用户" SET "显示名称" = $1, "更新时间" = $2 WHERE "用户名" = $3`,
        [newName, ts, username],
      )
      if (!res.rowCount) throw new Error(`用户不存在：${username}`)
      console.log(`已更新显示名称：${username} → ${newName}`)
    } else {
      throw new Error(`未知命令：${command}`)
    }
  } finally {
    await pool.end()
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
})
