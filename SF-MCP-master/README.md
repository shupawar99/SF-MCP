# SuccessFactors Leave Management: CAP + SAPUI5 + MCP

A SAP CAP (Node.js) application that exposes SAP SuccessFactors leave management
(`TimeType`, `EmployeeTime`, upsert) to **AI agents via the Model Context Protocol**, using the
official [`@cap-js/mcp`](https://cap.cloud.sap/docs/guides/ai/cap-mcp) adapter. It also ships a
SAPUI5 app for people to use.

```
 AI agent (Claude, VS Code, Cursor, MCP Inspector)        SAPUI5 app (browser)
            │  MCP (streamable HTTP)                            │  OData V4
            ▼  /mcp/leave-management                            ▼  /odata/v4/leave-management
 ┌──────────────────────── LeaveManagementService (@mcp @odata) ─────────────────────────┐
 │  @readonly TimeTypes, EmployeeTimes  ──►  projections on SFSF.TimeType / SFSF.EmployeeTime│
 │                                          (sfapi.run(req.query))                         │
 │  action upsertLeave / upsertBulkLeaves ──►  ISO → /Date(ms)/ + upsert payload           │
 └──────────────────────────────────────────┬──────────────────────────────────────────────┘
                                            ▼  cds.requires.SFSF (kind odata-v2, model srv/external/SFSF.csn)
                         https://apisalesdemo8.successfactors.com/odata/v2/{TimeType|EmployeeTime|upsert}
```

## How the CAP MCP guidelines are applied

| Guideline | Implementation |
|---|---|
| Use only the official plugin | `@cap-js/mcp` is in `package.json`. There is no hand-written `/mcp` route and no direct use of the MCP SDK. |
| One service per use case | `srv/leave-service.cds` defines `LeaveManagementService`, annotated with `@mcp` (plus `@odata` for the UI). Agents see only leave-management capabilities. |
| Queries and actions | `TimeTypes` and `EmployeeTimes` are `@readonly` entities that agents read through the `query` tool (CQL). The writes `upsertLeave` and `upsertBulkLeaves` are CAP `action`s. |
| One tool per action | `cds.mcp.per_action_tool: true`, so the tools are `describe`, `query`, `upsertLeave` and `upsertBulkLeaves`. |
| Rich context for the LLM | `/** doc */`, `@title` and `@description` are on the service, every entity, element, type, action and parameter. The service-level `@mcp.instructions` cover: query TimeTypes first when given a leave name, always send ISO dates, and use `upsertBulkLeaves` for several employees or date ranges. |
| Local autowiring and inspection | `cds.mcp.autowire: { user: "alice", password: "" }`. The app works with `cds watch`, with `cds compile … --to mcp` (server card) and with `npx @modelcontextprotocol/inspector`. |

## Project structure

```
package.json                    cds config: mcp, SFSF (odata-v2) remote service, auth, profiles
server.js                       applies SF_* env vars to cds.requires.SFSF.credentials
srv/external/SFSF.edmx          SuccessFactors $metadata (TimeType, EmployeeTime) from the tenant
srv/external/SFSF.csn           imported model (cds import SFSF.edmx --as csn)
srv/external/data/              CSV seed data for the CAP-mocked SFSF (profile "mock" only)
srv/leave-service.cds           LeaveManagementService: projections on SFSF + actions, @mcp, docs
srv/leave-service.js            sfapi = cds.connect.to("SFSF"); READ → sfapi.run(req.query); upserts
srv/lib/sf-client.js            upsert via sfapi.send, like → contains rewrite, errors, mock upsert
srv/lib/sf-payload.js           validation + EmployeeTime upsert payload
srv/lib/dates.js                ISO YYYY-MM-DD ⇄ /Date(<epoch ms>)/
app/leave-manager/webapp/       SAPUI5 app (leave types, leaves, single + bulk upsert)
app/xs-app.json, package.json   SAP Application Router (production)
mta.yaml, xs-security.json      BTP Cloud Foundry deployment, roles LeaveViewer / LeaveAdmin
test/unit.test.js               unit tests (payload, dates, projections, like rewrite)
```

## Run locally

```bash
npm install
```

### A) Against SuccessFactors

`package.json` contains no credentials. Put them in **`.cdsrc-private.json`**, which is git-ignored.
Copy `.cdsrc-private.json.example`:

```json
{ "requires": { "SFSF": { "[development]": { "credentials": {
    "url": "https://apisalesdemo8.successfactors.com", "authentication": "BasicAuthentication",
    "path": "/odata/v2", "username": "<user>@<companyId>", "password": "<password>" } } } } }
```

Alternatively, set `SF_BASE_URL`, `SF_USERNAME` and `SF_PASSWORD` in `.env`. CAP loads that file
only in development, and `server.js` applies these values over the credentials above.

```bash
cds watch          # or: npm run watch
```

### B) Offline with mock data (no SuccessFactors credentials needed)

```bash
cds watch --profile mock     # or: npm run watch:mock
```

In this profile `SFSF` has no credentials, so CAP mocks it in-process. Data lives in in-memory
SQLite, seeded from `srv/external/data/SFSF-*.csv`. `sfapi.run(req.query)` runs against the mock,
and upserts receive the real SuccessFactors payload, including the `/Date(ms)/` values.

Endpoints (http://localhost:4004):

| What | URL |
|---|---|
| SAPUI5 app | http://localhost:4004/leave-manager/webapp/index.html |
| OData V4 | http://localhost:4004/odata/v4/leave-management |
| **MCP server** | http://localhost:4004/mcp/leave-management |

Mocked users (development only): `alice` has the roles LeaveAdmin and LeaveViewer, so she can read
and write. `bob` has LeaveViewer only, so he can read but gets 403 on upserts. Both have an empty
password.

### Refreshing the SuccessFactors model

`srv/external/SFSF.edmx` holds the `$metadata` of `TimeType` and `EmployeeTime`, downloaded from
`<SF_BASE_URL>/odata/v2/TimeType,EmployeeTime/$metadata`. After data-model changes in
SuccessFactors, download the file again and re-import it:

```bash
cds import srv/external/SFSF.edmx --as csn --no-save --force
```

`--no-save` keeps your `cds.requires.SFSF` configuration unchanged.

## Using the MCP server

### Autowiring

In the `development` profile, `@cap-js/mcp` registers the server in local AI clients when the app
starts and removes the entry again on shutdown. Today it writes to `~/.claude.json` (Claude Code)
and `~/.config/opencode/opencode.json`, as `cds:LeaveManagementService` with
`Authorization: Basic alice:`. The credentials come from `cds.mcp.autowire` in `package.json`. To
turn autowiring off, set `"autowire": false`.

### MCP Inspector

```bash
cds watch --profile mock
npx @modelcontextprotocol/inspector      # or: npm run inspector
```

In the Inspector, choose **Add server manually**, set the transport to **Streamable HTTP**, set the
URL to `http://localhost:4004/mcp/leave-management`, and add the header
`Authorization: Basic YWxpY2U6` (that is `alice:`). Then click **Connect** and open **Tools**.

### Server card

```bash
cds compile srv/leave-service.cds --to mcp     # or: npm run server-card
```

### Tools exposed

| Tool | Purpose |
|---|---|
| `describe` | Entities, elements, actions and parameters, including all doc comments |
| `query` | CQL `SELECT` on `TimeTypes` or `EmployeeTimes`, read live from SuccessFactors |
| `upsertLeave` | One employee and one date range: `userId`, `timeType`, `startDate`, `endDate` (ISO), optional `externalCode` |
| `upsertBulkLeaves` | `leaves: [{ userId, timeType, startDate, endDate, externalCode? }]` for several employees and/or ranges (max 500) in one tool call |

Example prompts:

* "Which leave types exist for absences counted in hours?"
* "Show IO_ADMIN's approved leaves in 2026."
* "Book sick leave for IO_ADMIN on 15–16 December 2026." The agent queries `TimeTypes` for "Sick",
  then calls `upsertLeave` with `timeType: "TT_SICK_REC"`, `startDate: "2026-12-15"` and
  `endDate: "2026-12-16"`.
* "Give 70004, 70005 and 70006 PTO from 2027-01-04 to 2027-01-08." The agent calls `upsertBulkLeaves`.

### Payload sent to SuccessFactors

`POST {SF_UPSERT_PATH}?workflowConfirmed=true` (default `/odata/v2/upsert`). All leaves of a call
go in **one request** as a JSON array, one entry per leave. Each entry's `__metadata` carries
**both `uri` and `type`**. With `type` alone, SuccessFactors rejects array entries with
"entity type is NOT allowed to be null or empty":

```json
{
  "__metadata": { "uri": "EmployeeTime", "type": "SFOData.EmployeeTime" },
  "externalCode": "70004_PTO_20261215_20261216",
  "userId": "IO_ADMIN",
  "userIdNav":   { "__metadata": { "uri": "User('IO_ADMIN')" } },
  "timeType": "TT_SICK_REC",
  "timeTypeNav": { "__metadata": { "uri": "TimeType('TT_SICK_REC')" } },
  "startDate": "/Date(1797292800000)/",
  "endDate": "/Date(1797379200000)/"
}
```

* Dates are ISO `YYYY-MM-DD` converted to `/Date(<epoch ms at 00:00 UTC>)/`.
* If `externalCode` is omitted, it is derived as `<userId>_<timeType>_<startYYYYMMDD>_<endYYYYMMDD>`.
  This makes upserts idempotent: sending the same request again updates the same leave.
* Validation runs before anything is sent. Required fields, real calendar dates, `endDate ≥ startDate`,
  duplicates within one bulk call and the bulk size limit are all checked. If any entry is invalid,
  the whole call is rejected with a message the agent can act on.
* SuccessFactors returns a status for each record (`OK`/`ERROR`, `editStatus`, `httpCode`,
  `message`). The results are returned in request order, and one failed record doesn't affect the
  others.
* Set `SF_WORKFLOW_CONFIRMED=false` to leave out `workflowConfirmed=true`.

### Supported queries

Queries go to SuccessFactors with `sfapi.run(req.query)`. CAP's `odata-v2` remote service
translates the projection, including the alias `externalName` → `externalName_defaultValue`, into
OData v2 `$select`, `$filter`, `$orderby`, `$top`, `$skip` and `$inlinecount`. The following are
supported:

* plain columns
* `=`, `!=`, `<`, `<=`, `>`, `>=`
* `in`, `between`
* `contains`, `startswith`, `endswith`
* `like` with `%` only at the start and/or end. OData v2 has no `like`, so the handler rewrites it
  to the functions above.
* `and`, `or`, `not`
* key access, `order by`, `limit`/`offset`, and the total count

Aggregates, `group by` and joins are not supported. The `@mcp.instructions` tell the agent this.

## Configuration (environment variables)

| Variable | Default | Purpose |
|---|---|---|
| `SF_BASE_URL` | – (or `.cdsrc-private.json`) | SuccessFactors API host (development) |
| `SF_USERNAME` / `SF_PASSWORD` | – (or `.cdsrc-private.json`) | Basic Auth (development) |
| `SF_UPSERT_PATH` | `/odata/v2/upsert` | Upsert endpoint. It is resolved relative to the SFSF service path, so the request goes to `/upsert` |
| `SF_WORKFLOW_CONFIRMED` | `true` | Adds `?workflowConfirmed=true` to the upsert call |
| `SF_BULK_MAX` | `500` | Maximum leaves per `upsertBulkLeaves` call |

## Deploy to SAP BTP (Cloud Foundry)

1. Create a destination named **`SFSF`** with URL `https://apisalesdemo8.successfactors.com`. The
   service path `odata/v2/` comes from `package.json`. Use
   BasicAuthentication for a technical user, or OAuth2SAMLBearerAssertion for principal propagation.
2. Run `mbt build && cf deploy mta_archives/sf-leave-mcp_1.0.0.mtar`.
3. Assign the role collections `SFLeaveViewer` / `SFLeaveAdmin`.

The UI is served by the approuter at `/leave-manager/`. MCP clients call the **srv** route directly,
at `https://<srv-url>/mcp/leave-management`, with `Authorization: Bearer <XSUAA JWT>`. For
technical clients, the client-credentials token carries both scopes through `authorities` in
`xs-security.json`.

> **Production notes from the CAP MCP guide.** The adapter does not yet fully implement the XSUAA
> OAuth flow for interactive MCP clients. It has no rate limiting, audit logging or human approval
> step. For production agent traffic, put an MCP gateway in front (for example SAP's agent gateway).
> The [SAP API Policy](https://help.sap.com/doc/sap-api-policy) still applies to data exposed
> through MCP.

## Tests

```bash
npm test
```

The tests check that the payload matches the reference exactly, the date conversion, input
validation, and the CQN → OData v2 translation and row mapping.

## Built-in AI agent (A2A) and chat

Besides the MCP server, `@cap-js/agents` turns `LeaveManagementService` into an agent, so
you can talk to the service from this project without connecting an external MCP client.
All AI annotations live in `srv/leave-ai.cds`:

| Endpoint | What |
|---|---|
| `/a2a/leave-management` | A2A agent (JSON-RPC `message/send`) |
| `/a2a/leave-management/preview/` | Chat UI shipped by the plugin |
| `/a2a/leave-management/.well-known/agent-card.json` | Agent card |
| SAPUI5 app, tab **AI Assistant** | Chat inside the Leave Manager |

* `upsertLeave` and `upsertBulkLeaves` are `@agent.hitl`: the agent pauses before writing to
  SuccessFactors until you click **Approve** (or **Reject** / type a reason).
* The agent runs the same handlers, `@requires` checks and validation as OData and MCP.
* LLM: in development `"llm": "auto"` picks up `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` from
  `.env` (see `.env.example`). Without a key a mock LLM answers and never calls actions.
  In production the agent uses SAP AI Core (`kind: "aicore"`); run `cds add ai` to bind it.
* Watch the agent's tool calls with `DEBUG=agents cds watch`.
