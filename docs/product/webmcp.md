# WebMCP browser-agent integration

TicketStub provides an opt-in [W3C WebMCP](https://webmachinelearning.github.io/webmcp/) integration (`document.modelContext` and early-preview `navigator.modelContext`) so compatible browser agents can inspect the current user's studio state and submit an event link through the same UI flow as a person.

## Rollout switch and how to disable

WebMCP is **off by default**. Configuration is read per request on the server (`src/app/layout.tsx`, `force-dynamic`) from `TICKETSTUB_WEBMCP_ENABLED` and passed to `<WebMcpMount />`:

- **Enable:** set `TICKETSTUB_WEBMCP_ENABLED=1` (or `true`) and restart the server.
- **Disable:** unset `TICKETSTUB_WEBMCP_ENABLED` or set `TICKETSTUB_WEBMCP_ENABLED=0` and restart.
- Automated tests (`NODE_ENV=test`) never enable it from environment defaults.
- When disabled, or when the browser does not expose `document.modelContext` or `navigator.modelContext`, `<WebMcpMount />` registers no tools and leaves the normal studio UI unchanged with zero WebMCP errors.

## Browser support

- **Supported:** browsers implementing `document.modelContext.registerTool(tool, { signal })` (current W3C WebMCP draft) or `navigator.modelContext.registerTool(tool, { signal })` (early Chrome preview).
- **Unsupported:** all other browsers silently skip tool registration; every TicketStub flow continues to work normally.

## Tool inventory

### `get_studio_status`

Available on all routes when WebMCP is enabled.

- **Annotations:** `readOnlyHint: true`, `idempotentHint: true`
- **Description:** Read the current TicketStub studio route, runtime mode, sign-in state, accessible wall count, and active project status.
- **Input schema (`additionalProperties: false`):**
  - `stubId` (`string`, optional): inspect a specific stub on the current user's own wall (`/^[\w.:-]{1,128}$/`).
- **Result (`ok: true`):**
  - `route`: sanitized analytics route template, with dynamic segments replaced: for example `/s/:token` (share), `/u/:token` (public wall), `/claim/g/:token` (guest claim), `/claim/:set`, `/wallet/h/:token` (phone handoff), and `/studio/:id`. Known static paths such as `/make` remain unchanged; unrecognized paths return `/unknown`, and API paths return `/api`. Query strings and fragments are omitted.
  - `runtimeMode`: `"demo"` or `"live"`
  - `accountStatus`: `"loading" | "out" | "in"`
  - `wallCount`: number of stubs on the current wall
  - `studioStatus`: `"ready" | "missing" | "idle"`
  - `activeProject`: active stub summary when on `/studio/[id]` (`stubId`, `title`, `edition`, `material`, `finish`, `currentVersionId`, `torn`, `factCount`, `keptFactCount`) or `null`
  - `requestedProject`: present when `stubId` was passed and found on the user's wall
  - `stubs`: compact list of up to 20 wall stubs (never exposes photos, guest names, emails, or tokens)
- **Errors (`ok: false`):** `bad_request` (invalid `stubId` or extra parameters), `unauthorized` (expired session), `not_found` (missing or unowned `stubId`), `cancelled` (route/context changed mid-call).

### `submit_event_link`

Available **only** on `/` and `/make` while the intake desk (`StudioStart`) is mounted. Unregistered automatically on other routes.

- **Description:** Submit one public `http(s)` event page URL through TicketStub intake to research and create or reopen a stub.
- **Input schema (`additionalProperties: false`):**
  - `url` (`string`, required): public `http` or `https` event page URL.
- **Behavior:** Validates the URL with `parseIntakeUrlClient` (rejecting non-http(s) schemes, credentials, non-standard ports, private/reserved hosts, multi-line pastes, and >2048-char URLs), updates the visible ticket UI, runs `Printing` (`POST /api/research` + `keepStubResult`), and opens `/studio/[id]`.
- **Result (`ok: true`):** `{ ok: true, stubId, title, created, stored }`
- **Errors (`ok: false`):** `bad_request`, `unsupported_input`, `unsupported_url`, `too_large`, `conflict` (already printing), `demo_only` (demo runtime refusing non-fixture URLs with zero live provider calls), `access_restricted`, `unreadable_link`, `unauthorized`, `cancelled`.

## Security, lifecycle, and approval boundaries

- **Context synchronization:** `WebMcpMount` ties every `registerTool` call to an `AbortController` scoped to `(route, accountStatus, accountId, activeStubId, intakeAvailability)`. Route changes, project switches, and sign-out immediately abort prior tools (and call `unregisterTool` when present) so stale context cannot execute.
- **No approval or payment bypass:** WebMCP exposes no tools to approve artwork, confirm orders, or mutate another user's project. All human confirmation, artwork approval (`ApproveSheet`), and checkout gates remain enforced.
- **Demo mode:** With `TICKETSTUB_RUNTIME_MODE=demo`, `submit_event_link` uses the same `/api/research` boundary (returning demo fixtures or `demo_only` refusals with zero paid provider calls).

## Example interaction

```js
// 1. Discover and inspect studio status
await document.modelContext.executeTool?.("get_studio_status", {});
// -> { ok: true, route: "/make", runtimeMode: "demo", accountStatus: "out", wallCount: 0, ... }

// 2. Submit a demo event link on /make
await document.modelContext.executeTool?.("submit_event_link", {
  url: "https://neathack.example.com/2026"
});
// -> { ok: true, stubId: "...", title: "neatHack 2026", created: true, stored: true }
```
