import { randomUUID } from 'node:crypto'
import { Client, Pool } from 'pg'
import { createPgDb, createPgPool, ensureSchema, quoteIdent, type PgDb } from './pgDb'
import { runMigrations } from './migrations'

const DEFAULT_TEST_URL = 'postgres://workbench:workbench@localhost:5433/workbench_test'

function databaseUrlFromMaintenance(url: URL, database: string): string {
  const copy = new URL(url.toString())
  copy.pathname = '/' + database
  return copy.toString()
}

export async function createTestPgDb(): Promise<{
  db: PgDb
  schema: string
  cleanup(): Promise<void>
}> {
  const url = new URL(process.env.WB_TEST_DATABASE_URL ?? DEFAULT_TEST_URL)
  const dbName = decodeURIComponent(url.pathname.replace(/^\//, '')) || 'workbench_test'
  const maintenanceUrl = databaseUrlFromMaintenance(url, 'postgres')

  const maintenance = new Client({ connectionString: maintenanceUrl })
  await maintenance.connect()
  try {
    try {
      await maintenance.query(`CREATE DATABASE ${quoteIdent(dbName)}`)
    } catch (err) {
      const code = (err as { code?: string }).code
      if (code !== '42P04') throw err
    }
  } finally {
    await maintenance.end()
  }

  const schema = 'test_' + randomUUID().replace(/-/g, '').slice(0, 12)
  const admin = new Client({ connectionString: url.toString() })
  await admin.connect()
  try {
    await admin.query(`CREATE SCHEMA ${quoteIdent(schema)}`)
  } finally {
    await admin.end()
  }

  const pool: Pool = createPgPool(url.toString(), schema)
  const db = createPgDb(pool)
  await runMigrations(db)

  return {
    db,
    schema,
    cleanup: async () => {
      try {
        const drop = new Client({ connectionString: url.toString() })
        await drop.connect()
        try {
          await drop.query(`DROP SCHEMA IF EXISTS ${quoteIdent(schema)} CASCADE`)
        } finally {
          await drop.end()
        }
      } finally {
        await pool.end()
      }
    },
  }
}

export { ensureSchema }
