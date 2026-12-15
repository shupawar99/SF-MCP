using { LeaveManagementService } from './leave-service';

// AI features for LeaveManagementService. The service itself (srv/leave-service.cds)
// stays a normal CAP service; everything agent-related lives here.

// 0) Keep OData (SAPUI5 app) and MCP (external AI clients). Once a service carries
//    @mcp or @agent, CAP serves ONLY the protocols listed.
annotate LeaveManagementService with @odata @mcp;

// 1) A2A agent -> /a2a/leave-management, chat UI at /a2a/leave-management/preview/
//    An LLM uses the same describe/query/call tools as MCP clients and runs the
//    same handlers, @requires checks and input validation.
annotate LeaveManagementService with @agent;

// 2) Human in the loop: the agent pauses before every write to SuccessFactors and
//    returns an A2A task in state "input-required" until the user approves it.
annotate LeaveManagementService.upsertLeave      with @agent.hitl;
annotate LeaveManagementService.upsertBulkLeaves with @agent.hitl;
