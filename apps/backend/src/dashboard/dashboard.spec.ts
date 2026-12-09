import {
  loadConfig,
  parseOptionalPositiveInt,
  type AppConfig,
} from '@/config/configuration';
import GitlabClient, { type GitlabMrInfo } from '@/mr/gitlab-client';
import {
  mergeAndPrioritizeUnmergedMrs,
  type TrackedMrInput,
} from './unmerged-mr-merger';
import { DashboardService } from './dashboard.service';
import type { DashboardRepository } from './dashboard.repository';
import type { JiraIssuesService } from '@/jira-issues/jira-issues.service';
import type { MRService } from '@/mr/mr.service';

describe('GITLAB_CURRENT_USER_ID config parsing', () => {
  it('returns null when unset or blank', () => {
    expect(
      parseOptionalPositiveInt(undefined, 'GITLAB_CURRENT_USER_ID'),
    ).toBeNull();
    expect(parseOptionalPositiveInt('', 'GITLAB_CURRENT_USER_ID')).toBeNull();
    expect(
      parseOptionalPositiveInt('   ', 'GITLAB_CURRENT_USER_ID'),
    ).toBeNull();

    const cfg = loadConfig({});
    expect(cfg.gitlabActivities.currentUserId).toBeNull();
  });

  it('parses a valid positive integer', () => {
    expect(parseOptionalPositiveInt('62', 'GITLAB_CURRENT_USER_ID')).toBe(62);
    expect(parseOptionalPositiveInt(' 105 ', 'GITLAB_CURRENT_USER_ID')).toBe(
      105,
    );

    const cfg = loadConfig({ GITLAB_CURRENT_USER_ID: '62' });
    expect(cfg.gitlabActivities.currentUserId).toBe(62);
  });

  it.each(['abc', '0', '-5', '12.5'])(
    'rejects invalid value "%s" with descriptive error',
    (invalid) => {
      expect(() =>
        parseOptionalPositiveInt(invalid, 'GITLAB_CURRENT_USER_ID'),
      ).toThrow(/GITLAB_CURRENT_USER_ID/);
    },
  );
});

describe('GitlabClient.fetchOpenMrsForUser', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('returns [] immediately without calling fetch when token is empty', async () => {
    const fetchMock = jest.fn();
    global.fetch = fetchMock;

    const client = new GitlabClient('');
    const result = await client.fetchOpenMrsForUser({
      baseUrl: 'https://gitlab.tx-tech.com',
      userId: 62,
    });

    expect(result).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fetches assignee_id and reviewer_id in parallel and deduplicates overlapping MRs', async () => {
    const sharedMr = {
      id: 1,
      iid: 42,
      project_id: 10,
      title: 'CORE-100 Fix trading bug',
      description: '',
      source_branch: 'fix/CORE-100',
      target_branch: 'develop',
      state: 'opened',
      created_at: '2026-12-01T10:00:00Z',
      updated_at: '2026-12-08T10:00:00Z',
      web_url: 'https://gitlab.tx-tech.com/csb/fo/-/merge_requests/42',
      author: { id: 10, username: 'alice', name: 'Alice' },
      assignees: [{ id: 62, name: 'Me' }],
      reviewers: [{ id: 62, name: 'Me' }],
    };
    const reviewerOnlyMr = {
      id: 2,
      iid: 99,
      project_id: 11,
      title: 'CORE-200 Review needed',
      description: '',
      source_branch: 'feat/CORE-200',
      target_branch: 'main',
      state: 'opened',
      created_at: '2026-12-02T10:00:00Z',
      updated_at: '2026-12-09T09:00:00Z',
      web_url: 'https://gitlab.tx-tech.com/csb/bo/-/merge_requests/99',
      author: { id: 11, username: 'bob', name: 'Bob' },
      assignees: [{ id: 11, name: 'Bob' }],
      reviewers: [{ id: 62, name: 'Me' }],
    };

    const fetchMock = jest.fn().mockImplementation((urlObj: URL) => {
      const url = urlObj.toString();
      expect(url).toContain('state=opened');
      expect(url).toContain('scope=all');
      if (url.includes('assignee_id=62')) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve([sharedMr]),
        });
      }
      if (url.includes('reviewer_id=62')) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve([sharedMr, reviewerOnlyMr]),
        });
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });
    global.fetch = fetchMock;

    const client = new GitlabClient('secret-token');
    const result = await client.fetchOpenMrsForUser({
      baseUrl: 'https://gitlab.tx-tech.com/',
      userId: 62,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result).toHaveLength(2);
    expect(result.map((m) => m.iid)).toEqual([42, 99]);
    expect(result[0].webUrl).toBe(
      'https://gitlab.tx-tech.com/csb/fo/-/merge_requests/42',
    );
  });
});

