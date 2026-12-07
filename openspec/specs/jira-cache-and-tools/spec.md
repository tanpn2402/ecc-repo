# jira-cache-and-tools Specification

## Purpose

Caches Jira issues and attachments locally under `<ECC_HOME>/jira/<KEY>/` shared across all workspaces, provides lightweight hover previews, and registers read-only Jira and GitLab MCP tool providers without exposing credentials to the agent process.

## Requirements

### Requirement: Shared local Jira disk cache with incremental refresh
`JiraCacheService.ensure(key, { force?, includeLinked? })` SHALL fetch Jira issue details (`GET /rest/api/3/issue/{key}?expand=names,renderedFields`), remote links, and size-limited attachments via `JiraClient`, writing `issue.md` (with ADF converted to Markdown and named custom fields), `issue.json`, `fields.json`, `links.json`, `attachments/<id>_<safeName>`, and `meta.json` under `<ECC_HOME>/jira/<KEY>/`. When not forced, `ensure` SHALL skip re-downloading if `fields.updated` is unchanged from `meta.jiraUpdated`, and SHALL skip already-downloaded attachments by id.

#### Scenario: Cache a Jira issue and skip redundant downloads on second fetch
- **WHEN** `JiraCacheService.ensure('CORE-123')` is called twice without the issue changing on Jira
- **THEN** the first call creates `<ECC_HOME>/jira/CORE-123/{issue.md,issue.json,fields.json,links.json,meta.json,attachments/...}` and the second call returns the cached data without re-downloading unchanged attachments

### Requirement: Lightweight in-memory Jira hover preview
The system SHALL expose `GET /api/analysis/jira/:key/preview` fetching core issue fields (summary, status, type, priority, assignee, reporter, labels, fix versions, parent, and ADF-to-Markdown description truncated to 1500 characters) directly from Jira, caching the preview in memory for 60 seconds without writing to `<ECC_HOME>/jira/` or downloading attachments.

#### Scenario: Preview Jira key from chat without populating full disk cache
- **WHEN** a user clicks a Jira key link in chat
- **THEN** `GET /api/analysis/jira/:key/preview` returns the lightweight preview (cached 60 s in memory) and only triggers full disk caching (`POST /api/analysis/jira/:key/refresh`) if the user opens full details for an uncached issue

### Requirement: Read-only Jira and GitLab MCP tool providers with backend-only credentials
The system SHALL register `JiraToolProvider` (`jira_fetch_issue`, `jira_search`) and `GitlabToolProvider` (`gitlab_get_mr`, `gitlab_get_mr_diff`, `gitlab_list_branches`, `gitlab_get_file`, `gitlab_compare`) in `ToolRegistry` with `readOnly: true`, executing all API calls inside the backend process so Jira and GitLab tokens are never passed into the agent environment. `jira_fetch_issue` SHALL emit a `jira_cached` session event when an issue is cached. `GitlabToolProvider` SHALL validate project paths and allowed MR URL hosts and reject `..` segments.

#### Scenario: Agent fetches a Jira issue and GitLab MR diff using read-only MCP tools
- **WHEN** Claude invokes `mcp__ecc__jira_fetch_issue` or `mcp__ecc__gitlab_get_mr_diff`
- **THEN** the tool runs automatically without prompting for approval, executes with backend credentials, and returns the cached file paths or unified diff
