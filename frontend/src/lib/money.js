import Decimal from 'decimal.js'

/** @param {string|null} value */
export function moneyLabel(value) {
  if (value === null) return '—'
  const amount = new Decimal(value)
  return amount.isNegative() ? `-¥${amount.abs().toFixed(2)}` : `¥${amount.toFixed(2)}`
}

/** @param {string|null} value */
export function signedMoneyLabel(value) {
  if (value === null) return '—'
  const amount = new Decimal(value)
  if (amount.isNegative()) return `-¥${amount.abs().toFixed(2)}`
  if (amount.isZero()) return '¥0.00'
  return `+¥${amount.toFixed(2)}`
}

/** @param {string} value */
export function stripTrailingZeros(value) {
  try {
    const fixed = new Decimal(value).toFixed(2)
    return fixed.endsWith('.00') ? fixed.slice(0, -3) : fixed
  } catch {
    return value
  }
}

/** @param {string} value @param {{minimum: string, maximum: string, step: string}} limits */
export function validateAmount(value, limits) {
  if (!/^(0|[1-9]\d*)\.\d{2}$/.test(value)) return false
  const amount = new Decimal(value)
  return amount.isFinite() && amount.gte(limits.minimum) && amount.lte(limits.maximum) &&
    amount.minus(limits.minimum).mod(limits.step).isZero()
}
