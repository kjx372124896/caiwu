import { spawn as defaultSpawn } from 'node:child_process'

export interface EgoProfile {
  id: string
  name: string
  isDefault: boolean
}

export interface EgoCli {
  listProfiles(): Promise<EgoProfile[]>
}

export class EgoCliError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EgoCliError'
  }
}

const MARKER = '__EGO_PROFILES__'
const SCRIPT = `console.log(${JSON.stringify(MARKER)} + JSON.stringify(await profiles()))`
const MAX_STDERR_LENGTH = 500

function parseProfiles(stdout: string): EgoProfile[] {
  const lines = stdout.split(/\r?\n/)
  let payload: string | undefined
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].startsWith(MARKER)) {
      payload = lines[i].slice(MARKER.length)
      break
    }
  }
  if (payload === undefined) {
    throw new EgoCliError('ego-browser output did not contain a profile list')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    throw new EgoCliError('ego-browser returned invalid JSON for the profile list')
  }
  if (!Array.isArray(parsed)) {
    throw new EgoCliError('ego-browser profile list is not an array')
  }
  return parsed as EgoProfile[]
}

export function createEgoCli(
  opts: {
    command?: string
    timeoutMs?: number
    spawnImpl?: typeof defaultSpawn
  } = {}
): EgoCli {
  const command = opts.command ?? 'ego-browser'
  const timeoutMs = opts.timeoutMs ?? 20000
  const spawnImpl = opts.spawnImpl ?? defaultSpawn

  return {
    listProfiles() {
      return new Promise<EgoProfile[]>((resolvePromise, rejectPromise) => {
        let settled = false
        let child: ReturnType<typeof defaultSpawn>
        try {
          child = spawnImpl(command, ['nodejs'], {
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true
          })
        } catch (err) {
          rejectPromise(
            new EgoCliError(`Failed to spawn ${command}: ${err instanceof Error ? err.message : String(err)}`)
          )
          return
        }

        let stdout = ''
        let stderr = ''
        const timer = setTimeout(() => {
          if (settled) return
          settled = true
          child.kill()
          rejectPromise(new EgoCliError(`ego-browser timed out after ${timeoutMs}ms`))
        }, timeoutMs)

        const settle = (fn: () => void) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          fn()
        }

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
          settle(() => rejectPromise(new EgoCliError(`Failed to run ${command}: ${err.message}`)))
        })

        child.on('close', (code) => {
          settle(() => {
            if (code !== 0) {
              const excerpt = stderr.trim().slice(0, MAX_STDERR_LENGTH)
              rejectPromise(
                new EgoCliError(`ego-browser exited with code ${code}${excerpt ? `: ${excerpt}` : ''}`)
              )
              return
            }
            try {
              resolvePromise(parseProfiles(stdout))
            } catch (err) {
              rejectPromise(err instanceof EgoCliError ? err : new EgoCliError(String(err)))
            }
          })
        })

        child.stdin?.write(SCRIPT)
        child.stdin?.end()
      })
    }
  }
}
