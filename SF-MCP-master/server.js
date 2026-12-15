'use strict'
/**
 * Custom bootstrap: applies SF_* environment variables (loaded by CAP from .env in
 * development) to cds.requires.SFSF before any service connects to it.
 */
const cds = require('@sap/cds')
const { applyEnvCredentials } = require('./srv/lib/sf-client')

cds.on('loaded', () => applyEnvCredentials())

// Development only (mocked / basic auth): the A2A endpoint answers 401 as a JSON-RPC
// error without a `WWW-Authenticate` challenge. Browsers then neither prompt for
// login nor send the Basic credentials they cached for /odata/..., so the
// "AI Assistant" tab of the SAPUI5 app fails with 401. Add the same challenge CAP
// sends for OData, so the browser logs in for /a2a too.
cds.on('bootstrap', (app) => {
  const kind = cds.env.requires.auth?.kind
  if (kind !== 'mocked' && kind !== 'basic') return
  app.use('/a2a', (req, res, next) => {
    const writeHead = res.writeHead
    res.writeHead = function (status, ...rest) {
      if (status === 401 && !this.hasHeader('WWW-Authenticate')) this.setHeader('WWW-Authenticate', 'Basic realm="Users"')
      return writeHead.call(this, status, ...rest)
    }
    next()
  })
})

module.exports = cds.server
