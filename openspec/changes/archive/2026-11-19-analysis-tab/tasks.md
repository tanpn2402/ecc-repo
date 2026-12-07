# Tasks

## 1. Schema / Database

- [x] 1.1 Define `analysis_workspaces`, `analysis_threads`, and `analysis_thread_jira` tables in `apps/backend/src/db/schema/analysis.ts`, export from `src/db/schema/index.ts`, and generate Drizzle migration `apps/backend/drizzle/0001_analysis_tab.sql`.

## 2. Backend — Realtime Socket.IO Migration

- [x] 2.1 Replace `WsAdapter` with Socket.IO `IoAdapter` in `apps/backend/src/main.ts`, migrate `ws/mr.gateway.ts` to `apps/backend/src/realtime/realtime.gateway.ts` (`RealtimeModule`) with `jira.review.subscribe` ack snapshot, and remove legacy `ws/` module.
- [x] 2.2 Rewrite `apps/web/src/api/socket.api.ts` on `socket.io-client` preserving existing interface + `emitWithAck`, and update `apps/web/vite.config.ts` proxy to `/socket.io`.

## 3. Backend — Agent Core & Tool Providers

- [x] 3.1 Pin `@anthropic-ai/claude-agent-sdk@0.3.325` and implement `apps/backend/src/agent/sdk.ts`, `fake-sdk.ts`, `agent-events.ts`, `bash-guard.ts`, `message-mapper.ts`, `prompt.ts`, and `history.ts`.
- [x] 3.2 Implement `AgentSession` (`agent-session.ts`) and `AgentSessionManager` (`agent-session-manager.ts`) with streaming `query()`, resume/interrupt, `canUseTool` permission + `AskUserQuestion` bridge, `ApproveMode` (`manual`/`edits`/`auto`), session grants (`permissions.json`), incremental `turnCost()`, `ANALYSIS_MAX_LIVE` cap, idle reaper, `cli_busy` check, and `events.ndjson` replay.
- [x] 3.3 Implement `ToolRegistry` (`tool-registry.ts`, in-process `ecc` MCP server with `alwaysLoad: true`), `JiraCacheService` + `adf-to-markdown.ts` (`apps/backend/src/jira-cache/`), `JiraToolProvider` (`agent/tools/jira.tools.ts`), and `GitlabToolProvider` (`agent/tools/gitlab.tools.ts`).

## 4. Backend — Analysis API, Folder Picker & Gateway

- [x] 4.1 Add `AnalysisConfig` env parsing in `apps/backend/src/config/configuration.ts` and document variables in `apps/backend/.env.example`.
- [x] 4.2 Implement `LocalOnlyGuard` (`local-only.ts`), `FsDirsService` (`fs-dirs.service.ts`), `AnalysisRepository` (`analysis.repository.ts`), `AnalysisService` (`analysis.service.ts`), `AnalysisController` + `FsController` (`analysis.controller.ts`, including `{ dotfiles: 'allow' }` on `sendFile`), `AnalysisGateway` (`analysis.gateway.ts`), `analysis-prompt.ts`, and `AnalysisModule` (`analysis.module.ts`).

## 5. Frontend — Analysis Tab UI

- [x] 5.1 Add pinned `@assistant-ui/react`, `@assistant-ui/react-markdown`, `remark-gfm`, update `apps/web/src/api/client.ts` default `baseURL` to `"/api"`, and wire `/analysis` & `/analysis/:workspaceId/:sid?` routes and navigation link.
- [x] 5.2 Implement `apps/web/src/features/analysis/` (`api.ts`, `types.ts`, `reduce.ts`, `convert.ts`, `queries.ts`, `use-thread.ts`, `approve-mode.ts`, `thread-context.ts`, `AnalysisPage.tsx`, `ThreadSidebar.tsx`, `WorkspaceModal.tsx`, `FolderPicker.tsx`, `AnalysisThread.tsx`, `ApproveModeMenu.tsx`, `parts.tsx`, `JiraKeyLink.tsx`, `JiraDrawer.tsx`, `ContextPanel.tsx`, `AttachmentsTab.tsx`, `CodeHeader.tsx`, `dialogs.tsx`).

## 6. Tests & Verification

- [x] 6.1 Add Jest test suites in `apps/backend/src/agent/agent-session-manager.spec.ts` and `apps/backend/src/agent/agent-units.spec.ts` covering `FakeRunner` turns, streaming, permissions, interrupts, resume, reconnect race, `MAX_LIVE` eviction, `bash-guard`, `FsDirsService`, and `turnCost()`.
- [x] 6.2 Verify build, lint, and end-to-end Analysis flows (shipped in PR #1 / commit `e827eed`).
