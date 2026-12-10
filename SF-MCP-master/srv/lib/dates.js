'use strict'

/**
 * Date helpers for converting between ISO dates used by the CAP service / AI agents
 * and the Microsoft JSON date format used by SAP SuccessFactors OData v2:
 *   ISO 'YYYY-MM-DD'  <->  '/Date(<epoch ms>)/'
 */

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/
const SF_DATE = /^\/Date\((-?\d+)([+-]\d{4})?\)\/$/

/** Returns true if `value` is a real calendar date in strict YYYY-MM-DD format. */
function isIsoDate(value) {
  if (typeof value !== 'string') return false
  const m = ISO_DATE.exec(value)
  if (!m) return false
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const dt = new Date(Date.UTC(y, mo - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d
}

/** Converts an ISO date (YYYY-MM-DD) to epoch milliseconds at 00:00:00 UTC. */
function isoToEpochMs(iso) {
  if (!isIsoDate(iso)) throw new TypeError(`Invalid ISO date '${iso}', expected YYYY-MM-DD`)
  const [y, m, d] = iso.split('-').map(Number)
  return Date.UTC(y, m - 1, d)
}

/** Converts an ISO date (YYYY-MM-DD) to the SuccessFactors '/Date(<ms>)/' format. */
function isoToSfDate(iso) {
  return `/Date(${isoToEpochMs(iso)})/`
}

/** Parses a SuccessFactors '/Date(<ms>[+-hhmm])/' value to epoch ms (null if not a SF date). */
function sfDateToEpochMs(value) {
  if (typeof value !== 'string') return null
  const m = SF_DATE.exec(value)
  return m ? Number(m[1]) : null
}

/** Converts a SuccessFactors '/Date(<ms>)/' value to an ISO date 'YYYY-MM-DD'. */
function sfDateToIso(value) {
  if (value == null || value === '') return null
  const ms = sfDateToEpochMs(value)
  if (ms !== null) return new Date(ms).toISOString().slice(0, 10)
  if (typeof value === 'string' && isIsoDate(value.slice(0, 10))) return value.slice(0, 10)
  return null
}

/** Converts a SuccessFactors '/Date(<ms>+0000)/' value to an ISO timestamp. */
function sfDateToIsoTimestamp(value) {
  if (value == null || value === '') return null
  const ms = sfDateToEpochMs(value)
  if (ms !== null) return new Date(ms).toISOString()
  const d = new Date(value)
  return isNaN(d) ? null : d.toISOString()
}

/** 'YYYY-MM-DD' -> 'YYYYMMDD' (used to build deterministic external codes). */
function compactIso(iso) {
  return iso.replace(/-/g, '')
}

module.exports = {
  isIsoDate,
  isoToEpochMs,
  isoToSfDate,
  sfDateToEpochMs,
  sfDateToIso,
  sfDateToIsoTimestamp,
  compactIso
}