describe('mergeAndPrioritizeUnmergedMrs', () => {
  const allowedHosts = new Set(['gitlab.tx-tech.com']);

  const makeTracked = (overrides: Partial<TrackedMrInput>): TrackedMrInput => ({
    id: 1,
    mrId: 'mr-id-1',
    gitlabUrl: 'https://gitlab.tx-tech.com/csb/fo/-/merge_requests/10',
    gitlabProject: 'csb/fo',
    gitlabMrIid: 10,
    jiraKey: 'CORE-10',
    jiraTitle: 'Issue 10',
    author: 'Alice',
    title: 'Tracked MR 10',
    targetBranch: 'develop',
    assignees: [],
    reviewers: [],
    status: 'opened',
    reviewStatus: 'completed',
    reviewVerdict: 'APPROVED',
    reviewCompletedAt: '2026-12-08T12:00:00Z',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-08T12:00:00Z',
    ...overrides,
  });

  it('deduplicates tracked + live MRs, excludes merged/closed, and prioritizes Assignee -> Reviewer -> Other', () => {
    const trackedMrs: TrackedMrInput[] = [
      // Other open MR (newest timestamp, should still sort AFTER assigned/reviewer)
      makeTracked({
        id: 1,
        gitlabUrl: 'https://gitlab.tx-tech.com/csb/fo/-/merge_requests/1',
        gitlabMrIid: 1,
        jiraKey: 'CORE-1',
        updatedAt: '2026-12-09T12:00:00Z',
        assignees: [{ id: 99, name: 'Someone Else' }],
      }),
      // Reviewer-only MR
      makeTracked({
        id: 2,
        gitlabUrl: 'https://gitlab.tx-tech.com/csb/fo/-/merge_requests/2',
        gitlabMrIid: 2,
        jiraKey: 'CORE-2',
        updatedAt: '2026-12-09T10:00:00Z',
        reviewers: [{ id: 62, name: 'Me' }],
      }),
      // Assignee MR (also returned by liveUserMrs -> must deduplicate & keep source='tracked')
      makeTracked({
        id: 3,
        gitlabUrl: 'https://gitlab.tx-tech.com/csb/fo/-/merge_requests/3',
        gitlabMrIid: 3,
        jiraKey: 'CORE-3',
        jiraTitle: 'Synced Title 3',
        updatedAt: '2026-12-07T08:00:00Z',
        assignees: [{ id: 62, name: 'Me' }],
        reviewVerdict: 'REQUEST_CHANGES',
      }),
      // Merged MR -> excluded
      makeTracked({
        id: 4,
        gitlabUrl: 'https://gitlab.tx-tech.com/csb/fo/-/merge_requests/4',
        gitlabMrIid: 4,
        status: 'merged',
        assignees: [{ id: 62, name: 'Me' }],
      }),
      // Closed MR -> excluded
      makeTracked({
        id: 5,
        gitlabUrl: 'https://gitlab.tx-tech.com/csb/fo/-/merge_requests/5',
        gitlabMrIid: 5,
        status: 'closed',
      }),
    ];

    const liveUserMrs: GitlabMrInfo[] = [
      // Duplicate of tracked MR #3 (with trailing slash and fresher live title)
      {
        iid: 3,
        title: 'Fresh Live Title 3',
        author: 'alice',
        authorId: 10,
        authorName: 'Alice',
        description: '',
        sourceBranch: 'feat/CORE-3',
        targetBranch: 'release',
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-08T09:00:00Z',
        webUrl: 'https://gitlab.tx-tech.com/csb/fo/-/merge_requests/3/',
        assignees: [{ id: 62, name: 'Me' }],
        reviewers: [{ id: 62, name: 'Me' }],
        state: 'opened',
      },
      // Untracked live MR assigned to me (both assignee & reviewer, newer than #3)
      {
        iid: 99,
        title: 'CORE-999 Urgent hotfix',
        author: 'bob',
        authorId: 20,
        authorName: 'Bob',
        description: '',
        sourceBranch: 'hotfix/core-999',
        targetBranch: 'main',
        createdAt: '2026-12-09T07:00:00Z',
        updatedAt: '2026-12-09T11:00:00Z',
        webUrl: 'https://gitlab.tx-tech.com/csb/bo/-/merge_requests/99',
        assignees: [{ id: 62, name: 'Me' }],
        reviewers: [],
        state: 'opened',
      },
    ];

    const result = mergeAndPrioritizeUnmergedMrs({
      trackedMrs,
      liveUserMrs,
      currentUserId: 62,
      allowedHosts,
      assignedToManagerIds: [62],
      syncedIssueTitleByKey: new Map([['CORE-999', 'Hotfix Jira Summary']]),
      latestReviewByUrl: new Map([
        [
          'https://gitlab.tx-tech.com/csb/bo/-/merge_requests/99',
          {
            status: 'completed',
            verdict: 'COMMENT',
            completedAt: '2026-12-09T11:30:00Z',
          },
        ],
      ]),
    });

    // Order: #99 (assignee, 11:00) -> #3 (both, 09:00) -> #2 (reviewer, 10:00) -> #1 (other, 12:00)
    expect(result.map((r) => r.gitlabMrIid)).toEqual([99, 3, 2, 1]);

    // Untracked live MR checks
    expect(result[0].source).toBe('gitlab_live');
    expect(result[0].assignedToMe).toBe(true);
    expect(result[0].myRole).toBe('assignee');
    expect(result[0].jiraKey).toBe('CORE-999');
    expect(result[0].jiraTitle).toBe('Hotfix Jira Summary');
    expect(result[0].reviewVerdict).toBe('COMMENT');

    // Deduplicated tracked MR checks
    expect(result[1].source).toBe('tracked');
    expect(result[1].title).toBe('Fresh Live Title 3');
    expect(result[1].myRole).toBe('both');
    expect(result[1].jiraTitle).toBe('Synced Title 3');
    expect(result[1].reviewVerdict).toBe('REQUEST_CHANGES');

    // Reviewer-only & other checks
    expect(result[2].myRole).toBe('reviewer');
    expect(result[2].assignedToMe).toBe(true);
    expect(result[3].myRole).toBeNull();
    expect(result[3].assignedToMe).toBe(false);
  });

  it('disables priority tagging when currentUserId is null', () => {
    const trackedMrs: TrackedMrInput[] = [
      makeTracked({
        gitlabUrl: 'https://gitlab.tx-tech.com/csb/fo/-/merge_requests/1',
        gitlabMrIid: 1,
        updatedAt: '2026-12-08T00:00:00Z',
        assignees: [{ id: 62, name: 'Me' }],
      }),
      makeTracked({
        gitlabUrl: 'https://gitlab.tx-tech.com/csb/fo/-/merge_requests/2',
        gitlabMrIid: 2,
        updatedAt: '2026-12-09T00:00:00Z',
      }),
    ];

    const result = mergeAndPrioritizeUnmergedMrs({
      trackedMrs,
      liveUserMrs: [],
      currentUserId: null,
      allowedHosts,
      assignedToManagerIds: [],
      syncedIssueTitleByKey: new Map(),
      latestReviewByUrl: new Map(),
    });

    expect(result.map((r) => r.gitlabMrIid)).toEqual([2, 1]);
    expect(result.every((r) => !r.assignedToMe && r.myRole === null)).toBe(
      true,
    );
  });
});

