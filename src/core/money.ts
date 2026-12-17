export class MoneyParseError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MoneyParseError'
  }
}

const PLAIN_YUAN_PATTERN = /^\d+(\.\d{1,2})?$/
const GROUPED_YUAN_PATTERN = /^\d{1,3}(,\d{3})*(\.\d{1,2})?$/

export function parseYuanToCents(input: string | number): number {
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) {
      throw new MoneyParseError(`Invalid amount: ${input}`)
    }
    const scaled = input * 100
    const rounded = Math.round(scaled)
    if (Math.abs(scaled - rounded) >= 1e-6) {
      throw new MoneyParseError(`Amount has more than two decimal places: ${input}`)
    }
    return rounded === 0 ? 0 : rounded
  }

  const cleaned = input.replace(/[\s¥￥]/g, '')
  const negative = cleaned.startsWith('-')
  const unsigned = negative ? cleaned.slice(1) : cleaned
  const pattern = unsigned.includes(',') ? GROUPED_YUAN_PATTERN : PLAIN_YUAN_PATTERN
  if (!pattern.test(unsigned)) {
    throw new MoneyParseError(`Invalid amount: ${JSON.stringify(input)}`)
  }

  const [yuanPart, fenPart = ''] = unsigned.replace(/,/g, '').split('.')
  const fen = fenPart.padEnd(2, '0')
  const cents = Number(yuanPart) * 100 + Number(fen)
  return negative && cents !== 0 ? -cents : cents
}

export function formatCents(cents: number): string {
  const negative = cents < 0
  const abs = Math.abs(cents)
  const yuan = Math.floor(abs / 100)
  const fen = abs % 100
  return `${negative ? '-' : ''}${yuan}.${String(fen).padStart(2, '0')}`
}
