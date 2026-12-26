import Decimal from 'decimal.js'

/** @typedef {import('../../api/generated').components['schemas']['Monitor']} Monitor */
/** @typedef {{enabled: boolean, interval_minutes: string, repeat_limit: string, threshold: string, email: string}} Draft */
/** @typedef {keyof Draft} DraftField */
/** @typedef {'email'|'threshold'|'interval_minutes'|'repeat_limit'} ValidatedField */
/** @typedef {Partial<Record<ValidatedField, string>>} DraftErrors */

/** 表单从左到右、从上到下的视觉校验顺序 */
export const FIELD_ORDER = /** @type {const} */ (['email', 'threshold', 'interval_minutes', 'repeat_limit'])

/** @param {Monitor} monitor @returns {Draft} */
export function draftFrom(monitor) {
  return {
    ...monitor.config,
    interval_minutes: String(monitor.config.interval_minutes),
    repeat_limit: String(monitor.config.repeat_limit),
    email: monitor.config.email ?? '',
  }
}

/** @param {Draft} draft @returns {DraftErrors} */
export function validateDraft(draft) {
  /** @type {DraftErrors} */
  const errors = {}
  const email = draft.email.trim()
  if (draft.enabled && !email) {
    errors.email = '开启监控时请填写提醒邮箱。'
  } else if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errors.email = '请输入有效的提醒邮箱。'
  }

  if (!/^\d+(\.\d{1,2})?$/.test(draft.threshold) || new Decimal(draft.threshold).lte(0) ||
    new Decimal(draft.threshold).gt(10000)) {
    errors.threshold = '低余额阈值须在 0.01–10000 元之间，最多两位小数。'
  }

  if (!/^\d+$/.test(draft.interval_minutes) || !Number.isInteger(Number(draft.interval_minutes)) ||
    Number(draft.interval_minutes) < 60 || Number(draft.interval_minutes) > 1440) {
    errors.interval_minutes = '采集间隔须为 60–1440 的整数分钟。'
  }

  if (!/^[1-5]$/.test(draft.repeat_limit)) {
    errors.repeat_limit = '提醒总次数须为 1–5 次。'
  }

  return errors
}

/** @param {Draft} draft */
export function parseDraft(draft) {
  const errors = validateDraft(draft)
  for (const field of FIELD_ORDER) {
    const message = errors[field]
    if (message) throw new DraftValidationError(field, message)
  }
  const email = draft.email.trim()
  return {
    enabled: draft.enabled,
    interval_minutes: Number(draft.interval_minutes),
    repeat_limit: Number(draft.repeat_limit),
    threshold: new Decimal(draft.threshold).toFixed(2),
    email: email || null,
  }
}

export class DraftValidationError extends Error {
  /** @param {DraftField} field @param {string} message */
  constructor(field, message) {
    super(message)
    this.field = field
  }
}
