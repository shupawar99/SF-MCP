'use strict'

/**
 * Validation of leave inputs and construction of the exact SuccessFactors
 * EmployeeTime upsert payload:
 *
 * {
 *   "__metadata": { "uri": "EmployeeTime", "type": "SFOData.EmployeeTime" },
 *   "externalCode": "70004_PTO_20261215_20261216",
 *   "userId": "IO_ADMIN",
 *   "userIdNav":   { "__metadata": { "uri": "User('IO_ADMIN')" } },
 *   "timeType": "TT_SICK_REC",
 *   "timeTypeNav": { "__metadata": { "uri": "TimeType('TT_SICK_REC')" } },
 *   "startDate": "/Date(1797292800000)/",
 *   "endDate":   "/Date(1797379200000)/"
 * }
 */

const { isIsoDate, isoToSfDate, compactIso } = require('./dates')

const MAX_CODE_LENGTH = 128

/** Escapes a value for use inside an OData key literal: User('...'). */
const keyLiteral = (v) => String(v).replace(/'/g, "''")

/** Deterministic externalCode: <userId>_<timeType>_<startYYYYMMDD>_<endYYYYMMDD>. */
function defaultExternalCode({ userId, timeType, startDate, endDate }) {
  return `${userId}_${timeType}_${compactIso(startDate)}_${compactIso(endDate)}`.slice(0, MAX_CODE_LENGTH)
}

/**
 * Normalizes and validates one leave input.
 * @returns {{ leave?: object, errors: string[] }}
 */
function normalizeLeave(input, prefix = '') {
  const errors = []
  const leave = {}
  for (const f of ['userId', 'timeType', 'startDate', 'endDate', 'externalCode']) {
    const v = input?.[f]
    leave[f] = typeof v === 'string' ? v.trim() : v == null ? undefined : String(v)
  }
  if (!leave.userId) errors.push(`${prefix}userId is required`)
  if (!leave.timeType) errors.push(`${prefix}timeType is required`)
  for (const f of ['startDate', 'endDate']) {
    if (!leave[f]) errors.push(`${prefix}${f} is required (ISO YYYY-MM-DD)`)
    else if (!isIsoDate(leave[f])) {
      errors.push(`${prefix}${f} '${leave[f]}' is not a valid ISO date; use YYYY-MM-DD (e.g. 2026-12-15)`)
    }
  }
  if (!errors.length && leave.endDate < leave.startDate) {
    errors.push(`${prefix}endDate ${leave.endDate} must not be before startDate ${leave.startDate}`)
  }
  for (const f of ['userId', 'timeType', 'externalCode']) {
    if (leave[f] && /[\u0000-\u001f]/.test(leave[f])) errors.push(`${prefix}${f} contains control characters`)
  }
  if (leave.externalCode && leave.externalCode.length > MAX_CODE_LENGTH) {
    errors.push(`${prefix}externalCode must be at most ${MAX_CODE_LENGTH} characters`)
  }
  if (!errors.length && !leave.externalCode) leave.externalCode = defaultExternalCode(leave)
  return { leave: errors.length ? undefined : leave, errors }
}

/** Builds the SuccessFactors EmployeeTime upsert payload for a validated leave. */
function toEmployeeTimePayload(leave) {
  return {
    __metadata: { uri: 'EmployeeTime', type: 'SFOData.EmployeeTime' },
    externalCode: leave.externalCode,
    userId: leave.userId,
    userIdNav: { __metadata: { uri: `User('${keyLiteral(leave.userId)}')` } },
    timeType: leave.timeType,
    timeTypeNav: { __metadata: { uri: `TimeType('${keyLiteral(leave.timeType)}')` } },
    startDate: isoToSfDate(leave.startDate),
    endDate: isoToSfDate(leave.endDate)
  }
}

/**
 * Merges a SuccessFactors upsert response entry (or error) with the leave that was sent.
 */
function toUpsertResult(leave, index, sf = {}) {
  const status = String(sf.status || (sf.httpCode >= 400 ? 'ERROR' : 'OK')).toUpperCase()
  return {
    index,
    externalCode: leave.externalCode,
    userId: leave.userId,
    timeType: leave.timeType,
    startDate: leave.startDate,
    endDate: leave.endDate,
    status: status === 'OK' ? 'OK' : 'ERROR',
    editStatus: sf.editStatus ?? null,
    httpCode: sf.httpCode != null ? Number(sf.httpCode) : null,
    message: sf.message ?? null,
    entityKey: sf.key ?? null
  }
}

module.exports = { normalizeLeave, toEmployeeTimePayload, toUpsertResult, defaultExternalCode }
