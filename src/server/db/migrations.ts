import type { PgDb } from './pgDb'

export interface ServerMigration {
  version: number
  name: string
  sql: string
}

export const MIGRATIONS: ServerMigration[] = [
  {
    version: 1,
    name: '中文基线',
    sql: `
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
`,
  },
  {
    version: 2,
    name: '动态表索引',
    sql: `
DO $$
BEGIN
  IF to_regclass('"聚水潭订单明细"') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS "聚水潭订单明细_原始文件编号_idx" ON "聚水潭订单明细" ("原始文件编号");
    CREATE INDEX IF NOT EXISTS "聚水潭订单明细_账期_idx" ON "聚水潭订单明细" ("账期");
  END IF;
  IF to_regclass('"阿里巴巴订单明细"') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS "阿里巴巴订单明细_原始文件编号_idx" ON "阿里巴巴订单明细" ("原始文件编号");
    CREATE INDEX IF NOT EXISTS "阿里巴巴订单明细_账期_idx" ON "阿里巴巴订单明细" ("账期");
  END IF;
END $$;
`,
  },
  {
    version: 3,
    name: '支付宝账单账号映射',
    sql: `
CREATE TABLE "支付宝账单账号映射" (
  "数据集编号" text NOT NULL,
  "账号编号" text NOT NULL,
  "账号名称" text NOT NULL,
  "更新时间" timestamptz NOT NULL,
  PRIMARY KEY ("数据集编号","账号编号")
);
`,
  },
]

export async function runMigrations(db: PgDb): Promise<void> {
  await db.query(`
    CREATE TABLE IF NOT EXISTS "数据库迁移记录" (
      "版本" integer PRIMARY KEY,
      "名称" text NOT NULL,
      "应用时间" timestamptz NOT NULL
    )
  `)
  const row = await db.queryRows<{ version: number | string | null }>(
    `SELECT COALESCE(MAX("版本"), 0) AS version FROM "数据库迁移记录"`,
  )
  const current = Number(row[0]?.version ?? 0)
  const pending = MIGRATIONS.filter((m) => m.version > current).sort((a, b) => a.version - b.version)
  for (const migration of pending) {
    await db.withTransaction(async (tx) => {
      if (migration.sql.trim()) await tx.query(migration.sql)
      await tx.query(
        `INSERT INTO "数据库迁移记录" ("版本", "名称", "应用时间") VALUES ($1, $2, $3)`,
        [migration.version, migration.name, new Date().toISOString()],
      )
    })
  }
}
