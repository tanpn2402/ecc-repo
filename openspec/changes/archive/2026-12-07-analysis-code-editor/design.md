# Design

## Context

See `proposal.md` for scope and motivation. The Analysis tab (EPIC-001, specified in `openspec/specs/analysis-workspace/spec.md`, `openspec/specs/agent-runtime/spec.md`, `openspec/specs/jira-cache-and-tools/spec.md`, and `openspec/specs/realtime-socketio/spec.md`) runs the NestJS backend on the same machine as the user's local repositories, with `AnalysisModule` owning workspaces, threads, `FsDirsService` (`ANALYSIS_ROOTS`), `LocalOnlyGuard`, and the `/analysis` Socket.IO namespace (`AnalysisGateway`).

EPIC-002 was initially drafted in `docs/epics/EPIC-002-code-editor.md` and implemented on branch `feat/epic-002-code-editor`, evolving during implementation to include a VS Code-like `ActivityBar` + `SidePanel`, editable `HEAD` diffs (`GitDiffView`), and Source Control operations (`git-ops.ts`, `ChangesView`, `GitDialogs`).

All changes remain strictly decoupled from `apps/backend/src/agent/`: `AnalysisGateway` observes existing `AgentEvent` (`tool_use` / `tool_result`) broadcasts to trigger `FsWatchHub.poke()` without coupling `agent/` to workspace filesystem or git concerns. No SQLite tables or Drizzle schemas are modified.

## Goals / Non-Goals

**Goals:**
- Provide safe, path-confined read/write/CRUD/trash/watch access to workspace files (and thread `cwd` + `addDirs`) directly on local disk with no shadow copy.
- Prevent silent data loss when the user, Claude agent, and an external editor (e.g. VS Code) touch the same file concurrently.
- Keep Monaco (~3.3 MB raw, ~860 KB gzip) bundled locally (no CDN) in a lazy chunk loaded only when opening the `Code` tab or an Edit diff modal.
- Turn verified code references and agent tool calls in chat into accurate jump-to-line editor links without producing dead links.
- Support both single-repo and multi-repo workspace folders for git status, filename reference lookup, `HEAD` diffing, and local-only Source Control actions.

**Non-Goals:**
- Changing `apps/backend/src/agent/` core or registering new `ToolProvider` plugins (editor features are user-driven REST/Socket.IO operations, not agent tools).
- Adding SQLite tables or Drizzle migrations (`db:generate` / `db:migrate` are not required; tab and layout preferences live in browser `localStorage`, and trash metadata lives under `<ECC_HOME>/trash/<id>/meta.json`).
- Running language servers (LSP), workspace-wide ripgrep search, integrated terminal, or URL `?file=&L=` deep-linking in this change.

## Decisions

### 1. Security model: `WorkspaceFs` confinement + separate remote-write opt-in
- **Decision**: Separate pure filesystem logic (`WorkspaceFs` in `workspace-fs.ts`) from NestJS wiring (`WorkspaceFsService`, `WorkspaceFsController`). Every workspace root and thread `cwd`/`addDirs` entry is filtered through `FsDirsService.inside(realpathSync(r))`. `WorkspaceFs.resolve()` rejects `..`, NUL bytes, and escaping symlinks via nearest-ancestor `realpathSync`; write operations additionally forbid mutating a root directory itself or any path under `.git/`. `WorkspaceFsController` applies `LocalOnlyGuard` class-wide and calls `assertCanWrite(req)` on all mutating file and `POST git/:op` endpoints, blocking non-local clients unless `WORKSPACE_FS_ALLOW_REMOTE_WRITE=true`.
- **Rationale**: Preserves EPIC-001's security boundary (`FsDirsService` stays directory-names-only for folder picking) and prevents exposing arbitrary disk writes/git commands when `ANALYSIS_ALLOW_REMOTE=true` is used over ngrok.
- **Alternative considered**: Reusing `ANALYSIS_ALLOW_REMOTE` for writes as well. Rejected because remote read-only sharing (e.g. demos/reviews via tunnel) should not implicitly grant remote file modification or `git push`.

### 2. Optimistic concurrency (`baseHash`) + atomic temp-file writes
- **Decision**: `GET /file` returns the SHA-1 `hash` of disk bytes. `PUT /file` requires `baseHash` (`null` for new file creation, previous SHA-1 for updates) and returns HTTP 409 (`conflict`, `exists`, or `missing`) with `currentHash` on mismatch. Writes write to `.<name>.ecc-<8-hex>.tmp` in the same folder, apply the original file mode and UTF-8 BOM if present, and `renameSync` into place. `apps/backend/src/main.ts` raises Express's JSON body limit to `12mb` (covering `MAX_WRITE_BYTES` = 5 MB + JSON escaping).
- **Rationale**: Prevents overwriting concurrent edits from Claude or VS Code, eliminates partial writes on crash, and preserves executable bits (`0o755`) and Windows/UTF-8 BOMs.

### 3. Folder-level non-recursive `FsWatchHub` + agent `poke()`
- **Decision**: Instead of watching whole repositories recursively (which hits `inotify` limits on `node_modules` and `target`), `FsWatchHub` watches only the containing directories of open tabs, expanded folders, and workspace roots via non-recursive `fs.watch`, ref-counted per Socket.IO client id and cleaned up on `handleDisconnect`. Watching the parent directory (rather than the file inode) survives atomic temp+rename saves, while `TEMP_RE` filters `.ecc-<hex>.tmp` noise. `AnalysisGateway` tracks active `Edit`/`MultiEdit`/`Write`/`NotebookEdit` tool calls and calls `hub.poke(file)` on `tool_result`.
- **Rationale**: Keeps `inotify` usage bounded to what the user is actively viewing while guaranteeing sub-second updates for both external editors and agent edits. On the client, a 400 ms post-save suppression window plus hash comparison prevents self-triggered conflict banners.

