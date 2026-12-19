import { isAbsolute, relative, resolve, sep } from 'node:path'
import { ValidationError } from '../httpError'

export const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/

export function assertSafePathSegment(value: string, field: string): void {
  if (
    typeof value !== 'string' ||
    value.trim() === '' ||
    value === '.' ||
    value.includes('..') ||
    value.includes('/') ||
    value.includes('\\') ||
    value.includes('\0')
  ) {
    throw new ValidationError(
      `Invalid ${field} "${String(value)}": must not contain path separators or ".."`,
    )
  }
}

/** Keeps only a single safe file name segment (no directories, drive letters, or forbidden chars). */
export function safeFileName(name: string): string {
  const normalized = String(name || 'file').replace(/\\/g, '/')
  const base = normalized.slice(normalized.lastIndexOf('/') + 1)
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"|?*]/g, '_')
    .trim()
  if (!cleaned || /^\.+$/.test(cleaned)) return 'file'
  return cleaned
}

export function isPathInside(baseDir: string, targetPath: string): boolean {
  const base = resolve(baseDir)
  const target = resolve(targetPath)
  const rel = relative(base, target)
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
}

export function assertPathInside(baseDir: string, targetPath: string, label: string): void {
  if (!isPathInside(baseDir, targetPath)) {
    throw new ValidationError(`${label}路径超出允许目录：${targetPath}`)
  }
}
