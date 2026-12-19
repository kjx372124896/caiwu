import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { runMigrations } from './migrations'
import { createTestPgDb } from './testDb'

let ctx: Awaited<ReturnType<typeof createTestPgDb>>
beforeAll(async () => { ctx = await createTestPgDb() })
afterAll(async () => { await ctx.cleanup() })

describe('server migrations', () => {
  it('creates Chinese tables, columns and records migration version', async () => {
    await runMigrations(ctx.db)
    const tables = await ctx.db.queryRows<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = $1`,
      [ctx.schema],
    )
    expect(tables.map((t) => t.table_name)).toEqual(
      expect.arrayContaining(['数据库迁移记录', '用户', '登录会话', '原始文件', '采集数据表', '采集数据表列', '支付宝账单账号映射']),
    )
    const cols = await ctx.db.queryRows<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = '用户'`,
      [ctx.schema],
    )
    expect(cols.map((c) => c.column_name)).toEqual(
      expect.arrayContaining(['编号', '用户名', '显示名称', '密码哈希', '是否停用', '创建时间', '更新时间']),
    )
    const versions = await ctx.db.queryRows<{ 版本: number }>(`SELECT "版本" FROM "数据库迁移记录" ORDER BY "版本"`)
    expect(versions.map((r) => Number(r.版本))).toEqual([1, 2, 3])
    await runMigrations(ctx.db)
    const again = await ctx.db.queryRows<{ 版本: number }>(`SELECT "版本" FROM "数据库迁移记录"`)
    expect(again).toHaveLength(3)
  })
})
