# SF Leave Manager: AI assistant guide for new team members

As of 15 December 2026. Online version: https://claude.ai/artifact/ALz3yt82qqpNXGzbLSMBoL

## What this project is

This project lets people and AI read and book employee leave (time off) in SAP SuccessFactors. It is one SAP CAP (Node.js) service called `LeaveManagementService`.

You can use it in three ways:

- **The Leave Manager app** (SAPUI5): normal screens with tables and forms.
- **The AI Assistant**: a chat. You type "Book PTO for IO_ADMIN on 28 December" and the assistant does it, after you click **Approve**.
- **External AI tools** (Claude, VS Code, Cursor): they connect through MCP and use the same service.

The key idea: there is **no separate AI code**. The AI uses the same service, the same checks and the same security as the app. We only added two plugins and a few annotations.

## How the parts fit together

```
                         LeaveManagementService
                     ┌─────────────────────────────────┐
 Leave Manager app ──► OData       /odata/v4/leave-mgmt │
 (SAPUI5 screens)    │                                 │
                     │                                 │
 AI Assistant chat ──► A2A agent   /a2a/leave-mgmt     ├──► AI model (LLM)
 (app tab or         │                                 │    Gemini, Claude, OpenAI;
  /preview page)     │                                 │    AI Core in production
                     │                                 │
 External AI tools ──► MCP server  /mcp/leave-mgmt     │
 (Claude, VS Code,   │                                 │
  Cursor)            │ All doors run the same handlers,├──► SAP SuccessFactors
                     │ checks and security             │    TimeType, EmployeeTime
                     └─────────────────────────────────┘

 ("leave-mgmt" is short for "leave-management" in the real URLs)
```

The service has three doors, one for each kind of client. Only the A2A agent talks to an AI model. Behind all three doors, the same code reads and writes leave in SuccessFactors.

## Where things are

All code is in the `SF-MCP-master/` folder. These are the files you will touch most.

| File | What it does |
| --- | --- |
| `srv/leave-service.cds` | The service: leave types, employee leaves, and the actions `upsertLeave` and `upsertBulkLeaves`. Its comments are the instructions the AI reads. |
| `srv/leave-service.js` | The code behind the service: reads from SuccessFactors, writes leaves, and picks the AI model (`buildModel`). |
| `srv/leave-ai.cds` | Switches on the AI features: `@mcp`, `@agent`, and approval before writes (`@agent.hitl`). |
| `srv/lib/` | Helpers: date conversion, SuccessFactors calls, payload building. |
| `srv/external/` | The imported SuccessFactors model, plus sample data used in mock mode. |
| `app/leave-manager/webapp/` | The SAPUI5 app, including the **AI Assistant** tab. |
| `app/xs-app.json` | App Router routes for the deployed app (`/odata` and `/a2a`). |
| `server.js` | Startup code: loads SuccessFactors login from `.env`, and fixes the login prompt for the assistant in development. |
| `package.json` | Libraries, test users, and which AI model is used where. |
| `.env` | Your secrets (SuccessFactors login, AI keys). Never commit it. Copy `.env.example` to start. |

## Run it on your machine

You need Node.js 20 or newer. Then:

1. Open a terminal in `SF-MCP-master/` and run `npm install`.
2. Copy `.env.example` to `.env`.
3. Put an AI key in `.env`, for example `GEMINI_API_KEY=...` and `GEMINI_MODEL=gemini-3.5-flash-lite`.
4. For real SuccessFactors data, also fill `SF_BASE_URL`, `SF_USERNAME` and `SF_PASSWORD`. You can skip this and use mock data.
5. Start the server:
   - `npm run watch:mock` uses sample data. Nothing touches SuccessFactors. Best for learning.
   - `npm run watch` (or `cds watch`) uses your real SuccessFactors system.
6. Open `http://localhost:4004`. It lists every endpoint. The app is under `/leave-manager/webapp/index.html`.

When the server starts, the log should show `agent uses Gemini model ...`. That means your AI key was found.

The server restarts itself when you save a file. After changing `server.js` or `.env`, stop it (Ctrl+C) and start it again.

## Test users

On your machine, use **alice** with an **empty password**. When the browser asks you to log in, type `alice` and leave the password blank.

| User | Password | Role | What they can do |
| --- | --- | --- | --- |
| `alice` | (empty) | LeaveAdmin + LeaveViewer | Read everything and book leave, in the app and in the AI Assistant |
| `bob` | (empty) | LeaveViewer | Read only. Booking leave is refused |

These users are fake and only work on your machine. They are set in `package.json` under `cds.requires.[development].auth`. In the deployed app, real people log in through SAP BTP (XSUAA) and get these roles there.

## Using the AI Assistant

The assistant answers questions on its own, but it **always asks you before it changes data** in SuccessFactors.

You can open it in two places:

- The **AI Assistant** tab in the Leave Manager app.
- The plugin's own chat page: `http://localhost:4004/a2a/leave-management/preview/`.

How a booking works:

