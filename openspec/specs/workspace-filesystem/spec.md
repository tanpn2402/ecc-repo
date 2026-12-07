# workspace-filesystem Specification

## Purpose

Provides confined, local-first filesystem access for Analysis workspaces (directory listing, reading, raw image preview, conditional atomic writes, rename/mkdir, trash/restore, batch reference resolution, and Socket.IO folder-level change watching) without exposing paths outside the workspace roots or weakening remote-access boundaries.

## Requirements

### Requirement: Workspace path confinement and access control
The system SHALL confine all workspace filesystem endpoints under `/api/analysis/workspaces/:id/fs` to the resolved real paths of the workspace folder plus, when `sid` is provided for a thread belonging to that workspace, the thread's `cwd` and `addDirs`, filtered to directories inside `ANALYSIS_ROOTS`. The system SHALL reject empty paths, NUL bytes, `..` path segments, paths resolving via symlinks outside the allowed roots, and any write/rename/delete targeting a root folder itself or any path inside `.git/`. All endpoints SHALL enforce `LocalOnlyGuard`, and all mutating endpoints (`PUT file`, `POST mkdir`, `POST rename`, `DELETE file`, `POST restore`) SHALL additionally reject non-local requests with HTTP 403 unless `WORKSPACE_FS_ALLOW_REMOTE_WRITE=true`.

#### Scenario: Resolve relative and absolute paths inside allowed roots
- **WHEN** a client requests `src/a.ts` (relative to thread `cwd` or workspace folder) or an absolute path inside a thread's `addDirs`
- **THEN** the system resolves the real path and allows the operation

#### Scenario: Reject path traversal and symlink escapes
- **WHEN** a client supplies `../outside/secret.txt`, an absolute path outside workspace roots, or a symlink whose realpath points outside workspace roots
- **THEN** the system rejects the request with HTTP 400 (for `..`) or HTTP 403 (`forbidden`)

#### Scenario: Block mutations under `.git` or on the workspace root
- **WHEN** a client attempts to write, rename, or delete `.git/HEAD`, `.git`, or the workspace root folder itself
- **THEN** the system rejects the request with HTTP 403 (`forbidden`)

#### Scenario: Block remote writes when remote access is enabled without write opt-in
- **WHEN** `ANALYSIS_ALLOW_REMOTE=true` and `WORKSPACE_FS_ALLOW_REMOTE_WRITE=false` and a non-local client sends `PUT /api/analysis/workspaces/:id/fs/file`
- **THEN** the system rejects the request with HTTP 403 (`forbidden`) while still allowing read endpoints

### Requirement: Single-level directory tree listing with `.gitignore` flags
The system SHALL provide `GET /api/analysis/workspaces/:id/fs/tree` returning either the configured roots (when `path` is omitted) or a single folder's entries sorted directories-first and case-insensitively alphabetically, omitting `.git` and symlinks targeting outside the roots, capped at 2000 entries (`truncated: true` when reached), and flagging git-ignored entries with `ignored: true` without hiding them or crashing outside git repositories.

#### Scenario: List workspace roots
- **WHEN** a client calls `GET /api/analysis/workspaces/:id/fs/tree` without a `path` query parameter
- **THEN** the system returns `{ path: null, roots, entries, truncated: false }` listing each valid root directory

#### Scenario: List folder entries with `.git` hidden and ignored files flagged
- **WHEN** a client lists a directory containing `.git`, a subfolder, a tracked file, an ignored file, and an out-of-root symlink
- **THEN** the response excludes `.git` and the escaping symlink, sorts directories before files, and sets `ignored: true` on git-ignored entries

#### Scenario: Handle `git check-ignore` outside a git repository without EPIPE crash
- **WHEN** a client lists a large non-git directory
- **THEN** the backend ignores `stdin` `EPIPE` from `git check-ignore` and returns the directory listing with no entries marked ignored

### Requirement: File content reading and raw preview
The system SHALL provide `GET /api/analysis/workspaces/:id/fs/file` returning file metadata (`path`, `size`, `mtime`, `hash` SHA-1) and classification `kind`: `too_large` when file size exceeds 2 MB (no content returned), `image` for image extensions (`png`, `jpg`, `jpeg`, `gif`, `webp`, `svg`, `bmp`, `ico`), `binary` when a NUL byte appears in the first 8000 bytes, and `text` with UTF-8 `content` otherwise. The system SHALL also provide `GET /api/analysis/workspaces/:id/fs/raw` to stream raw bytes for image previews inside allowed roots.

#### Scenario: Read UTF-8 text file with SHA-1 hash
- **WHEN** a client calls `GET /api/analysis/workspaces/:id/fs/file?path=src/a.ts` for a text file under 2 MB
- **THEN** the response returns `kind: "text"`, the UTF-8 `content`, and the SHA-1 `hash` of the disk bytes

#### Scenario: Classify binary, image, and oversized files safely
- **WHEN** a client reads a file containing NUL bytes, a `.png` file, or a file larger than 2 MB
- **THEN** the response returns `kind: "binary"`, `kind: "image"`, or `kind: "too_large"` respectively without returning UTF-8 `content`

### Requirement: Conditional atomic file writes preserving mode and BOM
The system SHALL provide `PUT /api/analysis/workspaces/:id/fs/file` requiring `baseHash` (`string | null`) and rejecting payloads exceeding 5 MB with HTTP 413 (`too_large`, with Express JSON body parsing supporting up to 12 MB). When `baseHash` is `null`, the file MUST not already exist (otherwise HTTP 409 `exists` with `currentHash`). When `baseHash` is a string, the file MUST exist on disk (otherwise HTTP 409 `missing` with `currentHash: null`) and its current SHA-1 MUST match `baseHash` (otherwise HTTP 409 `conflict` with `currentHash`). Writes SHALL be performed atomically via a temporary sibling file (`<dir>/.<name>.ecc-<8-hex>.tmp`) renamed over the target, preserving POSIX file mode and an existing UTF-8 BOM.

