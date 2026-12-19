import { spawn as defaultSpawn } from 'node:child_process'
import type { ScriptDownload, ScriptResult } from './types'

export interface EgoScriptOutcome {
  result: ScriptResult
  stdout: string
  stderr: string
  exitCode: number | null
  timedOut: boolean
}

export const RESULT_MARKER = '__WB_RESULT__'
const DEFAULT_TIMEOUT_MS = 600000
const MAX_STDERR_LENGTH = 500
const STATUSES = new Set<string>(['ok', 'login_required', 'failed'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseDownloads(value: unknown): ScriptDownload[] | null {
  if (value === undefined) return []
  if (!Array.isArray(value)) return null
  const downloads: ScriptDownload[] = []
  for (const entry of value) {
    if (!isRecord(entry)) return null
    if (typeof entry.path !== 'string' || typeof entry.name !== 'string') return null
    downloads.push({ path: entry.path, name: entry.name })
  }
  return downloads
}

/** Uses the last line starting with RESULT_MARKER; returns null when missing or malformed. */
export function parseResultMarker(stdout: string): ScriptResult | null {
  const lines = stdout.split(/\r?\n/)
  let payload: string | undefined
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].startsWith(RESULT_MARKER)) {
      payload = lines[i].slice(RESULT_MARKER.length)
      break
    }
  }
  if (payload === undefined) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    return null
  }
  if (!isRecord(parsed)) return null
  if (typeof parsed.status !== 'string' || !STATUSES.has(parsed.status)) return null
  const downloads = parseDownloads(parsed.downloads)
  if (downloads === null) return null

  const result: ScriptResult = {
    status: parsed.status as ScriptResult['status'],
    downloads,
  }
  // message is only meaningful for failed/login_required outcomes.
  if (result.status !== 'ok' && typeof parsed.message === 'string') result.message = parsed.message
  if (parsed.data !== undefined) result.data = parsed.data
  return result
}

function failedResult(message: string): ScriptResult {
  return { status: 'failed', message, downloads: [] }
}

/** Keeps marker message only for failed/login_required; fills in a fallback when the marker omits it. */
function normalizeMarkerResult(result: ScriptResult, stderr: string): ScriptResult {
  if (result.status === 'ok' || result.message !== undefined) return result
  if (result.status === 'login_required') return { ...result, message: '需要登录' }
  const excerpt = stderr.trim().slice(0, MAX_STDERR_LENGTH)
  return { ...result, message: excerpt ? `脚本返回失败状态: ${excerpt}` : '脚本返回失败状态' }
}

export function runEgoScript(opts: {
  script: string
  command?: string
  timeoutMs?: number
  spawnImpl?: typeof import('node:child_process').spawn
}): Promise<EgoScriptOutcome> {
  const command = opts.command ?? 'ego-browser'
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const spawnImpl = opts.spawnImpl ?? defaultSpawn

  return new Promise<EgoScriptOutcome>((resolvePromise) => {
    let child: ReturnType<typeof defaultSpawn>
    try {
      child = spawnImpl(command, ['nodejs'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch (err) {
      resolvePromise({
        result: failedResult(`无法启动脚本：${err instanceof Error ? err.message : String(err)}`),
        stdout: '',
        stderr: '',
        exitCode: null,
        timedOut: false,
      })
      return
    }

    let settled = false
    let stdout = ''
    let stderr = ''

    const settle = (outcome: EgoScriptOutcome) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolvePromise(outcome)
    }

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try {
        child.kill()
      } catch {
        // Ignore kill failures; the timeout outcome is still reported.
      }
      resolvePromise({
        result: failedResult(`脚本超时（${timeoutMs}ms）`),
        stdout,
        stderr,
        exitCode: null,
        timedOut: true,
      })
    }, timeoutMs)

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk
    })
    // Writing to a pipe whose process failed to start can emit EPIPE before 'error'.
    child.stdin?.on('error', () => {})

    child.on('error', (err) => {
      settle({
        result: failedResult(`无法运行脚本：${err.message}`),
        stdout,
        stderr,
        exitCode: null,
        timedOut: false,
      })
    })

    child.on('close', (code) => {
      if (settled) return
      // Windows EGO CLI forwards script console output to stderr when handles are piped.
      const marked = parseResultMarker(stdout) ?? parseResultMarker(stderr)
      let result: ScriptResult
      if (marked) {
        result = normalizeMarkerResult(marked, stderr)
      } else {
        const excerpt = stderr.trim().slice(0, MAX_STDERR_LENGTH)
        result = failedResult(
          `脚本未返回结果标记（退出码 ${code}）${excerpt ? `: ${excerpt}` : ''}`,
        )
      }
      settle({ result, stdout, stderr, exitCode: code, timedOut: false })
    })

    child.stdin?.write(opts.script)
    child.stdin?.end()
  })
}
