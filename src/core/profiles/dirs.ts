import { mkdirSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'

export const DIR_NAME_RE = /^[a-z0-9][a-z0-9-]*$/
export const MAX_PROFILE_DIR_NAME_LENGTH = 160
const INVALID_WINDOWS_CHARS_RE = /[<>:"/\\|?*\u0000-\u001f]/
const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i

export class InvalidProfileDirError extends Error {
  constructor(dirName: string) {
    const detail = !dirName
      ? '不能为空'
      : INVALID_WINDOWS_CHARS_RE.test(dirName)
        ? '不能包含 < > : " / \\ | ? * 或控制字符'
        : /[ .]$/.test(dirName)
          ? '不能以空格或句点结尾'
          : WINDOWS_RESERVED_NAME_RE.test(dirName)
            ? '不能是 Windows 保留名称'
            : dirName.length > MAX_PROFILE_DIR_NAME_LENGTH
              ? `长度不能超过 ${MAX_PROFILE_DIR_NAME_LENGTH} 个字符`
              : '格式无效'
    super(`Invalid profile directory name（环境目录名无效：${detail}）：${JSON.stringify(dirName)}`)
    this.name = 'InvalidProfileDirError'
  }
}

export class ProfileDirExistsError extends Error {
  constructor(dirName: string) {
    super(`Profile directory already exists: ${dirName}`)
    this.name = 'ProfileDirExistsError'
  }
}

export function isValidProfileDirName(dirName: string): boolean {
  return typeof dirName === 'string'
    && dirName.length > 0
    && dirName.length <= MAX_PROFILE_DIR_NAME_LENGTH
    && dirName !== '.'
    && dirName !== '..'
    && !INVALID_WINDOWS_CHARS_RE.test(dirName)
    && !/[ .]$/.test(dirName)
    && !WINDOWS_RESERVED_NAME_RE.test(dirName)
}

/** New workbench profiles use the same 分类+名称 text as their native display name. */
export function profileDirName(categoryName: string, name: string): string {
  const combined = `${categoryName}${name}`
  if (!isValidProfileDirName(combined)) throw new InvalidProfileDirError(combined)
  return combined
}

function validateDirName(dirName: string): void {
  if (!isValidProfileDirName(dirName)) throw new InvalidProfileDirError(dirName)
}

export function createProfileDir(root: string, dirName: string): string {
  validateDirName(dirName)
  const target = resolve(root, dirName)
  mkdirSync(root, { recursive: true })
  try {
    mkdirSync(target)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new ProfileDirExistsError(dirName)
    }
    throw err
  }
  return target
}

export function removeProfileDir(root: string, dirName: string): void {
  validateDirName(dirName)
  rmSync(resolve(root, dirName), { recursive: true, force: true })
}