#### Scenario: Save modified file with matching `baseHash`
- **WHEN** a client sends `PUT /file` with the `baseHash` returned from the last read or save
- **THEN** the file is atomically replaced, its file mode and UTF-8 BOM (if present) are preserved, no `.tmp` file remains, and the response returns the new `{ path, hash, size, mtime }`

#### Scenario: Reject stale save with HTTP 409 conflict and `currentHash`
- **WHEN** the file on disk was modified by an agent or external editor since the client loaded it and the client sends `PUT /file` with the stale `baseHash`
- **THEN** the system leaves the disk file untouched and responds with HTTP 409 containing `{ error, message, code: "conflict", currentHash }`

#### Scenario: Create new file with `baseHash: null`
- **WHEN** a client sends `PUT /file` with `baseHash: null` for a non-existent path inside an existing folder
- **THEN** the system creates the file atomically; if a file already exists at that path, the system responds with HTTP 409 `exists`

### Requirement: Folder creation, non-overwriting rename, and trash/restore
The system SHALL provide `POST /mkdir`, `POST /rename`, `DELETE /file`, and `POST /restore` endpoints. `rename` SHALL refuse to overwrite an existing destination (HTTP 409 `exists`) or move a folder into itself (HTTP 400), and SHALL support cross-device moves via copy-and-delete fallback on `EXDEV`. `DELETE /file` SHALL move the target into `<ECC_HOME>/trash/<id>/item` with a `meta.json` record and return `{ id, original, deletedAt }`; `POST /restore` SHALL move the trashed item back to `meta.original` if the destination does not already exist (HTTP 409 `exists`) and remove the trash entry.

#### Scenario: Delete file to trash and restore it
- **WHEN** a client calls `DELETE /file?path=src/a.ts` and then `POST /restore` with the returned `trashId`
- **THEN** the file is removed from its workspace path on delete, restored with identical content on restore, and a subsequent restore of the same `trashId` returns HTTP 404

#### Scenario: Reject overwriting rename
- **WHEN** a client calls `POST /rename` where `to` already exists
- **THEN** the system rejects the request with HTTP 409 (`exists`) without altering either file

### Requirement: Batch path reference resolution for chat links
The system SHALL provide `POST /api/analysis/workspaces/:id/fs/stat` accepting up to 200 candidate paths. For each candidate, the system SHALL first check direct existence inside the allowed roots; if not found and the candidate is a relative path without `..`, the system SHALL search `git ls-files` across the workspace's git repositories (cached for 30 s) for paths ending with `/<ref>`, returning the first match and the total `matches` count when found, or `null` otherwise.

#### Scenario: Resolve direct path and bare filename via git suffix match
- **WHEN** a client submits `["src/a.ts", "AdvanceDayStartSDAO.java", "missing.ts"]` to `POST /stat`
- **THEN** `src/a.ts` resolves directly, `AdvanceDayStartSDAO.java` resolves to the matching repository file with `matches` count, and `missing.ts` resolves to `null`

### Requirement: Folder-level real-time file watching and agent write notification
The system SHALL support `fs:watch` (`{ wsId, sid?, paths }`) and `fs:unwatch` (`{ paths }`) events on the Socket.IO `/analysis` namespace and emit `fs:changed` (`{ path, dir, exists, type, hash, mtime }`) to subscribed sockets. Watchers SHALL watch the containing directory non-recursively (surviving atomic renames), share and ref-count one `fs.watch` handle per directory across clients, debounce events by 150 ms, ignore backend atomic-save temp files (`.ecc-<hex>.tmp`), and release all subscriptions on socket disconnect. When an agent `tool_result` completes for `Edit`, `MultiEdit`, `Write`, or `NotebookEdit`, `AnalysisGateway` SHALL immediately `poke()` the watched file path so subscribers receive `fs:changed` without waiting for OS filesystem events.

#### Scenario: Deliver change event across atomic save and release watcher on disconnect
- **WHEN** a client subscribes to an open file via `fs:watch`, an external process atomically replaces the file via temp+rename, and the client later disconnects
- **THEN** the client receives `fs:changed` with the updated SHA-1 `hash` and `mtime`, and the directory watcher ref-count drops to zero and closes upon disconnect

#### Scenario: Poke watched file when agent write tool finishes
- **WHEN** an agent session emits `tool_use` followed by `tool_result` for `Edit` on a watched file
- **THEN** the gateway invokes `hub.poke(file)` and emits `fs:changed` to clients watching that file or its parent folder

### Requirement: Structured HTTP error preservation for Analysis and Workspace FS
The system SHALL return `{ error, message, code, ...extra }` from `toHttpError` in `AnalysisService` so the global `HttpExceptionFilter` passes through structured error codes and extra fields (such as `currentHash` on HTTP 409 save conflicts) instead of dropping the response body.

#### Scenario: Preserve `code` and `currentHash` through global `HttpExceptionFilter`
- **WHEN** `WorkspaceFsController` throws a `WsFsError` with status 409, `code: "conflict"`, and `extra: { currentHash }`
- **THEN** the HTTP response body includes `error`, `message`, `code: "conflict"`, and `currentHash`
