# dashboard-overview Specification

## Purpose

Provides an aggregated Engineering Command Center Dashboard (`GET /api/dashboard/summary` and the `/` web route) summarizing Synced Jira Issues, Merge Requests & AI Review Runs, Analysis Workspaces & Threads, and a prioritized hybrid list of unmerged GitLab merge requests that elevates MRs assigned to or awaiting review by the user configured in `.env`.

## Requirements

### Requirement: Current GitLab user identity is configured via `.env`
The backend SHALL parse an optional `GITLAB_CURRENT_USER_ID` environment variable on startup. When blank or omitted, `currentUserId` SHALL be `null` and startup SHALL succeed. When set to a non-empty value, it SHALL be validated as a positive integer; any invalid value SHALL throw a descriptive startup configuration error.

#### Scenario: Startup with valid `GITLAB_CURRENT_USER_ID`
- **WHEN** `GITLAB_CURRENT_USER_ID=62` is set in `.env`
- **THEN** the loaded application config exposes `currentUserId` as the number `62`

#### Scenario: Startup without `GITLAB_CURRENT_USER_ID`
- **WHEN** `GITLAB_CURRENT_USER_ID` is omitted or empty in `.env`
- **THEN** the loaded application config exposes `currentUserId` as `null` without failing startup

#### Scenario: Startup rejects non-numeric or non-positive `GITLAB_CURRENT_USER_ID`
- **WHEN** `GITLAB_CURRENT_USER_ID` is set to `"abc"`, `"0"`, `"-5"`, or `"12.5"`
- **THEN** configuration loading fails fast with an error naming `GITLAB_CURRENT_USER_ID`

### Requirement: Hybrid unmerged MR aggregation deduplicates tracked and live GitLab MRs
The dashboard summary endpoint (`GET /api/dashboard/summary`) SHALL collect unmerged (`opened`) merge requests from two sources:
1. Tracked merge requests in ECC (`merge_requests` enriched with live GitLab state) whose state is `opened` (neither `merged` nor `closed`).
2. When `GITLAB_CURRENT_USER_ID` is configured and `GITLAB_TOKEN` is present, live open merge requests from GitLab REST API v4 (`GET /api/v4/merge_requests?state=opened&scope=all`) matching either `assignee_id=<currentUserId>` or `reviewer_id=<currentUserId>`.

The system SHALL deduplicate MRs across both sources by normalized canonical MR URL (falling back to `<gitlabProject>#<gitlabMrIid>`), preserving ECC-tracked metadata (`jiraKey`, `jiraTitle`, AI review status/verdict) when an MR exists in both sources, and marking MRs found only via the live GitLab user query with `source: "gitlab_live"` without inserting them into `merge_requests`.

#### Scenario: Same open MR exists in ECC database and live GitLab user query
- **WHEN** MR `group/repo!42` is stored in `merge_requests` with a linked `jiraKey` and latest AI review run, and is also returned by GitLab's `assignee_id` or `reviewer_id` open MR query
- **THEN** `mergeRequests.unmerged` contains exactly one entry for `group/repo!42` with `source: "tracked"`, the latest live GitLab assignees/reviewers/title/branches, and its ECC `jiraKey`, `jiraTitle`, `reviewStatus`, and `reviewVerdict`

#### Scenario: Open MR assigned to current user is not yet tracked in ECC
- **WHEN** GitLab returns an open MR `group/repo!99` assigned to `GITLAB_CURRENT_USER_ID` that has no row in `merge_requests`
- **THEN** `mergeRequests.unmerged` includes `group/repo!99` with `source: "gitlab_live"`, `assignedToMe: true`, a valid encoded `mrId`, extracted `jiraKey` if present in the MR title or source branch, and any existing review run from `jira_review_runs` matched by its `gitlabUrl`
- **AND** no new row is inserted into the `merge_requests` SQLite table

#### Scenario: Merged or closed MRs are excluded from the unmerged list
- **WHEN** a tracked MR has live GitLab state `merged` or `closed`
- **THEN** it is counted in `mergeRequests.counts.merged` or `mergeRequests.counts.closed` and omitted from `mergeRequests.unmerged`

### Requirement: Unmerged MRs assigned to the current user are prioritized first
The system SHALL compute `assignedToMe` and `myRole` (`"both"`, `"assignee"`, `"reviewer"`, or `null`) for each unmerged MR against `GITLAB_CURRENT_USER_ID`, and SHALL sort `mergeRequests.unmerged` so that MRs assigned to the current user always appear first:
1. MRs where the current user is an Assignee (including both Assignee and Reviewer) appear first.
2. MRs where the current user is a Reviewer only appear second.
3. All other open unmerged MRs appear after.
4. Within each priority tier, MRs are ordered by most recent update (`updatedAt`, falling back to `createdAt`) descending, then `gitlabMrIid` descending.

#### Scenario: Priority ordering across Assignee, Reviewer, and other open MRs
- **WHEN** `GITLAB_CURRENT_USER_ID=62` and there are three open MRs: MR A (unassigned to 62, updated 1 minute ago), MR B (reviewer 62, updated 2 hours ago), and MR C (assignee 62, updated 1 day ago)
- **THEN** `mergeRequests.unmerged` returns them in order `[MR C, MR B, MR A]` with `myRole` values `"assignee"`, `"reviewer"`, and `null`, and `assignedToMe` values `true`, `true`, and `false`

