# Design

## Context

ECC already collects and serves domain data across three independent pages, while the landing page (`apps/web/src/pages/Dashboard.tsx`) is an unimplemented `"WIP"` placeholder:

1. **Synced Jira Issues** (`apps/backend/src/jira-issues/`, SQLite `jira_issues_synced`): `JiraIssuesService.listSyncedIssues()` loads tracked issues from SQLite and enriches live Jira `status`, `labels`, and `reviewedPassByAI` in a single batch call via `JiraClient.getIssueData(keys)`. Group definitions come from `config.jiraIssuesPage.jiraGroups` (`JIRA_GROUPS`).
2. **Merge Requests & AI Reviews** (`apps/backend/src/mr/`, SQLite `merge_requests` + `jira_review_runs`): `MRService.listMrs()` reads tracked MRs joined with their latest `jira_review_runs` entry and enriches them with live GitLab metadata (`state`, `title`, `author`, `assignees`, `reviewers`, `assignedToManager`) via `GitlabClient.fetchMrs()`. Note: `MRService.listMrs()` currently indexes `gitlabMrMap` by `String(mr.iid)` alone (which can collide across different projects) and omits `targetBranch` and `updatedAt` in the returned DTO.
3. **Analysis Workspaces & Threads** (`apps/backend/src/analysis/`, SQLite `analysis_workspaces` + `analysis_threads`): SQLite holds workspace metadata (`id`, `name`, `path`, `updatedAt`) and thread metadata (`sessionId`, `workspaceId`, `title`, `model`, `turns`, `costUsd`, `updatedAt`) without touching Claude transcripts or the domain-agnostic `apps/backend/src/agent/` runtime.

For identifying the current reviewer/engineer on GitLab, `apps/backend/src/config/configuration.ts` currently parses `GITLAB_ASSIGNED_TO_MANAGER_IDS` (manager escalation check) and `GITLAB_ACTIVITY_USERS`, but has no single-user identity variable for prioritizing MRs assigned to "me".

## Goals / Non-Goals

**Goals:**
- Introduce a single, fail-fast validated optional env variable `GITLAB_CURRENT_USER_ID` for identifying the current GitLab user.
- Provide a single read-only aggregation endpoint `GET /api/dashboard/summary` that combines Synced Jira Issues, Merge Requests & AI Reviews, Analysis Workspaces & Threads, and a hybrid prioritized Unmerged MRs list in one parallel round-trip.
- Guarantee unmerged MRs where the configured user is an Assignee or Reviewer are always surfaced at the top—even if the MR has not yet been tracked in ECC's `merge_requests` table—without duplicating entries or mutating `merge_requests`.
- Degrade gracefully to local SQLite data with explicit `warnings` whenever Jira or GitLab APIs fail or are unconfigured.
- Keep `apps/backend/src/agent/` completely untouched and avoid adding new SQLite tables or frontend dependencies.
- Reuse existing frontend MR interaction components (`MRDetailDrawer`, `MRReviewDialog`, `ReviewStatusBadge`, `MRStatusBadge`) directly from the Dashboard.

**Non-Goals:**
- Aggregating GitLab Activities events (which require multi-user paginated event queries and already have `/gitlab-activities`) or duplicating the sidebar `ClaudeUsage` widget.
- Auto-persisting live GitLab MRs into `merge_requests` or introducing background cron polling/caching tables.
- Multi-user authentication or per-browser user identity overrides.

## Decisions

### 1. Environment Variable `GITLAB_CURRENT_USER_ID`
- **Decision**: Add optional `GITLAB_CURRENT_USER_ID` parsed in `apps/backend/src/config/configuration.ts` via a dedicated `parseOptionalPositiveInt(raw, envName)` helper and exposed as `config.gitlabActivities.currentUserId: number | null` (alongside `baseUrl` and `assignedToManagerIds` in the existing GitLab user-config section). Document it in `apps/backend/.env.example`.
- **Rationale**: Keeping it optional ensures existing deployments start without breakage while fail-fast rejecting malformed values (`"abc"`, `"0"`, `"-1"`, `"1.5"`). Placing it next to `baseUrl` and `assignedToManagerIds` preserves all existing `AppConfig` keys with zero breaking changes.
- **Alternative considered**: Reusing `GITLAB_ASSIGNED_TO_MANAGER_IDS`. Rejected because manager escalation IDs may be a list of multiple managers distinct from the individual engineer running ECC locally, and the user explicitly requested a dedicated `.env` setting for "assign cho tôi".

