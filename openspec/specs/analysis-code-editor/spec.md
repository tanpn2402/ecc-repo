# analysis-code-editor Specification

## Purpose

Delivers an embedded VS Code-style code editor inside the Analysis tab with lazy-loaded local Monaco, Explorer file management, multi-tab persistence, live disk synchronization with conflict resolution, resizable/collapsible layout, and verified chat-to-editor code linking.

## Requirements

### Requirement: Analysis right-panel Code tab, resizable layout, and collapsible sidebar
The Analysis page SHALL present the right-hand `ContextPanel` with three tabs (`Code`, `Info`, `Attachments`), persisting the selected tab (`ecc.analysis.panelTab`) and Code panel width (`ecc.analysis.codeWidth`, default 720 px, drag-resizable via left edge). The `Code` tab SHALL provide a Maximize toggle that hides the chat column and a `ThreadSidebar` collapse toggle bound to `Ctrl+B` / `Cmd+B` (`ecc.analysis.sidebarCollapsed`). Switching away from the `Code` tab after it has loaded SHALL keep `EditorPane` mounted (hidden via CSS) so open tabs and unsaved Monaco buffers are preserved.

#### Scenario: Lazy-load Monaco only when Code tab is opened
- **WHEN** a user visits non-Analysis pages or stays on the `Info` / `Attachments` tabs
- **THEN** the Monaco editor chunk is not fetched until the `Code` tab (or an Edit diff modal) is opened for the first time

#### Scenario: Preserve unsaved edits when switching panel tabs
- **WHEN** a user edits a file in the `Code` tab without saving, switches to `Info`, and switches back to `Code`
- **THEN** the open tabs, cursor, and unsaved buffer state remain intact

#### Scenario: Toggle chat sidebar with keyboard shortcut
- **WHEN** a user presses `Ctrl+B` (or `Cmd+B` on macOS) on the Analysis page
- **THEN** `ThreadSidebar` toggles between expanded and icon-rail collapsed mode and persists the state in `localStorage`

### Requirement: Local-bundled Monaco configuration
The frontend SHALL bundle `monaco-editor` and its Vite language workers (editor, JSON, CSS, HTML, TypeScript/JavaScript) locally via `loader.config({ monaco })` without loading assets from external CDNs, and SHALL disable TypeScript/JavaScript semantic and suggestion diagnostics while retaining syntax diagnostics for single-file editing.

#### Scenario: Open TypeScript file without external CDN requests or unresolved-import noise
- **WHEN** a user opens a `.ts` file in the Code tab
- **THEN** Monaco renders with local workers, displays syntax errors if present, and does not report missing-module semantic diagnostics

### Requirement: Activity bar, resizable side panel, and File Explorer
`EditorPane` SHALL render a vertical `ActivityBar` switching a drag-resizable `SidePanel` (double-click resizer to reset width) between Explorer (`files`), Source Control (`git`, showing a changed-file count indicator), or hidden (`none`), persisted in `localStorage`. `FileTree` SHALL lazily fetch each expanded directory, dim git-ignored entries, color entries by git status (`M`, `A`, `U`, `D`, `R`, `C`), auto-expand and scroll to the active file, and support New file, New folder, Rename, Delete (with a 10-second Undo toast calling `POST /restore`), Copy path, Copy relative path, Refresh, and Collapse all.

#### Scenario: Create, rename, and undo-delete a file from Explorer
- **WHEN** a user creates a new file via the Explorer menu, renames it, deletes it, and clicks `Undo` in the trash toast
- **THEN** the file is created and opened in a tab, renamed on disk, moved to trash on delete, and restored to its original path on Undo

#### Scenario: Switch between Explorer, Source Control, and collapsed side panel
- **WHEN** a user clicks the currently active `ActivityBar` icon
- **THEN** the `SidePanel` collapses to give full width to the editor and persists `"none"` in `localStorage`

### Requirement: Multi-tab Monaco editing, persistence, and non-text file handling
`EditorPane` SHALL maintain URI-keyed Monaco models (`file://<absPath>`), persist open tab paths, active tab, and expanded directories per workspace in `localStorage` (`ecc.editor.tabs.<wsId>`), display dirty indicators and close/unload confirmations for unsaved files, support `Ctrl+S` / `Cmd+S` saving, show breadcrumb path and status bar (sync state, line/column, EOL, language, Save button), render `image` files via `GET /raw`, and display non-editable notices for `binary` and `too_large` (> 2 MB) files.

