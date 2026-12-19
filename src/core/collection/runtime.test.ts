import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { parseResultMarker, RESULT_MARKER, runEgoScript } from './runtime'

interface FakeChild extends EventEmitter {
  stdin: PassThrough
  stdout: PassThrough
  stderr: PassThrough
  kill: () => void
}

function fakeSpawn() {
  const calls: { command: string; args: string[]; opts: any }[] = []
  const children: FakeChild[] = []
  let stdin = ''
  let stdinEnded = false
  let killCount = 0

  const spawnImpl = ((command: string, args: string[], opts: any) => {
    calls.push({ command, args, opts })
    const child: any = new EventEmitter()
    child.stdin = new PassThrough()
    child.stdin.on('data', (d: Buffer) => {
      stdin += d.toString()
    })
    const realEnd = child.stdin.end.bind(child.stdin)
    child.stdin.end = (...args: any[]) => {
      stdinEnded = true
      return realEnd(...args)
    }
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.kill = () => {
      killCount += 1
    }
    children.push(child)
    return child
  }) as any

  return {
    spawnImpl,
    calls,
    children,
    stdin: () => stdin,
    stdinEnded: () => stdinEnded,
    killCount: () => killCount,
  }
}

function writeAndClose(child: FakeChild, stdout: string, stderr = '', code: number | null = 0) {
  setImmediate(() => {
    if (stdout) child.stdout.write(stdout)
    if (stderr) child.stderr.write(stderr)
    child.emit('close', code)
  })
}

describe('parseResultMarker', () => {
  it('uses the last marker line and validates shape', () => {
    const stdout = [
      'boot log',
      `${RESULT_MARKER}{"status":"failed","downloads":[]}`,
      `${RESULT_MARKER}{"status":"ok","downloads":[{"path":"C:/tmp/a.xlsx","name":"a.xlsx"}]}`,
      'trailing log',
    ].join('\n')
    expect(parseResultMarker(stdout)).toEqual({
      status: 'ok',
      downloads: [{ path: 'C:/tmp/a.xlsx', name: 'a.xlsx' }],
    })
  })

  it('defaults downloads to [] and rejects bad json or unknown status', () => {
    expect(parseResultMarker(`${RESULT_MARKER}{"status":"login_required"}`)).toEqual({
      status: 'login_required',
      downloads: [],
    })
    expect(parseResultMarker(`${RESULT_MARKER}{"status":"ok","message":"ignored"}`)).toEqual({
      status: 'ok',
      downloads: [],
    })
    expect(parseResultMarker(`${RESULT_MARKER}not-json`)).toBeNull()
    expect(parseResultMarker(`${RESULT_MARKER}{"status":"weird"}`)).toBeNull()
    expect(parseResultMarker(`${RESULT_MARKER}{"status":"ok","downloads":[{"path":"x"}]}`)).toBeNull()
    expect(parseResultMarker('no marker here')).toBeNull()
  })
})

