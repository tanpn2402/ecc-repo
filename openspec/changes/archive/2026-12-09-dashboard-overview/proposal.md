# Proposal

## Why

The ECC Dashboard route (`/`) is currently a static `"WIP"` placeholder (`apps/web/src/pages/Dashboard.tsx`). Engineering leads and reviewers have to jump across multiple pages (Issues, Merge Requests, Analysis) to understand current delivery status, and they have no single place to spot unmerged GitLab merge requests that are waiting on them specifically. Aggregating existing ECC data into an actionable Dashboard—with unmerged MRs assigned to the current user pinned as top priority—gives an immediate daily command view without leaving the landing page.

## What Changes

### In Scope
- Add an optional backend environment variable `GITLAB_CURRENT_USER_ID` (positive integer GitLab user ID) parsed with fail-fast validation on startup and documented in `apps/backend/.env.example`.
- Extend `GitlabClient` (`apps/backend/src/mr/gitlab-client.ts`) to query live open GitLab MRs where the configured user is an assignee or reviewer (`GET /api/v4/merge_requests?state=opened&scope=all&assignee_id=<id>` and `reviewer_id=<id>`), returning normalized MR metadata including `webUrl` and `updatedAt`.
- Add a backend `DashboardModule` exposing `GET /api/dashboard/summary` that aggregates existing ECC data in parallel:
  - **Unmerged Merge Requests (Hybrid + Prioritized)**: combines open MRs tracked in ECC (`merge_requests` enriched with live GitLab state) with live open MRs fetched from GitLab for `GITLAB_CURRENT_USER_ID`, deduplicates them by normalized MR URL / `(project, iid)`, flags `assignedToMe` and `myRole` (`assignee`, `reviewer`, `both`, or `null`), and sorts MRs assigned to the current user first (Assignee before Reviewer before other open MRs, then newest activity first).
  - **Synced Jira Issues Summary**: total count, AI review pass count (`reviewedPassByAI`), breakdown by Jira status, breakdown by configured group, and recently updated issues.
  - **Merge Requests & AI Reviews Summary**: tracked MR counts (`totalTracked`, `open`, `assignedToMe`, `merged`, `closed`), AI review verdict breakdown (`approved`, `requestChanges`, `comment`, `running`, `failed`, `unreviewed`), and recent AI review runs from `jira_review_runs`.
  - **Analysis Workspaces & Threads Summary**: workspace count, thread count, total turns, total cost USD, and recent threads with workspace names.
  - **Graceful Degradation**: if Jira or GitLab APIs are unconfigured or temporarily unreachable, fall back to local SQLite records and return non-blocking `warnings` rather than failing the endpoint.
- Replace the `"WIP"` placeholder in `apps/web/src/pages/Dashboard.tsx` with a responsive Mantine dashboard consuming `GET /api/dashboard/summary`:
  - Top KPI cards (Assigned to Me Unmerged MRs, Total Open Unmerged MRs, Synced Jira Issues & AI Pass Rate, Analysis Workspaces/Threads & Cost).
  - Prominent **Unmerged Merge Requests** priority section with `"All Open"` / `"Assigned to Me"` filter, visual priority indicators for Assignee/Reviewer MRs, live GitLab indicator for untracked MRs, and reuse of existing `MRDetailDrawer` and `MRReviewDialog` actions.
  - Summary sections for Synced Jira Issues (status/group breakdowns + recent issues), Merge Request AI Reviews (verdict breakdown + recent review runs), and Analysis Workspaces & Recent Threads (with direct navigation links).
  - Manual refresh action, non-blocking warning/config-hint banners, and Socket.IO invalidation of the dashboard query on existing `jira.review.*` and `jira.data.updated` events.
- Add backend Jest unit tests for config parsing (`GITLAB_CURRENT_USER_ID`), `GitlabClient.fetchOpenMrsForUser`, unmerged MR deduplication/prioritization, and `DashboardService.getSummary()` aggregation/fallback behavior.

### Out of Scope
- GitLab Activities summary widget and duplicate Claude Usage card on the Dashboard (Claude Usage remains in the sidebar; GitLab Activities stays on `/gitlab-activities`).
- Persisting live GitLab MRs (fetched only for `GITLAB_CURRENT_USER_ID`) into the `merge_requests` SQLite table automatically.
- Adding new SQLite tables or altering existing Drizzle schemas.
- Modifying `apps/backend/src/agent/` or adding new Claude Agent SDK tools.
- Multi-user authentication / per-session user profiles (single-user `.env` identity via `GITLAB_CURRENT_USER_ID` is sufficient for ECC's current deployment model).
- Replacing the hardcoded notifications popover in `AppHeader.tsx`.

## Capabilities

### New Capabilities
- `dashboard-overview`: Aggregates Synced Jira Issues, Merge Requests & AI Review Runs, Analysis Workspaces & Threads, and a prioritized hybrid list of unmerged GitLab MRs (elevating MRs where `GITLAB_CURRENT_USER_ID` is an assignee or reviewer) via `GET /api/dashboard/summary` and renders them on the `/` Dashboard page.

### Modified Capabilities
<!-- None — no existing capability specs are modified. -->

## Impact

- **Affected workspaces**:
  - `apps/backend`:
    - `src/config/configuration.ts` & `.env.example` (add `GITLAB_CURRENT_USER_ID`)
    - `src/mr/gitlab-client.ts` (add `webUrl`/`updatedAt`/`draft` mapping and `fetchOpenMrsForUser()`)
    - `src/mr/mr.service.ts` (surface `targetBranch` & `updatedAt`, avoid cross-project IID map collisions)
    - `src/dashboard/` (new `DashboardModule`, `DashboardController`, `DashboardService`, `DashboardRepository`, and unit tests)
    - `src/app.module.ts` (register `DashboardModule`)
  - `apps/web`:
    - `src/types.ts` (add `DashboardSummary` and `DashboardUnmergedMr` types)
    - `src/api/dashboard.api.ts` & `src/hooks/use-dashboard.ts` (new REST client and TanStack Query hook)
    - `src/hooks/use-socket.ts` (invalidate `["dashboard", "summary"]` on review/Jira updates)
    - `src/pages/Dashboard.tsx` & `src/components/dashboard/*` (Dashboard UI sections)
  - `packages/*`: No changes.
- **Environment variables**:
  - Adds optional `GITLAB_CURRENT_USER_ID` (positive integer GitLab user ID). Startup fails fast if set to a non-positive or non-integer value; if unset or blank, Dashboard loads normally with Assigned-to-Me prioritization disabled and displays a setup hint.
- **Database / Drizzle schema**: No SQLite table or Drizzle schema changes; no migrations (`db:generate` / `db:migrate`) required.
- **REST / Socket.IO contracts**:
  - Adds `GET /api/dashboard/summary` (read-only JSON payload).
  - No breaking changes to existing REST endpoints or Socket.IO event names/payloads.
