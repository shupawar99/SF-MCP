'use strict'

/**
 * Helpers around the SuccessFactors OData v2 remote service `SFSF`
 * (cds.requires.SFSF, kind odata-v2, model srv/external/SFSF.csn).
 *
 * Local credentials (development profile) come from `.cdsrc-private.json` or from
 * these environment variables (also read from a local `.env` file):
 *   SF_BASE_URL            SF API host, e.g. https://apisalesdemo8.successfactors.com
 *   SF_USERNAME            Basic Auth user, usually <user>@<companyId>
 *   SF_PASSWORD            Basic Auth password
 * Upsert options:
 *   SF_UPSERT_PATH         default /odata/v2/upsert (resolved relative to the service path)
 *   SF_WORKFLOW_CONFIRMED  appends ?workflowConfirmed=true, default true
 */

const cds = require('@sap/cds')
const { sfDateToIso } = require('./dates')

const LOG = cds.log('sfsf')

/** Applies SF_* environment variables to cds.requires.SFSF.credentials (Basic Auth). */
function applyEnvCredentials() {
  const req = cds.env.requires.SFSF
  if (!req || !req.credentials || req.credentials.destination) return
  const creds = req.credentials
  if (process.env.SF_BASE_URL) creds.url = process.env.SF_BASE_URL.replace(/\/$/, '')
  if (process.env.SF_USERNAME) creds.username = process.env.SF_USERNAME
  if (process.env.SF_PASSWORD) creds.password = process.env.SF_PASSWORD
  if (!creds.url) {
    LOG.warn('cds.requires.SFSF.credentials.url is empty – set SF_BASE_URL (.env) or credentials in .cdsrc-private.json, ' +
      'or run with --profile mock')
  }
}

/** Extracts a readable message from a SuccessFactors / HTTP error. */
function sfErrorMessage(err) {
  const data = err?.reason?.response?.data ?? err?.response?.data ?? err?.reason?.data
  const sfMsg = data?.error?.message?.value ?? data?.error?.message ?? (typeof data === 'string' ? data : undefined)
  const status = err?.reason?.response?.status ?? err?.response?.status ?? err?.statusCode ?? err?.status
  return { status, message: sfMsg || err?.message || String(err) }
}

function remoteError(err, what) {
  const { status, message } = sfErrorMessage(err)
  const e = new Error(`SuccessFactors ${what} failed${status ? ` (HTTP ${status})` : ''}: ${message}`)
  e.status = status === 401 || status === 403 ? 502 : status >= 400 && status < 500 ? 400 : 502
  e.code = 'SFSF_ERROR'
  return e
}

/**
 * OData v2 has no `like` operator, and CAP's odata-v2 remote service would send it
 * as-is. Rewrites `x like '%a%'` / `'a%'` / `'%a'` (optionally `not like`) to
 * contains / startswith / endswith, which CAP translates to substringof/startswith/endswith.
 * Mutates and returns the query.
 */
function adaptQueryForSF(query) {
  const rewrite = (xpr) => {
    if (!Array.isArray(xpr)) return xpr
    const out = []
    for (let i = 0; i < xpr.length; i++) {
      const x = xpr[i]
      const op = typeof xpr[i + 1] === 'string' ? xpr[i + 1].toLowerCase() : null
      const negated = op === 'not' && String(xpr[i + 2]).toLowerCase() === 'like'
      if (x?.ref && (op === 'like' || op === 'not like' || negated)) {
        const patIdx = negated ? i + 3 : i + 2
        const pattern = xpr[patIdx]?.val
        const core = typeof pattern === 'string' ? pattern.replace(/^%|%$/g, '') : null
        if (core !== null && !core.includes('%')) {
          const starts = pattern.startsWith('%'), ends = pattern.endsWith('%')
          const func = starts && ends ? 'contains' : ends ? 'startswith' : starts ? 'endswith' : null
          const expr = func ? { func, args: [x, { val: core }] } : null
          if (op !== 'like') out.push('not')
          if (expr) out.push(expr)
          else out.push(x, '=', { val: core })
          i = patIdx
          if (String(xpr[i + 1]).toLowerCase() === 'escape') i += 2
          continue
        }
      }
      out.push(x?.xpr ? { ...x, xpr: rewrite(x.xpr) } : x)
    }
    return out
  }
  const S = query?.SELECT
  if (S?.where) S.where = rewrite(S.where)
  if (S?.having) S.having = rewrite(S.having)
  const root = S?.from?.ref?.[0]
  if (root?.where) root.where = rewrite(root.where)
  return query
}