1. You type a request, for example "Book sick leave for IO_ADMIN on 15 and 16 December 2026".
2. The assistant looks up the right leave type code (for example `TT_SICK_REC`) by itself.
3. It shows what it wants to send and waits. You see **Approve** and **Reject** buttons.
4. **Approve**: the leave is written to SuccessFactors and the assistant tells you the result. The leave table refreshes.
5. **Reject**: nothing is written. You can also type a reason instead of clicking Reject.

Good things to try:

- "Which leave types exist?"
- "Show all pending leaves of user 70004."
- "Book PTO for IO_ADMIN on 2026-12-28."
- "Give 70004, 70005 and 70006 PTO from 2027-01-04 to 2027-01-08." This books for several people in one step.

Click **New Chat** to start a fresh conversation. The assistant remembers earlier messages only inside one chat.

## Which AI model is used

On your machine, the keys in `.env` decide the model. The first match in this table wins.

| Order | You put in `.env` | The assistant uses |
| --- | --- | --- |
| 1 | `GEMINI_API_KEY` (and optionally `GEMINI_MODEL`) | Google Gemini. Default model `gemini-3.5-flash-lite` |
| 2 | `ANTHROPIC_API_KEY` (and optionally `ANTHROPIC_MODEL`) | Anthropic Claude |
| 3 | `OPENAI_API_KEY` | OpenAI |
| 4 | No key at all | A **mock**: it replies "[Mock LLM] ..." and never books anything |

In the deployed app (production), the assistant uses **SAP AI Core** with the model `anthropic--claude-4.6-sonnet`. This is set in `package.json`. Before the first deployment, run `cds add ai` to connect AI Core.

To switch models on your machine, change `.env` and restart the server. Gemini is chosen in `srv/leave-service.js`, in the `buildModel` handler. The other models are chosen by the setting `"llm": "auto"` in `package.json`.

## Rules when you change the service

Follow these and the app, MCP and the assistant keep working the same way.

1. **Write the logic once.** Never add special code just for the AI. The app, MCP and the assistant all run the same handlers in `srv/leave-service.js`.
2. **Comments are instructions for the AI.** Use `/** ... */` comments on the service, entities, fields, actions and parameters. Explain units, formats and limits. Plain `//` comments are not seen by the AI.
3. **Read freely, change only through actions.** Entities stay `@readonly`. Every change goes through an action, so your code decides what happens.
4. **Declare checks, and give them a message.** Use `@mandatory` and `@assert.range` instead of hand-written checks. Always add a clear error text (for example `@assert.range.message`), or the AI only sees `undefined`.
5. **Keep `@odata` next to `@mcp` and `@agent`.** If it is missing, the app and its OData API disappear.
6. **Every action that changes data needs `@agent.hitl`.** That is what makes the assistant ask for approval. Put it in `srv/leave-ai.cds`.
7. **Keep security on.** The service needs `LeaveViewer` or `LeaveAdmin`; writes need `LeaveAdmin`. Don't remove these `@requires` lines.

## When something goes wrong

| What you see | Why | What to do |
| --- | --- | --- |
| `401 Unauthorized` in the AI Assistant | The browser did not send your login | Restart the server, reload the page (Ctrl+Shift+R), and log in as `alice` with an empty password |
| `403 Forbidden` when booking | You are logged in as a user without `LeaveAdmin`, such as `bob` | Log in as `alice` |
| `429 Too Many Requests` / "exceeded your current quota" | Your Gemini key hit Google's usage limit | Wait for the limit to reset, use another model in `GEMINI_MODEL`, or turn on billing in Google AI Studio |
| Answers start with `[Mock LLM]` | No AI key was found | Add a key to `.env` and restart. The log should show `agent uses Gemini model` |
| The assistant never asks for approval | The mock model is running; it cannot book | Same as above: add a real AI key |
| The app shows no data, or `/odata/...` returns 404 | `@odata` was removed from the service | Put `@odata` back in `srv/leave-ai.cds` |
| "No credentials configured for SFSF" | No SuccessFactors login in `.env` | Fill the `SF_*` values, or start with `npm run watch:mock` |

To see every step the assistant takes, start the server with `DEBUG=agents cds watch`.

## Words you will hear

| Word | Meaning |
| --- | --- |
| A2A | "Agent to Agent". The way chat apps talk to the assistant at `/a2a/leave-management`. |
| Action | A service operation that changes data, such as `upsertLeave`. |
| Agent / AI Assistant | An AI model that reads your request, looks up data and calls actions for you. |
| CAP | SAP Cloud Application Programming Model. The framework this service is built with. |
| `.env` | A local file with secrets. Never shared or committed. |
| HITL | "Human in the loop". The assistant stops and waits for your Approve or Reject. |
| LLM | Large language model, the AI "brain", for example Gemini or Claude. |
| MCP | Model Context Protocol. A standard way for AI tools such as Claude to use a service. |
| Mock | Fake data or a fake AI, used for testing without real systems. |
| OData | The standard web API the SAPUI5 app uses to read and write data. |
| SAP AI Core | SAP's service on BTP that gives access to AI models in production. |
| `timeType` | The code of a leave type, for example `PTO` or `TT_SICK_REC`. |
| Upsert | Insert or update: creates the leave, or updates it if it already exists. |
| XSUAA | The SAP BTP login service used when the app is deployed. |
