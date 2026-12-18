import type { ZodType } from 'zod'
import type { DatasetDef } from '../data/datasets'
import type { RawFile } from '../imports/rawFiles'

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

export interface ParseInput {
  rawFile: RawFile
  period: string
  accountId: string
  params: Record<string, unknown>
  log(msg: string): void
}

export interface ParsedOutput {
  rows: { datasetId: string; rows: Record<string, unknown>[] }[]
  errors: { rowNumber?: number; message: string }[]
}

export interface CollectionItem {
  id: string
  name: string
  description: string
  categoryHint: string
  paramFields: ParamField[]
  paramsSchema: ZodType
  datasets: DatasetDef[]
  buildScript(ctx: ScriptContext): string
  parse?(input: ParseInput): Promise<ParsedOutput> | ParsedOutput
}

export interface CollectionItemInfo {
  id: string
  name: string
  description: string
  categoryHint: string
  paramFields: ParamField[]
  datasets: DatasetDef[]
}
