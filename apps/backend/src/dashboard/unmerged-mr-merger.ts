import { encodeMrId } from '@/jira-issues/jira-mapping';
import type { GitlabMrInfo } from '@/mr/gitlab-client';
import { parseGitlabMrUrl } from '@/mr/gitlab-url';
import type {
  DashboardUnmergedMrDto,
  GitlabPersonRef,
  MyMrRole,
} from './dashboard.types';

export interface TrackedMrInput {
  id: number;
  mrId: string;
  gitlabUrl: string;
  gitlabProject: string;
  gitlabMrIid: number;
  jiraKey: string | null;
  jiraTitle: string | null;
  author: string | null;
  title: string | null;
  targetBranch?: string | null;
  assignees?: GitlabPersonRef[];
  reviewers?: GitlabPersonRef[];
  assignedToManager?: boolean;
  status: string;
  reviewStatus: string | null;
  reviewVerdict: string | null;
  reviewCompletedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface LatestReviewInfo {
  status: string | null;
  verdict: string | null;
  completedAt: string | null;
}

export interface MergeUnmergedMrsParams {
  trackedMrs: TrackedMrInput[];
  liveUserMrs: GitlabMrInfo[];
  currentUserId: number | null;
  allowedHosts: Set<string>;
  assignedToManagerIds: number[];
  syncedIssueTitleByKey: Map<string, string>;
  latestReviewByUrl: Map<string, LatestReviewInfo>;
}

const JIRA_KEY_RE = /\b([A-Z][A-Z0-9_]*-\d+)\b/;
const GENERIC_MR_URL_RE =
  /^https?:\/\/[^/]+\/(.+?)\/-\/merge_requests\/(\d+)\/?$/;

export function normalizeMrUrl(rawUrl: string): string {
  return rawUrl.trim().replace(/\/+$/, '').toLowerCase();
}

export function extractMrProjectAndIid(
  rawUrl: string,
  allowedHosts: Set<string>,
): { projectPath: string; iid: number; canonicalUrl: string } | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  try {
    const parsed = parseGitlabMrUrl(trimmed, allowedHosts);
    return {
      projectPath: parsed.projectPath,
      iid: parsed.iid,
      canonicalUrl: parsed.canonicalUrl,
    };
  } catch {
    const match = trimmed.match(GENERIC_MR_URL_RE);
    if (!match) return null;
    const projectPath = match[1].replace(/\.git$/, '');
    const iid = Number(match[2]);
    if (!Number.isSafeInteger(iid) || iid <= 0) return null;
    return {
      projectPath,
      iid,
      canonicalUrl: trimmed.replace(/\/+$/, ''),
    };
  }
}

export function extractJiraKeyFromMr(
  title?: string | null,
  sourceBranch?: string | null,
): string | null {
  const fromTitle = title ? title.match(JIRA_KEY_RE)?.[1] : null;
  if (fromTitle) return fromTitle;
  const fromBranch = sourceBranch
    ? sourceBranch.toUpperCase().match(JIRA_KEY_RE)?.[1]
    : null;
  return fromBranch ?? null;
}

export function isOpenMrState(status: string | null | undefined): boolean {
  const normalized = String(status ?? '')
    .trim()
    .toLowerCase();
  return normalized !== 'merged' && normalized !== 'closed';
}

function computeMyRole(
  assignees: GitlabPersonRef[],
  reviewers: GitlabPersonRef[],
  currentUserId: number | null,
): { assignedToMe: boolean; myRole: MyMrRole; priorityRank: number } {
  if (currentUserId === null) {
    return { assignedToMe: false, myRole: null, priorityRank: 2 };
  }
  const isAssignee = assignees.some((a) => a.id === currentUserId);
  const isReviewer = reviewers.some((r) => r.id === currentUserId);

  if (isAssignee && isReviewer) {
    return { assignedToMe: true, myRole: 'both', priorityRank: 0 };
  }
  if (isAssignee) {
    return { assignedToMe: true, myRole: 'assignee', priorityRank: 0 };
  }
  if (isReviewer) {
    return { assignedToMe: true, myRole: 'reviewer', priorityRank: 1 };
  }
  return { assignedToMe: false, myRole: null, priorityRank: 2 };
}

function toTimestamp(value: string | null | undefined): number {
  if (!value) return 0;
  const ts = Date.parse(value);
  return Number.isNaN(ts) ? 0 : ts;
}

/**
 * Combines tracked open MRs from ECC with live open MRs fetched from GitLab
 * for the configured current user, deduplicates by canonical URL / (project, iid),
 * assigns priority roles, and sorts Assignee -> Reviewer -> Other open MRs.
 */