describe('runEgoScript', () => {
  it('parses the result marker, spawns ego-browser nodejs and writes script to stdin', async () => {
    const f = fakeSpawn()
    const script = 'console.log("hello from script")'
    const pending = runEgoScript({ script, spawnImpl: f.spawnImpl })
    const child = f.children[0]

    writeAndClose(
      child,
      [
        'log line 1',
        'log line 2',
        `${RESULT_MARKER}{"status":"ok","downloads":[{"path":"C:/tmp/a.xlsx","name":"a.xlsx"}]}`,
        '',
      ].join('\n'),
    )

    const out = await pending
    expect(out.result.status).toBe('ok')
    expect(out.result.downloads).toEqual([{ path: 'C:/tmp/a.xlsx', name: 'a.xlsx' }])
    expect(out.result.message).toBeUndefined()
    expect(out.exitCode).toBe(0)
    expect(out.timedOut).toBe(false)
    expect(out.stdout).toContain('log line 1')
    expect(f.calls).toHaveLength(1)
    expect(f.calls[0].command).toBe('ego-browser')
    expect(f.calls[0].args).toEqual(['nodejs'])
    expect(f.calls[0].opts).toMatchObject({ stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    expect(f.stdin()).toBe(script)
    expect(f.stdinEnded()).toBe(true)
  })

  it('reports login_required status from the marker', async () => {
    const f = fakeSpawn()
    const pending = runEgoScript({ script: 'x', spawnImpl: f.spawnImpl })
    writeAndClose(f.children[0], `${RESULT_MARKER}{"status":"login_required","message":"请先登录"}\n`)
    const out = await pending
    expect(out.result.status).toBe('login_required')
    expect(out.result.message).toBe('请先登录')
  })

  it('finds the result marker on stderr because Windows EGO forwards script console output there', async () => {
    const f = fakeSpawn()
    const pending = runEgoScript({ script: 'x', spawnImpl: f.spawnImpl })
    writeAndClose(
      f.children[0],
      '',
      [
        'some script log',
        `${RESULT_MARKER}{"status":"ok","downloads":[{"path":"C:/tmp/a.json","name":"a.json"}]}`,
        '[1 "space" closed]',
      ].join('\r\n'),
      0,
    )
    const out = await pending
    expect(out.result.status).toBe('ok')
    expect(out.result.downloads).toEqual([{ path: 'C:/tmp/a.json', name: 'a.json' }])
  })

  it('prefers a valid marker from stdout when both streams contain output', async () => {
    const f = fakeSpawn()
    const pending = runEgoScript({ script: 'x', spawnImpl: f.spawnImpl })
    writeAndClose(
      f.children[0],
      `${RESULT_MARKER}{"status":"ok","downloads":[]}\n`,
      'npm notice noise\n',
      0,
    )
    const out = await pending
    expect(out.result.status).toBe('ok')
  })

  it('fails when no marker is printed, even with exit code 0', async () => {
    const f = fakeSpawn()
    const pending = runEgoScript({ script: 'x', spawnImpl: f.spawnImpl })
    writeAndClose(f.children[0], 'just some log\n')
    const out = await pending
    expect(out.result.status).toBe('failed')
    expect(out.result.downloads).toEqual([])
    expect(out.result.message).toContain('未返回结果标记')
    expect(out.exitCode).toBe(0)
  })

  it('fails with stderr excerpt on non-zero exit code', async () => {
    const f = fakeSpawn()
    const pending = runEgoScript({ script: 'x', spawnImpl: f.spawnImpl })
    writeAndClose(f.children[0], '', 'boom', 1)
    const out = await pending
    expect(out.result.status).toBe('failed')
    expect(out.result.message).toContain('boom')
    expect(out.exitCode).toBe(1)
    expect(out.stderr).toBe('boom')
  })

  it('kills the child and reports timeout when the script never exits', async () => {
    const f = fakeSpawn()
    const out = await runEgoScript({ script: 'x', timeoutMs: 20, spawnImpl: f.spawnImpl })
    expect(out.timedOut).toBe(true)
    expect(f.killCount()).toBe(1)
    expect(out.result.status).toBe('failed')
    expect(out.result.message).toContain('超时')
  })

  it('treats invalid marker json or unknown status as no marker', async () => {
    for (const marker of [`${RESULT_MARKER}{bad json`, `${RESULT_MARKER}{"status":"weird"}`]) {
      const f = fakeSpawn()
      const pending = runEgoScript({ script: 'x', spawnImpl: f.spawnImpl })
      writeAndClose(f.children[0], `${marker}\n`, '', 0)
      const out = await pending
      expect(out.result.status).toBe('failed')
      expect(out.result.message).toContain('未返回结果标记')
    }
  })

  it('fails on empty stdout with exit code 0', async () => {
    const f = fakeSpawn()
    const pending = runEgoScript({ script: 'x', spawnImpl: f.spawnImpl })
    writeAndClose(f.children[0], '', '', 0)
    const out = await pending
    expect(out.result.status).toBe('failed')
    expect(out.result.downloads).toEqual([])
    expect(out.exitCode).toBe(0)
  })
})
