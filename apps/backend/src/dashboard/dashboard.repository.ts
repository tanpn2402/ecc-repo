import { Inject, Injectable } from '@nestjs/common';
import { desc, eq, inArray, sql } from 'drizzle-orm';
import { DRIZZLE_DB, type DrizzleDb } from '@/db/database.provider';
import {
  analysisThreads,
  analysisWorkspaces,
  jiraIssuesSynced,
  jiraReviewRuns,
  mergeRequests,
} from '@/db/schema';
import type { LatestReviewInfo, TrackedMrInput } from './unmerged-mr-merger';
import { encodeMrId } from '@/jira-issues/jira-mapping';

export interface AnalysisSummaryRow {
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
}

export interface RecentReviewRow {
  id: number;
  gitlabUrl: string;
  gitlabProject: string | null;
  gitlabMrIid: number | null;
  jiraKey: string | null;
  status: string;
  verdict: string | null;
  execBy: string;
  createdAt: string;
  completedAt: string | null;
}

export interface SyncedIssueFallbackRow {
  key: string;
  summary: string;
  labels: string | null;
  group: string;
  assignee: string;
  status: string;
  updated: string;
  createdAt: string;
}

@Injectable()
export class DashboardRepository {
  constructor(@Inject(DRIZZLE_DB) private readonly db: DrizzleDb) {}

  getAnalysisSummary(recentLimit = 5): AnalysisSummaryRow {
    const workspaceCountRow = this.db
      .select({ count: sql<number>`count(*)` })
      .from(analysisWorkspaces)
      .get();

    const threadTotalsRow = this.db
      .select({
        count: sql<number>`count(*)`,
        totalTurns: sql<number>`COALESCE(SUM(${analysisThreads.turns}), 0)`,
        totalCostUsd: sql<number>`COALESCE(SUM(${analysisThreads.costUsd}), 0)`,
      })
      .from(analysisThreads)
      .get();

    const recentRows = this.db
      .select({
        sessionId: analysisThreads.sessionId,
        workspaceId: analysisThreads.workspaceId,
        workspaceName: analysisWorkspaces.name,
        title: analysisThreads.title,
        model: analysisThreads.model,
        turns: analysisThreads.turns,
        costUsd: analysisThreads.costUsd,
        updatedAt: analysisThreads.updatedAt,
      })
      .from(analysisThreads)
      .leftJoin(
        analysisWorkspaces,
        eq(analysisThreads.workspaceId, analysisWorkspaces.id),
      )
      .orderBy(desc(analysisThreads.updatedAt))
      .limit(recentLimit)
      .all();

    return {
      workspaceCount: Number(workspaceCountRow?.count ?? 0),
      threadCount: Number(threadTotalsRow?.count ?? 0),
      totalTurns: Number(threadTotalsRow?.totalTurns ?? 0),
      totalCostUsd: Number(threadTotalsRow?.totalCostUsd ?? 0),
      recentThreads: recentRows.map((row) => ({
        sessionId: row.sessionId,
        workspaceId: row.workspaceId,
        workspaceName: row.workspaceName || `Workspace #${row.workspaceId}`,
        title: row.title?.trim() || 'Untitled thread',
        model: row.model || '',
        turns: Number(row.turns ?? 0),
        costUsd: Number(row.costUsd ?? 0),
        updatedAt: row.updatedAt,
      })),
    };
  }

  listRecentReviews(limit = 5): RecentReviewRow[] {
    return this.db
      .select({
        id: jiraReviewRuns.id,
        gitlabUrl: jiraReviewRuns.gitlabUrl,
        gitlabProject: mergeRequests.gitlabProject,
        gitlabMrIid: mergeRequests.gitlabMrIid,
        jiraKey: mergeRequests.jiraKey,
        status: jiraReviewRuns.status,
        verdict: jiraReviewRuns.verdict,
        execBy: jiraReviewRuns.execBy,
        createdAt: jiraReviewRuns.createdAt,
        completedAt: jiraReviewRuns.completedAt,
      })
      .from(jiraReviewRuns)
      .leftJoin(
        mergeRequests,
        eq(jiraReviewRuns.gitlabUrl, mergeRequests.gitlabUrl),
      )
      .orderBy(
        sql`COALESCE(${jiraReviewRuns.completedAt}, ${jiraReviewRuns.createdAt}) DESC`,
        desc(jiraReviewRuns.id),
      )
      .limit(limit)
      .all();
  }

