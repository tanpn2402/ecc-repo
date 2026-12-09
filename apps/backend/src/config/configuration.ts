import logger from '@/common/logger';
import * as os from 'node:os';
import * as path from 'node:path';

const PERMISSION_MODES = new Set([
  'default',
  'acceptEdits',
  'bypassPermissions',
  'plan',
]);

export interface AppConfig {
  app: {
    env: string;
    isProduction: boolean;
  };
  telegram: {
    enabled: boolean;
    botToken: string;
    allowedUsers: Set<number>;
    editIntervalMs: number;
  };
  claude: {
    command: string;
    timeoutMs: number;
    permissionMode: string;
    model: string;
  };
  workspaces: Map<string, string>;
  storage: {
    databasePath: string;
  };
  uploads: {
    maxBytes: number;
  };
  http: {
    port: number;
  };
  websocket: {
    enabled: boolean;
  };
  mr: {
    gitlabAllowedHosts: Set<string>;
    jiraBaseUrl: string;
    defaultReviewWorkspace: string;
    maxConcurrentReviews: number;
    reviewSkills: Map<string, string>;
    defaultReviewSkill: string;
    gitlabToken: string;
    jiraEmail: string;
    jiraApiToken: string;
    autoReviewOnCreate: boolean;
  };
  jiraIssuesPage: {
    jiraProject: string;
    jiraGroups: { id: string; name: string }[];
    reviewedPassByAILabel: string[];
  };
  gitlabActivities: {
    baseUrl: string;
    users: { id: number; name: string }[];
    activityTypes: { key: string; label: string }[];
    assignedToManagerIds: number[];
    currentUserId: number | null;
  };
  ops: {
    projects: { optId: string; valueId: string; name: string }[];
  };
  teams: {
    enabled: boolean;
    webhookUrl: string;
  };
  analysis: AnalysisConfig;
}

/** Analysis tab (docs/epics/EPIC-001-analysis-tab.md). */
export interface AnalysisConfig {
  /** Folders a workspace / thread may point at (realpath, never '/'). */
  roots: string[];
  /** Cache + per-session files: <eccHome>/jira, <eccHome>/sessions. */
  eccHome: string;
  model: string;
  maxTurns: number;
  maxBudgetUsd: number | null;
  /** Live Claude processes kept open at once (each is a few hundred MB). */
  maxLive: number;
  idleMinutes: number;
  /** Scripted fake SDK instead of Claude (tests, demos). */
  fake: boolean;
  /** Serve /api/analysis, /api/fs and the /analysis socket to non-local clients. */
  allowRemote: boolean;
  /** With allowRemote: also let non-local clients write/delete workspace files (EPIC-002). */
  allowRemoteWrite: boolean;
  /** Jira project keys auto-fetched when they appear in a chat message. */
  jiraKeyPrefixes: string[];
}

function expandHome(p: string): string {
  return p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p;
}

function parseList(raw: string | undefined, fallback: string[]): string[] {
  const list = String(raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length ? list : fallback;
}

function parseAnalysisConfig(env: NodeJS.ProcessEnv): AnalysisConfig {
  const roots = parseList(env.ANALYSIS_ROOTS, ['~', '/data']).map((r) =>
    path.resolve(expandHome(r)),
  );
  if (roots.some((r) => r === path.parse(r).root)) {
    throw new Error('ANALYSIS_ROOTS must not contain the filesystem root');
  }
  const budget = Number(env.ANALYSIS_MAX_BUDGET_USD || 0);
  return {
    roots,
    eccHome: path.resolve(expandHome(env.ECC_HOME || '~/.ecc')),
    model: env.ANALYSIS_MODEL || '',
    maxTurns: Number(env.ANALYSIS_MAX_TURNS || 60),
    maxBudgetUsd: budget > 0 ? budget : null,
    maxLive: Math.max(1, Number(env.ANALYSIS_MAX_LIVE || 2)),
    idleMinutes: Math.max(1, Number(env.ANALYSIS_IDLE_MINUTES || 15)),
    fake: env.ANALYSIS_FAKE === '1',
    allowRemote: String(env.ANALYSIS_ALLOW_REMOTE ?? '').toLowerCase() === 'true',
    allowRemoteWrite: String(env.WORKSPACE_FS_ALLOW_REMOTE_WRITE ?? '').toLowerCase() === 'true',
    jiraKeyPrefixes: parseList(
      env.ANALYSIS_JIRA_PREFIXES,
      [env.JIRA_PROJECT || 'CORE'],
    ).map((s) => s.toUpperCase()),
  };
}

function parseAllowedUsers(raw: string | undefined): Set<number> {
  if (!raw) return new Set();
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => {
        const n = Number(s);
        if (!Number.isInteger(n)) {
          throw new Error(
            `TELEGRAM_ALLOWED_USERS contains a non-numeric id: "${s}"`,
          );
        }
        return n;
      }),
  );
}

