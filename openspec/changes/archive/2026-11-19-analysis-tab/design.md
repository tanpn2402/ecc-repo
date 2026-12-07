# Design

## Context

See `proposal.md` for motivation and scope. Before EPIC-001, ECC used raw `ws` (`WsAdapter` + `mr.gateway.ts`) for MR/Jira updates and spawned one-shot Claude CLI processes for MR reviews. Supporting interactive, multi-turn local codebase analysis required a clean realtime transport, a long-lived session manager around `@anthropic-ai/claude-agent-sdk`, an extensible tool-provider boundary, and a Mantine + `@assistant-ui/react` frontend.

## Goals / Non-Goals

**Goals:**
- Keep `apps/backend/src/agent/` completely domain-agnostic (zero imports of Jira or GitLab modules); expose integrations exclusively as `ToolProvider` plugins under `agent/tools/`.
- Store only lightweight metadata in SQLite; treat Claude Code local transcripts (`~/.claude/projects/...`) as the source of truth for thread chat history.
- Default all agent tools to read-only while enforcing strict `PreToolUse` Bash command blocking across every approve mode.
- Keep Jira/GitLab credentials strictly inside the backend process, never exposed in agent environment variables.
- Support deterministic, token-free testing and UI development via `FakeRunner` (`ANALYSIS_FAKE=1`).

**Non-Goals:**
- Duplicating chat messages in SQLite.
- Porting MR review or Telegram flows onto `agent/` in this change (deferred to a future epic).
- Allowing remote browsers to access `/api/fs` or `/api/analysis` by default.

## Decisions

### 1. App-wide Socket.IO transport
- **Decision**: Switch `apps/backend/src/main.ts` from `WsAdapter` to `IoAdapter` (`/socket.io`), moving `ws/mr.gateway.ts` to `realtime/realtime.gateway.ts` on the default namespace while serving Analysis on `/analysis`. Keep `apps/web/src/api/socket.api.ts`'s public interface (`connect`, `on`, `send`, `isConnected`) compatible and add `emitWithAck`.
- **Rationale**: Socket.IO natively provides namespaces, per-thread rooms (`thread:<sid>`), acknowledgements (for `jira.review.subscribe`, `thread:join`, `chat:send`, `permission:answer`), and reconnect lifecycle without custom protocol framing.

### 2. ESM-only SDK isolation & pinned version
- **Decision**: Pin `@anthropic-ai/claude-agent-sdk@0.3.325` and isolate all dynamic `import()` loading in `apps/backend/src/agent/sdk.ts` (since the NestJS backend compiles to CommonJS), with an interchangeable `AgentRunner` / `fake-sdk.ts` implementation for `ANALYSIS_FAKE=1`.
- **Rationale**: Prevents CommonJS/ESM build breakage, shields the rest of the codebase from SDK API churn, and enables fast Jest tests without burning API tokens.

### 3. Single monotonic `ai:event` stream + `events.ndjson` replay
- **Decision**: Emit every session update as a single Socket.IO event `ai:event` carrying a strictly increasing per-session `id` and discriminated `type` (`user`, `init`, `branch`, `text`, `text_set`, `thinking`, `tool_use`, `tool_result`, `permission_request`, `question`, `permission_resolved`, `approve_mode`, `jira_cached`, `notice`, `error`, `result`, `done`), persisted for the active turn in `<ECC_HOME>/sessions/<sid>/events.ndjson`. Track `turnLive` per turn so an asynchronously exiting old process cannot terminate a newly resumed turn.
- **Rationale**: A single ordered event stream enables one pure frontend reducer (`reduce.ts`) and seamless mid-turn page reload/reconnect via `thread:join { sid, after: lastEventId }`.

