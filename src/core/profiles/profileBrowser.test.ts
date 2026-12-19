import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createProfileBrowser } from './profileBrowser'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'wb-native-profile-'))
  roots.push(root)
  const executable = join(root, 'ego.exe')
  writeFileSync(executable, '')
  writeFileSync(join(root, 'Local State'), JSON.stringify({ profile: { info_cache: {} } }))
  return { root, executable }
}

it('opens a profile in the shared user-data root and waits for browser registration', async () => {
  const { root, executable } = setup()
  const spawnImpl = vi.fn((_exe, _args, _opts) => {
    const child = new EventEmitter() as any
    child.unref = vi.fn()
    setImmediate(() => {
      mkdirSync(join(root, 'acct-one'), { recursive: true })
      writeFileSync(join(root, 'acct-one', 'Preferences'), JSON.stringify({ profile: { name: '一号' } }))
      writeFileSync(join(root, 'Local State'), JSON.stringify({ profile: { info_cache: { 'acct-one': { name: '一号' } } } }))
      child.emit('spawn')
    })
    return child
  })
  const browser = createProfileBrowser({ executable, spawnImpl: spawnImpl as any })
  await browser.openProfile(root, 'acct-one')
  expect(spawnImpl).toHaveBeenCalledWith(executable, [
    `--user-data-dir=${root}`, '--profile-directory=acct-one', '--new-window', 'about:blank',
  ], expect.objectContaining({ shell: false }))
  expect(existsSync(join(root, 'acct-one', 'Preferences'))).toBe(true)
})

it('seeds the requested display name before EGO first opens a new profile', async () => {
  const { root, executable } = setup()
  mkdirSync(join(root, 'acct-one'))
  let initialPreferences: unknown
  const spawnImpl = vi.fn(() => {
    initialPreferences = JSON.parse(readFileSync(join(root, 'acct-one', 'Preferences'), 'utf8'))
    const child = new EventEmitter() as any
    child.unref = () => {}
    setImmediate(() => {
      writeFileSync(join(root, 'Local State'), JSON.stringify({ profile: { info_cache: { 'acct-one': { name: '聚水潭hongjiangchi' } } } }))
      child.emit('spawn')
    })
    return child
  })
  await createProfileBrowser({ executable, spawnImpl: spawnImpl as any })
    .openProfile(root, 'acct-one', { displayName: '聚水潭hongjiangchi' })
  expect(initialPreferences).toEqual({ profile: { name: '聚水潭hongjiangchi', using_default_name: false } })
  expect(spawnImpl.mock.calls).toHaveLength(1)
})

it('preserves an existing profile display name when reopened even if a name is supplied', async () => {
  const { root, executable } = setup()
  mkdirSync(join(root, 'Profile 7'))
  const existing = JSON.stringify({ profile: { name: '原有个人资料' } })
  writeFileSync(join(root, 'Profile 7', 'Preferences'), existing)
  writeFileSync(join(root, 'Local State'), JSON.stringify({ profile: { info_cache: { 'Profile 7': { name: '原有个人资料' } } } }))
  const spawnImpl = () => {
    const child = new EventEmitter() as any
    child.unref = () => {}
    setImmediate(() => child.emit('spawn'))
    return child
  }
  await createProfileBrowser({ executable, spawnImpl: spawnImpl as any })
    .openProfile(root, 'Profile 7', { displayName: '应该不覆盖的名称' })
  expect(readFileSync(join(root, 'Profile 7', 'Preferences'), 'utf8')).toBe(existing)
})

it('opens an existing native Profile 7 without replacing its preferences or registration', async () => {
  const { root, executable } = setup()
  mkdirSync(join(root, 'Profile 7'))
  writeFileSync(join(root, 'Profile 7', 'Preferences'), JSON.stringify({ profile: { name: '原有账号' } }))
  writeFileSync(join(root, 'Local State'), JSON.stringify({ profile: { info_cache: { 'Profile 7': { name: '原有账号' } } } }))
  const spawnImpl = vi.fn((_exe: string, _args: string[], _options: unknown) => {
    const child = new EventEmitter() as any
    child.unref = () => {}
    setImmediate(() => child.emit('spawn'))
    return child
  })
  await createProfileBrowser({ executable, spawnImpl: spawnImpl as any }).openProfile(root, 'Profile 7')
  expect(spawnImpl.mock.calls[0][1]).toContain('--profile-directory=Profile 7')
})