function parseWorkspaces(env: NodeJS.ProcessEnv): Map<string, string> {
  const prefix = 'WORKSPACE_';
  const workspaces = new Map<string, string>();
  for (const [key, value] of Object.entries(env)) {
    if (!key.startsWith(prefix) || !value) continue;
    const name = key.slice(prefix.length).toLowerCase();
    if (!name) continue;
    workspaces.set(name, path.resolve(value));
  }
  return workspaces;
}

function parseReviewSkills(env: NodeJS.ProcessEnv): Map<string, string> {
  const prefix = 'REVIEW_SKILL_';
  const skills = new Map<string, string>();
  for (const [key, value] of Object.entries(env)) {
    if (!key.startsWith(prefix) || !value) continue;
    const name = key.slice(prefix.length).toLowerCase();
    if (!name) continue;
    skills.set(name, value);
  }
  return skills;
}

function parseAllowedHosts(raw: string | undefined): Set<string> {
  const set = new Set(
    String(raw || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
  if (set.size === 0) set.add('gitlab.tx-tech.com');
  return set;
}

const DEFAULT_GITLAB_ACTIVITY_TYPES = [
  { key: 'commit', label: 'Commit' },
  { key: 'merge_request', label: 'Merge Request' },
  { key: 'issue', label: 'Issue' },
  { key: 'comment', label: 'Comment' },
];

function parseGitlabActivityUsers(
  raw: string | undefined,
): { id: number; name: string }[] {
  if (!raw) return [];
  return String(raw)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const idx = entry.indexOf(':');
      if (idx === -1) {
        throw new Error(
          `GITLAB_ACTIVITY_USERS entry "${entry}" must be in "userId:Name" format`,
        );
      }
      const idPart = entry.slice(0, idx).trim();
      const name = entry.slice(idx + 1).trim();
      const id = Number(idPart);
      if (!Number.isInteger(id)) {
        throw new Error(
          `GITLAB_ACTIVITY_USERS contains a non-numeric id: "${idPart}"`,
        );
      }
      if (!name) {
        throw new Error(
          `GITLAB_ACTIVITY_USERS entry "${entry}" is missing a display name`,
        );
      }
      return { id, name };
    });
}

function parseGitlabActivityTypes(
  raw: string | undefined,
): { key: string; label: string }[] {
  if (!raw) return DEFAULT_GITLAB_ACTIVITY_TYPES;
  const types = String(raw)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const idx = entry.indexOf(':');
      const key = (idx === -1 ? entry : entry.slice(0, idx))
        .trim()
        .toLowerCase();
      const label = idx === -1 ? entry.trim() : entry.slice(idx + 1).trim();
      return { key, label: label || key };
    });
  return types.length ? types : DEFAULT_GITLAB_ACTIVITY_TYPES;
}

function parseJiraGroups(
  raw: string | undefined,
): { id: string; name: string }[] {
  if (!raw) return [];
  return String(raw)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const idx = entry.indexOf(':');
      if (idx === -1) {
        throw new Error(
          `JIRA_GROUPS entry "${entry}" must be in "groupId:Name" format`,
        );
      }
      const id = entry.slice(0, idx).trim();
      const name = entry.slice(idx + 1).trim();
      if (!name) {
        throw new Error(
          `JIRA_GROUPS entry "${entry}" is missing a display name`,
        );
      }
      return { id, name };
    });
}

function parseOpsGroups(
  raw: string | undefined,
): { optId: string; valueId: string; name: string }[] {
  if (!raw) return [];
  return String(raw)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const idx = entry.indexOf(':');
      if (idx === -1) {
        throw new Error(
          `OPS_PROJECTS entry "${entry}" must be in "OptId:ValueId:Name" format`,
        );
      }
      const [optId, valueId, name] = entry.split(':');
      if (!name) {
        throw new Error(
          `OPS_PROJECTS entry "${entry}" is missing a display name`,
        );
      }
      return { optId, valueId, name };
    });
}

function parseOptionalPositiveInt(
  raw: string | undefined,
  envName: string,
): number | null {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(
      `${envName} must be a positive integer, got "${trimmed}"`,
    );
  }
  return n;
}

