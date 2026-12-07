import { useQuery } from "@tanstack/react-query";
import { fsApi, type GitRepoState } from "./fs-api";

/**
 * Changed files only: git status also marks every folder above a change with
 * M, so an entry is a file when no other entry lies under it. (An untracked
 * folder is listed as one entry, like `git status`.)
 */
export function changedFiles(git: Record<string, string>): [string, string][] {
  const paths = Object.keys(git).sort();
  return paths
    .filter((p, i) => !(paths[i + 1] ?? "").startsWith(p + "/"))
    .map((p) => [p, git[p]]);
}

/**
 * Repositories with staged / unstaged changes. The key starts with "ws-git" so
 * every place that refreshes git status (saves, file watch) refreshes it too.
 */
export function useGitRepos(ws: number, sid: string | null) {
  return useQuery({
    queryKey: ["ws-git", ws, sid, "repos"],
    queryFn: () => fsApi.gitRepos(ws, sid),
    staleTime: 5_000,
  });
}

/** Files with any change (staged, unstaged or in conflict), for the badge. */
export function changeCount(repos: GitRepoState[] | undefined): number {
  const all = new Set<string>();
  for (const r of repos ?? [])
    for (const c of [...r.staged, ...r.changes, ...r.conflicts])
      all.add(c.path);
  return all.size;
}