### 4. Structured HTTP error passthrough in `toHttpError`
- **Decision**: Update `toHttpError` in `apps/backend/src/analysis/analysis.service.ts` to emit `{ error: message, message, code, ...extra }` (handling `WsFsError` alongside `AgentError`, `JiraCacheError`, `FsError`, `PromptError`) and read `message ?? error` in `apps/web/src/features/analysis/api.ts` and `fs-api.ts`.
- **Rationale**: The global `HttpExceptionFilter` only passes response bodies containing an `error` property through unchanged; without this fix, `WsFsError` conflict payloads (`code`, `currentHash`) were stripped.

### 5. Single-repo and nested multi-repo discovery (`git-info.ts`, `git-ops.ts`)
- **Decision**: `reposFor(dir)` checks `git rev-parse --show-toplevel` first, and if `dir` is not inside a git repo, scans subdirectories up to 2 levels deep (skipping `node_modules`, `target`, `build`, `dist`, `out`, `bin`, `obj`, max 50 repos, cached 60 s). All `git` subprocess calls use `execFile` (no shell interpolation), `GIT_OPTIONAL_LOCKS=0`, `GIT_TERMINAL_PROMPT=0` for mutating ops, and an ignored `stdin` `error` handler to prevent `EPIPE` crashes when `git check-ignore` exits early outside a repository.
- **Rationale**: Supports real multi-repo workspace roots (e.g. a folder containing several service checkouts) cleanly while preventing credential hangs and shell-injection vectors. `pull` uses `--ff-only` so non-trivial merges stay in the user's terminal.

### 6. Frontend layout, lazy Monaco chunk, and `SafeDiffEditor`
- **Decision**: Embed the editor as the `Code` tab inside `ContextPanel` (`Code | Info | Attachments`) rather than a 4th top-level column. Lazy-load `EditorPane` and `EditDiffModal` via `React.lazy`, keeping `EditorPane` mounted (CSS `display: none`) once loaded so switching to `Info` / `Attachments` preserves open tabs and unsaved buffers. Bundle `monaco-editor` + Vite `?worker` modules locally (`monaco-setup.ts`) and wrap `@monaco-editor/react`'s `DiffEditor` in `SafeDiffEditor` (deferring model disposal via `setTimeout(..., 0)` on unmount) to avoid Monaco's `"TextModel got disposed before DiffEditorWidget model got reset"` error. Use `GitDiffView` directly against the tab's live Monaco `ITextModel` (detaching on unmount without disposing) so users can edit and `Ctrl+S` save right inside the `HEAD` diff view.
- **Rationale**: Keeps initial bundle size on non-Analysis routes untouched, avoids external CDN dependencies in offline/corporate environments, and keeps chat + editor ergonomic with resizable panel width, Maximize toggle, and `Ctrl+B` sidebar collapse.

### 7. Verified chat code references (`remarkFileRefs` + `FileRefLink`)
- **Decision**: Add a dedicated `remarkFileRefs` remark plugin (composed alongside `remarkGfm` and `remarkJiraKeys`) that rewrites path-like inline code (and `:start-end` continuations) plus relative/local markdown links into `#file:` hrefs. `FileRefLink` batches path checks over a 40 ms window to `POST /stat` (which falls back to `git ls-files` suffix matching for bare filenames like `AdvanceDayStartSDAO.java`) and renders a link only if verified as an existing workspace file.
- **Rationale**: Avoids false-positive broken links on version numbers or code snippets while supporting the bare-filename citations Claude frequently produces.

### 8. Database / Drizzle impact
- **Decision**: No Drizzle schema changes or migrations (`npm run db:generate` / `db:migrate` not required).
- **Rationale**: Workspace paths and thread `cwd`/`addDirsJson` already exist in SQLite from EPIC-001; editor UI state (`ecc.analysis.panelTab`, `ecc.analysis.codeWidth`, `ecc.analysis.sidebarCollapsed`, `ecc.analysis.sideView`, `ecc.analysis.treeWidth`, `ecc.editor.tabs.<wsId>`) is per-browser preference data stored in `localStorage`.

## Risks / Trade-offs

- **[Concurrent edit conflicts]** → Mitigated by mandatory `baseHash` checks (HTTP 409), folder-level `FsWatchHub`, agent `tool_result` `poke()`, and an explicit conflict diff/resolution banner.
- **[Remote write exposure over ngrok]** → Mitigated by `LocalOnlyGuard` plus separate `WORKSPACE_FS_ALLOW_REMOTE_WRITE=false` default gating all file mutations and `POST git/:op` commands.
- **[Large Monaco bundle size]** → Mitigated by Vite code-splitting (`monaco-setup` ~3.3 MB / ~860 KB gzip loaded strictly on demand via `React.lazy`).
- **[Undo history lost on file rename]** → Accepted trade-off for this release (`EditorPane` closes the old URI model and opens the renamed path); tracked as a deferred follow-up.
- **[UTF-8 only text decoding]** → Non-UTF-8 encodings are not auto-converted; binary/NUL files are safely blocked from editing.
- **[Ambiguous bare filename citations in chat]** → When multiple files share a basename, `POST /stat` picks the first match and returns `matches`, which `FileRefLink` surfaces in the tooltip so the user is aware.