function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const botToken = env.TELEGRAM_BOT_TOKEN || '';
  const teamsWebhookUrl = env.TEAMS_WEBHOOK_URL || '';
  const allowedUsers = parseAllowedUsers(env.TELEGRAM_ALLOWED_USERS);
  const workspaces = parseWorkspaces(env);

  const permissionMode = env.CLAUDE_PERMISSION_MODE || 'bypassPermissions';
  if (!PERMISSION_MODES.has(permissionMode)) {
    throw new Error(
      `Invalid CLAUDE_PERMISSION_MODE "${permissionMode}". Must be one of: ${[...PERMISSION_MODES].join(', ')}`,
    );
  }

  const nodeEnv = env.NODE_ENV || 'development';
  logger.info(`NODE_ENV = ${nodeEnv}`);

  return {
    app: {
      env: nodeEnv,
      isProduction: nodeEnv === 'production',
    },
    telegram: {
      enabled: String(botToken).trim().length > 0,
      botToken,
      allowedUsers,
      editIntervalMs: Number(env.TELEGRAM_EDIT_INTERVAL_MS || 1000),
    },
    claude: {
      command: env.CLAUDE_COMMAND || 'claude',
      timeoutMs: Number(env.CLAUDE_TIMEOUT_MS || 1800000),
      permissionMode,
      model: env.CLAUDE_MODEL || '',
    },
    teams: {
      enabled: String(teamsWebhookUrl).trim().length > 0,
      webhookUrl: teamsWebhookUrl,
    },
    workspaces,
    storage: {
      databasePath: env.DATABASE_PATH || './data/gateway.db',
    },
    uploads: {
      maxBytes: Number(env.MAX_UPLOAD_BYTES || 20 * 1024 * 1024),
    },
    http: {
      port: Number(env.HTTP_PORT || 3000),
    },
    websocket: {
      enabled:
        String(env.WEBSOCKET_ENABLED ?? 'true').toLowerCase() !== 'false',
    },
    mr: {
      gitlabAllowedHosts: parseAllowedHosts(
        env.GITLAB_ALLOWED_HOST || env.GITLAB_ALLOWED_HOSTS,
      ),
      jiraBaseUrl: (
        env.JIRA_BASE_URL || 'https://tx-tech.atlassian.net'
      ).replace(/\/+$/, ''),
      defaultReviewWorkspace: env.MR_REVIEW_WORKSPACE
        ? path.resolve(env.MR_REVIEW_WORKSPACE)
        : '',
      maxConcurrentReviews: Number(env.MR_REVIEW_CONCURRENCY || 2),
      reviewSkills: parseReviewSkills(env),
      defaultReviewSkill: env.MR_DEFAULT_REVIEW_SKILL || 'reviewcsbfo',
      gitlabToken: env.GITLAB_TOKEN || '',
      jiraEmail: env.JIRA_EMAIL || '',
      jiraApiToken: env.JIRA_API_TOKEN || '',
      autoReviewOnCreate:
        String(env.MR_AUTO_REVIEW ?? 'true').toLowerCase() !== 'false',
    },
    jiraIssuesPage: {
      jiraProject: env.JIRA_PROJECT || 'CORE',
      jiraGroups: parseJiraGroups(env.JIRA_GROUPS),
      reviewedPassByAILabel: String(
        env.JIRA_REVIEWED_PASS_BY_AI_LABEL || 'CodeReviewedPassByAI',
      )
        .split(',')
        .filter((s) => s.trim().length > 0)
        .map((s) => s.trim()),
    },
    gitlabActivities: {
      baseUrl: (
        env.GITLAB_ACTIVITIES_BASE_URL ||
        `https://${[...parseAllowedHosts(env.GITLAB_ALLOWED_HOST || env.GITLAB_ALLOWED_HOSTS)][0]}`
      ).replace(/\/+$/, ''),
      users: parseGitlabActivityUsers(env.GITLAB_ACTIVITY_USERS),
      activityTypes: parseGitlabActivityTypes(env.GITLAB_ACTIVITY_TYPES),
      assignedToManagerIds: String(env.GITLAB_ASSIGNED_TO_MANAGER_IDS || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => {
          const n = Number(s);
          if (!Number.isInteger(n)) {
            throw new Error(
              `GITLAB_ASSIGNED_TO_MANAGER_IDS contains a non-numeric id: "${s}"`,
            );
          }
          return n;
        }),
      currentUserId: parseOptionalPositiveInt(
        env.GITLAB_CURRENT_USER_ID,
        'GITLAB_CURRENT_USER_ID',
      ),
    },
    ops: {
      projects: parseOpsGroups(env.OPS_PROJECTS),
    },
    analysis: parseAnalysisConfig(env),
  };
}

export {
  loadConfig,
  parseAllowedUsers,
  parseWorkspaces,
  parseAllowedHosts,
  parseReviewSkills,
  parseGitlabActivityUsers,
  parseGitlabActivityTypes,
  parseOptionalPositiveInt,
  parseAnalysisConfig,
};
