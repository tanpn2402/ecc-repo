# Proposal

## Why

Atlassian Jira issue URLs for `tx-tech.atlassian.net` now use the `/jira/browse/<KEY>` path prefix (`https://tx-tech.atlassian.net/jira/browse/CORE-xxxx`) instead of `/browse/<KEY>`. Currently, the New Issue flow rejects these URLs with `"URL does not look like a Jira issue URL"`, and Analysis chat URL detection misses them unless the key prefix happens to match the configured `ANALYSIS_JIRA_PREFIXES`.

## What Changes

### In Scope
- Update backend Jira issue URL parsing (`parseJiraUrl`) to accept both `/jira/browse/<KEY>` and legacy `/browse/<KEY>` paths (preserving trailing slash tolerance, host allow-list validation, HTTPS-only enforcement, and issue key validation).
- Preserve full backward compatibility in `parseJiraIssueInput` for bare issue keys (`CORE-1234`), legacy `/browse/<KEY>` URLs, and new `/jira/browse/<KEY>` URLs.
- Update Analysis chat Jira URL detection (`AnalysisService.detectJiraKeys`) so pasted `/jira/browse/<KEY>` URLs are recognized and prefetched alongside `/browse/<KEY>` URLs.
- Update the New Issue modal (`AddIssueModal`) placeholder text to show the current `/jira/browse/CORE-123` URL format.
- Add backend Jest unit tests covering `parseJiraUrl`, `parseJiraIssueInput`, and `AnalysisService.detectJiraKeys` for both URL path formats and rejection cases.

### Out of Scope
- Changing outbound Jira links rendered across the web UI (`Issues.tsx`, `MergeRequests.tsx`, `GitlabActivities.tsx`, `MRDetailDrawer.tsx`, `MRReviewDialog.tsx`) or constructed in backend services (`jira-client.ts`, `jira-cache.service.ts`).
- Changing the `canonicalUrl` format or migrating existing `jira_url` rows in SQLite.
- Supporting non-browse Atlassian paths (such as `/jira/software/projects/.../boards/...?selectedIssue=...`).

## Capabilities

### New Capabilities
- `jira-url-parsing`: Parsing, validating, and extracting Jira issue keys from Jira issue URLs (supporting both `/jira/browse/<KEY>` and `/browse/<KEY>` paths) in New Issue entry and Analysis chat prefetch detection.

### Modified Capabilities
<!-- None — this is the first capability spec in the repository. -->

## Impact

- **Affected workspaces**:
  - `apps/backend`: `src/mr/jira-url.ts`, `src/jira-issues/parse-issue-input.ts` (docstring/comments), `src/analysis/analysis.service.ts`, plus new Jest unit tests.
  - `apps/web`: `src/components/modals/AddIssueModal.tsx` (placeholder text only).
  - `packages/*`: No changes.
- **Environment variables**: None added or changed (`JIRA_BASE_URL` remains the host origin, e.g. `https://tx-tech.atlassian.net`).
- **Database / Drizzle schema**: No schema changes or migrations required.
- **REST / Socket.IO contracts**: No breaking contract changes. `POST /api/jira/issues/add` broadens accepted `input` values to allow `https://<allowed-host>/jira/browse/<KEY>` in addition to `https://<allowed-host>/browse/<KEY>` and bare `<KEY>`.
