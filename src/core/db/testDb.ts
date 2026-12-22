import { type Db, migrate, openDatabase } from './database'

export function createTestDb(): { db: Db; close: () => void } {
  const db = openDatabase(':memory:')
  migrate(db)
  return { db, close: () => db.close() }
}
