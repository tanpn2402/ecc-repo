# Proposal

## Why

The Analysis tab (EPIC-001) lets users discuss local repositories with Claude, inspect Jira issues, and approve tool calls, but users still have to switch to an external IDE to browse workspace files, read cited lines, make quick edits, compare diffs, or manage local git changes. Because the ECC backend already runs on the machine hosting the local workspace folders and protects Analysis endpoints with `LocalOnlyGuard`, adding an embedded VS Code-style code editor and source control panel directly in the Analysis tab eliminates context switching while keeping local disk state synchronized with both the agent and external editors.

This OpenSpec change migrates and supersedes the working epic document (`docs/epics/EPIC-002-code-editor.md`), capturing both the original EPIC-002 editor scope and the actual working-tree implementation (including HEAD diff viewing, Source Control git operations, and collapsible chat sidebar).

## What Changes

### In Scope
- **Backend workspace filesystem module (`apps/backend/src/workspace-fs/`)**:
  - Path-confined file access scoped to the workspace folder plus the active thread's `cwd` and `addDirs` (each also verified inside `ANALYSIS_ROOTS`), blocking `..`, NUL bytes, escaping symlinks, root mutation, and `.git/` writes.
  - REST API under `/api/analysis/workspaces/:id/fs` guarded by `LocalOnlyGuard`, with write/delete/git-mutating endpoints additionally restricted to localhost unless `WORKSPACE_FS_ALLOW_REMOTE_WRITE=true`.
  - Conditional atomic file writes (`baseHash` SHA-1 check returning HTTP 409 on disk conflict/missing/exists, temp file + rename preserving file mode and UTF-8 BOM, 5 MB write limit, Express JSON body limit raised to 12 MB).
  - Trash-based deletion to `<ECC_HOME>/trash/<id>/` with one-step restore.
  - Batch reference resolution (`POST /stat`) with direct path lookup and `git ls-files` suffix fallback across single-repo and multi-repo workspaces.
  - Non-recursive folder-level file watching (`FsWatchHub`) exposed over Socket.IO `/analysis` (`fs:watch`, `fs:unwatch`, `fs:changed`), ref-counted per socket, debounced, plus immediate `poke()` when agent write tools (`Edit`, `MultiEdit`, `Write`, `NotebookEdit`) finish.
  - Fix `toHttpError` in `apps/backend/src/analysis/analysis.service.ts` to include `error`, `message`, `code`, and `extra` fields (e.g., `currentHash`) so the global `HttpExceptionFilter` preserves structured Analysis/FS errors.
- **Backend multi-repo Git & Source Control (`git-info.ts`, `git-ops.ts`)**:
  - Automatic discovery of the enclosing git repository or nested git repositories (up to 2 levels deep) inside a workspace folder.
  - Endpoints for `.gitignore` flagging in tree listings, workspace git status, `HEAD` file content for diffing, per-repo staged/unstaged/conflict state, branch listing, and local-only mutating git operations (`stage`, `unstage`, `commit`, `pull --ff-only`, `push`, `checkout`).
- **Frontend Code Editor & Source Control UI (`apps/web/src/features/analysis/editor/` & Analysis layout)**:
  - Right-hand `ContextPanel` expanded to three tabs (`Code | Info | Attachments`) with drag-resizable width (`ecc.analysis.codeWidth`), editor Maximize mode (hiding chat), and collapsible `ThreadSidebar` (`Ctrl+B` / `Cmd+B`).
  - Local-bundled Monaco (`monaco-editor` + `@monaco-editor/react` + Vite workers, no CDN) lazy-loaded only when the `Code` tab or Edit diff modal opens, keeping non-Analysis pages unaffected.
  - VS Code-like `ActivityBar` (Explorer, Source Control with changed-file badge) + resizable `SidePanel`, lazy `FileTree` with git status coloring and file CRUD + Undo delete toast, multi-tab Monaco editor with URI-keyed models, `Ctrl+S` save, live disk sync (auto-reloading clean buffers, conflict banner + `SafeDiffEditor` for dirty/deleted buffers), image preview, and binary/oversize guards.
  - Editable side-by-side / inline Monaco `GitDiffView` comparing working buffer against `HEAD`, plus `ChangesView`, `CommitDialog`, and `CheckoutDialog` for per-repo git workflows.
- **Chat-to-Editor Code Linking (`file-refs.ts`, `FileRefLink.tsx`, `parts.tsx`, `EditDiffModal.tsx`, `analysis-prompt.ts`)**:
  - System prompt guidance instructing Claude to cite code as inline `` `path:line` `` or `` `path:start-end` ``.
  - `remarkFileRefs` plugin and `FileRefLink` renderer that verify code references in batches via `POST /stat` before rendering clickable links (supporting relative/absolute paths, bare filenames resolved via git, and `:start-end` continuations).
  - Tool card actions on `Read`, `Write`, `Edit`, `MultiEdit`, and `NotebookEdit` to open files at target lines/text in the editor and view `Edit`/`MultiEdit` diffs in `EditDiffModal`.

