using { SFSF as external } from './external/SFSF.csn';

/**
 * Use-case specific service for SAP SuccessFactors leave (time-off) management.
 *
 * It is a thin, AI-agent friendly facade over the SuccessFactors OData v2 APIs
 * `TimeType` (leave types) and `EmployeeTime` (leave records), imported into
 * srv/external/SFSF.csn. Nothing is persisted locally: reads are delegated to
 * SuccessFactors with sfapi.run(req.query) and writes go to the SF `upsert` endpoint.
 */
@title      : 'Leave Management Service'
@description: 'SuccessFactors leave management: read leave types & employee leaves, upsert leaves (single or bulk)'
@requires   : ['LeaveViewer', 'LeaveAdmin']
@odata
@mcp
@mcp.instructions: ```
You manage employee leaves (time off) in SAP SuccessFactors.
Rules:
(1) If the user names a leave type in words (e.g. "sick leave", "vacation", "PTO") instead of giving a timeType code, FIRST query TimeTypes (e.g. SELECT externalCode, externalName, unit FROM TimeTypes WHERE externalName like '%Sick%') and use the matching externalCode as timeType. Never invent timeType codes; if several match, ask the user which one.
(2) Always pass dates to actions as ISO calendar dates in the format YYYY-MM-DD (e.g. 2026-12-15). Never send /Date(...)/ values or timestamps; the backend converts ISO dates to the SuccessFactors /Date(<epoch ms>)/ format. A single-day leave has startDate = endDate.
(3) Use upsertLeave for exactly one employee and one date range. Use upsertBulkLeaves whenever more than one employee or more than one leave date range is requested, sending all of them in a single call.
(4) To read existing leaves query EmployeeTimes filtered by userId, timeType, startDate, endDate and/or approvalStatus. Dates in CQL filters are also ISO strings, e.g. startDate >= '2026-01-01'.
(5) Queries are executed live in SuccessFactors (OData v2): use plain columns, comparisons (=, !=, <, <=, >, >=), in, between, contains()/startswith()/endswith() or like with % only at the start and/or end, combined with and/or/not, plus order by and limit. Aggregates (count, sum, group by), joins and expands are not supported; the result already includes the total count.
(6) Upserts are idempotent: if externalCode is omitted it is derived as <userId>_<timeType>_<startYYYYMMDD>_<endYYYYMMDD>, so repeating a request updates the same leave instead of creating a duplicate.
(7) After a write, report per-record status and any SuccessFactors error message back to the user.
```
service LeaveManagementService {

  // ---------------------------------------------------------------------------
  // Reads – projections on the imported SuccessFactors model (srv/external/SFSF.csn)
  // ---------------------------------------------------------------------------

  /**
   * Leave (time) types configured in SAP SuccessFactors Time Off, read live from
   * the OData v2 entity set `TimeType`. Use this entity to translate a leave name
   * given by a user (e.g. "Sick Leave") into its `externalCode`, which is the
   * `timeType` code required by `EmployeeTimes` and the upsert actions.
   */
  @title      : 'Leave Types'
  @description: 'Available SuccessFactors time types (leave types). externalCode is the code to pass as timeType'
  @readonly
  @cds.query.limit: { default: 100, max: 1000 }
  entity TimeTypes as projection on external.TimeType {
        /** Unique code of the time type, e.g. TT_SICK_REC. Use this value as `timeType` in leaves. */
        @title: 'Time Type Code'
        @description: 'Unique code of the leave type; pass it as timeType to EmployeeTimes filters and upsert actions'
    key externalCode,

        /** Human-readable name of the time type in the default language, e.g. "Sick Leave". */
        @title: 'Name'
        @description: 'Display name of the leave type in the default language. Search it with contains() when the user names a leave type'
        externalName_defaultValue as externalName,

        /** Unit in which leaves of this type are recorded: DAYS or HOURS. */
        @title: 'Unit'
        @description: 'Recording unit of the leave type, typically DAYS or HOURS'
        unit,

        /** Category of the time type, e.g. ABSENCE, ATTENDANCE or LEAVE_OF_ABSENCE. */
        @title: 'Category'
        @description: 'Category of the time type, for example ABSENCE, ATTENDANCE or LEAVE_OF_ABSENCE'
        category,

        /** Absence class of the time type (picklist code), if maintained. */
        @title: 'Absence Class'
        @description: 'Absence class code of the time type, if maintained'
        absenceClass,

        /** Country / region the time type is valid for (ISO 3166 alpha-3), if restricted. */
        @title: 'Country'
        @description: 'Country/region (ISO alpha-3 code) for which the leave type is valid, if restricted'
        country,

        /** Allowed fractions when the unit is DAYS, e.g. FULL_DAY or HALF_DAY. */
        @title: 'Allowed Fractions (Days)'
        @description: 'Allowed fractions for day-based leave types, e.g. FULL_DAY, HALF_DAY'
        allowedFractionsUnitDay,

        /** Allowed fractions when the unit is HOURS. */
        @title: 'Allowed Fractions (Hours)'
        @description: 'Allowed fractions for hour-based leave types'
        allowedFractionsUnitHour,

        /** Whether leaves of this type may be requested without an end date. */
        @title: 'Undetermined End Date Allowed'
        @description: 'True if a leave of this type may have an open (undetermined) end date'
        undeterminedEndDateAllowed,

        /** Whether flexible requesting (individual days) is allowed for this type. */
        @title: 'Flexible Requesting Allowed'
        @description: 'True if flexible requesting of individual days is allowed'
        flexibleRequestingAllowed,

        /** Code of the approval workflow configured for this time type, if any. */
        @title: 'Workflow Configuration'
        @description: 'Code of the approval workflow used for this leave type, if any'
        workflowConfiguration
  };

  /**
   * Employee leave (time-off) records stored in SAP SuccessFactors, read live from
   * the OData v2 entity set `EmployeeTime`. Filter by `userId`, `timeType`,
   * `startDate`, `endDate` and `approvalStatus`.
   */
  @title      : 'Employee Leaves'
  @description: 'Leave records of employees from SuccessFactors EmployeeTime. Filter by userId, timeType, startDate, endDate, approvalStatus'
  @readonly
  @cds.query.limit: { default: 100, max: 1000 }
  entity EmployeeTimes as projection on external.EmployeeTime {
        /** Unique code of the leave record, e.g. 70004_PTO_20261215_20261216. */
        @title: 'Leave Code'
        @description: 'Unique external code of the leave record'
    key externalCode,

        /** SuccessFactors user ID of the employee the leave belongs to, e.g. IO_ADMIN or 70004. */
        @title: 'User ID'
        @description: 'SuccessFactors userId of the employee'
        userId,

        /** Code of the leave type, see `TimeTypes.externalCode`. */
        @title: 'Time Type Code'
        @description: 'Leave type code; matches TimeTypes.externalCode'
        timeType,

        /** First day of the leave (ISO date YYYY-MM-DD). */
        @title: 'Start Date'
        @description: 'First day of the leave as ISO date YYYY-MM-DD'
        startDate,

        /** Last day of the leave (ISO date YYYY-MM-DD, inclusive). */
        @title: 'End Date'
        @description: 'Last day (inclusive) of the leave as ISO date YYYY-MM-DD'
        endDate,

        /** Approval status, e.g. APPROVED, PENDING, CANCELLED, REJECTED, PENDING_CANCELLATION. */
        @title: 'Approval Status'
        @description: 'Workflow approval status: APPROVED, PENDING, CANCELLED, REJECTED or PENDING_CANCELLATION'
        approvalStatus,

        /** Duration of the leave in days, as calculated by SuccessFactors. */
        @title: 'Quantity (Days)'
        @description: 'Leave duration in days as calculated by SuccessFactors'
        quantityInDays,

        /** Duration of the leave in hours, as calculated by SuccessFactors. */
        @title: 'Quantity (Hours)'
        @description: 'Leave duration in hours as calculated by SuccessFactors'
        quantityInHours,

        /** Quantity deducted from the employee's time account. */
        @title: 'Deduction Quantity'
        @description: 'Amount deducted from the time account balance'
        deductionQuantity,

        /** Free-text comment entered for the leave. */
        @title: 'Comment'
        @description: 'Free-text comment of the leave request'
        comment,

        /** Timestamp of the last change in SuccessFactors (UTC). */
        @title: 'Last Modified'
        @description: 'UTC timestamp of the last change in SuccessFactors'
        lastModifiedDateTime
  };

  // ---------------------------------------------------------------------------
  // Types
  // ---------------------------------------------------------------------------

  /** One leave to create or update in SuccessFactors. */
  @title      : 'Leave Input'
  @description: 'A single leave (employee, leave type and date range) to upsert'
  type LeaveInput {
    /** SuccessFactors userId of the employee, e.g. IO_ADMIN. */
    @title: 'User ID'
    @description: 'SuccessFactors userId of the employee'
    @mandatory
    userId       : String(100);

    /** Leave type code (TimeTypes.externalCode), e.g. TT_SICK_REC. */
    @title: 'Time Type Code'
    @description: 'Leave type code from TimeTypes.externalCode. Query TimeTypes first if only a name is known'
    @mandatory
    timeType     : String(128);

    /** First day of the leave, ISO date YYYY-MM-DD. */
    @title: 'Start Date'
    @description: 'First day of the leave, ISO date YYYY-MM-DD'
    @mandatory
    startDate    : Date;

    /** Last day of the leave (inclusive), ISO date YYYY-MM-DD. Same as startDate for one day. */
    @title: 'End Date'
    @description: 'Last day (inclusive) of the leave, ISO date YYYY-MM-DD. Equal to startDate for a single day'
    @mandatory
    endDate      : Date;

    /** Optional explicit leave code. Defaults to <userId>_<timeType>_<startYYYYMMDD>_<endYYYYMMDD>. */
    @title: 'Leave Code'
    @description: 'Optional externalCode of the leave. Omit to derive it deterministically; pass an existing code to update that leave'
    externalCode : String(128);
  }

  /** Outcome of upserting one leave record in SuccessFactors. */
  @title      : 'Upsert Result'
  @description: 'Per-record result returned by the SuccessFactors upsert endpoint'
  type UpsertResult {
    /** Position of the record in the request (0-based). */
    @title: 'Index'
    @description: 'Position of the record in the request, starting at 0'
    index        : Integer;
    /** externalCode of the leave that was written. */
    @title: 'Leave Code'
    @description: 'externalCode of the leave record'
    externalCode : String(128);
    /** Employee userId of the record. */
    @title: 'User ID'
    @description: 'SuccessFactors userId of the employee'
    userId       : String(100);
    /** Leave type code of the record. */
    @title: 'Time Type Code'
    @description: 'Leave type code of the record'
    timeType     : String(128);
    /** Start date sent (ISO). */
    @title: 'Start Date'
    @description: 'Start date of the leave, ISO YYYY-MM-DD'
    startDate    : Date;
    /** End date sent (ISO). */
    @title: 'End Date'
    @description: 'End date of the leave, ISO YYYY-MM-DD'
    endDate      : Date;
    /** OK if SuccessFactors accepted the record, otherwise ERROR. */
    @title: 'Status'
    @description: 'OK when the record was written, ERROR otherwise'
    status       : String(16);
    /** SuccessFactors edit status, e.g. UPSERTED, INSERTED or UPDATED. */
    @title: 'Edit Status'
    @description: 'SuccessFactors edit status such as UPSERTED, INSERTED or UPDATED'
    editStatus   : String(32);
    /** HTTP status code reported by SuccessFactors for the record. */
    @title: 'HTTP Code'
    @description: 'HTTP status reported by SuccessFactors for this record'
    httpCode     : Integer;
    /** Error or info message from SuccessFactors. */
    @title: 'Message'
    @description: 'Error or informational message from SuccessFactors'
    message      : String(5000);
    /** Entity key returned by SuccessFactors. */
    @title: 'Key'
    @description: 'Entity key returned by SuccessFactors, e.g. EmployeeTime/externalCode=..'
    entityKey    : String(500);
  }

  /** Summary of a bulk upsert. */
  @title      : 'Bulk Upsert Result'
  @description: 'Totals and per-record results of a bulk leave upsert'
  type BulkUpsertResult {
    /** Number of records sent. */
    @title: 'Total'
    @description: 'Number of leave records processed'
    total     : Integer;
    /** Number of records written successfully. */
    @title: 'Succeeded'
    @description: 'Number of records with status OK'
    succeeded : Integer;
    /** Number of records that failed. */
    @title: 'Failed'
    @description: 'Number of records with status ERROR'
    failed    : Integer;
    /** Per-record results, in request order. */
    @title: 'Results'
    @description: 'Per-record results in request order'
    results   : many UpsertResult;
  }

  // ---------------------------------------------------------------------------
  // Writes
  // ---------------------------------------------------------------------------

  /**
   * Creates or updates ONE leave for ONE employee in SAP SuccessFactors
   * (EmployeeTime upsert). Dates must be ISO YYYY-MM-DD; they are converted to
   * the SuccessFactors /Date(<epoch ms>)/ format by the backend.
   * For several employees or several date ranges use `upsertBulkLeaves`.
   */
  @title      : 'Upsert Leave'
  @description: 'Create or update a single leave for one employee in SuccessFactors. Dates as ISO YYYY-MM-DD'
  @requires   : 'LeaveAdmin'
  action upsertLeave(
    /** SuccessFactors userId of the employee, e.g. IO_ADMIN. */
    @title: 'User ID'
    @description: 'SuccessFactors userId of the employee'
    @mandatory
    userId       : String(100),

    /** Leave type code (TimeTypes.externalCode), e.g. TT_SICK_REC. */
    @title: 'Time Type Code'
    @description: 'Leave type code from TimeTypes.externalCode. Query TimeTypes first if only a name is known'
    @mandatory
    timeType     : String(128),

    /** First day of the leave, ISO date YYYY-MM-DD. */
    @title: 'Start Date'
    @description: 'First day of the leave, ISO date YYYY-MM-DD, e.g. 2026-12-15'
    @mandatory
    startDate    : Date,

    /** Last day of the leave (inclusive), ISO date YYYY-MM-DD. */
    @title: 'End Date'
    @description: 'Last day (inclusive) of the leave, ISO date YYYY-MM-DD. Equal to startDate for a single day'
    @mandatory
    endDate      : Date,

    /** Optional explicit leave code; derived deterministically when omitted. */
    @title: 'Leave Code'
    @description: 'Optional externalCode. Omit to derive <userId>_<timeType>_<startYYYYMMDD>_<endYYYYMMDD>; pass an existing code to update that leave'
    externalCode : String(128)
  ) returns UpsertResult;

  /**
   * Creates or updates MANY leaves in one SuccessFactors upsert call: several
   * employees and/or several date ranges. Each entry is validated; dates must be
   * ISO YYYY-MM-DD. Returns totals plus a per-record status.
   */
  @title      : 'Upsert Bulk Leaves'
  @description: 'Create or update leaves for multiple employees and/or multiple date ranges in one call. Dates as ISO YYYY-MM-DD'
  @requires   : 'LeaveAdmin'
  action upsertBulkLeaves(
    /** The leaves to upsert (1..500 entries). */
    @title: 'Leaves'
    @description: 'List of leaves to upsert, each with userId, timeType, startDate, endDate and optional externalCode (max 500)'
    @mandatory
    leaves : many LeaveInput
  ) returns BulkUpsertResult;
}
