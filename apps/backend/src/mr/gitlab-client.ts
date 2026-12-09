// Backend-only GitLab REST client. Fetches MR title/author directly from
// Node — the token never reaches Claude, and Claude's review prompt never
// asks it to touch the GitLab API itself, so a review Skill that also calls
// GitLab internally can never cause this data to be fetched twice.

import logger from '@/common/logger';

export interface FetchMrMetadataParams {
  gitlabUrl: string;
  gitlabProject: string;
  gitlabMrIid: string | number;
}

export interface FetchMrsMetadataParams {
  gitlabUrl: string;
  gitlabProject: string;
  gitlabMrIids: Array<string | number>;
}

export interface GitlabMrInfo {
  iid: number;
  title: string;
  author: string;
  authorId: number;
  authorName?: string;
  description: string;
  sourceBranch: string;
  targetBranch: string;
  createdAt: string | null;
  updatedAt?: string | null;
  webUrl?: string;
  draft?: boolean;
  reviewers?: Array<{ id: number; name: string }>;
  assignees?: Array<{ id: number; name: string }>;
  state: string; // opened | merged | closed
}

export interface FetchOpenMrsForUserParams {
  baseUrl: string;
  userId: number;
}

export interface FetchUserEventsParams {
  baseUrl: string;
  userId: number;
  after?: string; // YYYY-MM-DD
  before?: string; // YYYY-MM-DD
}

/** Raw shape returned by GET /api/v4/users/:id/events — only the fields the activities mapper reads. */
export interface GitlabRawEvent {
  id: number;
  project_id: number;
  action_name: string;
  target_type: string | null;
  target_title: string | null;
  author_id: number;
  author?: { id?: number; username?: string; name?: string };
  created_at: string;
  push_data?: {
    commit_title?: string | null;
    action?: string;
    ref_type?: string;
    ref?: string;
  };
  note?: { body?: string };
}

const EVENTS_PER_PAGE = 100;
const EVENTS_MAX_PAGES = 10;

export class GitlabClient {
  token: string;

  constructor(token = '') {
    this.token = token;
  }

  /**
   * GET `<baseUrl>/api/v4<apiPath>`. Returns parsed JSON, or the raw text when
   * `raw` is set (file contents). Throws on non-2xx.
   */
  async apiGet<T = any>(baseUrl: string, apiPath: string, raw = false): Promise<T> {
    const url = `${baseUrl.replace(/\/+$/, '')}/api/v4${apiPath}`;
    const res = await fetch(url, {
      headers: this.token ? { 'PRIVATE-TOKEN': this.token } : {},
    });
    if (!res.ok) {
      throw new Error(`GitLab API returned ${res.status} for ${apiPath}`);
    }
    return (raw ? await res.text() : await res.json()) as T;
  }

  private mapMr(body: any): GitlabMrInfo {
    const assignees = Array.isArray(body.assignees)
      ? body.assignees.map((assignee) => ({
          id: assignee.id,
          name: assignee.name,
        }))
      : [];
    const reviewers = Array.isArray(body.reviewers)
      ? body.reviewers.map((reviewer) => ({
          id: reviewer.id,
          name: reviewer.name,
        }))
      : [];
    // prettier-ignore
    return {
      iid: typeof body.iid === 'number' ? body.iid : -1,
      title: typeof body.title === 'string' ? body.title : '',
      author: body.author && typeof body.author.username === 'string' ? body.author.username : '',
      authorId: body.author && typeof body.author.id === 'number' ? body.author.id : -1,
      authorName: body.author && typeof body.author.name === 'string' ? body.author.name : '',
      description: typeof body.description === 'string' ? body.description : '',
      sourceBranch: typeof body.source_branch === 'string' ? body.source_branch : '',
      targetBranch: typeof body.target_branch === 'string' ? body.target_branch : '',
      createdAt: typeof body.created_at === 'string' ? body.created_at : null,
      updatedAt: typeof body.updated_at === 'string' ? body.updated_at : null,
      webUrl: typeof body.web_url === 'string' ? body.web_url : undefined,
      draft: Boolean(body.draft || body.work_in_progress),
      state: typeof body.state === 'string' ? body.state : 'opened',
      assignees,
      reviewers,
    };
  }

  /**
   * Fetches one MR's title/author/description/branches/state (opened |
   * merged | closed). description/sourceBranch are used to identify the
   * linked Jira issue (see jira-id-extract.js) without asking Claude to do
   * it; the REVIEWING/PENDING/BLOCKED mapping off of `state` lives in
   * jira-issues.service.ts/jira-mapping.ts, this just surfaces the raw
   * GitLab state. Throws on any non-2xx response or network failure.
   */
  async fetchMr({
    gitlabUrl,
    gitlabProject,
    gitlabMrIid,
  }: FetchMrMetadataParams): Promise<GitlabMrInfo> {
    const host = new URL(gitlabUrl).host;
    const projectId = encodeURIComponent(gitlabProject);
    const url = `https://${host}/api/v4/projects/${projectId}/merge_requests/${gitlabMrIid}`;

    logger.info('Fetching GitLab MR data', { gitlabUrl, url });

    const res = await fetch(url, {
      headers: this.token ? { 'PRIVATE-TOKEN': this.token } : {},
    });
    if (!res.ok) {
      throw new Error(
        `GitLab API returned ${res.status} for ${gitlabProject}!${gitlabMrIid}`,
      );
    }
    const body: any = await res.json();
    logger.info('Fetched GitLab MR data', { body });

    return this.mapMr(body);
  }

