import { mkdirSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'

export const DIR_NAME_RE = /^[a-z0-9][a-z0-9-]*$/
const MAX_DIR_NAME_LENGTH = 64

export class InvalidProfileDirError extends Error {
  constructor(dirName: string) {
    super(`Invalid profile directory name: ${JSON.stringify(dirName)}`)
    this.name = 'InvalidProfileDirError'
  }
}

export class ProfileDirExistsError extends Error {
  constructor(dirName: string) {
    super(`Profile directory already exists: ${dirName}`)
    this.name = 'ProfileDirExistsError'
  }
}

export function profileDirName(prefix: string, name: string, id: string): string {
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'acct'
  const suffix = `-${id.slice(0, 6).toLowerCase()}`
  const base = `${prefix.toLowerCase()}-${slug}`
  const full = `${base}${suffix}`
  if (full.length <= MAX_DIR_NAME_LENGTH) return full
  const trimmedBase = base.slice(0, MAX_DIR_NAME_LENGTH - suffix.length).replace(/-+$/g, '')
  return `${trimmedBase}${suffix}`
}

function validateDirName(dirName: string): void {
  if (!DIR_NAME_RE.test(dirName)) throw new InvalidProfileDirError(dirName)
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