#### Scenario: User is both Assignee and Reviewer on the same MR
- **WHEN** `GITLAB_CURRENT_USER_ID=62` appears in both `assignees` and `reviewers` of MR D
- **THEN** MR D appears in the highest priority tier with `assignedToMe: true` and `myRole: "both"`

#### Scenario: `GITLAB_CURRENT_USER_ID` is not configured
- **WHEN** `GITLAB_CURRENT_USER_ID` is unset (`null`)
- **THEN** the system skips the live user MR query, sets `assignedToMe: false` and `myRole: null` on all unmerged MRs, reports `mergeRequests.counts.assignedToMe: 0`, and sorts tracked open MRs by most recent activity descending

### Requirement: Dashboard summary aggregates Synced Jira Issues, MR AI Reviews, and Analysis data
`GET /api/dashboard/summary` SHALL return aggregated overview metrics and recent items from existing ECC data sources in a single response:
- **Synced Jira Issues (`jira`)**: `total`, `reviewedPassByAI` count, `byStatus` counts, `byGroup` counts (resolved against configured `JIRA_GROUPS`), and top 5 `recentIssues` ordered by most recently updated.
- **Merge Requests & AI Reviews (`mergeRequests`)**: `counts` (`totalTracked`, `open`, `assignedToMe`, `merged`, `closed`), `reviewVerdicts` (`approved`, `requestChanges`, `comment`, `running`, `failed`, `unreviewed`) across tracked/unmerged MRs, prioritized `unmerged` list, and top 5 `recentReviews` from `jira_review_runs`.
- **Analysis Workspaces & Threads (`analysis`)**: `workspaceCount`, `threadCount`, `totalTurns`, `totalCostUsd`, and top 5 `recentThreads` (with workspace name) ordered by `updatedAt` descending.

#### Scenario: Dashboard summary returns populated aggregates from all three domains
- **WHEN** a client requests `GET /api/dashboard/summary` with synced Jira issues, tracked/live MRs, AI review runs, and Analysis workspaces/threads present
- **THEN** the response returns HTTP 200 with `generatedAt`, `currentUserId`, `warnings`, `jira`, `mergeRequests`, and `analysis` populated with accurate counts and bounded recent lists

#### Scenario: Dashboard summary degrades gracefully when external Jira or GitLab APIs fail
- **WHEN** GitLab or Jira returns an HTTP error or network timeout during `GET /api/dashboard/summary`
- **THEN** the endpoint still returns HTTP 200 using local SQLite data (`jira_issues_synced`, `merge_requests`, `jira_review_runs`, `analysis_*`) and includes a human-readable message in `warnings` describing the degraded source

### Requirement: Dashboard web page displays aggregated overview and prioritized unmerged MRs
The `/` route (`apps/web/src/pages/Dashboard.tsx`) SHALL replace the `"WIP"` placeholder with a live Dashboard powered by `GET /api/dashboard/summary`, featuring:
- A header with title `"Dashboard"`, last updated indicator, and a Refresh button.
- A non-blocking notice banner when `warnings` is non-empty or when `currentUserId` is `null` (explaining how to configure `GITLAB_CURRENT_USER_ID` in `.env`).
- Four top KPI summary cards: Assigned to Me (Unmerged MRs), Open Unmerged MRs, Synced Jira Issues (with AI Review Pass rate), and Analysis Workspaces & Threads (with total turns/cost).
- A prominent **Unmerged Merge Requests** section with an `"All Open"` / `"Assigned to Me"` filter control, visual priority badges (`Assignee`, `Reviewer`, `Assignee & Reviewer`) and row highlighting for Assigned-to-Me MRs, a `"GitLab Live"` badge for untracked MRs, external MR and Jira links, AI review status badge, and working `Detail` (`MRDetailDrawer`) and `Review` (`MRReviewDialog`) actions.
- Summary sections for Synced Jira Issues (AI pass progress, status breakdown, clickable group breakdown linking to `/issues?tab=synced&group=<id>`, recent issues), MR AI Review Verdicts & Recent Reviews, and Analysis Overview & Recent Threads (linking to `/analysis/:workspaceId/:sid`).
- Automatic query invalidation when `jira.review.started`, `jira.review.completed`, or `jira.data.updated` Socket.IO events are received.

#### Scenario: User views Dashboard with open MRs assigned to them
- **WHEN** the user navigates to `/` and `GITLAB_CURRENT_USER_ID` matches open MRs
- **THEN** the Assigned-to-Me KPI card displays the count, the Unmerged Merge Requests table displays those MRs at the top with priority badges, and switching the filter to `"Assigned to Me"` shows only MRs where `assignedToMe` is `true`

#### Scenario: User opens MR Detail or triggers AI Review from the Dashboard
- **WHEN** the user clicks `Detail` or `Review` on any unmerged MR row on the Dashboard
- **THEN** the existing `MRDetailDrawer` or `MRReviewDialog` opens for that MR and updates reflect on the Dashboard when the review starts or completes via Socket.IO

#### Scenario: User views Dashboard when `GITLAB_CURRENT_USER_ID` is not set
- **WHEN** the user navigates to `/` and the backend returns `currentUserId: null`
- **THEN** the Dashboard renders all tracked unmerged MRs and Jira/MR/Analysis summaries normally and shows a non-blocking hint to set `GITLAB_CURRENT_USER_ID` in `apps/backend/.env`
