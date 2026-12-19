import type { Db } from '../db/database'
import type { StatisticsRegistry } from './registry'
import type { StatItem } from './types'

export interface StatBinding {
  itemId: string
  storeCategoryId: string | null
  enabled: boolean
  params: Record<string, unknown>
}

export interface StatisticsBindings {
  /** 每个注册项一条；无行时使用默认值。 */
  list(): StatBinding[]
  save(
    itemId: string,
    input: { storeCategoryId: string | null; enabled: boolean; params: Record<string, unknown> },
  ): StatBinding
}

const STORE_CATEGORY_NAME = '店铺账号'

interface BindingRow {
  stat_item_id: string
  store_category_id: string | null
  enabled: number
  params_json: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function defaultParams(item: StatItem<any>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const field of item.paramFields) out[field.key] = field.default
  return out
}

function parseJsonObject(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text)
    return isRecord(value) ? value : {}
  } catch {
    return {}
  }
}

function normalizeParams(item: StatItem<any>, raw: unknown): Record<string, unknown> {
  if (!isRecord(raw)) return defaultParams(item)
  const parsed = item.paramsSchema.safeParse(raw)
  if (parsed.success && isRecord(parsed.data)) return parsed.data
  return { ...raw }
}

export function createStatisticsBindings(
  db: Db,
  registry: StatisticsRegistry,
  deps?: { now?: () => Date },
): StatisticsBindings {
  const now = deps?.now ?? (() => new Date())

  const defaultStoreCategoryId = (): string | null => {
    const row = db
      .prepare('SELECT id FROM account_categories WHERE name = ?')
      .get(STORE_CATEGORY_NAME) as { id: string } | undefined
    return row ? row.id : null
  }

  const readBinding = (item: StatItem<any>): StatBinding => {
    const row = db
      .prepare(
        'SELECT stat_item_id, store_category_id, enabled, params_json FROM stat_bindings WHERE stat_item_id = ?',
      )
      .get(item.id) as BindingRow | undefined
    if (!row) {
      return {
        itemId: item.id,
        storeCategoryId: defaultStoreCategoryId(),
        enabled: true,
        params: defaultParams(item),
      }
    }
    return {
      itemId: item.id,
      storeCategoryId: row.store_category_id ?? null,
      enabled: Number(row.enabled) === 1,
      params: normalizeParams(item, parseJsonObject(row.params_json)),
    }
  }

  return {
    list() {
      return registry.list().map(readBinding)
    },

    save(itemId, input) {
      const item = registry.get(itemId)
      const parsed = item.paramsSchema.parse(input.params)
      const params: Record<string, unknown> = isRecord(parsed) ? parsed : {}

      const storeCategoryId = input.storeCategoryId ?? null
      if (storeCategoryId !== null) {
        const category = db
          .prepare('SELECT id FROM account_categories WHERE id = ?')
          .get(storeCategoryId)
        if (!category) throw new Error(`分类不存在：${storeCategoryId}`)
      }

      const enabled = Boolean(input.enabled)
      db.prepare(
        `INSERT INTO stat_bindings
           (stat_item_id, store_category_id, enabled, params_json, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(stat_item_id) DO UPDATE SET
           store_category_id = excluded.store_category_id,
           enabled = excluded.enabled,
           params_json = excluded.params_json,
           updated_at = excluded.updated_at`,
      ).run(
        itemId,
        storeCategoryId,
        enabled ? 1 : 0,
        JSON.stringify(params),
        now().toISOString(),
      )

      return { itemId, storeCategoryId, enabled, params }
    },
  }
}