  async fetchMrs({
    gitlabUrl,
    gitlabProject,
    gitlabMrIids,
  }: FetchMrsMetadataParams): Promise<GitlabMrInfo[]> {
    if (gitlabMrIids.length === 0) {
      return [];
    }

    const batches = this.chunk(gitlabMrIids, 50);
    const results: GitlabMrInfo[] = [];

    for (const [index, batch] of batches.entries()) {
      logger.info('Fetching GitLab MRs batch', {
        gitlabProject,
        batch: index + 1,
        totalBatches: batches.length,
        count: batch.length,
      });

      const mrs = await this.fetchMrsBatch({
        gitlabUrl,
        gitlabProject,
        gitlabMrIids: batch,
      });

      results.push(...mrs);
    }

    logger.info('Fetched GitLab MRs data', {
      gitlabProject,
      requested: gitlabMrIids.length,
      fetched: results.length,
    });

    return results;
  }

  private async fetchMrsBatch({
    gitlabUrl,
    gitlabProject,
    gitlabMrIids,
  }: FetchMrsMetadataParams): Promise<GitlabMrInfo[]> {
    const host = new URL(gitlabUrl).host;
    const projectId = encodeURIComponent(gitlabProject);

    const url = new URL(
      `https://${host}/api/v4/projects/${projectId}/merge_requests`,
    );

    for (const iid of gitlabMrIids) {
      url.searchParams.append('iids[]', String(iid));
    }

    const res = await fetch(url, {
      headers: this.token ? { 'PRIVATE-TOKEN': this.token } : {},
    });

    if (!res.ok) {
      throw new Error(
        `GitLab API returned ${res.status} for ${gitlabProject} MRs: ${JSON.stringify(
          {
            error: res.statusText,
            url: url.toString(),
          },
        )}`,
      );
    }

    const body: unknown = await res.json();

    if (!Array.isArray(body)) {
      return [];
    }

    return body.map(this.mapMr);
  }

  private chunk<T>(items: T[], size: number): T[][] {
    const chunks: T[][] = [];

    for (let i = 0; i < items.length; i += size) {
      chunks.push(items.slice(i, i + size));
    }

    return chunks;
  }

  /**
   * Fetches one user's GitLab contribution events (GET
   * /api/v4/users/:id/events), paginated up to EVENTS_MAX_PAGES pages (i.e.
   * EVENTS_PER_PAGE * EVENTS_MAX_PAGES events) — a safety cap for the
   * GitLab Activities page's live per-request fetch, since a very active
   * user + wide date range could otherwise page forever. Throws on any
   * non-2xx response, same as fetchMr.
   */
  async fetchUserEvents({
    baseUrl,
    userId,
    after,
    before,
  }: FetchUserEventsParams): Promise<GitlabRawEvent[]> {
    const host = new URL(baseUrl).host;
    const events: GitlabRawEvent[] = [];

    for (let page = 1; page <= EVENTS_MAX_PAGES; page++) {
      const url = new URL(`https://${host}/api/v4/users/${userId}/events`);
      url.searchParams.set('per_page', String(EVENTS_PER_PAGE));
      url.searchParams.set('page', String(page));
      if (after) url.searchParams.set('after', after);
      if (before) url.searchParams.set('before', before);

      const res = await fetch(url, {
        headers: this.token ? { 'PRIVATE-TOKEN': this.token } : {},
      });
      if (!res.ok) {
        throw new Error(
          `GitLab API returned ${res.status} for user ${userId} events`,
        );
      }
      const body: any = await res.json();
      const pageEvents: GitlabRawEvent[] = Array.isArray(body) ? body : [];
      events.push(...pageEvents);

      if (pageEvents.length < EVENTS_PER_PAGE) break;
      if (page === EVENTS_MAX_PAGES) {
        logger.warn('GitLab events pagination cap reached', {
          userId,
          page,
          after,
          before,
        });
      }
    }

    return events;
  }

  /**
   * Fetches all open MRs across accessible GitLab projects where `userId` is
   * either an assignee or a reviewer. Runs both queries in parallel and
   * deduplicates by normalized web_url (or project_id:iid fallback).
   * Returns `[]` immediately when no GITLAB_TOKEN is configured.
   */
  async fetchOpenMrsForUser({
    baseUrl,
    userId,
  }: FetchOpenMrsForUserParams): Promise<GitlabMrInfo[]> {
    if (!this.token) {
      return [];
    }

    const normalizedBase = baseUrl.replace(/\/+$/, '');
    const fetchRole = async (roleParam: 'assignee_id' | 'reviewer_id') => {
      const url = new URL(`${normalizedBase}/api/v4/merge_requests`);
      url.searchParams.set('state', 'opened');
      url.searchParams.set('scope', 'all');
      url.searchParams.set(roleParam, String(userId));
      url.searchParams.set('per_page', '100');

      const res = await fetch(url, {
        headers: { 'PRIVATE-TOKEN': this.token },
      });
      if (!res.ok) {
        throw new Error(
          `GitLab API returned ${res.status} for user ${userId} open MRs (${roleParam})`,
        );
      }
      const body: unknown = await res.json();
      return Array.isArray(body) ? (body as Array<Record<string, unknown>>) : [];
    };

    const [assignedRaw, reviewerRaw] = await Promise.all([
      fetchRole('assignee_id'),
      fetchRole('reviewer_id'),
    ]);

    const seen = new Set<string>();
    const results: GitlabMrInfo[] = [];

    for (const raw of [...assignedRaw, ...reviewerRaw]) {
      const mapped = this.mapMr(raw);
      const projectIdPart =
        typeof raw.project_id === 'number' || typeof raw.project_id === 'string'
          ? String(raw.project_id)
          : '';
      const dedupKey = mapped.webUrl
        ? mapped.webUrl.trim().replace(/\/+$/, '').toLowerCase()
        : `${projectIdPart}:${mapped.iid}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);
      results.push(mapped);
    }

    return results;
  }
}

export default GitlabClient;