### 4. Layered safety: `LocalOnlyGuard`, `FsDirsService`, `bash-guard`, `ApproveMode`, session grants
- **Decision**:
  - `LocalOnlyGuard` verifies loopback peer IP, loopback `X-Forwarded-For`, and local `Host` header unless `ANALYSIS_ALLOW_REMOTE=true`.
  - `FsDirsService` resolves `realpath` inside `ANALYSIS_ROOTS` (rejecting filesystem root `/`, `..`, and escaping symlinks) and returns sub-directory names only — never file listings or contents.
  - `PreToolUse` hook (`bash-guard.ts`) unconditionally denies destructive/mutating shell commands (`git push`, `git reset --hard`, `git clean`, `git checkout|switch|restore`, `git rebase|merge|cherry-pick|revert|commit|stash|branch -d/-D`, `rm -r/-f`, `sudo`/`mkfs`/`dd`/`shutdown`/`reboot`) regardless of approve mode or session grants.
  - `ApproveMode` (`manual` | `edits` | `auto`) is enforced inside `AgentSession.canUseTool` (never via SDK `bypassPermissions`) and persisted alongside session grants in `<ECC_HOME>/sessions/<sid>/permissions.json`, allowing instant mid-turn switching and revocable grants (`DELETE /api/analysis/threads/:sid/grants`).
- **Rationale**: Protects the user's real local checkout while keeping interactive approval ergonomic.

### 5. Incremental `turnCost()` calculation
- **Decision**: Because the SDK's `result.total_cost_usd` is a cumulative running total for the `query()` process (and resumed sessions may inherit prior totals), `AgentSession.turnCost()` computes the delta from the previous process total before adding to `analysis_threads.cost_usd`.
- **Rationale**: Prevents exponential over-counting of thread costs across multi-turn sessions.

### 6. Shared Jira disk cache + 60 s preview cache + `sendFile` dotfile opt-in
- **Decision**: Store full Jira issue data under `<ECC_HOME>/jira/<KEY>/` (`issue.md` with ADF-to-Markdown conversion, `issue.json`, `fields.json`, `links.json`, `attachments/<id>_<file>`, `meta.json`), skipping downloads when `fields.updated` matches `meta.jiraUpdated`. Serve lightweight chat hover previews from `GET /api/analysis/jira/:key/preview` (60 s in-memory cache, description truncated at 1500 chars, no disk writes). Pass `{ dotfiles: 'allow' }` to Express `res.sendFile()` for session and Jira attachment endpoints.
- **Rationale**: `ECC_HOME` defaults to `~/.ecc` (a dot-prefixed directory), which Express `sendFile` otherwise rejects with HTTP 500.

### 7. Database / Drizzle schema and migration
- **Decision**: Add `apps/backend/src/db/schema/analysis.ts` defining `analysis_workspaces`, `analysis_threads` (indexed on `workspace_id`), and `analysis_thread_jira` (composite PK `(session_id, jira_key)`), exported from `src/db/schema/index.ts`, with generated migration `apps/backend/drizzle/0001_analysis_tab.sql` applied via Drizzle (`npm run db:generate` / `npm run db:migrate` in `apps/backend`).
- **Rationale**: Keeps relational metadata queryable without duplicating large Claude transcripts in SQLite.

### 8. Frontend architecture: Mantine + `@assistant-ui/react` primitives
- **Decision**: Build `apps/web/src/features/analysis/` using `@assistant-ui/react` (`useExternalStoreRuntime`), `@assistant-ui/react-markdown`, `remark-gfm`, and Mantine components (no Tailwind/shadcn). Map `UiMessage` parts cleanly in `convert.ts` (`text`, `reasoning`, `tool-call`, and `data-*` parts for permissions, questions, notices, Jira chips). Set `apps/web/src/api/client.ts` default `baseURL` to `"/api"` so nested routes (`/analysis/:workspaceId/:sid`) resolve API calls cleanly.
- **Rationale**: Matches ECC's Mantine UI stack while reusing proven external-store reducer patterns for live streaming and transcript replay.

## Risks / Trade-offs

- **[SDK ESM & API churn]** → Mitigated by exact version pinning (`@anthropic-ai/claude-agent-sdk@0.3.325`), isolating dynamic imports in `sdk.ts`, and maintaining `FakeRunner` tests.
- **[Memory usage of live Claude processes]** → Mitigated by `ANALYSIS_MAX_LIVE` (default 2) with LRU idle eviction and a 30 s reaper terminating processes idle past `ANALYSIS_IDLE_MINUTES` (default 15); subsequent messages transparently resume the session.
- **[Concurrent CLI vs web session resume]** → Mitigated by `cli_busy` detection (120 s transcript mtime check returning HTTP 409 with explicit `force: true` override).
- **[Transcript vs live-only parts]** → Permission cards, questions, Jira chips, and turn-result lines are live-turn events not written to Claude's transcript; reloading an older thread reconstructs text/tool calls from the transcript and Jira badges from `analysis_thread_jira`.
