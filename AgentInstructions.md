# Instructions: expose a CAP service as an MCP server and an AI agent

Reusable instructions for any SAP CAP (Node.js) project. Hand this file to a developer or an AI coding assistant to set up the same pattern as the coffee-shop sample:

```
                         <YourService>
                ┌─────────────────────────────────┐
  UI / API   ──►  /odata/v4/<svc>   OData           │
  AI client  ──►  /mcp/<svc>        MCP server      ├──► database
  Chat       ──►  /a2a/<svc>        A2A agent + LLM │
                └─────────────────────────────────┘
```

**Core principle:** you write **no AI code**. You write a normal CAP service. Two plugins and a few annotations turn it into an MCP server and an agent. All three doors (OData, MCP, A2A) run the **same** handlers and the **same** declarative checks.

Versions this pattern was built and tested with:

| Package | Version | Role |
|---|---|---|
| `@sap/cds` | `^10` | CAP runtime |
| `@cap-js/mcp` | `^1.5.0` | MCP server (`@mcp`) |
| `@cap-js/agents` | `^0.9.11` | A2A agent (`@agent`, `@agent.hitl`) |
| `@cap-js/sqlite` | `^3` (dev) | local database |
| `@langchain/google-genai` | `^2.3.9` | optional, only for Gemini |

