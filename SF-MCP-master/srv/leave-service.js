'use strict'

const cds = require('@sap/cds')
const { normalizeLeave, toEmployeeTimePayload, toUpsertResult } = require('./lib/sf-payload')
const { upsertEmployeeTimes, adaptQueryForSF, remoteError } = require('./lib/sf-client')

const LOG = cds.log('leave-service')
const MAX_BULK = Math.max(1, Number(process.env.SF_BULK_MAX) || 500)

// Connection to the SuccessFactors OData v2 service (cds.requires.SFSF, model srv/external/SFSF.csn)
let sfapi
const connected = (async () => {
  // Let cds.serve finish registering all services of this tick first: with
  // `--profile mock` CAP serves SFSF as an in-process mock, registered right after us.
  await new Promise((resolve) => setImmediate(resolve))
  sfapi = await cds.connect.to('SFSF')
})()

/**
 * Implementation of LeaveManagementService – served via OData v4 (SAPUI5 app)
 * and MCP (@cap-js/mcp adapter) from the same handlers.
 */
module.exports = class LeaveManagementService extends cds.ApplicationService {
  async init() {
    await connected // sfapi is guaranteed to be ready before any handler runs

    const { TimeTypes, EmployeeTimes } = this.entities

    // ---- LLM for the A2A agent (@agent) ---------------------------------------
    // @cap-js/agents asks the service for its chat model via the `buildModel` event.
    // With GEMINI_API_KEY set (e.g. in .env) the agent uses Google Gemini through the
    // native LangChain connector; otherwise next() keeps cds.requires.llm (Anthropic /
    // OpenAI key from .env, SAP AI Core in production, or the mock LLM).
    // Use the native connector, not Gemini's OpenAI-compatible endpoint: that one
    // drops `thought_signature` on tool calls ("Function call is missing a thought_signature").
    this.on('buildModel', async (req, next) => {
      if (!process.env.GEMINI_API_KEY) return next()
      const { ChatGoogleGenerativeAI } = await import('@langchain/google-genai')
      const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite'
      LOG.info('agent uses Gemini model', model)
      return new ChatGoogleGenerativeAI({ apiKey: process.env.GEMINI_API_KEY, model })
    })

    // ---- Reads: delegate the projection queries to SuccessFactors ------------
    this.on('READ', [TimeTypes, EmployeeTimes], async (req) => {
      try {
        const result = await sfapi.run(adaptQueryForSF(req.query))
        // SuccessFactors returns __count as a string – OData V4 / UI5 expect a number
        if (result && typeof result.$count === 'string') result.$count = Number(result.$count)
        return result
      } catch (err) {
        throw remoteError(err, `read of ${req.target.name.split('.').pop()}`)
      }
    })

    // ---- Writes: POST /upsert?workflowConfirmed=true ---------------------------
    this.on('upsertLeave', async (req) => {
      const { leave, errors } = normalizeLeave(req.data)
      if (errors.length) return req.reject(400, errors.join('; '))

      const [sfResult] = await upsertEmployeeTimes(sfapi, [toEmployeeTimePayload(leave)])
      const result = toUpsertResult(leave, 0, sfResult)
      LOG.info('upsertLeave', result.externalCode, result.status, result.message ?? '')
      if (result.status !== 'OK') {
        return req.reject(sfResult?.httpCode >= 400 && sfResult.httpCode < 500 ? 400 : 502,
          `SuccessFactors rejected leave ${result.externalCode}: ${result.message ?? 'unknown error'}`)
      }
      return result
    })

    this.on('upsertBulkLeaves', async (req) => {
      const input = req.data.leaves
      if (!Array.isArray(input) || input.length === 0) return req.reject(400, 'leaves must contain at least one entry')
      if (input.length > MAX_BULK) return req.reject(400, `At most ${MAX_BULK} leaves can be upserted per call (got ${input.length})`)

      // validate all first – reject the whole call if any entry is invalid (nothing is sent)
      const leaves = [], errors = []
      input.forEach((each, i) => {
        const r = normalizeLeave(each, `leaves[${i}].`)
        if (r.errors.length) errors.push(...r.errors)
        else leaves.push(r.leave)
      })
      if (errors.length) return req.reject(400, errors.join('; '))

      const seen = new Map()
      leaves.forEach((l, i) => {
        if (seen.has(l.externalCode)) errors.push(`leaves[${i}] duplicates leaves[${seen.get(l.externalCode)}] (externalCode ${l.externalCode})`)
        else seen.set(l.externalCode, i)
      })
      if (errors.length) return req.reject(400, errors.join('; '))

      const sfResults = await upsertEmployeeTimes(sfapi, leaves.map(toEmployeeTimePayload))
      const results = leaves.map((l, i) => toUpsertResult(l, i, sfResults[i]))
      const succeeded = results.filter((r) => r.status === 'OK').length
      LOG.info(`upsertBulkLeaves: ${succeeded}/${results.length} succeeded`)
      return { total: results.length, succeeded, failed: results.length - succeeded, results }
    })

    // ---- Agent-friendly error messages ---------------------------------------
    // CAP's generic input validation raises errors carrying only a code (e.g.
    // ASSERT_DATA_TYPE); protocols like MCP pass err.message through verbatim.
    this.on('error', (err) => {
      const list = err.details?.length ? err.details : [err]
      for (const e of list) {
        if (e.message && e.message !== 'undefined') continue
        const [value, type] = e.args || []
        const field = e.target ?? e.element ?? 'input'
        e.message =
          e.code === 'ASSERT_DATA_TYPE'
            ? `Invalid value '${value}' for ${field}: expected ${type}${type === 'Date' ? ' in ISO format YYYY-MM-DD (e.g. 2026-12-15)' : ''}`
            : e.code === 'ASSERT_MANDATORY' || e.code === 'ASSERT_NOT_NULL'
              ? `Missing mandatory value for ${field}`
              : `${e.code ?? 'Error'}${field ? ` (${field})` : ''}${value !== undefined ? `: ${value}` : ''}`
      }
      if (err.details?.length && (!err.message || err.message === 'undefined')) {
        err.message = err.details.map((d) => d.message).join('; ')
      }
    })

    return super.init()
  }
}
