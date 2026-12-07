# workspace-git-control Specification

## Purpose

Provides single- and multi-repository Git discovery, working-tree status, editable `HEAD` diff viewing, and local-only Source Control actions (stage, unstage, commit, pull, push, checkout) directly inside the Analysis editor panel.

## Requirements

### Requirement: Single-repository and nested multi-repository discovery
The system SHALL resolve git repositories for each workspace root (`reposFor`, cached 60 s) by checking `git rev-parse --show-toplevel` first and, when the root itself is not inside a git repository, scanning nested directories up to 2 levels deep for `.git` directories (skipping dot-folders and `node_modules`, `target`, `build`, `dist`, `out`, `bin`, `obj`, capped at 50 repositories). All git status, file-index lookup, and Source Control views SHALL operate across all discovered repositories.

#### Scenario: Discover nested repositories in a multi-repo workspace folder
- **WHEN** a workspace folder is not itself a git repository but contains two git checkouts `core-fo/` and `core-bo/`
- **THEN** `GET /git-status` and `GET /git/repos` report changes across both `core-fo` and `core-bo`

### Requirement: Workspace git status and HEAD file content for diffing
The system SHALL provide `GET /api/analysis/workspaces/:id/fs/git-status` returning a map of absolute file paths (and ancestor directories containing changes) to single-letter git status codes (`M`, `A`, `D`, `R`, `U`, `C`), and `GET /api/analysis/workspaces/:id/fs/git-head?path=...` returning `{ path, inHead, content, binary, tooLarge }` via `git show HEAD:<rel>` (2 MB limit, NUL-byte binary detection, `inHead: false` for untracked or newly added files, resolving the enclosing repo even if the file's directory was deleted).

#### Scenario: Fetch HEAD version of a modified or untracked file
- **WHEN** a client requests `GET /git-head?path=...` for a tracked modified file or a new untracked file
- **THEN** the response returns `inHead: true` with the committed `HEAD` content for tracked files, or `inHead: false` with empty content for untracked files

### Requirement: Editable diff view against HEAD
`EditorPane` SHALL allow toggling any open git-changed text tab between the standard editor and `GitDiffView` (via the breadcrumb `Show changes` / `Hide changes` button or by clicking a file in Source Control). `GitDiffView` SHALL display read-only `HEAD` content on the left and the tab's live editable Monaco model on the right, support switching between side-by-side and inline diff modes, jump to the first changed hunk on load, support `Ctrl+S` / `Cmd+S` saving and dirty tracking, and detach (without disposing) the tab's model on unmount.

#### Scenario: Edit and save a file directly inside the HEAD diff view
- **WHEN** a user opens a modified file from Source Control in `GitDiffView`, edits the right-hand working-tree pane, and presses `Ctrl+S`
- **THEN** the change is saved via `PUT /file` using the tab's live model and `baseHash`, and the tab's dirty indicator updates accordingly

### Requirement: Source Control repository state and local-only git operations
The system SHALL provide `GET /api/analysis/workspaces/:id/fs/git/repos` (returning per-repo `branch`, `detached`, `upstream`, `ahead`, `behind`, `initial`, `staged`, `changes`, and `conflicts`), `GET /api/analysis/workspaces/:id/fs/git/branches` (returning `current`, `local`, `remote`), and `POST /api/analysis/workspaces/:id/fs/git/:op` for `stage`, `unstage`, `commit`, `pull`, `push`, and `checkout`. All `POST /git/:op` endpoints SHALL enforce `assertCanWrite` (localhost-only unless `WORKSPACE_FS_ALLOW_REMOTE_WRITE=true`), verify the target `repo` belongs to the workspace (`checkRepo`), run git with `GIT_TERMINAL_PROMPT=0` and `GIT_OPTIONAL_LOCKS=0`, and surface git errors as HTTP 409 `git` responses.

#### Scenario: Stage, unstage, commit, and push changes
- **WHEN** a local client stages selected files (or commits with `all: true` when nothing is staged), commits with a non-empty message, and pushes
- **THEN** git executes `add -A --`, `restore --staged` (or `rm --cached` before initial commit), `commit -m`, and `push` (adding `-u origin <branch>` when no upstream is set), returning the updated state or commit hash

#### Scenario: Reject out-of-repo paths, empty commit messages, and invalid branch names
- **WHEN** a client passes `../outside.txt` to `stage`, a blank message to `commit`, or `--force` / `bad..name` to `checkout`
- **THEN** the system rejects the request with HTTP 403 (`forbidden`) or HTTP 400 (`bad_request`) without executing git

#### Scenario: Fast-forward pull and branch checkout
- **WHEN** a client triggers `pull` or `checkout` (existing local branch, remote branch creating a local tracking branch, or `create: true` new branch from `HEAD`)
- **THEN** `pull` runs `git pull --ff-only` (refusing non-FF merges cleanly) and `checkout` switches to or creates the requested branch and returns the refreshed branch list

### Requirement: Source Control UI view and Commit / Checkout dialogs
`ChangesView` SHALL display each discovered repository with its current branch (or detached commit), ahead/behind counters, collapsible `Merge Conflicts`, `Staged Changes`, and `Changes` sections rendered as compacted folder trees, per-file/per-folder/per-section stage and unstage buttons, and a repository action menu (`Commit…`, `Pull`, `Push` / `Publish branch`, `Checkout…`, `Stage all changes`, `Unstage all`). `CommitDialog` SHALL support `Ctrl+Enter` commit, auto-staging all changes when nothing is staged, and `Commit & Push`. `CheckoutDialog` SHALL filter local and remote branches and allow creating a new branch from `HEAD`.

#### Scenario: Commit and push from Source Control view
- **WHEN** a user opens `Commit…` on a repository with unstaged changes, enters a commit message, and clicks `Commit & Push`
- **THEN** the UI stages all changes, commits them, pushes to the remote, refreshes git/tree queries, and shows a confirmation notice
