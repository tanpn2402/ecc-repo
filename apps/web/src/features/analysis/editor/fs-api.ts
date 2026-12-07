// REST + socket client of the workspace files API (apps/backend/src/workspace-fs/).
import { apiClient } from "@/api/client";
import { AnalysisError, analysisSocket } from "../api";
import type { Ack } from "../types";

export interface FsEntry {
  name: string;
  path: string;
  type: "file" | "dir";
  size: number;
  mtime: number;
  ignored?: boolean;
}

export interface TreeListing {
  path: string | null;
  roots: string[];
  entries: FsEntry[];
  truncated: boolean;
}

/** Source control state of one repository (backend: git-ops.ts). */
export interface GitFileChange {
  path: string;
  code: string;
  from?: string;
}

export interface GitRepoState {
  root: string;
  name: string;
  branch: string | null;
  detached: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  initial: boolean;
  staged: GitFileChange[];
  changes: GitFileChange[];
  conflicts: GitFileChange[];
}

export interface GitBranches {
  current: string | null;
  local: string[];
  remote: string[];
}

export type GitOp =
  "stage" | "unstage" | "commit" | "pull" | "push" | "checkout";

/** A file as committed in HEAD (backend: git-info.ts gitHeadContent). */
export interface GitHeadContent {
  path: string;
  inHead: boolean;
  content: string;
  binary: boolean;
  tooLarge: boolean;
}

export interface FileContent {
  path: string;
  size: number;
  mtime: number;
  hash: string;
  kind: "text" | "binary" | "image" | "too_large";
  content?: string;
}

export interface WriteResult {
  path: string;
  hash: string;
  size: number;
  mtime: number;
}

export interface FsChange {
  path: string;
  dir: string;
  exists: boolean;
  type: "file" | "dir" | null;
  hash: string | null;
  mtime: number | null;
}

export type RefResult = {
  path: string;
  type: "file" | "dir";
  matches?: number;
} | null;

/** HTTP error of this API; `currentHash` is set on save conflicts (409). */
export class FsApiError extends AnalysisError {
  constructor(
    message: string,
    code: string,
    readonly status: number,
    readonly currentHash?: string | null,
  ) {
    super(message, code);
  }
}

async function call<T>(p: Promise<{ data: T }>): Promise<T> {
  try {
    return (await p).data;
  } catch (e) {
    const res = (
      e as {
        response?: {
          status?: number;
          data?: {
            message?: string;
            error?: string;
            code?: string;
            currentHash?: string | null;
          };
        };
      }
    ).response;
    throw new FsApiError(
      res?.data?.message ?? res?.data?.error ?? (e as Error).message,
      res?.data?.code ?? "error",
      res?.status ?? 0,
      res?.data?.currentHash,
    );
  }
}

const base = (ws: number) => `/analysis/workspaces/${ws}/fs`;
const sidParam = (sid: string | null) => (sid ? { sid } : {});

export const fsApi = {
  gitRepos: (ws: number, sid: string | null) =>
    call(
      apiClient.get<GitRepoState[]>(`${base(ws)}/git/repos`, {
        params: sidParam(sid),
      }),
    ),
  gitBranches: (ws: number, sid: string | null, repo: string) =>
    call(
      apiClient.get<GitBranches>(`${base(ws)}/git/branches`, {
        params: { ...sidParam(sid), repo },
      }),
    ),
  /** Pull/push wait for the network: up to two minutes. */
  gitOp: <T = unknown>(
    ws: number,
    sid: string | null,
    op: GitOp,
    body: { repo: string } & Record<string, unknown>,
  ) =>
    call(
      apiClient.post<T>(
        `${base(ws)}/git/${op}`,
        { ...body, ...sidParam(sid) },
        { timeout: 130_000 },
      ),
    ),
  tree: (ws: number, sid: string | null, path?: string) =>
    call(
      apiClient.get<TreeListing>(`${base(ws)}/tree`, {
        params: { ...sidParam(sid), ...(path ? { path } : {}) },
      }),
    ),
  gitStatus: (ws: number, sid: string | null) =>
    call(
      apiClient.get<Record<string, string>>(`${base(ws)}/git-status`, {
        params: sidParam(sid),
      }),
    ),
  gitHead: (ws: number, sid: string | null, path: string) =>
    call(
      apiClient.get<GitHeadContent>(`${base(ws)}/git-head`, {
        params: { ...sidParam(sid), path },
      }),
    ),
  read: (ws: number, sid: string | null, path: string) =>
    call(
      apiClient.get<FileContent>(`${base(ws)}/file`, {
        params: { ...sidParam(sid), path },
      }),
    ),
  rawUrl: (ws: number, sid: string | null, path: string) => {
    const q = new URLSearchParams({ path });
    if (sid) q.set("sid", sid);
    return `/api${base(ws)}/raw?${q}`;
  },
  write: (
    ws: number,
    sid: string | null,
    path: string,
    content: string,
    baseHash: string | null,
  ) =>
    call(
      apiClient.put<WriteResult>(
        `${base(ws)}/file`,
        { path, content, baseHash, ...sidParam(sid) },
        { timeout: 60_000 },
      ),
    ),
  mkdir: (ws: number, sid: string | null, path: string) =>
    call(apiClient.post(`${base(ws)}/mkdir`, { path, ...sidParam(sid) })),
  rename: (ws: number, sid: string | null, from: string, to: string) =>
    call(
      apiClient.post<{ path: string }>(`${base(ws)}/rename`, {
        from,
        to,
        ...sidParam(sid),
      }),
    ),
  remove: (ws: number, sid: string | null, path: string) =>
    call(
      apiClient.delete<{ id: string; original: string }>(`${base(ws)}/file`, {
        params: { ...sidParam(sid), path },
      }),
    ),
  restore: (ws: number, sid: string | null, trashId: string) =>
    call(
      apiClient.post<{ path: string }>(`${base(ws)}/restore`, {
        trashId,
        ...sidParam(sid),
      }),
    ),
  stat: (ws: number, sid: string | null, paths: string[]) =>
    call(
      apiClient.post<Record<string, RefResult>>(`${base(ws)}/stat`, {
        paths,
        ...sidParam(sid),
      }),
    ),
};

async function emit<T>(event: string, body: unknown): Promise<T> {
  analysisSocket.connect();
  const ack = await analysisSocket.emitWithAck<Ack<T>>(event, body);
  if (!ack.ok) throw new AnalysisError(ack.error, ack.code);
  return ack as T;
}

export const fsWatch = {
  watch: (ws: number, sid: string | null, paths: string[]) =>
    emit<{ paths: string[] }>("fs:watch", { wsId: ws, sid, paths }),
  unwatch: (paths: string[]) =>
    emit("fs:unwatch", { paths }).catch(() => undefined),
  onChange: (fn: (c: FsChange) => void) =>
    analysisSocket.on<FsChange>("fs:changed", fn),
  /** Server-side watches belong to the socket: re-send them after a reconnect. */
  onReconnect: (fn: () => void) => {
    const s = analysisSocket.raw;
    s.on("connect", fn);
    return () => {
      s.off("connect", fn);
    };
  },
};