### 2. Live Open MRs Fetch on `GitlabClient`
- **Decision**:
  1. Extend `GitlabMrInfo` in `apps/backend/src/mr/gitlab-client.ts` with `webUrl?: string`, `updatedAt?: string | null`, and `draft?: boolean` mapped from GitLab's `web_url`, `updated_at`, and `Boolean(body.draft || body.work_in_progress)`.
  2. Add `GitlabClient.fetchOpenMrsForUser({ baseUrl, userId }: { baseUrl: string; userId: number }): Promise<GitlabMrInfo[]>`:
     - If `!this.token`, return `[]` immediately (avoids guaranteed 401 on private GitLab instances).
     - Execute two parallel requests against GitLab REST API v4:
       - `GET ${baseUrl}/api/v4/merge_requests?state=opened&scope=all&assignee_id=${userId}&per_page=100`
       - `GET ${baseUrl}/api/v4/merge_requests?state=opened&scope=all&reviewer_id=${userId}&per_page=100`
     - Deduplicate the combined list by normalized `webUrl` (falling back to `${body.project_id ?? ''}:${mr.iid}`) so an MR where the user is both assignee and reviewer is returned once.
- **Rationale**: GitLab REST API v4 does not support an OR filter between `assignee_id` and `reviewer_id` in a single query, and omitting `scope=all` restricts results to MRs authored by the token owner. Two parallel `per_page=100` requests cover both roles cleanly in one network round-trip.

### 3. Fix Cross-Project IID Lookup & Surface `targetBranch` / `updatedAt` in `MRService`
- **Decision**: In `apps/backend/src/mr/mr.service.ts`, key `gitlabMrMap` by `${gitlabProject.toLowerCase()}#${mr.iid}` (captured per project in `fetchMrs` mapping) instead of `String(mr.iid)` alone, and include `targetBranch: gitlabMr.targetBranch` and `updatedAt: gitlabMr.updatedAt ?? mr.updatedAt` in the returned MR objects.
- **Rationale**: Prevents silent data mixups when two GitLab projects share the same MR IID and ensures both `MergeRequests.tsx` and the new Dashboard receive `targetBranch` and accurate `updatedAt` timestamps without extra queries.

### 4. Hybrid Deduplication & Priority Ordering (Pure Function)
- **Decision**: Implement `mergeAndPrioritizeUnmergedMrs(...)` as a pure, stateless helper in `apps/backend/src/dashboard/unmerged-mr-merger.ts`:
  - **Normalization key**: `normalizeMrKey(gitlabUrl, gitlabProject, gitlabMrIid)` prefers normalized `gitlabUrl` (lowercase, trimmed, trailing slash stripped) and falls back to `${gitlabProject.toLowerCase()}#${gitlabMrIid}`.
  - **Tracked MRs**: Include every tracked MR whose live/DB state is `opened` (i.e. `status.toLowerCase() !== 'merged' && status.toLowerCase() !== 'closed'`). Tag with `source: 'tracked'`.
  - **Live GitLab user MRs**: For each MR from `fetchOpenMrsForUser()`:
    - Parse `projectPath`, `iid`, and `canonicalUrl` from `webUrl` using `parseGitlabMrUrl(webUrl, allowedHosts)` (falling back to regex `/^https?:\/\/[^/]+\/(.+?)\/-\/merge_requests\/(\d+)/` so unexpected host aliases still parse cleanly).
    - If key already exists in tracked map: enrich missing `title`, `targetBranch`, `updatedAt`, `assignees`, `reviewers` from the live object while preserving `source: 'tracked'`, `id`, `jiraKey`, `jiraTitle`, and AI review fields.
    - If key is not in tracked map: construct a `DashboardUnmergedMrDto` with `source: 'gitlab_live'`, `id: -1`, `mrId: encodeMrId(canonicalUrl)`, extracted `jiraKey` (first match of `/\b([A-Z][A-Z0-9_]*-\d+)\b/` in `title` or `sourceBranch`), `jiraTitle` looked up from the synced issues map if `jiraKey` matches, and latest review status/verdict looked up from `jira_review_runs` by `canonicalUrl`.
  - **Role & Priority computation**:
    - `isAssignee = currentUserId !== null && assignees.some(a => a.id === currentUserId)`
    - `isReviewer = currentUserId !== null && reviewers.some(r => r.id === currentUserId)`
    - `assignedToMe = isAssignee || isReviewer`
    - `myRole = isAssignee && isReviewer ? 'both' : isAssignee ? 'assignee' : isReviewer ? 'reviewer' : null`
    - `priorityRank = isAssignee ? 0 : isReviewer ? 1 : 2`
  - **Deterministic Sort**:
    1. `priorityRank` ascending (`0` → `1` → `2`)
    2. `Date.parse(updatedAt || createdAt || '') || 0` descending
    3. `gitlabMrIid` descending
