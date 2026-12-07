# agent-runtime Specification

## Purpose

Manages long-lived, domain-agnostic Claude Agent SDK sessions (`AgentSession`, `AgentSessionManager`), extensible MCP tool registration (`ToolRegistry`), `PreToolUse` Bash command safety guards, interactive permission/approve-mode mediation, incremental cost tracking, transcript history loading, and token-free fake execution.

## Requirements

### Requirement: Domain-agnostic agent core and pinned SDK isolation
`apps/backend/src/agent/` SHALL remain decoupled from Jira, GitLab, and other domain integrations, interacting with external tools solely through `ToolProvider` plugins registered into `ToolRegistry` (exposed to the SDK as an in-process `ecc` MCP server with `alwaysLoad: true`). All dynamic ESM imports of the pinned `@anthropic-ai/claude-agent-sdk` SHALL be isolated in `agent/sdk.ts`, with a scripted `FakeRunner` (`agent/fake-sdk.ts`) selectable via `ANALYSIS_FAKE=1` for token-free tests and UI demos.

#### Scenario: Register read-only tools without modifying agent core
- **WHEN** a `ToolProvider` registers tools with `readOnly: true` in `ToolRegistry`
- **THEN** those tools are exposed under `mcp__ecc__<tool>` and automatically included in `allowedTools` alongside `Read`, `Grep`, and `Glob`

#### Scenario: Run sessions in fake mode without API tokens
- **WHEN** `ANALYSIS_FAKE=1` is set
- **THEN** `AgentSessionManager` uses `FakeRunner` to simulate streaming text, tool calls, permission requests, and turns without calling Claude

### Requirement: Long-lived streaming session lifecycle and monotonic event log
Each thread SHALL map to one `AgentSession` backed by a streaming-input `query()` (starting with `sessionId` on turn 1 and `resume` on subsequent turns), emitting monotonically numbered `AgentEvent` records (`user`, `init`, `branch`, `text`, `text_set`, `thinking`, `tool_use`, `tool_result`, `permission_request`, `question`, `permission_resolved`, `approve_mode`, `jira_cached`, `notice`, `error`, `result`, `done`) stored in RAM and appended to `<ECC_HOME>/sessions/<sid>/events.ndjson` for the active turn. Each turn SHALL track its owning process (`turnLive`) so an asynchronously exiting prior process cannot terminate a newer turn, ignore messages with `parent_tool_use_id`, truncate tool results to 20,000 characters (persisting images as session files), and report git branch changes.

#### Scenario: Stream a multi-turn conversation and replay mid-turn events after reconnect
- **WHEN** a user sends a prompt, reconnects mid-turn with `after = lastEventId`, and later sends a follow-up prompt
- **THEN** the session replays only events with `id > after` during the active turn and reuses/resumes the same Claude session across turns

#### Scenario: Isolate turn completion from stale process exit
- **WHEN** an older SDK process closes asynchronously after a new turn has started on a fresh process
- **THEN** the old process exit does not end or corrupt the active turn

### Requirement: Layered tool safety, Bash guard, Approve Modes, and session grants
`AgentSession` SHALL enforce a `PreToolUse` Bash guard (`bash-guard.ts`) that unconditionally denies destructive or history-mutating commands (`git push`, `git reset --hard`, `git clean`, `git checkout|switch|restore`, `git rebase|merge|cherry-pick|revert|commit|stash|branch -d/-D`, `rm -r/-f`, `sudo`, `mkfs`, `dd if=`, `shutdown`, `reboot`) across every approve mode and session grant. Non-read-only tools SHALL be mediated by `canUseTool` using the thread's `ApproveMode` (`manual`, `edits` auto-approving `Edit`/`MultiEdit`/`Write`/`NotebookEdit` inside `cwd` or `addDirs`, or `auto` auto-approving non-guarded tools; `AskUserQuestion` always waits for user input). Switching to a broader approve mode mid-turn SHALL immediately resolve matching pending permission requests. Users MAY grant `"Always allow this session"` (`scope: 'session'`) using session-only rules (never writing user/project settings or enabling `bypassPermissions`), persisted alongside `mode` in `<ECC_HOME>/sessions/<sid>/permissions.json` and revocable via `clearGrants` when idle. Unanswered permission requests SHALL deny after 10 minutes or on interrupt.

#### Scenario: Block destructive Bash commands even in auto approve mode
- **WHEN** a thread is in `auto` approve mode and Claude attempts to run `git reset --hard` or `rm -rf build`
- **THEN** `PreToolUse` denies the command with a reason instructing Claude to ask the user to run it themselves

#### Scenario: Prompt user for permission or AskUserQuestion and apply session grant
- **WHEN** a thread is in `manual` mode and Claude invokes a mutating tool or `AskUserQuestion`
- **THEN** `AgentSession` emits `permission_request` (or `question`), waits for `permission:answer`, persists session-scoped grants in `permissions.json` when `scope: 'session'`, and resolves the tool call

### Requirement: Process pool limits, idle reaper, concurrency guards, and incremental cost tracking
`AgentSessionManager` SHALL enforce `ANALYSIS_MAX_LIVE` live Claude processes (evicting the least-recently-used idle session when full, or rejecting with HTTP 409 `no_room` if all live sessions are busy), reap sessions idle longer than `ANALYSIS_IDLE_MINUTES` on a 30-second interval, reject concurrent sends on a busy thread with HTTP 409 `busy`, and detect external Claude CLI activity on the thread's transcript within the last 120 seconds (HTTP 409 `cli_busy`, bypassable with `force: true`). `AgentSession.turnCost()` SHALL add only the incremental difference from the process's prior cumulative `total_cost_usd` to the thread's `costUsd`.

#### Scenario: Evict idle session when live cap is reached
- **WHEN** `ANALYSIS_MAX_LIVE` is 2, two sessions are idle, and a third thread starts a turn
- **THEN** the manager closes the longest-idle session and starts the third session

#### Scenario: Compute incremental per-turn cost without double-counting
- **WHEN** a live SDK `query()` reports cumulative `total_cost_usd` of `$0.10` on turn 1 and `$0.14` on turn 2
- **THEN** turn 2 records `costUsd = $0.04` and adds `$0.04` (not `$0.14`) to the thread total

### Requirement: Transcript-backed history and user attachment extraction
`AgentSessionManager.history(sid)` SHALL reconstruct past messages directly from Claude Code's local transcript (stopping at `turnEntryCount` while a turn is running so live events are not duplicated) and `transcriptAttachments(sid)` SHALL extract user-uploaded text attachments (up to 200k characters with a `truncated` flag) and images (saved as session files under `<ECC_HOME>/sessions/<sid>/`) grouped by user message index.

#### Scenario: Reload an existing thread from transcript
- **WHEN** a client requests thread history after a backend restart or browser reload
- **THEN** the manager loads messages from Claude's local transcript and extracts attachment metadata without storing chat prose in SQLite