#### Scenario: Save edits and track dirty state accurately
- **WHEN** a user edits a text file and presses `Ctrl+S` (or clicks Save in the status bar)
- **THEN** the dirty dot clears upon successful `PUT /file`, the status bar updates to `Synced with disk`, and git status queries refresh

#### Scenario: Render image and non-text file fallbacks
- **WHEN** a user opens an image file, a binary file, or a file exceeding 2 MB
- **THEN** the editor renders an `<img>` preview for images, a binary notice for binary files, or a 2 MB size-limit message for oversized files

### Requirement: Live disk synchronization and conflict resolution
`EditorPane` SHALL subscribe via `fs:watch` to all open tabs, expanded folders, and workspace roots (re-subscribing automatically on socket reconnect and unwatching on unmount/workspace change). Incoming `fs:changed` events SHALL invalidate affected tree and git queries. For an open text tab (outside the client's own 400 ms post-save window and when `hash` differs from the tab's base hash): a clean buffer SHALL silently reload from disk while preserving view state and undo history; a dirty buffer or a file deleted on disk SHALL display a conflict banner with `Compare` (`SafeDiffEditor` comparing disk vs unsaved edits), `Take version on disk`, and `Keep mine and save` (or `Save to recreate` / `Close tab` for deleted files). `SafeDiffEditor` SHALL defer model disposal until after the diff widget unmounts.

#### Scenario: Clean buffer reloads automatically after external or agent edit
- **WHEN** an open file has no unsaved edits and is modified by VS Code or a Claude `Edit` tool call
- **THEN** `EditorPane` reloads the updated content while keeping cursor/scroll position and undo history

#### Scenario: Dirty buffer enters conflict state on external modification
- **WHEN** an open file has unsaved edits and changes on disk (via `fs:changed` or HTTP 409 on save)
- **THEN** `EditorPane` blocks blind overwrites, shows the conflict banner, and lets the user compare disk vs mine in `SafeDiffEditor`, take disk, or overwrite with the latest `diskHash`

### Requirement: Verified chat-to-editor code linking and tool-card diff inspection
The Analysis system prompt SHALL instruct Claude to cite code using inline code with relative `path:line` or `path:start-end`. In chat markdown, `remarkFileRefs` SHALL rewrite file-like inline code (`src/a.ts`, `a.ts:42`, `a.ts:42-51`, `a.ts#L42-L51`, and follow-up `:start-end` spans reusing the prior path) and non-external path links into `#file:` links. `FileRefLink` SHALL verify candidate paths in debounced batches (40 ms) via `POST /stat` and render them as clickable links only when resolved to a workspace file (displaying an ambiguity note in the tooltip when `matches > 1`), otherwise rendering plain inline code. Tool cards SHALL provide an `Open in editor` action on `Read` (using `offset`/`limit` range) and `Write`/`Edit`/`MultiEdit`/`NotebookEdit` (using `find` on `new_string`), plus a `View diff` action on `Edit`/`MultiEdit` opening `EditDiffModal`. Clicking any code link or tool-card action SHALL switch the right panel to `Code`, open the file, expand its Explorer ancestors, scroll smoothly to the target lines, and highlight them with line and gutter decorations.

#### Scenario: Click verified inline code reference in assistant response
- **WHEN** an assistant message contains `` `src/app.ts:42-51` `` and `POST /stat` confirms the file exists in the workspace
- **THEN** the reference renders as a link, and clicking it switches to the `Code` tab, opens `src/app.ts`, scrolls to lines 42–51, and applies highlight decorations

#### Scenario: Non-existent path in inline code stays plain text
- **WHEN** an assistant message contains `` `does/not/exist.ts:10` `` and `POST /stat` returns `null`
- **THEN** `FileRefLink` renders the original inline code without a link

#### Scenario: Inspect Edit tool diff without opening the full file
- **WHEN** a user clicks `View diff` on an `Edit` or `MultiEdit` tool card in chat
- **THEN** `EditDiffModal` opens a read-only Monaco `SafeDiffEditor` showing `old_string` vs `new_string`