- **Rationale**: Isolating deduplication and priority sorting in a pure module makes edge cases (dual-role MRs, duplicate URLs with trailing slashes, missing Jira keys, unset `currentUserId`) trivial to exhaustively unit-test without mocking NestJS or SQLite.

### 5. Backend Module Boundaries & Parallel Aggregation (`apps/backend/src/dashboard/`)
- **Decision**: Create `DashboardModule` registered in `AppModule.forRoot()` with:
  - `DashboardController`: `@Controller('api/dashboard')` with `@Get('summary')`.
  - `DashboardRepository`: reads local SQLite aggregates via `DRIZZLE_DB`:
    - `getAnalysisSummary()`: workspace count, thread count, `SUM(turns)`, `SUM(cost_usd)`, and top 5 recent threads joined with `analysis_workspaces.name`.
    - `listRecentReviews(limit = 5)`: top 5 rows from `jira_review_runs` ordered by `COALESCE(completed_at, created_at) DESC, id DESC`, left-joined with `merge_requests` for `gitlabProject`/`gitlabMrIid`/`jiraKey`.
    - `getLatestReviewsByUrls(urls: string[])`: batch lookup in `jira_review_runs` for `gitlab_live` MRs so untracked MRs that were previously reviewed still show their verdict.
    - `listSyncedIssuesFallback()` / `listTrackedMrsFallback()`: local SQLite fallback when live Jira or GitLab calls fail.
  - `DashboardService`: injects `APP_CONFIG`, `DashboardRepository`, `JiraIssuesService`, `MRService`, and `GitlabClient`. Runs four independent branches in parallel via `Promise.all`:
    1. Synced Jira issues (`jiraIssuesService.listSyncedIssues()` with SQLite fallback + warning on failure).
    2. Tracked MRs (`mrService.listMrs()` with SQLite fallback + warning on failure).
    3. Live user open MRs (`gitlabClient.fetchOpenMrsForUser()` when `currentUserId !== null`, with `[]` fallback + warning on failure).
    4. Local SQLite aggregates (`getAnalysisSummary()` + `listRecentReviews(5)`).
- **Module Boundary Preservation**: `DashboardModule` imports `JiraIssuesModule` and `MrModule` only; it does NOT import `AnalysisModule` or `apps/backend/src/agent/` (avoiding any coupling to the agent runtime or `LocalOnlyGuard` side effects) and reads `analysis_workspaces`/`analysis_threads` read-only via `DRIZZLE_DB`.

### 6. Response Contract (`GET /api/dashboard/summary`)
```ts
export interface DashboardUnmergedMrDto {
  id: number;
  mrId: string;
  gitlabUrl: string;
  gitlabProject: string;
  gitlabMrIid: number;
  jiraKey: string | null;
  jiraTitle: string | null;
  author: string | null;
  title: string | null;
  targetBranch: string | null;
  assignees: Array<{ id: number; name: string }>;
  reviewers: Array<{ id: number; name: string }>;
  assignedToManager?: boolean;
  assignedToMe: boolean;
  myRole: 'both' | 'assignee' | 'reviewer' | null;
  source: 'tracked' | 'gitlab_live';
  status: string;
  reviewStatus: string | null;
  reviewVerdict: string | null;
  reviewCompletedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface DashboardSummaryDto {
  generatedAt: string;
  currentUserId: number | null;
  warnings: string[];
  jira: {
    total: number;
    reviewedPassByAI: number;
    byStatus: Array<{ status: string; count: number }>;
    byGroup: Array<{ groupId: string; groupName: string; count: number }>;
    recentIssues: Array<{
      key: string;
      summary: string;
      status: string;
      group: string;
      groupName: string;
      assignee: string;
      reviewedPassByAI: boolean;
      updated: string;
    }>;
  };
  mergeRequests: {
    counts: {
      totalTracked: number;
      open: number;
      assignedToMe: number;
      merged: number;
      closed: number;
    };
    reviewVerdicts: {
      approved: number;
      requestChanges: number;
      comment: number;
      running: number;
      failed: number;
      unreviewed: number;
    };
    unmerged: DashboardUnmergedMrDto[];
    recentReviews: Array<{
      id: number;
      mrId: string;
      gitlabUrl: string;
      gitlabProject: string | null;
      gitlabMrIid: number | null;
      jiraKey: string | null;
      status: string;
      verdict: string | null;
      execBy: string;
      createdAt: string;
      completedAt: string | null;
    }>;
  };
  analysis: {
    workspaceCount: number;
    threadCount: number;
    totalTurns: number;
    totalCostUsd: number;
    recentThreads: Array<{
      sessionId: string;
      workspaceId: number;
      workspaceName: string;
      title: string;
      model: string;
      turns: number;
      costUsd: number;
      updatedAt: string;
    }>;
  };
}
```
Notice `DashboardUnmergedMrDto` is structurally compatible with `apps/web/src/types.ts`'s `MergeRequest`, allowing direct handoff to `MRDetailDrawer` and `MRReviewDialog`.

