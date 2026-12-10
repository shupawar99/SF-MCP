'use strict'

const { test, before } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const cds = require('@sap/cds')

const { isoToSfDate, sfDateToIso, isIsoDate } = require('../srv/lib/dates')
const { adaptQueryForSF } = require('../srv/lib/sf-client')
const { normalizeLeave, toEmployeeTimePayload, toUpsertResult } = require('../srv/lib/sf-payload')

let TimeTypes, EmployeeTimes
before(async () => {
  const csn = await cds.load(path.join(__dirname, '../srv/leave-service.cds'))
  const m = cds.linked(cds.compile.for.nodejs(csn))
  TimeTypes = m.definitions['LeaveManagementService.TimeTypes']
  EmployeeTimes = m.definitions['LeaveManagementService.EmployeeTimes']
})


test('ISO <-> SuccessFactors /Date()/ conversion matches the reference payload', () => {
  assert.equal(isoToSfDate('2026-12-15'), '/Date(1797292800000)/')
  assert.equal(isoToSfDate('2026-12-16'), '/Date(1797379200000)/')
  assert.equal(sfDateToIso('/Date(1797292800000)/'), '2026-12-15')
  assert.equal(sfDateToIso('/Date(1797292800000+0000)/'), '2026-12-15')
  assert.equal(isIsoDate('2026-02-30'), false)
  assert.equal(isIsoDate('15/12/2026'), false)
})

test('builds the exact EmployeeTime upsert payload', () => {
  const { leave, errors } = normalizeLeave({
    userId: 'IO_ADMIN', timeType: 'TT_SICK_REC', startDate: '2026-12-15', endDate: '2026-12-16',
    externalCode: '70004_PTO_20261215_20261216'
  })
  assert.deepEqual(errors, [])
  assert.deepEqual(toEmployeeTimePayload(leave), {
    __metadata: { uri: 'EmployeeTime', type: 'SFOData.EmployeeTime' },
    externalCode: '70004_PTO_20261215_20261216',
    userId: 'IO_ADMIN',
    userIdNav: { __metadata: { uri: "User('IO_ADMIN')" } },
    timeType: 'TT_SICK_REC',
    timeTypeNav: { __metadata: { uri: "TimeType('TT_SICK_REC')" } },
    startDate: '/Date(1797292800000)/',
    endDate: '/Date(1797379200000)/'
  })
})

test('derives a deterministic externalCode and validates input', () => {
  const ok = normalizeLeave({ userId: '70004', timeType: 'PTO', startDate: '2026-12-15', endDate: '2026-12-16' })
  assert.equal(ok.leave.externalCode, '70004_PTO_20261215_20261216')
  assert.match(normalizeLeave({ userId: 'a', timeType: 'b', startDate: '2026-12-17', endDate: '2026-12-16' }).errors[0], /before startDate/)
  assert.match(normalizeLeave({ userId: 'a', timeType: 'b', startDate: '12/15/2026', endDate: '2026-12-16' }).errors[0], /ISO/)
  assert.equal(normalizeLeave({}).errors.length, 4)
  // quotes are escaped inside navigation URIs
  const q = normalizeLeave({ userId: "O'Neil", timeType: 'PTO', startDate: '2026-12-15', endDate: '2026-12-15' })
  assert.equal(toEmployeeTimePayload(q.leave).userIdNav.__metadata.uri, "User('O''Neil')")
})

test('maps SF upsert results', () => {
  const leave = { externalCode: 'X', userId: 'u', timeType: 't', startDate: '2026-01-01', endDate: '2026-01-01' }
  assert.equal(toUpsertResult(leave, 0, { status: 'OK', editStatus: 'UPSERTED', httpCode: 200 }).status, 'OK')
  const err = toUpsertResult(leave, 1, { status: 'ERROR', httpCode: 400, message: 'bad' })
  assert.equal(err.status, 'ERROR')
  assert.equal(err.message, 'bad')
})

test('service entities are projections on the imported SuccessFactors model', () => {
  assert.equal(TimeTypes.query.SELECT.from.ref[0], 'SFSF.TimeType')
  assert.equal(EmployeeTimes.query.SELECT.from.ref[0], 'SFSF.EmployeeTime')
  assert.ok(TimeTypes.elements.externalName, 'externalName_defaultValue is exposed as externalName')
  assert.equal(EmployeeTimes.elements.startDate.type, 'cds.Date')
  assert.equal(EmployeeTimes.keys.externalCode.type, 'cds.String')
})

test('rewrites like into OData v2 compatible functions', () => {
  const q = adaptQueryForSF(cds.parse.cql(
    "SELECT from TimeTypes where externalName like '%Sick%' and externalCode like 'TT%' and (unit like '%S' or country not like '%A%')"
  ))
  const w = JSON.stringify(q.SELECT.where)
  assert.match(w, /"func":"contains","args":\[\{"ref":\["externalName"\]\},\{"val":"Sick"\}\]/)
  assert.match(w, /"func":"startswith","args":\[\{"ref":\["externalCode"\]\},\{"val":"TT"\}\]/)
  assert.match(w, /"func":"endswith","args":\[\{"ref":\["unit"\]\},\{"val":"S"\}\]/)
  assert.match(w, /"not",\{"func":"contains","args":\[\{"ref":\["country"\]\}/)
  assert.doesNotMatch(w, /like/)
})
