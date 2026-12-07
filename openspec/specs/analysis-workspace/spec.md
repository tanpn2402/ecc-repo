# analysis-workspace Specification

## Purpose

Provides the Analysis tab workspace and thread management, directory-only folder picker, local-only security guard, REST and Socket.IO `/analysis` chat orchestration with Jira auto-prefetching, and the 3-column Analysis web UI.

## Requirements

### Requirement: Local-only access control for Analysis and folder picker
All endpoints under `/api/fs`, `/api/analysis`, and the Socket.IO `/analysis` namespace SHALL enforce `LocalOnlyGuard` (requiring a loopback peer address, no non-loopback `X-Forwarded-For` hop, and a local `Host` header), unless `ANALYSIS_ALLOW_REMOTE=true` is explicitly configured.

#### Scenario: Reject remote tunnel requests by default
- **WHEN** `ANALYSIS_ALLOW_REMOTE=false` and a request arrives with a non-local `Host` header or external `X-Forwarded-For` IP
- **THEN** HTTP endpoints respond with HTTP 403 and `/analysis` sockets are disconnected immediately

### Requirement: Directory-only folder picker inside `ANALYSIS_ROOTS`
`FsDirsService` (`GET /api/fs/dirs?path=&hidden=`) SHALL list only sub-directory names (never files or file contents) inside resolved `ANALYSIS_ROOTS` (disallowing filesystem root `/`), returning root directories when `path` is omitted, rejecting `..` and paths outside `ANALYSIS_ROOTS`, hiding symlinks that resolve outside `ANALYSIS_ROOTS`, capping results at 500 directories, and tagging git repositories with `git` and `branch`.

#### Scenario: Browse sub-directories safely for workspace selection
- **WHEN** a local client calls `GET /api/fs/dirs?path=/data/repo`
- **THEN** the response lists only sub-directories inside `/data/repo` with git branch metadata, excluding files and out-of-root symlinks

### Requirement: SQLite metadata for workspaces, threads, and linked Jira keys
The system SHALL persist Analysis metadata in SQLite (`analysis_workspaces`, `analysis_threads`, `analysis_thread_jira`), exposing CRUD endpoints under `/api/analysis` (`GET status`, `GET|POST workspaces`, `PATCH|DELETE workspaces/:id`, `GET|POST workspaces/:id/threads`, `GET|PATCH|DELETE threads/:sid`, `DELETE threads/:sid/grants`, `GET threads/:sid/attachments`, `GET threads/:sid/files/:name`, `GET jira/:key`, `GET jira/:key/preview`, `POST jira/:key/refresh`, `GET jira/:key/attachments/:file`). `cwd` SHALL only be editable before a thread's first turn. File download endpoints serving from `<ECC_HOME>` SHALL pass `{ dotfiles: 'allow' }` to `res.sendFile`.

#### Scenario: Serve session image and Jira attachment from `~/.ecc`
- **WHEN** a client requests `GET /api/analysis/threads/:sid/files/:name` or `GET /api/analysis/jira/:key/attachments/:file` for a validated path under `~/.ecc`
- **THEN** the backend streams the file with `{ dotfiles: 'allow' }` instead of rejecting the dot-prefixed directory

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

#### Scenario: Open a thread, approve a tool, and inspect Jira details
- **WHEN** a user selects a workspace and thread on `/analysis`, approves a pending permission card, and clicks a Jira key chip in Claude's reply
- **THEN** the permission resolves live over `/analysis`, and the Jira popover displays the cached/previewed issue summary with `Details` opening `JiraDrawer`

#### Scenario: Open a verified code reference from chat into the Code tab
- **WHEN** a user clicks a verified inline code reference or a tool card's `Open in editor` action in `AnalysisThread`
- **THEN** `AnalysisPage` switches `ContextPanel` to the `Code` tab and opens/reveals the file at the requested line range

#### Scenario: Collapse chat sidebar to expand workspace room
- **WHEN** a user presses `Ctrl+B` (or `Cmd+B`) on `/analysis`
- **THEN** `ThreadSidebar` collapses to an icon rail (preserving expand and new-chat buttons) and persists the state in `localStorage`

### Requirement: Structured HTTP error passthrough for Analysis endpoints
`toHttpError` in `AnalysisService` SHALL format HTTP error bodies as `{ error, message, code, ...extra }` (covering `AgentError`, `WsFsError`, `JiraCacheError`, `FsError`, `PromptError`, and unexpected errors) so NestJS's global `HttpExceptionFilter` preserves `message`, `code`, and extra fields (such as `currentHash` on HTTP 409 save conflicts), and frontend API clients (`api.ts`, `fs-api.ts`) SHALL read `message ?? error`.

#### Scenario: Surface structured error message and conflict hash to frontend
- **WHEN** an Analysis or Workspace FS endpoint throws a domain error carrying `code` and `extra.currentHash`
- **THEN** the HTTP response preserves `{ error, message, code, currentHash }` and the frontend parses it into `AnalysisError` / `FsApiError`
