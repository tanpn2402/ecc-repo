export type MyMrRole = 'both' | 'assignee' | 'reviewer' | null;

export interface GitlabPersonRef {
  id: number;
  name: string;
}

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
  assignees: GitlabPersonRef[];
  reviewers: GitlabPersonRef[];
  assignedToManager?: boolean;
  assignedToMe: boolean;
  myRole: MyMrRole;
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