/** Upsert path relative to the SFSF service path (which already ends in /odata/v2). */
function upsertPath() {
  let p = process.env.SF_UPSERT_PATH || '/odata/v2/upsert'
  p = p.replace(/^\/?odata\/v2(?=\/)/i, '')
  if (!p.startsWith('/')) p = '/' + p
  const confirmed = !/^(false|0|no)$/i.test(process.env.SF_WORKFLOW_CONFIRMED ?? 'true')
  return confirmed ? `${p}${p.includes('?') ? '&' : '?'}workflowConfirmed=true` : p
}

/**
 * Sends EmployeeTime payloads to SuccessFactors in ONE request:
 *
 *   sfapi.send({ method: 'POST', path: '/upsert?workflowConfirmed=true', data: [ ...payloads ] })
 *
 * SuccessFactors answers with one status entry per record
 * ({ key, status, editStatus, message, index, httpCode }); returned in request order.
 */
async function upsertEmployeeTimes(sfapi, payloads) {
  if (!(sfapi instanceof cds.RemoteService)) return mockUpsert(sfapi, payloads)

  const path = upsertPath()
  LOG.info(`POST ${path} with ${payloads.length} EmployeeTime record(s)`)
  let body
  try {
    body = await sfapi.send({ method: 'POST', path, data: payloads })
  } catch (err) {
    // whole request rejected (auth, malformed payload, ...): every record failed
    const { status, message } = sfErrorMessage(err)
    LOG.error('Upsert request failed', status ?? '', message)
    return payloads.map(() => ({ status: 'ERROR', httpCode: status ?? 500, message }))
  }

  const d = body?.d ?? body
  const list = Array.isArray(d) ? d : d?.results ?? (d ? [d] : [])
  const results = payloads.map(() => null)
  list.forEach((r, j) => {
    const i = r?.index != null && Number.isInteger(Number(r.index)) ? Number(r.index) : j
    if (i >= 0 && i < results.length) results[i] = r
  })
  return results.map((r) => r ?? { status: 'ERROR', message: 'No result returned by SuccessFactors for this record' })
}

/**
 * `cds watch --profile mock`: SFSF is mocked in-process by CAP (no credentials) and
 * backed by SQLite seeded from srv/external/data. Receives the real SF payloads
 * (/Date(ms)/ values, __metadata) and answers like the SF upsert endpoint.
 */
async function mockUpsert(sfapi, payloads) {
  const results = []
  for (const [index, p] of payloads.entries()) {
    const startDate = sfDateToIso(p.startDate), endDate = sfDateToIso(p.endDate)
    if (!p.__metadata?.uri || !p.__metadata?.type || !startDate || !endDate) {
      results.push({ index, status: 'ERROR', httpCode: 400, message: 'Malformed EmployeeTime payload' })
      continue
    }
    const type = await sfapi.run(SELECT.one.from('SFSF.TimeType').columns('externalCode').where({ externalCode: p.timeType }))
    if (!type) {
      results.push({ index, status: 'ERROR', httpCode: 400, message: `[mock] TimeType '${p.timeType}' does not exist` })
      continue
    }
    const existing = await sfapi.run(SELECT.one.from('SFSF.EmployeeTime').columns('approvalStatus').where({ externalCode: p.externalCode }))
    await sfapi.run(UPSERT.into('SFSF.EmployeeTime').entries({
      externalCode: p.externalCode,
      userId: p.userId,
      timeType: p.timeType,
      startDate,
      endDate,
      approvalStatus: existing?.approvalStatus ?? 'PENDING',
      quantityInDays: (Date.parse(endDate) - Date.parse(startDate)) / 86400000 + 1,
      lastModifiedDateTime: new Date().toISOString()
    }))
    results.push({
      index, key: `EmployeeTime/externalCode=${p.externalCode}`, status: 'OK',
      editStatus: existing ? 'UPDATED' : 'INSERTED', httpCode: existing ? 204 : 201, message: null
    })
  }
  return results
}

module.exports = { upsertEmployeeTimes, adaptQueryForSF, applyEnvCredentials, sfErrorMessage, remoteError }