  getLatestReviewsByUrls(urls: string[]): Map<string, LatestReviewInfo> {
    const map = new Map<string, LatestReviewInfo>();
    if (urls.length === 0) return map;

    const rows = this.db
      .select({
        gitlabUrl: jiraReviewRuns.gitlabUrl,
        status: jiraReviewRuns.status,
        verdict: jiraReviewRuns.verdict,
        completedAt: jiraReviewRuns.completedAt,
      })
      .from(jiraReviewRuns)
      .where(inArray(jiraReviewRuns.gitlabUrl, urls))
      .orderBy(desc(jiraReviewRuns.id))
      .all();

    for (const row of rows) {
      if (!map.has(row.gitlabUrl)) {
        map.set(row.gitlabUrl, {
          status: row.status,
          verdict: row.verdict,
          completedAt: row.completedAt,
        });
      }
      const normalized = row.gitlabUrl.trim().replace(/\/+$/, '').toLowerCase();
      if (!map.has(normalized)) {
        map.set(normalized, {
          status: row.status,
          verdict: row.verdict,
          completedAt: row.completedAt,
        });
      }
    }

    return map;
  }

  listSyncedIssuesFallback(): SyncedIssueFallbackRow[] {
    const rows = this.db
      .select()
      .from(jiraIssuesSynced)
      .orderBy(desc(jiraIssuesSynced.jiraUpdatedAt))
      .all();

    return rows.map((row) => ({
      key: row.jiraKey,
      summary: row.summary,
      labels: row.labels,
      group: row.group || '',
      assignee: row.assignee || 'Unassigned',
      status: row.status,
      updated: row.jiraUpdatedAt ?? '',
      createdAt: row.createdAt,
    }));
  }

  listTrackedMrsFallback(): TrackedMrInput[] {
    const rows = this.db
      .select({
        id: mergeRequests.id,
        gitlabUrl: mergeRequests.gitlabUrl,
        gitlabProject: mergeRequests.gitlabProject,
        gitlabMrIid: mergeRequests.gitlabMrIid,
        jiraKey: mergeRequests.jiraKey,
        jiraTitle: jiraIssuesSynced.summary,
        author: mergeRequests.author,
        title: mergeRequests.title,
        status: mergeRequests.status,
        reviewStatus: sql<string | null>`(
          SELECT ${jiraReviewRuns.status}
          FROM ${jiraReviewRuns}
          WHERE ${jiraReviewRuns.gitlabUrl} = ${mergeRequests.gitlabUrl}
          ORDER BY ${jiraReviewRuns.createdAt} DESC
          LIMIT 1
        )`,
        reviewVerdict: sql<string | null>`(
          SELECT ${jiraReviewRuns.verdict}
          FROM ${jiraReviewRuns}
          WHERE ${jiraReviewRuns.gitlabUrl} = ${mergeRequests.gitlabUrl}
          ORDER BY ${jiraReviewRuns.createdAt} DESC
          LIMIT 1
        )`,
        reviewCompletedAt: sql<string | null>`(
          SELECT ${jiraReviewRuns.completedAt}
          FROM ${jiraReviewRuns}
          WHERE ${jiraReviewRuns.gitlabUrl} = ${mergeRequests.gitlabUrl}
          ORDER BY ${jiraReviewRuns.createdAt} DESC
          LIMIT 1
        )`,
        createdAt: mergeRequests.createdAt,
        updatedAt: mergeRequests.updatedAt,
      })
      .from(mergeRequests)
      .leftJoin(
        jiraIssuesSynced,
        eq(mergeRequests.jiraKey, jiraIssuesSynced.jiraKey),
      )
      .orderBy(desc(mergeRequests.createdAt))
      .all();

    return rows.map((row) => ({
      ...row,
      mrId: encodeMrId(row.gitlabUrl),
      targetBranch: null,
      assignees: [],
      reviewers: [],
    }));
  }
}
