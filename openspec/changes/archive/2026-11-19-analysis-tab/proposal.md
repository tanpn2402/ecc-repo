# Proposal

## Why

Developers using ECC had to switch between the web app (Jira issues / GitLab MRs) and local Claude Code CLI sessions to investigate requirements, inspect codebases, review MRs, and cross-reference Jira attachments. Adding an embedded **Analysis** tab powered by `@anthropic-ai/claude-agent-sdk` lets users pick a local workspace folder, run multi-turn Claude sessions directly against their checkout, automatically cache referenced Jira issues (including ADF descriptions, custom fields, links, and attachments), and query GitLab MRs/branches/files without exposing Jira or GitLab tokens to the agent process.

This archived change migrates the completed legacy epic document (`docs/epics/EPIC-001-analysis-tab.md`, shipped in PR #1 / commit `e827eed`) into OpenSpec.

## What Changes

### In Scope
- **App-wide Socket.IO migration (`apps/backend/src/realtime/`, `apps/web/src/api/socket.api.ts`)**:
  - Replace raw `ws` (`WsAdapter`) with Socket.IO (`IoAdapter` on `/socket.io`), migrating existing `jira.review.*`, `jira.data.updated`, and `mr.data.updated` events plus `jira.review.subscribe` ack snapshot to `RealtimeGateway`, and updating Vite dev proxy `/socket.io`.
- **Domain-agnostic Agent Core (`apps/backend/src/agent/`)**:
  - Wrap pinned `@anthropic-ai/claude-agent-sdk@0.3.325` via dynamic ESM `import()` (`sdk.ts`), plus `FakeRunner` (`fake-sdk.ts`, enabled via `ANALYSIS_FAKE=1`) for token-free tests and demos.
  - Implement `AgentSession` (long-lived streaming `query()`, resume, interrupt, `canUseTool` permission & `AskUserQuestion` bridge, `ApproveMode` `manual`/`edits`/`auto`, `"Always allow this session"` grants persisted in `<ECC_HOME>/sessions/<sid>/permissions.json`, `PreToolUse` `bash-guard.ts`, incremental `turnCost()`, event sequence log in `events.ndjson`, git branch change detection) and `AgentSessionManager` (`ANALYSIS_MAX_LIVE` cap, idle reaper, `cli_busy` guard, transcript history & attachment extraction).
  - Implement extensible `ToolRegistry` exposing registered `ToolProvider` plugins as an in-process `ecc` MCP server (`alwaysLoad: true`).
- **Jira Cache & Tool Providers (`apps/backend/src/jira-cache/`, `apps/backend/src/agent/tools/`)**:
  - Implement `JiraCacheService` caching issues into `<ECC_HOME>/jira/<KEY>/` (`issue.md`, `issue.json`, `fields.json`, `links.json`, `attachments/`, `meta.json`) with ADF-to-Markdown conversion, incremental refresh by `fields.updated`, and 60 s in-memory issue preview.
  - Register read-only `JiraToolProvider` (`jira_fetch_issue`, `jira_search`) and `GitlabToolProvider` (`gitlab_get_mr`, `gitlab_get_mr_diff`, `gitlab_list_branches`, `gitlab_get_file`, `gitlab_compare`).
- **Analysis Workspace API & Gateway (`apps/backend/src/analysis/`, `apps/backend/src/db/schema/analysis.ts`)**:
  - Add SQLite tables (`analysis_workspaces`, `analysis_threads`, `analysis_thread_jira`) via Drizzle migration `0001_analysis_tab.sql`.
  - Implement `FsDirsService` (`GET /api/fs/dirs`, returning sub-folder names only within `ANALYSIS_ROOTS`), `LocalOnlyGuard` (localhost-only unless `ANALYSIS_ALLOW_REMOTE=true`), `AnalysisController` (`/api/analysis/*`, serving session/Jira files with `{ dotfiles: 'allow' }`), and `AnalysisGateway` (Socket.IO `/analysis` namespace with `thread:join`, `thread:leave`, `chat:send`, `chat:interrupt`, `permission:answer`, `ai:event`, `thread:status`).
  - Auto-prefetch Jira keys and URLs detected in user chat messages before sending each turn.
- **Analysis Web UI (`apps/web/src/features/analysis/`)**:
  - Add `/analysis` and `/analysis/:workspaceId/:sid?` routes and navigation link; fix `apps/web/src/api/client.ts` default `baseURL` to `"/api"`.
  - Build 3-column Analysis page using Mantine + `@assistant-ui/react` primitives (`useExternalStoreRuntime`), `ThreadSidebar`, `FolderPicker`, `WorkspaceModal`, `AnalysisThread` (streaming text/reasoning, tool cards, permission & `AskUserQuestion` cards, `ApproveModeMenu`, file/image attachments ≤ 5 MB), clickable Jira keys (`remarkJiraKeys`, popover preview, `JiraDrawer`), and tabbed `ContextPanel` (`Info | Attachments`).

### Out of Scope / Deferred
- Phase 6: Migrating MR review and Telegram flows off `claude-process.ts` / `claude-parser.ts` onto `agent/` (deferred to a separate epic).
- Importing external Claude CLI sessions, forking sessions, or renaming directly in CLI transcripts.
- In-app Settings UI for `ANALYSIS_*` variables (configured via environment variables).
- Embedded workspace code editor (implemented subsequently in EPIC-002 / `analysis-code-editor`).

## Capabilities

### New Capabilities
- `realtime-socketio`: App-wide Socket.IO transport on `/socket.io` powering MR/Jira live updates, console log snapshots, and namespaced gateways.
- `agent-runtime`: Domain-agnostic Claude Agent SDK session lifecycle, `ToolRegistry`, `PreToolUse` Bash safety guard, permission/approve-mode mediation, cost tracking, transcript history, and `FakeRunner`.
- `jira-cache-and-tools`: Local Jira issue cache (`<ECC_HOME>/jira/<KEY>/`), preview cache, and read-only Jira/GitLab MCP tool providers.
- `analysis-workspace`: Local workspace/thread management, directory-only folder picker, `LocalOnlyGuard`, `/api/analysis/*` and `/analysis` socket chat flow, Jira auto-prefetching, and Analysis web UI.

### Modified Capabilities
<!-- None — foundational capabilities for the Analysis tab. -->

## Impact

- **Affected workspaces**:
  - `apps/backend`: `src/realtime/`, `src/agent/`, `src/jira-cache/`, `src/analysis/`, `src/common/git-branch.ts`, `src/db/schema/analysis.ts`, `drizzle/0001_analysis_tab.sql`, `src/config/configuration.ts`, `src/main.ts`, `src/app.module.ts`, `src/mr/{jira,gitlab}-client.ts`, `.env.example`, `package.json`.
  - `apps/web`: `src/features/analysis/`, `src/api/client.ts`, `src/api/socket.api.ts`, `src/main.tsx`, `src/layouts/AppLayout.tsx`, `src/components/navigation/NavbarSimple.*`, `src/components/claude-usage/ClaudeUsage.tsx`, `vite.config.ts`, `package.json`.
  - `packages/*`: No changes.
- **Environment variables**:
  - Added: `ANALYSIS_ROOTS` (default `~,/data`), `ECC_HOME` (default `~/.ecc`), `ANALYSIS_MODEL`, `ANALYSIS_MAX_TURNS` (default `60`), `ANALYSIS_MAX_BUDGET_USD`, `ANALYSIS_MAX_LIVE` (default `2`), `ANALYSIS_IDLE_MINUTES` (default `15`), `ANALYSIS_JIRA_PREFIXES` (default `CORE,REQ,TKT` / `JIRA_PROJECT`), `ANALYSIS_ALLOW_REMOTE` (default `false`), `ANALYSIS_FAKE` (default `0`).
- **Database / Drizzle schema**:
  - Added tables `analysis_workspaces`, `analysis_threads`, `analysis_thread_jira` in `apps/backend/src/db/schema/analysis.ts` with migration `apps/backend/drizzle/0001_analysis_tab.sql`.
- **REST / Socket.IO contracts**:
  - Migrated default WebSocket transport from `/ws` to Socket.IO `/socket.io` (default namespace + `/analysis`).
  - Added `GET /api/fs/dirs` and `/api/analysis/*` REST endpoints (`status`, `workspaces`, `threads`, `grants`, `attachments`, `files`, `jira`).
