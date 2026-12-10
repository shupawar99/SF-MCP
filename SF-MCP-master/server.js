'use strict'
/**
 * Custom bootstrap: applies SF_* environment variables (loaded by CAP from .env in
 * development) to cds.requires.SFSF before any service connects to it.
 */
const cds = require('@sap/cds')
const { applyEnvCredentials } = require('./srv/lib/sf-client')

cds.on('loaded', () => applyEnvCredentials())

module.exports = cds.server