it('opens a configured HTTP(S) default login page in the existing profile window', async () => {
  const { root, executable } = setup()
  mkdirSync(join(root, '聚水潭一号'))
  const spawnImpl = vi.fn((_exe: string, _args: string[], _options: unknown) => {
    const child = new EventEmitter() as any
    child.unref = () => {}
    setImmediate(() => {
      writeFileSync(join(root, '聚水潭一号', 'Preferences'), '{}')
      writeFileSync(join(root, 'Local State'), JSON.stringify({ profile: { info_cache: { 聚水潭一号: {} } } }))
      child.emit('spawn')
    })
    return child
  })
  await createProfileBrowser({ executable, spawnImpl: spawnImpl as any }).openProfile(root, '聚水潭一号', {
    startUrl: 'https://myseller.taobao.com/home.htm',
  })
  expect(spawnImpl.mock.calls[0][1]).toEqual([
    `--user-data-dir=${root}`, '--profile-directory=聚水潭一号', '--new-window',
    'https://myseller.taobao.com/home.htm',
  ])
  const badSpawn = vi.fn()
  await expect(createProfileBrowser({ executable, spawnImpl: badSpawn as any }).openProfile(root, '聚水潭一号', {
    startUrl: 'file:///C:/secret.txt',
  })).rejects.toThrow('默认登录页必须是 http:// 或 https://')
  expect(badSpawn).not.toHaveBeenCalled()
})

it('rejects an uninitialized root instead of creating another browser instance', async () => {
  const { root, executable } = setup()
  rmSync(join(root, 'Local State'))
  const spawnImpl = vi.fn()
  await expect(createProfileBrowser({ executable, spawnImpl: spawnImpl as any }).openProfile(root, 'acct-one'))
    .rejects.toThrow('环境根目录不是已初始化的 EGO User Data')
  expect(spawnImpl).not.toHaveBeenCalled()
})

it('does not report success for a directory without a registered profile', async () => {
  const { root, executable } = setup()
  mkdirSync(join(root, 'acct-empty'))
  const spawnImpl = () => {
    const child = new EventEmitter() as any
    child.unref = () => {}
    setImmediate(() => child.emit('spawn'))
    return child
  }
  const browser = createProfileBrowser({ executable, spawnImpl: spawnImpl as any, timeoutMs: 20, pollIntervalMs: 5 })
  await expect(browser.openProfile(root, 'acct-empty')).rejects.toThrow('profile 初始化超时')
})

it('reports browser launch errors', async () => {
  const { root, executable } = setup()
  const spawnImpl = () => {
    const child = new EventEmitter() as any
    setImmediate(() => child.emit('error', new Error('access denied')))
    return child
  }
  const browser = createProfileBrowser({ executable, spawnImpl: spawnImpl as any })
  await expect(browser.openProfile(root, 'acct-one')).rejects.toThrow('access denied')
})

it('removes only an empty unregistered legacy reservation without invoking EGO', async () => {
  const { root } = setup()
  mkdirSync(join(root, 'acct-empty'))
  const runScript = vi.fn()
  await createProfileBrowser({ runScript }).removeProfile(root, 'acct-empty')
  expect(existsSync(join(root, 'acct-empty'))).toBe(false)
  expect(runScript).not.toHaveBeenCalled()
})

it('preserves a nonempty unregistered profile and requests native initialization', async () => {
  const { root } = setup()
  mkdirSync(join(root, 'acct-legacy'))
  writeFileSync(join(root, 'acct-legacy', 'Preferences'), '{}')
  const runScript = vi.fn()
  await expect(createProfileBrowser({ runScript }).removeProfile(root, 'acct-legacy')).rejects.toThrow('先打开环境')
  expect(existsSync(join(root, 'acct-legacy', 'Preferences'))).toBe(true)
  expect(runScript).not.toHaveBeenCalled()
})

it('preserves the profile if registration cannot be read', async () => {
  const { root } = setup()
  mkdirSync(join(root, 'acct-one'))
  writeFileSync(join(root, 'Local State'), '{')
  const runScript = vi.fn()
  await expect(createProfileBrowser({ runScript }).removeProfile(root, 'acct-one')).rejects.toThrow('已取消删除')
  expect(existsSync(join(root, 'acct-one'))).toBe(true)
  expect(runScript).not.toHaveBeenCalled()
})

it('rejects unsafe directory names and a missing executable before launching', async () => {
  const { root } = setup()
  const spawnImpl = vi.fn()
  const browser = createProfileBrowser({ executable: join(root, 'missing.exe'), spawnImpl: spawnImpl as any })
  await expect(browser.openProfile(root, '../escape')).rejects.toThrow('Invalid profile directory')
  await expect(browser.openProfile(root, 'acct-one')).rejects.toThrow('找不到 EGO')
  expect(spawnImpl).not.toHaveBeenCalled()
})
