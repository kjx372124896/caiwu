export interface ParsedJsonRows {
  rows: Record<string, unknown>[]
  errors: { rowNumber: number; message: string }[]
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export function parseJsonRows(text: string): ParsedJsonRows {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (err) {
    throw new Error(`JSON 解析失败：${errorMessage(err)}`)
  }
  if (!Array.isArray(parsed)) throw new Error('JSON 内容不是对象数组')

  const rows: Record<string, unknown>[] = []
  const errors: { rowNumber: number; message: string }[] = []
  parsed.forEach((entry, index) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      errors.push({ rowNumber: index + 1, message: '不是对象' })
      return
    }
    rows.push(entry as Record<string, unknown>)
  })
  return { rows, errors }
}
