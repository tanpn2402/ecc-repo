# Tasks

## 1. Schema / Database

- [x] 1.1 Confirm no SQLite schema changes or Drizzle migrations are needed (reuse existing workspace `path` and thread `cwd` / `addDirsJson` tables from EPIC-001; store trash under `<ECC_HOME>/trash/` and UI state in `localStorage`).

## 2. Backend — Workspace Filesystem & Watch Hub (`apps/backend/src/workspace-fs/`)

- [x] 2.1 Add `WORKSPACE_FS_ALLOW_REMOTE_WRITE` config flag in `apps/backend/src/config/configuration.ts` and `apps/backend/.env.example`, raise Express JSON body parser limit to `12mb` in `apps/backend/src/main.ts`, and update `toHttpError` in `apps/backend/src/analysis/analysis.service.ts` to emit `{ error, message, code, ...extra }` for `WsFsError` and existing domain errors.
- [x] 2.2 Implement pure confined filesystem operations in `apps/backend/src/workspace-fs/workspace-fs.ts` (`WorkspaceFs`, `WsFsError`, `fileStamp`, `sha1`): realpath resolution, symlink/`..`/NUL/`.git`/root guards, single-level listing (max 2000, `.git` hidden), text/image/binary/too_large reads, conditional atomic writes (`baseHash`, mode & UTF-8 BOM preservation, 5 MB cap), `mkdir`, non-overwriting `rename` (with `EXDEV` fallback), `trash`/`restore`, and `stat`.
- [x] 2.3 Implement folder-level `FsWatchHub` in `apps/backend/src/workspace-fs/fs-watch-hub.ts` (shared ref-counted non-recursive `fs.watch`, 150 ms debounce, `.ecc-<hex>.tmp` filter, `poke()`, and per-client cleanup).
- [x] 2.4 Implement `WorkspaceFsService` and `WorkspaceFsController` (`apps/backend/src/workspace-fs/workspace-fs.service.ts`, `workspace-fs.controller.ts`), wire them into `apps/backend/src/analysis/analysis.module.ts`, and extend `apps/backend/src/analysis/analysis.gateway.ts` with `fs:watch`, `fs:unwatch`, `fs:changed`, `handleDisconnect` cleanup, and agent write-tool `poke()`.
- [x] 2.5 Update `apps/backend/src/analysis/analysis-prompt.ts` to instruct Claude to cite code as inline `` `path:line` `` / `` `path:start-end` `` relative to cwd.

## 3. Backend — Multi-Repo Git Info & Source Control (`apps/backend/src/workspace-fs/`)

- [x] 3.1 Implement `apps/backend/src/workspace-fs/git-info.ts`: `gitIgnored` (handling `stdin` `EPIPE`), `reposFor` (single or nested repos up to depth 2, 60 s cache), `gitStatus`, `gitFiles` (30 s cache for bare-filename chat link resolution), and `gitHeadContent` (`git show HEAD:<rel>` with 2 MB and binary checks).
- [x] 3.2 Implement `apps/backend/src/workspace-fs/git-ops.ts` (`repoState`, `reposState`, `checkRepo`, `stage`, `unstage`, `commit`, `pull --ff-only`, `push`, `branches`, `checkout`) and expose `GET git-status`, `GET git-head`, `GET git/repos`, `GET git/branches`, and local-only `POST git/:op` in `WorkspaceFsController`.

## 4. Frontend — Code Editor, Disk Sync & Layout (`apps/web/src/features/analysis/`)

- [x] 4.1 Add `monaco-editor@0.52.2` and `@monaco-editor/react@4.7.0` to `apps/web/package.json` and configure local Vite workers + syntax-only TS/JS diagnostics in `apps/web/src/features/analysis/editor/monaco-setup.ts`, plus safe unmount diff wrapper in `SafeDiffEditor.tsx`.
- [x] 4.2 Implement REST/Socket.IO client (`editor/fs-api.ts`), lazy open-file event bus (`editor/editor-bus.ts`), `ActivityBar` + resizable `SidePanel` (`editor/SidePanel.tsx`), and lazy `FileTree` with git status coloring and context menu (`editor/FileTree.tsx`).
- [x] 4.3 Implement `editor/EditorPane.tsx`: multi-tab Monaco editor with URI-keyed models and `localStorage` persistence, `Ctrl+S` save, breadcrumb & status bar, image/binary/oversize views, `fs:watch` / `fs:changed` sync (silent clean-buffer reload preserving view/undo; dirty/deleted conflict banner + `SafeDiffEditor`), and file CRUD + Undo trash toast.
- [x] 4.4 Integrate `Code | Info | Attachments` tabs, drag-resizable Code panel, Maximize mode, and `Ctrl+B` collapsible `ThreadSidebar` in `AnalysisPage.tsx`, `ContextPanel.tsx`, `ThreadSidebar.tsx`, `thread-context.ts`, `api.ts`, and `analysis.module.css`.

## 5. Frontend — Chat Code Links & Source Control UI (`apps/web/src/features/analysis/`)

- [x] 5.1 Implement `editor/file-refs.ts` (`parseFileRef`, `remarkFileRefs`, debounced batch `useResolvedRef`) and `editor/FileRefLink.tsx`, wire into `AnalysisThread.tsx` and `JiraKeyLink.tsx`, and add `Open in editor` + `View diff` (`editor/EditDiffModal.tsx`) actions to `Read` / `Write` / `Edit` / `MultiEdit` / `NotebookEdit` tool cards in `components/parts.tsx`.
- [x] 5.2 Implement `editor/git-changes.ts`, `editor/GitDiffView.tsx` (editable `HEAD` vs working tree diff with side-by-side/inline toggle and `Ctrl+S`), `editor/ChangesView.tsx` (multi-repo Source Control view with compacted trees and repo menu), and `editor/GitDialogs.tsx` (`CommitDialog` and `CheckoutDialog`).

## 6. Tests & Verification

- [x] 6.1 Add backend Jest unit tests in `apps/backend/src/workspace-fs/workspace-fs.spec.ts` (path confinement, symlinks, `.git`, conditional hash saves/409, BOM & mode preservation, trash/restore, rename, stat, `FsWatchHub` atomic rename & ref-counting & `poke()`, multi-repo `gitStatus`/`gitFiles`, and `git check-ignore` EPIPE resilience) and `apps/backend/src/workspace-fs/git-ops.spec.ts` (staged/unstaged split, stage/unstage, commit, fast-forward pull, push, branch checkout, out-of-repo rejection).
- [x] 6.2 Run full backend Jest test suite (`7/7 suites, 60/60 tests passed`), backend `nest build` (pass), frontend `tsc --noEmit` + `vite build` (pass; `monaco-setup` isolated in lazy chunk `3.35 MB` / `861.8 kB` gzip, `EditorPane` `51.5 kB` / `16.4 kB` gzip), frontend `eslint` (pass), and resolved all TypeScript ESLint `no-unsafe-*` findings in `src/workspace-fs/`.
- [x] 6.3 Removed untracked legacy epic doc `docs/epics/EPIC-002-code-editor.md` and archived this OpenSpec change with specs synced into `openspec/specs/`.