describe('DashboardService.getSummary', () => {
  const baseConfig = (): AppConfig => ({
    ...loadConfig({
      GITLAB_TOKEN: 'test-token',
      GITLAB_CURRENT_USER_ID: '62',
      JIRA_GROUPS: 'csb:CSB Team,core:Core Team',
    }),
  });

  it('aggregates Jira, MR/Reviews, and Analysis summaries accurately', async () => {
    const dashboardRepo: jest.Mocked<
      Pick<
        DashboardRepository,
        | 'getAnalysisSummary'
        | 'listRecentReviews'
        | 'getLatestReviewsByUrls'
        | 'listSyncedIssuesFallback'
        | 'listTrackedMrsFallback'
      >
    > = {
      getAnalysisSummary: jest.fn().mockReturnValue({
        workspaceCount: 2,
        threadCount: 5,
        totalTurns: 24,
        totalCostUsd: 1.45,
        recentThreads: [
          {
            sessionId: 's-1',
            workspaceId: 1,
            workspaceName: 'CSB FO',
            title: 'Investigate order flow',
            model: 'claude-sonnet',
            turns: 8,
            costUsd: 0.5,
            updatedAt: '2026-12-09T10:00:00Z',
          },
        ],
      }),
      listRecentReviews: jest.fn().mockReturnValue([
        {
          id: 10,
          gitlabUrl: 'https://gitlab.tx-tech.com/csb/fo/-/merge_requests/12',
          gitlabProject: 'csb/fo',
          gitlabMrIid: 12,
          jiraKey: 'CORE-12',
          status: 'completed',
          verdict: 'APPROVED',
          execBy: 'Claude',
          createdAt: '2026-12-09T09:00:00Z',
          completedAt: '2026-12-09T09:05:00Z',
        },
      ]),
      getLatestReviewsByUrls: jest.fn().mockReturnValue(new Map()),
      listSyncedIssuesFallback: jest.fn().mockReturnValue([]),
      listTrackedMrsFallback: jest.fn().mockReturnValue([]),
    };

    const jiraIssuesService: Pick<JiraIssuesService, 'listSyncedIssues'> = {
      listSyncedIssues: jest.fn().mockResolvedValue([
        {
          key: 'CORE-12',
          summary: 'Fix margin calc',
          priority: 'High',
          sprint: 'Sprint 10',
          group: 'csb',
          assignee: 'Alice',
          avatarInitial: 'A',
          avatarColorVar: 'blue',
          status: 'In Progress',
          reviewedPassByAI: true,
          updated: '2026-12-09T11:00:00Z',
          createdAt: '2026-12-01T11:00:00Z',
        },
        {
          key: 'CORE-13',
          summary: 'Update API',
          priority: 'Medium',
          sprint: 'Sprint 10',
          group: 'csb',
          assignee: 'Bob',
          avatarInitial: 'B',
          avatarColorVar: 'green',
          status: 'Development Done',
          reviewedPassByAI: false,
          updated: '2026-12-08T11:00:00Z',
          createdAt: '2026-12-01T10:00:00Z',
        },
      ]),
    };

    const mrService: Pick<MRService, 'listMrs'> = {
      listMrs: jest.fn().mockResolvedValue([
        {
          id: 1,
          mrId: 'enc-12',
          gitlabUrl: 'https://gitlab.tx-tech.com/csb/fo/-/merge_requests/12',
          gitlabProject: 'csb/fo',
          gitlabMrIid: 12,
          jiraKey: 'CORE-12',
          jiraTitle: 'Fix margin calc',
          author: 'Alice',
          title: 'CORE-12 Fix margin',
          targetBranch: 'develop',
          assignees: [{ id: 62, name: 'Me' }],
          reviewers: [],
          status: 'opened',
          reviewStatus: 'completed',
          reviewVerdict: 'APPROVED',
          reviewCompletedAt: '2026-12-09T09:05:00Z',
          createdAt: '2026-12-08T09:00:00Z',
          updatedAt: '2026-12-09T09:05:00Z',
        },
        {
          id: 2,
          mrId: 'enc-13',
          gitlabUrl: 'https://gitlab.tx-tech.com/csb/fo/-/merge_requests/13',
          gitlabProject: 'csb/fo',
          gitlabMrIid: 13,
          jiraKey: 'CORE-13',
          jiraTitle: 'Update API',
          author: 'Bob',
          title: 'CORE-13 Update API',
          targetBranch: 'develop',
          assignees: [],
          reviewers: [],
          status: 'merged',
          reviewStatus: null,
          reviewVerdict: null,
          reviewCompletedAt: null,
          createdAt: '2026-12-07T09:00:00Z',
          updatedAt: '2026-12-08T09:00:00Z',
        },
      ]),
    };

    const gitlabClient: Pick<GitlabClient, 'fetchOpenMrsForUser'> = {
      fetchOpenMrsForUser: jest.fn().mockResolvedValue([]),
    };

    const service = new DashboardService(
      baseConfig(),
      dashboardRepo as unknown as DashboardRepository,
      jiraIssuesService as unknown as JiraIssuesService,
      mrService as unknown as MRService,
      gitlabClient as unknown as GitlabClient,
    );

    const summary = await service.getSummary();

    expect(summary.warnings).toEqual([]);
    expect(summary.currentUserId).toBe(62);
    expect(summary.jira.total).toBe(2);
    expect(summary.jira.reviewedPassByAI).toBe(1);
    expect(summary.jira.byGroup).toEqual([
      { groupId: 'csb', groupName: 'CSB Team', count: 2 },
    ]);
    expect(summary.mergeRequests.counts).toEqual({
      totalTracked: 2,
      open: 1,
      assignedToMe: 1,
      merged: 1,
      closed: 0,
    });
    expect(summary.mergeRequests.reviewVerdicts).toEqual({
      approved: 1,
      requestChanges: 0,
      comment: 0,
      running: 0,
      failed: 0,
      unreviewed: 1,
    });
    expect(summary.analysis.workspaceCount).toBe(2);
    expect(summary.analysis.totalCostUsd).toBe(1.45);
  });

  it('degrades gracefully to SQLite fallbacks and emits warnings when Jira and GitLab fail', async () => {
    const dashboardRepo = {
      getAnalysisSummary: jest.fn().mockReturnValue({
        workspaceCount: 0,
        threadCount: 0,
        totalTurns: 0,
        totalCostUsd: 0,
        recentThreads: [],
      }),
      listRecentReviews: jest.fn().mockReturnValue([]),
      getLatestReviewsByUrls: jest.fn().mockReturnValue(new Map()),
      listSyncedIssuesFallback: jest.fn().mockReturnValue([
        {
          key: 'CORE-50',
          summary: 'Cached issue',
          labels: 'CodeReviewedPassByAI',
          group: 'csb',
          assignee: 'Alice',
          status: 'Open',
          updated: '2026-12-08T00:00:00Z',
          createdAt: '2026-12-08T00:00:00Z',
        },
      ]),
      listTrackedMrsFallback: jest.fn().mockReturnValue([
        {
          id: 5,
          mrId: 'enc-50',
          gitlabUrl: 'https://gitlab.tx-tech.com/csb/fo/-/merge_requests/50',
          gitlabProject: 'csb/fo',
          gitlabMrIid: 50,
          jiraKey: 'CORE-50',
          jiraTitle: 'Cached issue',
          author: 'alice',
          title: 'Cached MR',
          targetBranch: null,
          assignees: [],
          reviewers: [],
          status: 'opened',
          reviewStatus: null,
          reviewVerdict: null,
          reviewCompletedAt: null,
          createdAt: '2026-12-08T00:00:00Z',
          updatedAt: '2026-12-08T00:00:00Z',
        },
      ]),
    };

    const jiraIssuesService = {
      listSyncedIssues: jest
        .fn()
        .mockRejectedValue(new Error('Jira 503 Service Unavailable')),
    };
    const mrService = {
      listMrs: jest.fn().mockRejectedValue(new Error('GitLab 502 Bad Gateway')),
    };
    const gitlabClient = {
      fetchOpenMrsForUser: jest
        .fn()
        .mockRejectedValue(new Error('GitLab timeout')),
    };

    const service = new DashboardService(
      baseConfig(),
      dashboardRepo as unknown as DashboardRepository,
      jiraIssuesService as unknown as JiraIssuesService,
      mrService as unknown as MRService,
      gitlabClient as unknown as GitlabClient,
    );

    const summary = await service.getSummary();

    expect(summary.warnings).toHaveLength(3);
    expect(summary.jira.total).toBe(1);
    expect(summary.jira.reviewedPassByAI).toBe(1);
    expect(summary.mergeRequests.counts.open).toBe(1);
    expect(summary.mergeRequests.unmerged[0].gitlabMrIid).toBe(50);
  });
});