### Out of Scope / Deferred
- URL deep-link state (`?file=...&L=...`).
- Clickable individual result lines inside `Grep` tool output.
- "Mention in chat" context-menu action from `FileTree`.
- Preserving Monaco undo history across file rename (renaming closes and reopens the tab at the new path).
- Workspace-wide text search (e.g. `rg`), multi-file LSP/IntelliSense, and integrated terminal.
- Non-UTF-8 text encodings (currently decoded as UTF-8; binary/NUL files open as non-editable binary notice).

## Capabilities

### New Capabilities
- `workspace-filesystem`: Confined workspace file tree, read/raw preview, conditional atomic write, mkdir/rename, trash/restore, batch path reference resolution, and Socket.IO folder-level file watching.
- `analysis-code-editor`: Lazy-loaded Monaco editor tab in Analysis with Explorer, multi-tab persistence, live disk sync and conflict resolution, collapsible sidebar/panel layout, and verified chat-to-editor code links and Edit diff modal.
- `workspace-git-control`: Single- and multi-repo discovery, git status/ignore metadata, editable `HEAD` diff view, and local-only Source Control operations (stage, unstage, commit, pull, push, branch checkout).

### Modified Capabilities
- `analysis-workspace`: Extends `AnalysisGateway` (`/analysis` socket) with `fs:watch`/`fs:unwatch`/`fs:changed` and agent write-tool `poke()`, updates `analysis-prompt.ts` to request inline `` `path:line` `` citations, fixes `toHttpError` structured error passthrough, expands `ContextPanel` to three tabs (`Code | Info | Attachments`) with drag-resize and Maximize, adds collapsible `ThreadSidebar` (`Ctrl+B`), and wires verified chat code links and tool-card editor/diff actions into `AnalysisThread`.

## Impact

- **Affected workspaces**:
  - `apps/backend`:
    - New module files under `src/workspace-fs/` (`workspace-fs.ts`, `workspace-fs.service.ts`, `workspace-fs.controller.ts`, `fs-watch-hub.ts`, `git-info.ts`, `git-ops.ts`, `workspace-fs.spec.ts`, `git-ops.spec.ts`).
    - Modified: `src/analysis/analysis.module.ts`, `src/analysis/analysis.service.ts`, `src/analysis/analysis.gateway.ts`, `src/analysis/analysis-prompt.ts`, `src/config/configuration.ts`, `src/main.ts`, `.env.example`.
  - `apps/web`:
    - New files under `src/features/analysis/editor/` (`monaco-setup.ts`, `SafeDiffEditor.tsx`, `fs-api.ts`, `editor-bus.ts`, `file-refs.ts`, `FileRefLink.tsx`, `SidePanel.tsx`, `FileTree.tsx`, `EditorPane.tsx`, `EditDiffModal.tsx`, `git-changes.ts`, `ChangesView.tsx`, `GitDialogs.tsx`, `GitDiffView.tsx`).
    - Modified: `package.json` (`monaco-editor@0.52.2`, `@monaco-editor/react@4.7.0`), `src/features/analysis/AnalysisPage.tsx`, `analysis.module.css`, `api.ts`, `thread-context.ts`, `components/AnalysisThread.tsx`, `components/ContextPanel.tsx`, `components/JiraKeyLink.tsx`, `components/ThreadSidebar.tsx`, `components/parts.tsx`.
  - `packages/*`: No changes.
  - Root `package-lock.json`: Updated for Monaco dependencies.
- **Environment variables**:
  - Added `WORKSPACE_FS_ALLOW_REMOTE_WRITE` (boolean, default `false`): when `ANALYSIS_ALLOW_REMOTE=true`, remote clients remain read-only for workspace files and git mutations unless this flag is explicitly set to `true`.
- **Database / Drizzle schema**: No SQLite schema changes or Drizzle migrations required.
- **REST / Socket.IO contracts**:
  - New REST controller `/api/analysis/workspaces/:id/fs`: `GET tree`, `GET git-status`, `GET git/repos`, `GET git/branches`, `POST git/:op`, `GET git-head`, `GET file`, `GET raw`, `PUT file`, `POST mkdir`, `POST rename`, `DELETE file`, `POST restore`, `POST stat`.
  - Express JSON body parser limit increased to `12mb` in `apps/backend/src/main.ts` to support saving files up to `MAX_WRITE_BYTES` (5 MB) with JSON escaping overhead.
  - Extended Socket.IO `/analysis` namespace: client-to-server `fs:watch`, `fs:unwatch`; server-to-client `fs:changed`.
  - Error payload shape from `toHttpError`: `{ error, message, code, ...extra }` (backward-compatible with existing clients while preserving `message`, `code`, and `currentHash`).
