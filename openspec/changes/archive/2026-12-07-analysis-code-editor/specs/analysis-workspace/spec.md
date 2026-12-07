# Spec Delta

## Purpose

Extends the existing `analysis-workspace` capability (originally introduced in EPIC-001) with Code tab layout integration, collapsible chat sidebar, `/analysis` socket file-watch events, inline code-citation prompt instructions, chat-to-editor code linking, and structured HTTP error passthrough.

## MODIFIED Requirements

### Requirement: Socket.IO `/analysis` chat protocol and Jira auto-prefetch
`AnalysisGateway` on namespace `/analysis` SHALL support `thread:join` (`{ sid, after? }` returning `{ events, lastEventId, running }`), `thread:leave`, `chat:send` (`{ sid, text, attachments?, force? }`), `chat:interrupt`, `permission:answer`, `fs:watch` (`{ wsId, sid?, paths }`), and `fs:unwatch` (`{ paths }`), emitting `ai:event` to room `thread:<sid>`, `thread:status` (`{ sid, running }`) to all clients, and `fs:changed` to subscribed sockets. On socket disconnect, `AnalysisGateway` SHALL release the client's `FsWatchHub` subscriptions, and on agent `tool_result` for `Edit`, `MultiEdit`, `Write`, or `NotebookEdit`, it SHALL call `hub.poke(file)` so open editor tabs refresh immediately. Before starting a turn, `AnalysisService` SHALL detect up to 5 Jira keys (by configured `ANALYSIS_JIRA_PREFIXES` and Jira URLs per `jira-url-parsing`), ensure each is cached in `<ECC_HOME>/jira/<KEY>/`, record them in `analysis_thread_jira`, and append their cached `issue.md` paths to the prompt. `analysis-prompt.ts` SHALL append Analysis instructions — including guidance to cite code as inline `` `path:line` `` or `` `path:start-end` `` relative to the working folder — and the workspace's `contextMd` to the Claude Code system prompt preset.

#### Scenario: Auto-prefetch Jira issue mentioned in a chat message
- **WHEN** a user sends a chat message mentioning `CORE-1234`
- **THEN** `AnalysisService` caches `CORE-1234` under `<ECC_HOME>/jira/CORE-1234/`, links it in `analysis_thread_jira`, appends the cache path to the prompt, and streams the turn over `ai:event`

#### Scenario: Notify watching editor clients immediately after an agent file write
- **WHEN** Claude finishes an `Edit` or `Write` tool call on a file watched via `fs:watch`
- **THEN** `AnalysisGateway` invokes `FsWatchHub.poke(file)` and emits `fs:changed` to subscribed sockets without waiting for OS watch latency

### Requirement: Analysis 3-column web UI with assistant-ui, clickable Jira keys, and Context panel
The web application SHALL expose `/analysis` and `/analysis/:workspaceId/:sid?` routes (with `apps/web/src/api/client.ts` defaulting `baseURL` to `"/api"`), rendering a 3-column layout: left `ThreadSidebar` (workspace switcher, thread list with running indicators, create/rename/delete, and collapsible icon-rail mode toggled via button or `Ctrl+B` / `Cmd+B`), center `AnalysisThread` (`@assistant-ui/react` `useExternalStoreRuntime` + Mantine rendering streaming text, reasoning, tool cards with `Open in editor` / `View diff` actions, permission & `AskUserQuestion` cards, `ApproveModeMenu`, file/image attachments up to 5 MB, and Stop/interrupt), and right `ContextPanel` with three tabs (`Code`: lazy-loaded and kept-mounted Monaco editor pane with drag-resizable width and Maximize toggle; `Info`: folder, branch, model, extra folders, cached Jira issues, session grants with Revoke all, usage/cost; `Attachments`: transcript-derived user attachments with preview and scroll-to-message). Jira keys matching `ANALYSIS_JIRA_PREFIXES` and Jira browse links in chat SHALL open a preview popover (`JiraKeyLink`) with a `Details` action opening `JiraDrawer`, while verified code references (`remarkFileRefs` / `FileRefLink`) SHALL open the target file and line range in the `Code` tab.

#### Scenario: Open a verified code reference from chat into the Code tab
- **WHEN** a user clicks a verified inline code reference or a tool card's `Open in editor` action in `AnalysisThread`
- **THEN** `AnalysisPage` switches `ContextPanel` to the `Code` tab and opens/reveals the file at the requested line range

#### Scenario: Collapse chat sidebar to expand workspace room
- **WHEN** a user presses `Ctrl+B` (or `Cmd+B`) on `/analysis`
- **THEN** `ThreadSidebar` collapses to an icon rail (preserving expand and new-chat buttons) and persists the state in `localStorage`

## ADDED Requirements

### Requirement: Structured HTTP error passthrough for Analysis endpoints
`toHttpError` in `AnalysisService` SHALL format HTTP error bodies as `{ error, message, code, ...extra }` (covering `AgentError`, `WsFsError`, `JiraCacheError`, `FsError`, `PromptError`, and unexpected errors) so NestJS's global `HttpExceptionFilter` preserves `message`, `code`, and extra fields (such as `currentHash` on HTTP 409 save conflicts), and frontend API clients (`api.ts`, `fs-api.ts`) SHALL read `message ?? error`.

#### Scenario: Surface structured error message and conflict hash to frontend
- **WHEN** an Analysis or Workspace FS endpoint throws a domain error carrying `code` and `extra.currentHash`
- **THEN** the HTTP response preserves `{ error, message, code, currentHash }` and the frontend parses it into `AnalysisError` / `FsApiError`