export function mergeAndPrioritizeUnmergedMrs(
  params: MergeUnmergedMrsParams,
): DashboardUnmergedMrDto[] {
  const {
    trackedMrs,
    liveUserMrs,
    currentUserId,
    allowedHosts,
    assignedToManagerIds,
    syncedIssueTitleByKey,
    latestReviewByUrl,
  } = params;

  const byUrl = new Map<string, DashboardUnmergedMrDto>();
  const urlByProjectIid = new Map<string, string>();

  const makeProjectIidKey = (project: string, iid: number) =>
    `${project.toLowerCase()}#${iid}`;

  // 1. Seed with tracked MRs that are currently unmerged (not merged / not closed)
  for (const mr of trackedMrs) {
    if (!isOpenMrState(mr.status)) continue;

    const urlKey = normalizeMrUrl(mr.gitlabUrl);
    const assignees = mr.assignees ?? [];
    const reviewers = mr.reviewers ?? [];
    const role = computeMyRole(assignees, reviewers, currentUserId);

    const entry: DashboardUnmergedMrDto = {
      id: mr.id,
      mrId: mr.mrId || encodeMrId(mr.gitlabUrl),
      gitlabUrl: mr.gitlabUrl,
      gitlabProject: mr.gitlabProject,
      gitlabMrIid: mr.gitlabMrIid,
      jiraKey: mr.jiraKey ?? null,
      jiraTitle:
        mr.jiraTitle ??
        (mr.jiraKey ? (syncedIssueTitleByKey.get(mr.jiraKey) ?? null) : null),
      author: mr.author ?? null,
      title: mr.title ?? null,
      targetBranch: mr.targetBranch ?? null,
      assignees,
      reviewers,
      assignedToManager: mr.assignedToManager,
      assignedToMe: role.assignedToMe,
      myRole: role.myRole,
      source: 'tracked',
      status: mr.status,
      reviewStatus: mr.reviewStatus ?? null,
      reviewVerdict: mr.reviewVerdict ?? null,
      reviewCompletedAt: mr.reviewCompletedAt ?? null,
      createdAt: mr.createdAt ?? null,
      updatedAt: mr.updatedAt ?? mr.createdAt ?? null,
    };

    byUrl.set(urlKey, entry);
    urlByProjectIid.set(
      makeProjectIidKey(mr.gitlabProject, mr.gitlabMrIid),
      urlKey,
    );
  }

  // 2. Merge live GitLab open MRs assigned to / reviewed by currentUserId
  for (const live of liveUserMrs) {
    if (!isOpenMrState(live.state)) continue;
    if (!live.webUrl) continue;

    const parsed = extractMrProjectAndIid(live.webUrl, allowedHosts);
    if (!parsed) continue;

    const urlKey = normalizeMrUrl(parsed.canonicalUrl);
    const projIidKey = makeProjectIidKey(parsed.projectPath, parsed.iid);
    const existingKey = byUrl.has(urlKey)
      ? urlKey
      : urlByProjectIid.get(projIidKey);

    const liveAssignees = live.assignees ?? [];
    const liveReviewers = live.reviewers ?? [];

    if (existingKey) {
      const existing = byUrl.get(existingKey)!;
      const mergedAssignees =
        liveAssignees.length > 0 ? liveAssignees : existing.assignees;
      const mergedReviewers =
        liveReviewers.length > 0 ? liveReviewers : existing.reviewers;
      const role = computeMyRole(
        mergedAssignees,
        mergedReviewers,
        currentUserId,
      );

      byUrl.set(existingKey, {
        ...existing,
        title: live.title || existing.title,
        targetBranch: live.targetBranch || existing.targetBranch,
        author: live.authorName || live.author || existing.author,
        assignees: mergedAssignees,
        reviewers: mergedReviewers,
        status: live.state || existing.status,
        updatedAt: live.updatedAt ?? existing.updatedAt,
        createdAt: existing.createdAt ?? live.createdAt,
        assignedToMe: role.assignedToMe,
        myRole: role.myRole,
      });
      continue;
    }

    const jiraKey = extractJiraKeyFromMr(live.title, live.sourceBranch);
    const jiraTitle = jiraKey
      ? (syncedIssueTitleByKey.get(jiraKey) ?? null)
      : null;
    const latestReview =
      latestReviewByUrl.get(parsed.canonicalUrl) ??
      latestReviewByUrl.get(urlKey) ??
      null;
    const role = computeMyRole(liveAssignees, liveReviewers, currentUserId);
    const assignedToManager =
      assignedToManagerIds.length > 0
        ? liveAssignees.some((a) => assignedToManagerIds.includes(a.id)) &&
          liveReviewers.some((r) => assignedToManagerIds.includes(r.id))
        : false;

    const entry: DashboardUnmergedMrDto = {
      id: -1,
      mrId: encodeMrId(parsed.canonicalUrl),
      gitlabUrl: parsed.canonicalUrl,
      gitlabProject: parsed.projectPath,
      gitlabMrIid: parsed.iid,
      jiraKey,
      jiraTitle,
      author: live.authorName || live.author || 'Unknown',
      title: live.title || null,
      targetBranch: live.targetBranch || null,
      assignees: liveAssignees,
      reviewers: liveReviewers,
      assignedToManager,
      assignedToMe: role.assignedToMe,
      myRole: role.myRole,
      source: 'gitlab_live',
      status: live.state || 'opened',
      reviewStatus: latestReview?.status ?? null,
      reviewVerdict: latestReview?.verdict ?? null,
      reviewCompletedAt: latestReview?.completedAt ?? null,
      createdAt: live.createdAt ?? null,
      updatedAt: live.updatedAt ?? live.createdAt ?? null,
    };

    byUrl.set(urlKey, entry);
    urlByProjectIid.set(projIidKey, urlKey);
  }

  // 3. Deterministic priority sort: Assignee (0) -> Reviewer (1) -> Other (2), then newest first
  const priorityOf = (role: MyMrRole): number => {
    if (role === 'both' || role === 'assignee') return 0;
    if (role === 'reviewer') return 1;
    return 2;
  };

  return Array.from(byUrl.values()).sort((a, b) => {
    const rankDiff = priorityOf(a.myRole) - priorityOf(b.myRole);
    if (rankDiff !== 0) return rankDiff;

    const timeDiff =
      toTimestamp(b.updatedAt ?? b.createdAt) -
      toTimestamp(a.updatedAt ?? a.createdAt);
    if (timeDiff !== 0) return timeDiff;

    return b.gitlabMrIid - a.gitlabMrIid;
  });
}
