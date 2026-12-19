import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { createEgoCli, EgoCliError } from './egoCli'

function fakeSpawn(out: string, code = 0, err = '') {
  const calls: { command: string; args: string[] }[] = []
  let stdin = ''
  const spawnImpl = ((command: string, args: string[]) => {
    calls.push({ command, args })
    const child: any = new EventEmitter()
    child.stdin = new PassThrough()
    child.stdin.on('data', (d: Buffer) => { stdin += d.toString() })
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.kill = () => {}
    setImmediate(() => { child.stdout.write(out); child.stderr.write(err); child.emit('close', code) })
    return child
  }) as any
  return { spawnImpl, calls, stdin: () => stdin }
}

it('lists profiles from the marked output line', async () => {
  const f = fakeSpawn('boot log\n__EGO_PROFILES__[{"id":"store-a","name":"店铺A","isDefault":false}]\n')
  const ego = createEgoCli({ spawnImpl: f.spawnImpl })
  expect(await ego.listProfiles()).toEqual([{ id: 'store-a', name: '店铺A', isDefault: false }])
  expect(f.calls[0].command).toBe('ego-browser')
  expect(f.calls[0].args.slice(0, 2)).toEqual(['nodejs', '-e'])
  expect(f.calls[0].args[2]).toContain('profiles()')
})

it('reads marked script output forwarded to stderr by the Windows EGO CLI', async () => {
  const f = fakeSpawn('runtime log\n', 0, '__EGO_PROFILES__[{"id":"acct-target","name":"目标","isDefault":false}]\n')
  expect(await createEgoCli({ spawnImpl: f.spawnImpl }).listProfiles()).toEqual([
    { id: 'acct-target', name: '目标', isDefault: false },
  ])
})

it('rejects with EgoCliError on non-zero exit, missing marker or bad json', async () => {
  await expect(createEgoCli({ spawnImpl: fakeSpawn('', 1).spawnImpl }).listProfiles()).rejects.toBeInstanceOf(EgoCliError)
  await expect(createEgoCli({ spawnImpl: fakeSpawn('nothing here\n').spawnImpl }).listProfiles()).rejects.toBeInstanceOf(EgoCliError)
  await expect(createEgoCli({ spawnImpl: fakeSpawn('__EGO_PROFILES__not-json\n').spawnImpl }).listProfiles()).rejects.toBeInstanceOf(EgoCliError)
})
