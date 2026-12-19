// @vitest-environment jsdom
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createProfileBrowser } from './profileBrowser'

const roots: string[] = []
afterEach(() => {
  document.body.innerHTML = ''
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function setupPicker(options: { mismatchPath?: boolean; completeRemoval?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'wb-picker-'))
  roots.push(root)
  const cache: Record<string, { name: string }> = {
    'acct-other': { name: '同名账号' }, 'acct-target': { name: '同名账号' },
  }
  const saveState = () => writeFileSync(join(root, 'Local State'), JSON.stringify({ profile: { info_cache: cache } }))
  saveState()
  for (const id of Object.keys(cache)) {
    mkdirSync(join(root, id))
    writeFileSync(join(root, id, 'Preferences'), '{}')
  }
  document.body.innerHTML = '<profile-picker-app></profile-picker-app>'
  const app = document.querySelector('profile-picker-app')!
  app.attachShadow({ mode: 'open' }).innerHTML = '<profile-picker-main-view></profile-picker-main-view>'
  const main = app.shadowRoot!.querySelector('profile-picker-main-view')!
  const mainRoot = main.attachShadow({ mode: 'open' })
  const deleted: string[] = []
  for (const id of Object.keys(cache)) {
    const card = document.createElement('profile-card') as HTMLElement & { profileState: { profilePath: string } }
    card.profileState = { profilePath: join(options.mismatchPath ? join(root, 'different-root') : root, id) }
    mainRoot.append(card)
    card.attachShadow({ mode: 'open' }).innerHTML = '<profile-card-menu></profile-card-menu>'
    const menu = card.shadowRoot!.querySelector('profile-card-menu')!.attachShadow({ mode: 'open' })
    menu.innerHTML = '<button id="moreActionsButton"></button><button class="dropdown-item"><cr-icon icon="cr:delete"></cr-icon></button><cr-dialog id="removeConfirmationDialog"></cr-dialog><button id="removeConfirmationButton"></button>'
    const dialog = menu.querySelector('cr-dialog') as HTMLElement & { open: boolean }
    dialog.open = false
    menu.querySelector('button.dropdown-item')!.addEventListener('click', () => { dialog.open = true })
    menu.querySelector('#removeConfirmationButton')!.addEventListener('click', () => {
      if (!dialog.open) throw new Error('Confirmation was not opened')
      deleted.push(id)
      if (options.completeRemoval !== false) {
        delete cache[id]
        saveState()
        rmSync(join(root, id), { recursive: true })
      }
    })
  }
  const runScript = async (script: string): Promise<string> => {
    const logs: string[] = []
    const page = {
      goto: async (url: string) => { if (url !== 'chrome://profile-picker/') throw new Error('Unexpected page') },
      evaluate: async (expression: string) => window.eval(expression),
      waitForFunction: async (expression: string) => {
        if (!window.eval(expression)) throw new Error('Native profile control not found')
      },
    }
    const task = { page: () => page, finish: async () => {} }
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
    await new AsyncFunction('profiles', 'createTaskSpace', 'console', script)(
      async () => Object.keys(cache).map((id) => ({ id })),
      async () => task,
      { log: (message: string) => logs.push(message) },
    )
    return logs.join('\n')
  }
  return { root, deleted, runScript, cache }
}

it('uses native confirmation for only the exact target path, preserving a same-named sibling profile', async () => {
  const { root, deleted, runScript } = setupPicker()
  await createProfileBrowser({ runScript }).removeProfile(root, 'acct-target')
  expect(deleted).toEqual(['acct-target'])
  expect(existsSync(join(root, 'acct-target'))).toBe(false)
  expect(existsSync(join(root, 'acct-other', 'Preferences'))).toBe(true)
  expect(JSON.parse(readFileSync(join(root, 'Local State'), 'utf8')).profile.info_cache)
    .toEqual({ 'acct-other': { name: '同名账号' } })
})

it('refuses to remove a profile with the same id in another User Data root', async () => {
  const { root, deleted, runScript } = setupPicker({ mismatchPath: true })
  await expect(createProfileBrowser({ runScript }).removeProfile(root, 'acct-target'))
    .rejects.toThrow('Native profile control not found')
  expect(deleted).toEqual([])
  expect(existsSync(join(root, 'acct-target', 'Preferences'))).toBe(true)
})

it('does not treat clicking native delete as completed deletion while the profile remains registered', async () => {
  const { root, runScript } = setupPicker({ completeRemoval: false })
  await expect(createProfileBrowser({ runScript, timeoutMs: 20, pollIntervalMs: 5 }).removeProfile(root, 'acct-target'))
    .rejects.toThrow('删除尚未完成')
  expect(existsSync(join(root, 'acct-target', 'Preferences'))).toBe(true)
})
