export class HttpError extends Error {
  readonly statusCode: number
  readonly code: string

  constructor(statusCode: number, code: string, message: string) {
    super(message)
    this.name = 'HttpError'
    this.statusCode = statusCode
    this.code = code
  }
}

export class ValidationError extends HttpError {
  constructor(message: string) {
    super(400, 'BAD_REQUEST', message)
    this.name = 'ValidationError'
  }
}

/** PostgreSQL errors carry a 5-character SQLSTATE code; they are server faults, not bad requests. */
export function isDatabaseError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const code = (err as { code?: unknown }).code
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)
}
