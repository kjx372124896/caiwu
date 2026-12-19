import type { ZodType } from 'zod'
import type { ParamField } from '../collection/types'
import type { Db } from '../db/database'

export interface StoreAccount {
  id: string
  name: string
}

export interface StatQueryable {
  queryRows<R extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<R[]>
}

export interface StatContext {
  period: string
  db: StatQueryable | Db
  stores: StoreAccount[]
  log(msg: string): void
}

export interface Metric {
  storeId: string | null
  key: string
  label: string
  valueCents: number
  note?: string
}

export interface ExceptionInput {
  type: string
  storeId: string | null
  refKey: string
  amountCents: number | null
  message: string
}

export interface StatResult {
  metrics: Metric[]
  details: Record<string, string | number | null>[]
  exceptions: ExceptionInput[]
}

export interface StatItem<P = unknown> {
  id: string
  name: string
  description: string
  paramFields: ParamField[]
  paramsSchema: ZodType<P>
  run(ctx: StatContext, params: P): Promise<StatResult> | StatResult
}

export interface StatItemInfo {
  id: string
  name: string
  description: string
  paramFields: ParamField[]
}
