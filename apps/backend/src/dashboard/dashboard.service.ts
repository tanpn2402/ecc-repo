import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG } from '@/config/config.module';
import type { AppConfig } from '@/config/configuration';
import { JiraIssuesService } from '@/jira-issues/jira-issues.service';
import { encodeMrId } from '@/jira-issues/jira-mapping';
import { MRService } from '@/mr/mr.service';
import GitlabClient, { type GitlabMrInfo } from '@/mr/gitlab-client';
import logger from '@/common/logger';
import { DashboardRepository } from './dashboard.repository';
import type { DashboardSummaryDto } from './dashboard.types';
import {
  extractMrProjectAndIid,
  mergeAndPrioritizeUnmergedMrs,
  normalizeMrUrl,
  type TrackedMrInput,
} from './unmerged-mr-merger';

interface NormalizedIssue {
  key: string;
  summary: string;
  status: string;
  group: string;
  assignee: string;
  reviewedPassByAI: boolean;
  updated: string;
  createdAt: string;
}

@Injectable()
export class DashboardService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(DashboardRepository)
    private readonly dashboardRepo: DashboardRepository,
    @Inject(JiraIssuesService)
    private readonly jiraIssuesService: JiraIssuesService,
    @Inject(MRService) private readonly mrService: MRService,
    @Inject(GitlabClient) private readonly gitlabClient: GitlabClient,
  ) {}

  async getSummary(): Promise<DashboardSummaryDto> {
    const warnings: string[] = [];
    const currentUserId = this.config.gitlabActivities.currentUserId;
    const allowedHosts = this.config.mr.gitlabAllowedHosts;

    const [issues, trackedMrs, liveUserMrs, analysis, recentReviewRows] =
      await Promise.all([
        this.loadSyncedIssues(warnings),
        this.loadTrackedMrs(warnings),
        this.loadLiveUserOpenMrs(currentUserId, warnings),
        Promise.resolve(this.dashboardRepo.getAnalysisSummary(5)),
        Promise.resolve(this.dashboardRepo.listRecentReviews(5)),
      ]);

    // Build Jira aggregates
    const groupNameMap = new Map(
      this.config.jiraIssuesPage.jiraGroups.map((g) => [g.id, g.name]),
    );
    const statusCounts = new Map<string, number>();
    const groupCounts = new Map<string, number>();
    const syncedIssueTitleByKey = new Map<string, string>();
    let reviewedPassByAI = 0;

    for (const issue of issues) {
      syncedIssueTitleByKey.set(issue.key, issue.summary);
      if (issue.reviewedPassByAI) reviewedPassByAI += 1;

      const statusKey = issue.status || 'Unknown';
      statusCounts.set(statusKey, (statusCounts.get(statusKey) ?? 0) + 1);

      const groupKey = issue.group || '';
      groupCounts.set(groupKey, (groupCounts.get(groupKey) ?? 0) + 1);
    }

    const byStatus = Array.from(statusCounts.entries())
      .map(([status, count]) => ({ status, count }))
      .sort((a, b) => b.count - a.count || a.status.localeCompare(b.status));

    const byGroup = Array.from(groupCounts.entries())
      .map(([groupId, count]) => ({
        groupId,
        groupName: groupId
          ? groupNameMap.get(groupId) || groupId
          : 'Unassigned',
        count,
      }))
      .sort(
        (a, b) => b.count - a.count || a.groupName.localeCompare(b.groupName),
      );

    const recentIssues = [...issues]
      .sort((a, b) => {
        const tsB = Date.parse(b.updated || b.createdAt || '') || 0;
        const tsA = Date.parse(a.updated || a.createdAt || '') || 0;
        return tsB - tsA;
      })
      .slice(0, 5)
      .map((issue) => ({
        key: issue.key,
        summary: issue.summary,
        status: issue.status,
        group: issue.group,
        groupName: issue.group
          ? groupNameMap.get(issue.group) || issue.group
          : 'Unassigned',
        assignee: issue.assignee,
        reviewedPassByAI: issue.reviewedPassByAI,
        updated: issue.updated || issue.createdAt,
      }));

    // Look up latest reviews for live GitLab MRs so untracked MRs with past reviews show status
    const liveUrls: string[] = [];
    for (const live of liveUserMrs) {
      if (!live.webUrl) continue;
      const parsed = extractMrProjectAndIid(live.webUrl, allowedHosts);
      if (parsed) {
        liveUrls.push(parsed.canonicalUrl);
      }
    }
    const latestReviewByUrl =
      this.dashboardRepo.getLatestReviewsByUrls(liveUrls);

    const unmerged = mergeAndPrioritizeUnmergedMrs({
      trackedMrs,
      liveUserMrs,
      currentUserId,
      allowedHosts,
      assignedToManagerIds: this.config.gitlabActivities.assignedToManagerIds,
      syncedIssueTitleByKey,
      latestReviewByUrl,
    });

    // Compute MR counts & AI review verdict distribution
    let mergedCount = 0;
    let closedCount = 0;
    for (const mr of trackedMrs) {
      const state = String(mr.status ?? '')
        .trim()
        .toLowerCase();
      if (state === 'merged') mergedCount += 1;
      else if (state === 'closed') closedCount += 1;
    }

    const reviewVerdicts = {
      approved: 0,
      requestChanges: 0,
      comment: 0,
      running: 0,
      failed: 0,
      unreviewed: 0,
    };

    // Deduplicate across tracked MRs + gitlab_live unmerged MRs for verdict distribution
    const verdictTargetByUrl = new Map<
      string,
      { reviewStatus: string | null; reviewVerdict: string | null }
    >();
    for (const mr of trackedMrs) {
      verdictTargetByUrl.set(normalizeMrUrl(mr.gitlabUrl), {
        reviewStatus: mr.reviewStatus ?? null,
        reviewVerdict: mr.reviewVerdict ?? null,
      });
    }
    for (const mr of unmerged) {
      const key = normalizeMrUrl(mr.gitlabUrl);
      if (!verdictTargetByUrl.has(key)) {
        verdictTargetByUrl.set(key, {
          reviewStatus: mr.reviewStatus,
          reviewVerdict: mr.reviewVerdict,
        });
      }
    }

    for (const { reviewStatus, reviewVerdict } of verdictTargetByUrl.values()) {
      const status = String(reviewStatus ?? '')
        .trim()
        .toLowerCase();
      if (status === 'running' || status === 'queued') {
        reviewVerdicts.running += 1;
      } else if (status === 'failed') {
        reviewVerdicts.failed += 1;
      } else if (!status || !reviewVerdict) {
        reviewVerdicts.unreviewed += 1;
      } else {
        const verdict = reviewVerdict.trim().toUpperCase();
        if (verdict === 'APPROVED' || verdict === 'APPROVE') {
          reviewVerdicts.approved += 1;
        } else if (verdict === 'REQUEST_CHANGES' || verdict === 'REJECT') {
          reviewVerdicts.requestChanges += 1;
        } else {
          reviewVerdicts.comment += 1;
        }
      }
    }

    const recentReviews = recentReviewRows.map((row) => {
      let gitlabProject = row.gitlabProject;
      let gitlabMrIid = row.gitlabMrIid;
      if (!gitlabProject || gitlabMrIid === null) {
        const parsed = extractMrProjectAndIid(row.gitlabUrl, allowedHosts);
        if (parsed) {
          gitlabProject = gitlabProject ?? parsed.projectPath;
          gitlabMrIid = gitlabMrIid ?? parsed.iid;
        }
      }
      return {
        id: row.id,
        mrId: encodeMrId(row.gitlabUrl),
        gitlabUrl: row.gitlabUrl,
        gitlabProject: gitlabProject ?? null,
        gitlabMrIid: gitlabMrIid ?? null,
        jiraKey: row.jiraKey ?? null,
        status: row.status,
        verdict: row.verdict ?? null,
        execBy: row.execBy,
        createdAt: row.createdAt,
        completedAt: row.completedAt ?? null,
      };
    });

    const assignedToMeCount = unmerged.filter((mr) => mr.assignedToMe).length;

    return {
      generatedAt: new Date().toISOString(),
      currentUserId,
      warnings,
      jira: {
        total: issues.length,
        reviewedPassByAI,
        byStatus,
        byGroup,
        recentIssues,
      },
      mergeRequests: {
        counts: {
          totalTracked: trackedMrs.length,
          open: unmerged.length,
          assignedToMe: assignedToMeCount,
          merged: mergedCount,
          closed: closedCount,
        },
        reviewVerdicts,
        unmerged,
        recentReviews,
      },
      analysis,
    };
  }

  private async loadSyncedIssues(
    warnings: string[],
  ): Promise<NormalizedIssue[]> {
    try {
      const liveIssues = await this.jiraIssuesService.listSyncedIssues();
      return liveIssues.map((issue) => ({
        key: issue.key,
        summary: issue.summary,
        status: issue.status,
        group: issue.group,
        assignee: issue.assignee,
        reviewedPassByAI: Boolean(issue.reviewedPassByAI),
        updated: issue.updated,
        createdAt: issue.createdAt,
      }));
    } catch (err) {
      logger.warn('Dashboard falling back to local SQLite synced issues', {
        error: err instanceof Error ? err.message : String(err),
      });
      warnings.push(
        'Jira live refresh failed; showing cached synced issues from SQLite.',
      );
      const passLabels = this.config.jiraIssuesPage.reviewedPassByAILabel;
      return this.dashboardRepo.listSyncedIssuesFallback().map((row) => {
        const labels = row.labels
          ? row.labels.split(',').map((l) => l.trim())
          : [];
        return {
          key: row.key,
          summary: row.summary,
          status: row.status,
          group: row.group,
          assignee: row.assignee,
          reviewedPassByAI: labels.some((l) => passLabels.includes(l)),
          updated: row.updated,
          createdAt: row.createdAt,
        };
      });
    }
  }

  private async loadTrackedMrs(warnings: string[]): Promise<TrackedMrInput[]> {
    try {
      const mrs = await this.mrService.listMrs();
      return mrs.map((mr): TrackedMrInput => {
        const extra = mr as Partial<{
          mrId: string;
          targetBranch: string | null;
          assignees: Array<{ id: number; name: string }>;
          reviewers: Array<{ id: number; name: string }>;
          assignedToManager: boolean;
        }>;
        return {
          id: mr.id,
          mrId: extra.mrId || encodeMrId(mr.gitlabUrl),
          gitlabUrl: mr.gitlabUrl,
          gitlabProject: mr.gitlabProject,
          gitlabMrIid: mr.gitlabMrIid,
          jiraKey: mr.jiraKey ?? null,
          jiraTitle: mr.jiraTitle ?? null,
          author: mr.author ?? null,
          title: mr.title ?? null,
          targetBranch: extra.targetBranch ?? null,
          assignees: Array.isArray(extra.assignees) ? extra.assignees : [],
          reviewers: Array.isArray(extra.reviewers) ? extra.reviewers : [],
          assignedToManager: extra.assignedToManager,
          status: mr.status,
          reviewStatus: mr.reviewStatus ?? null,
          reviewVerdict: mr.reviewVerdict ?? null,
          reviewCompletedAt: mr.reviewCompletedAt ?? null,
          createdAt: mr.createdAt ?? null,
          updatedAt: mr.updatedAt ?? mr.createdAt ?? null,
        };
      });
    } catch (err) {
      logger.warn('Dashboard falling back to local SQLite tracked MRs', {
        error: err instanceof Error ? err.message : String(err),
      });
      warnings.push(
        'GitLab tracked MR refresh failed; showing cached merge requests from SQLite.',
      );
      return this.dashboardRepo
        .listTrackedMrsFallback()
        .filter((mr) => Boolean(mr.gitlabUrl));
    }
  }

  private async loadLiveUserOpenMrs(
    currentUserId: number | null,
    warnings: string[],
  ): Promise<GitlabMrInfo[]> {
    if (currentUserId === null) {
      return [];
    }
    if (!this.config.mr.gitlabToken) {
      warnings.push(
        'GITLAB_TOKEN is not set; unable to fetch live open MRs assigned to GITLAB_CURRENT_USER_ID.',
      );
      return [];
    }

    try {
      return await this.gitlabClient.fetchOpenMrsForUser({
        baseUrl: this.config.gitlabActivities.baseUrl,
        userId: currentUserId,
      });
    } catch (err) {
      logger.warn('Dashboard failed to fetch live open MRs for current user', {
        currentUserId,
        error: err instanceof Error ? err.message : String(err),
      });
      warnings.push(
        'GitLab live open MRs fetch failed; showing tracked merge requests only.',
      );
      return [];
    }
  }
}