Docs: [CAP-level MCP Servers](https://cap.cloud.sap/docs/guides/ai/cap-mcp) · [CAP-level Agents](https://cap.cloud.sap/docs/guides/ai/cap-agents)

---

## Step 1: Install the plugins

```sh
npm add @cap-js/mcp @cap-js/agents
npm add -D @cap-js/sqlite        # if not already there
```

The plugins register themselves through CAP's plugin mechanism. You don't need any `require` or `import` for them.

## Step 2: Configure `package.json`

Merge this into the `cds` section:

```jsonc
{
  "cds": {
    "cdsc": {
      // cds-compiler v6+ no longer copies doc comments from db/ entities into
      // service projections. The AI reads them, so switch this on.
      "propagateDocComments": true
    },
    "requires": {
      "[development]": {
        "llm": "auto"           // finds ANTHROPIC_API_KEY / OPENAI_API_KEY (.env too), else a mock LLM
      },
      "[production]": {
        "llm": {
          "kind": "aicore",     // SAP AI Core on BTP
          "model": "anthropic--claude-4.6-sonnet"
        }
      },
      // WORKAROUND for @cap-js/agents 0.9.11: "auto" falls back to kind "mock",
      // but the plugin only registers "llm-mock". Without this entry the chat
      // fails with "No service implementation found for llm".
      // Remove it once the plugin fixes this.
      "kinds": {
        "mock": { "impl": "@cap-js/agents/lib/models/mock" }
      }
    }
    // Optional:
    // "mcp": { "autowire": false }   // stop cds watch from editing ~/.claude.json
  }
}
```

## Step 3: Model the data with doc comments (`db/schema.cds`)

Doc comments (`/** ... */`) end up in the agent's system prompt, the A2A agent card and the MCP `describe` tool. `//` comments don't. Write them for the AI. Give units, meaning and limits.

```cds
namespace my.app;
using { cuid, managed } from '@sap/cds/common';

/** A product we sell. */
entity Products {
  key ID    : Integer;
      name  : String(100);
      /** Price of one unit, in EUR */
      price : Decimal(9, 2);
      /** Units still available */
      stock : Integer;
}

/** An order of one product. */
entity Orders : cuid, managed {
  product  : Association to Products;
  quantity : Integer;
  /** Total price, in EUR */
  total    : Decimal(11, 2);
}
```

## Step 4: Write a normal service (`srv/<name>-service.cds`)

Keep this file free of AI annotations. Rules:

1. **Entities read-only** (`@readonly`). AI clients can only *read* entities anyway (the MCP `query` tool is read-only).
2. **Every change goes through an action.** That way your code decides what happens.
3. **Declare checks instead of coding them**: `@mandatory`, `@assert.range` and similar. They then apply to OData, MCP and the agent.
4. **Always add `@assert.range.message`.** Without it, AI clients see `undefined` instead of the error text.
5. **Put a doc comment on the service.** It becomes the agent's main instruction (for example: "Before placing an order, tell the customer the total price.").

```cds
using { my.app as db } from '../db/schema';

/**
 * Shop: shows products and takes orders.
 * Prices are in EUR. Before placing an order, tell the customer the total price.
 */
service ShopService {

  /** The product catalogue with price and stock. */
  @readonly entity Products as projection on db.Products;

  /** All orders placed so far. */
  @readonly entity Orders as projection on db.Orders;

  /** Orders units of a product. Reduces the stock and returns the new order. */
  action placeOrder(
    /** ID of the product to order (see Products) */
    product  : Products:ID @mandatory,
    /** Number of units, from 1 to 10 */
    quantity : Integer     @mandatory
                           @assert.range: [1, 10]
                           @assert.range.message: 'You can order 1 to 10 units at a time'
  ) returns Orders;
}
```

## Step 5: Implement the actions (`srv/<name>-service.js`)

CAP picks up the `.js` file with the same base name as the `.cds` file. Reading needs no code. Write handlers only for actions. Use `req.reject(status, message)` for errors: the message reaches OData, MCP and the agent alike.

```js
import cds from '@sap/cds'

export default class ShopService extends cds.ApplicationService {
  init() {
    const { Products, Orders } = cds.entities('my.app')   // db entities

    this.on('placeOrder', async (req) => {
      const { product, quantity } = req.data            // already checked by @mandatory / @assert.range
      const found = await SELECT.one.from(Products, product)
      if (!found) return req.reject(404, `There is no product with ID ${product}`)
      if (found.stock < quantity)
        return req.reject(409, `Sorry, only ${found.stock} units of ${found.name} left`)

      await UPDATE(Products, product).with({ stock: found.stock - quantity })
      const order = {
        ID: cds.utils.uuid(),
        product_ID: product,                              // FK of association 'product'
        quantity,
        total: found.price * quantity,                    // Decimal is read as a string; * converts
      }
      await INSERT.into(Orders).entries(order)
      return order
    })

    return super.init()
  }
}
```

## Step 6: Switch on the AI features (`srv/<name>-ai.cds`)

Put all AI annotations in a separate file, so the service file stays a normal CAP service.

```cds
using { ShopService } from './shop-service';

// 0) KEEP ODATA. Once a service has @mcp or @agent, CAP serves ONLY the
//    protocols listed. Forget this and your UI / OData API disappears.
annotate ShopService with @odata;

// 1) MCP server -> /mcp/<svc>
//    Tools: describe (model + doc comments), query (read-only CQL), call (actions)
annotate ShopService with @mcp;

// 2) A2A agent -> /a2a/<svc>, chat UI at /a2a/<svc>/preview/
//    Uses the same describe/query/call tools; an LLM decides which to use.
annotate ShopService with @agent;

// 3) Human in the loop (Node.js only): the agent pauses before this action
//    and returns an A2A task in state "input-required" until approved.
//    Put this on EVERY action that changes data.
annotate ShopService.placeOrder with @agent.hitl;
```

## Step 7: Configure the LLM

| Option | How |
|---|---|
| **Anthropic (Claude)** | `.env`: `ANTHROPIC_API_KEY=sk-ant-...` and optionally `ANTHROPIC_MODEL=claude-sonnet-5-5` |
| **OpenAI** | `.env`: `OPENAI_API_KEY=...` |
| **No key** | Mock LLM: answers `[Mock LLM] ...`, **never calls actions**, so HITL can't be tested |
| **SAP AI Core** | production profile, `kind: "aicore"` (see Step 2; `cds add ai` for BTP setup) |
| **Gemini** | Not supported by the plugin config. Use a `buildModel` handler (below) |

CAP reads `.env` in development. Make sure `.env` is listed in `.gitignore`.
To check it worked, look at the `cds watch` log. `cds.connect.to 'llm' with: { kind: 'anthropic', ... }` means the key was found. `kind: 'mock'` means no key was found.

**Custom LLM (for example Gemini) through `buildModel`.** The agents plugin asks the service for its model by sending the event `buildModel`. Return any LangChain chat model, or call `next()` to keep the configured one. Add this inside `init()`:

```js
// npm add @langchain/google-genai ; .env: GEMINI_API_KEY=..., GEMINI_MODEL=...
this.on('buildModel', async (req, next) => {
  if (!process.env.GEMINI_API_KEY) return next()
  const { ChatGoogleGenerativeAI } = await import('@langchain/google-genai')
  const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite'
  cds.log('shop').info('agent uses Gemini model', model)
  return new ChatGoogleGenerativeAI({ apiKey: process.env.GEMINI_API_KEY, model })
})
```

Use the **native** Gemini connector. Gemini's OpenAI-compatible endpoint drops the `thought_signature` on tool calls, and the agent then fails with `400 Function call is missing a thought_signature`.

## Step 8: Run and verify

```sh
npm install
cds watch                      # http://localhost:4004 lists all endpoints
DEBUG=agents cds watch         # to see the agent's tool calls
```

Checklist:

- [ ] `GET /odata/v4/<svc>/<Entity>` returns data. If not, `@odata` is missing in the AI file.
- [ ] Invalid action input returns 400 with your `@assert.range.message` text.
- [ ] MCP: run `npx @modelcontextprotocol/inspector`, choose Streamable HTTP, URL `http://localhost:4004/mcp/<svc>`. Then check:
  - `describe` shows your doc comments.
  - `query` with `SELECT ... FROM <Entity>` returns data.
  - `call` with `{ action, parameters }` runs an action.
- [ ] MCP over raw JSON-RPC: `POST /mcp/<svc>` with headers `Content-Type: application/json` and `Accept: application/json, text/event-stream`, and body `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`.
- [ ] Agent card: `GET /a2a/<svc>/.well-known/agent-card.json`.
- [ ] Agent chat: open `/a2a/<svc>/preview/`. Asking about the data gives an answer. Asking it to run an action makes it pause for approval (needs a real LLM).
- [ ] Claude Code: while `cds watch` runs, the server `cds:<ServiceName>` is auto-added to `~/.claude.json` and removed on Ctrl+C. Start a new Claude Code session to use it.

Sample A2A requests (JSON-RPC):

```http
### Ask
POST http://localhost:4004/a2a/<svc>
Content-Type: application/json

{ "jsonrpc": "2.0", "id": 1, "method": "message/send",
  "params": { "message": { "kind": "message", "role": "user", "messageId": "m1",
    "parts": [ { "kind": "text", "text": "Please order 2 of product 1" } ] } } }

### Approve the paused task (any other text rejects it)
POST http://localhost:4004/a2a/<svc>
Content-Type: application/json

{ "jsonrpc": "2.0", "id": 2, "method": "message/send",
  "params": { "message": { "kind": "message", "role": "user", "messageId": "m2",
    "taskId": "<result.id from the previous response>",
    "contextId": "<result.contextId from the previous response>",
    "parts": [ { "kind": "text", "text": "approve" } ] } } }
```

## Step 9 (optional): Call the agent from your own UI

Your UI talks to the agent with plain `fetch`. No SDK is needed:

1. `POST /a2a/<svc>` with `method: "message/send"` and the user's text. From the second message on, also send `contextId`.
2. If `result.status.state === "input-required"`, store `result.id` as the `taskId` and show Approve/Reject buttons.
3. Approve: send the text `approve` with the same `taskId` and `contextId`. Reject: send any other text, for example a reason.
4. When the state is `completed`, show the answer and refresh your OData model, because data may have changed.

---

## Rules to remember

1. **One business logic, three doors.** Never duplicate logic for the AI. OData, MCP and A2A all call the same handlers.
2. **Doc comments are prompts.** Write them on the service, entities, elements, actions and parameters. Turn on `propagateDocComments`.
3. **AI reads entities, writes only through actions.** Keep entities `@readonly` and validate in the action.
4. **Declarative checks plus `.message` texts**, so errors make sense to AI clients.
5. **List `@odata` explicitly** next to `@mcp`/`@agent`.
6. **Put `@agent.hitl` on every action that changes data.**
7. **Protect the service before you deploy it.** For example, use `@requires: 'authenticated-user'` on the service or the action. In development CAP uses mocked authentication, so anyone can call everything.

## Extending further

- **Custom agent instructions:** create `srv/AGENTS.md` (a YAML header with `name` and `description`, then Markdown instructions). The plugin then builds a *deep agent* with planning and more internal tools. Example: [xtravels AGENTS.md](https://github.com/capire/xtravels/blob/main/srv/travel-agent/AGENTS.md).
- **Skills:** `srv/skills/<name>/SKILL.md`.
- **Usage limits:** `cds.agents.quotas` in package.json (tasks per hour, tokens per day, ...).
- **Deploy to BTP with SAP AI Core:** `cds add ai`, plus the production `llm` config from Step 2.
