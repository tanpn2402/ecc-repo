# Tasks

## 1. Configuration & Environment

- [x] 1.1 Add optional `GITLAB_CURRENT_USER_ID` parsing (`parseOptionalPositiveInt`) to `apps/backend/src/config/configuration.ts` exposing `config.gitlabActivities.currentUserId: number | null` with fail-fast validation for non-positive/non-integer values, and document `GITLAB_CURRENT_USER_ID` in `apps/backend/.env.example`.

## 2. Backend — GitLab Client & MR Service

- [x] 2.1 Extend `GitlabMrInfo` and `GitlabClient.mapMr()` in `apps/backend/src/mr/gitlab-client.ts` to include `webUrl`, `updatedAt`, and `draft`, and add `fetchOpenMrsForUser({ baseUrl, userId })` querying `GET /api/v4/merge_requests?state=opened&scope=all` for both `assignee_id` and `reviewer_id` in parallel with deduplication (returning `[]` when `token` is empty).
- [x] 2.2 Update `MRService.listMrs()` in `apps/backend/src/mr/mr.service.ts` to key its live MR lookup by `${gitlabProject.toLowerCase()}#${mr.iid}` (preventing cross-project IID collisions) and include `targetBranch` and `updatedAt` on returned MR objects.

## 3. Backend — Dashboard Module & Aggregation API

- [x] 3.1 Create pure deduplication and priority-sorting helper `apps/backend/src/dashboard/unmerged-mr-merger.ts` (`mergeAndPrioritizeUnmergedMrs`) that merges tracked open MRs and live user open MRs without duplicates, computes `assignedToMe` / `myRole` (`both` | `assignee` | `reviewer` | `null`), extracts `jiraKey` for `gitlab_live` MRs, and sorts Assignee → Reviewer → Other open MRs, then by `updatedAt`/`createdAt` descending.
- [x] 3.2 Create `apps/backend/src/dashboard/dashboard.repository.ts` reading local SQLite aggregates via `DRIZZLE_DB`: Analysis summary (`workspaceCount`, `threadCount`, `totalTurns`, `totalCostUsd`, top 5 recent threads with workspace name), top 5 recent review runs from `jira_review_runs`, batch latest review lookup by `gitlabUrl`, and local SQLite fallback queries for `jira_issues_synced` and `merge_requests`.
- [x] 3.3 Create `apps/backend/src/dashboard/dashboard.service.ts`, `dashboard.controller.ts` (`GET /api/dashboard/summary`), and `dashboard.module.ts`, and register `DashboardModule` in `apps/backend/src/app.module.ts`. Execute Jira, tracked MR, live user MR, and local SQLite queries in parallel with graceful fallback and non-blocking `warnings`.

## 4. Backend — Unit Tests

- [x] 4.1 Add Jest unit tests in `apps/backend/src/dashboard/dashboard.spec.ts` (and config/GitLab tests as appropriate) covering:
  - `GITLAB_CURRENT_USER_ID` valid, empty/unset, and invalid (`"abc"`, `"0"`, `"-1"`, `"1.5"`) config parsing.
  - `GitlabClient.fetchOpenMrsForUser()` dual `assignee_id`/`reviewer_id` queries, deduplication, and empty-token short-circuit.
  - `mergeAndPrioritizeUnmergedMrs()` deduplication between `tracked` and `gitlab_live`, `both`/`assignee`/`reviewer`/`null` priority ordering, `merged`/`closed` exclusion, and `currentUserId = null` behavior.
  - `DashboardService.getSummary()` aggregation counts and graceful degradation with `warnings` when Jira or GitLab throws.

## 5. Frontend — API, Hooks & Realtime

- [x] 5.1 Add `DashboardSummary`, `DashboardUnmergedMr`, and supporting types in `apps/web/src/types.ts`, create `apps/web/src/api/dashboard.api.ts` (`fetchDashboardSummary`), and create `apps/web/src/hooks/use-dashboard.ts` (`useDashboardSummary`).
- [x] 5.2 Update `apps/web/src/hooks/use-socket.ts` to invalidate `["dashboard", "summary"]` when `jira.review.started`, `jira.review.completed`, or `jira.data.updated` events arrive.
- [x] 5.3 Verify `apps/web/src/components/mr-table/MRDetailDrawer.tsx` gracefully omits or hides the Jira link when `mr.jiraKey` is `null` (so `gitlab_live` MRs without a Jira key render cleanly when inspected).

## 6. Frontend — Dashboard Page & Components

- [x] 6.1 Create `apps/web/src/components/dashboard/DashboardKpiCards.tsx` rendering the 4 KPI summary cards (Assigned to Me Unmerged MRs, Open Unmerged MRs, Synced Jira Issues & AI Pass Rate, Analysis Activity & Cost) with click-through filtering/navigation.
- [x] 6.2 Create `apps/web/src/components/dashboard/UnmergedMrsCard.tsx` rendering the prioritized Unmerged Merge Requests table with `"All Open"` / `"Assigned to Me"` `SegmentedControl`, Assignee/Reviewer priority badges and row highlight, `"GitLab Live"` badge for untracked MRs, `ReviewStatusBadge`, external MR/Jira links, and `Detail` / `Review` action triggers.
- [x] 6.3 Create `apps/web/src/components/dashboard/JiraSummaryCard.tsx` (AI pass progress bar, status breakdown, clickable group breakdown linking to `/issues?tab=synced&group=<id>`, recent issues) and `apps/web/src/components/dashboard/ReviewAndAnalysisPanel.tsx` (AI review verdict breakdown + recent reviews; Analysis workspace/thread/cost summary + clickable recent threads linking to `/analysis/:workspaceId/:sid`).
- [x] 6.4 Replace the `"WIP"` placeholder in `apps/web/src/pages/Dashboard.tsx` with the complete Dashboard composition (`PageHeader` with Refresh button + last updated timestamp, warning/config-hint alerts, loading skeletons, KPI cards, `UnmergedMrsCard`, summary grid, and shared `MRDetailDrawer` + `MRReviewDialog`).

## 7. Verification

- [x] 7.1 Run backend Jest test suite (`npx --prefix apps/backend jest`), backend build (`npm run build --workspace=backend`), frontend typecheck/build (`npm run build --workspace=web`), and lint checks across `apps/backend` and `apps/web` to confirm zero test, TypeScript, or lint regressions.