### 7. Frontend Architecture (`apps/web`)
- **API & Query Hook**:
  - `apps/web/src/api/dashboard.api.ts`: `fetchDashboardSummary()` calling `apiClient.get<DashboardSummary>('/dashboard/summary')`.
  - `apps/web/src/hooks/use-dashboard.ts`: `useDashboardSummary()` using TanStack Query key `["dashboard", "summary"]`, `staleTime: 30_000`, `refetchOnWindowFocus: true`.
  - `apps/web/src/hooks/use-socket.ts`: invalidate `["dashboard", "summary"]` on `jira.review.started`, `jira.review.completed`, and `jira.data.updated` so Dashboard KPIs and review statuses update automatically in real time.
- **UI Decomposition (`apps/web/src/components/dashboard/`)**:
  - `DashboardKpiCards.tsx`: 4-column responsive KPI grid (`Assigned to Me`, `Open Unmerged MRs`, `Synced Jira Issues`, `Analysis Activity`). Clicking `Assigned to Me` switches the unmerged MR filter to `"mine"`; clicking Jira/Analysis cards navigates to `/issues` / `/analysis`.
  - `UnmergedMrsCard.tsx`: Featured priority section with `"All Open"` / `"Assigned to Me"` `SegmentedControl`, count badges, responsive Mantine `Table` inside `ScrollArea`, priority role badges (`Assignee & Reviewer`, `Assignee`, `Reviewer`) + highlighted row styling for `assignedToMe`, `"GitLab Live"` badge for `source === "gitlab_live"`, `ReviewStatusBadge`, and `Detail` / `Review` action buttons.
  - `JiraSummaryCard.tsx`: Synced Jira Issues AI Pass progress bar, Status breakdown bars, clickable Group chips/bars navigating to `/issues?tab=synced&group=<groupId>`, and top 5 recent issues.
  - `ReviewAndAnalysisPanel.tsx`: Two compact stacked cards—(1) AI Review Verdicts distribution + recent review runs, and (2) Analysis workspace/thread/cost metrics + top 5 recent threads linking to `/analysis/:workspaceId/:sid`.
  - `apps/web/src/pages/Dashboard.tsx`: Orchestrates `PageHeader` (title + last updated + Refresh button), optional warning/config-hint `Alert`s, loading skeletons, the dashboard cards, and shared `MRDetailDrawer` + `MRReviewDialog` modals.

### 8. Database / Drizzle Impact
- **Decision**: No Drizzle schema changes or migrations (`db:generate` / `db:migrate` not required).
- **Rationale**: All required tables (`jira_issues_synced`, `merge_requests`, `jira_review_runs`, `analysis_workspaces`, `analysis_threads`) already exist with all necessary columns and indexes.

## Risks / Trade-offs

- **[Dashboard load latency tied to Jira + GitLab REST calls]** → Running Jira batch lookup, tracked MR enrichment, and live user MR queries in parallel via `Promise.all` caps latency to the slowest single call instead of sequential sum, and TanStack Query caching (`staleTime: 30_000`) avoids redundant fetches when switching tabs.
- **[GitLab `per_page=100` cap on live open MRs per role]** → Pragmatic bound for a single engineer's open assigned/reviewer MRs (rarely exceeds 100); if needed later, pagination can be added inside `GitlabClient.fetchOpenMrsForUser()` without changing the service or REST contract.
- **[`gitlab_live` MRs may not have a Jira key in their title/branch]** → `MRReviewDialog` and `MRDetailDrawer` gracefully handle `jiraKey: null` (hide or disable Jira link when `null`, pass `jiraKey: mr.jiraKey ?? ""` on review trigger). We will verify `MRDetailDrawer` handles `mr.jiraKey === null` cleanly during implementation.
- **[`GITLAB_CURRENT_USER_ID` unset on first pull]** → Instead of failing startup, the backend defaults `currentUserId` to `null` and the Dashboard displays an informative banner explaining which `.env` variable to configure.
