import type { ZodType } from 'zod'

export interface ParamField {
  key: string
  label: string
  kind: 'boolean' | 'text' | 'number'
  default: boolean | string | number
}

export interface ScriptContext {
  itemId: string
  runId: string
  accountId: string
  accountName: string
  profileDirName: string
  params: Record<string, unknown>
  fields: Record<string, string>
  links: {
    relationId: string
    relationName: string
    accounts: { id: string; name: string; fields: Record<string, string> }[]
  }[]
  outDir: string
  taskSpaceName: string
}

export interface ScriptDownload {
  path: string
  name: string
}

export interface ScriptResult {
  status: 'ok' | 'login_required' | 'failed'
  message?: string
  downloads: ScriptDownload[]
  data?: unknown
}

export interface CollectionItem {
  id: string
  name: string
  description: string
  categoryHint: string
  paramFields: ParamField[]
  paramsSchema: ZodType
  /** Physical PostgreSQL table that stores raw JSON rows for this item (Chinese table name). */
  tableName: string
  tableTitle: string
  /** Optional fixed business columns that must exist even when a run has zero rows. */
  fixedColumns?: string[]
  buildScript(ctx: ScriptContext): string
}

export interface CollectionItemInfo {
  id: string
  name: string
  description: string
  categoryHint: string
  paramFields: ParamField[]
  tableName: string
  tableTitle: string
}

export type WpsSpreadsheetInspectResult =
  | { sheets: string[] }
  | { columns: string[] }
  | { previewRows: string[][]; firstRow: number }
