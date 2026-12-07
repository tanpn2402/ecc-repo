// Source control view, like VS Code: per repository its branch, a menu
// (commit, pull, push, checkout), then Staged Changes and Changes as trees.
import { useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  ActionIcon,
  Alert,
  Badge,
  Loader,
  Menu,
  ScrollArea,
  Text,
  Tooltip,
} from "@mantine/core";
import {
  IconArrowDown,
  IconArrowUp,
  IconCheck,
  IconChevronRight,
  IconCloudDownload,
  IconCloudUpload,
  IconDots,
  IconFile,
  IconFolder,
  IconFolderOpen,
  IconGitBranch,
  IconListTree,
  IconMinus,
  IconPlus,
  IconRefresh,
} from "@tabler/icons-react";
import { GIT_COLOR } from "./FileTree";
import {
  fsApi,
  type GitFileChange,
  type GitOp,
  type GitRepoState,
} from "./fs-api";
import { useGitRepos } from "./git-changes";
import { CheckoutDialog, CommitDialog } from "./GitDialogs";
import classes from "../analysis.module.css";

const LABEL: Record<string, string> = {
  M: "Modified",
  A: "Added",
  U: "Untracked",
  D: "Deleted",
  R: "Renamed",
  C: "Conflict",
};

interface Node {
  /** Shown name; compacted folder chains read "a/b/c". */
  name: string;
  /** Absolute path (the deepest folder of a compacted chain). */
  path: string;
  code?: string;
  children: Map<string, Node>;
}

function buildTree(files: GitFileChange[], base: string): Node {
  const root: Node = { name: "", path: base, children: new Map() };
  for (const f of files) {
    const inside = base && f.path.startsWith(base + "/");
    const rel = inside
      ? f.path.slice(base.length + 1)
      : f.path.replace(/^\//, "");
    const parts = rel.split("/");
    let node = root;
    let at = inside ? base : "";
    parts.forEach((part, i) => {
      at = `${at}/${part}`;
      let child = node.children.get(part);
      if (!child) {
        child = { name: part, path: at, children: new Map() };
        node.children.set(part, child);
      }
      if (i === parts.length - 1) child.code = f.code;
      node = child;
    });
  }
  // compact folder chains with a single folder child: src › main › java -> src/main/java
  const compact = (n: Node): Node => {
    let cur = n;
    while (!cur.code && cur.children.size === 1) {
      const only = [...cur.children.values()][0];
      if (only.code) break;
      cur = { ...only, name: `${cur.name}/${only.name}` };
    }
    const children = new Map<string, Node>();
    for (const c of cur.children.values()) {
      const k = compact(c);
      children.set(k.name, k);
    }
    return { ...cur, children };
  };
  const out = new Map<string, Node>();
  for (const c of root.children.values()) {
    const k = compact(c);
    out.set(k.name, k);
  }
  return { ...root, children: out };
}

/** Folders first, then files, each by name. */
function sorted(n: Node): Node[] {
  return [...n.children.values()].sort((a, b) =>
    !!a.code === !!b.code ? a.name.localeCompare(b.name) : a.code ? 1 : -1,
  );
}

/** Files under a tree node (a folder's stage/unstage button acts on all of them). */
function filesUnder(n: Node): string[] {
  if (n.code) return [n.path];
  return [...n.children.values()].flatMap(filesUnder);
}

type Notice = { kind: "ok" | "error"; text: string };

export function ChangesView(props: {
  ws: number;
  sid: string | null;
  activePath: string | null;
  onOpen(path: string): void;
}) {
  const qc = useQueryClient();
  const repos = useGitRepos(props.ws, props.sid);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<Notice | null>(null);
  const [committing, setCommitting] = useState<GitRepoState | null>(null);
  const [checkingOut, setCheckingOut] = useState<GitRepoState | null>(null);

  const toggle = (key: string) =>
    setClosed((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

  const refreshAll = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ["ws-git", props.ws] }),
      qc.invalidateQueries({ queryKey: ["ws-git-head", props.ws] }),
      qc.invalidateQueries({ queryKey: ["ws-tree", props.ws] }),
    ]);

  /** Runs a git command on a repo; the result shows as a notice above the list. */
  const op = async <T,>(
    repo: GitRepoState,
    name: GitOp,
    body: Record<string, unknown> = {},
    ok?: (r: T) => string,
  ) => {
    setBusy((b) => ({ ...b, [repo.root]: name }));
    try {
      const r = await fsApi.gitOp<T>(props.ws, props.sid, name, {
        repo: repo.root,
        ...body,
      });
      if (ok) setNotice({ kind: "ok", text: ok(r) });
      return r;
    } catch (e) {
      // the dialogs show their own errors; menu commands show them here
      if (name !== "commit" && name !== "checkout")
        setNotice({ kind: "error", text: (e as Error).message });
      throw e;
    } finally {
      setBusy((b) => {
        const n = { ...b };
        delete n[repo.root];
        return n;
      });
      void refreshAll();
    }
  };
  const quiet = (p: Promise<unknown>) => void p.catch(() => undefined);

  const all = repos.data ?? [];
  const multi = all.length > 1;

  const fileRow = (
    repo: GitRepoState,
    n: Node,
    depth: number,
    section: "staged" | "changes" | "conflicts",
  ): ReactNode => {
    const isFile = !!n.code;
    const key = `${section}:${n.path}`;
    const open = !isFile && !closed.has(key);
    const deleted = n.code === "D";
    const paths = filesUnder(n);
    const act =
      section === "staged"
        ? {
            label: "Unstage",
            icon: <IconMinus size={13} />,
            run: () => quiet(op(repo, "unstage", { paths })),
          }
        : {
            label: "Stage",
            icon: <IconPlus size={13} />,
            run: () => quiet(op(repo, "stage", { paths })),
          };
    return (
      <div key={key}>
        <div
          role="button"
          tabIndex={0}
          className={classes.treeRow}
          data-active={(isFile && props.activePath === n.path) || undefined}
          data-disabled={(isFile && deleted) || undefined}
          style={{ paddingLeft: 6 + depth * 12 }}
          onClick={() =>
            isFile ? !deleted && props.onOpen(n.path) : toggle(key)
          }
          onKeyDown={(e) =>
            e.key === "Enter" &&
            (isFile ? !deleted && props.onOpen(n.path) : toggle(key))
          }
          title={isFile ? `${n.path} · ${LABEL[n.code!] ?? n.code}` : n.path}
        >
          {isFile ? (
            <span style={{ width: 12, flexShrink: 0 }} />
          ) : (
            <IconChevronRight
              size={12}
              className={classes.chevron}
              data-open={open || undefined}
            />
          )}
          {isFile ? (
            <IconFile size={14} className={classes.treeIcon} />
          ) : open ? (
            <IconFolderOpen size={14} className={classes.treeIcon} />
          ) : (
            <IconFolder size={14} className={classes.treeIcon} />
          )}
          <span
            className={classes.treeName}
            style={{
              color: isFile ? GIT_COLOR[n.code!] : undefined,
              textDecoration: deleted ? "line-through" : undefined,
            }}
          >
            {n.name}
          </span>
          {section !== "conflicts" && (
            <Tooltip label={act.label} withArrow openDelay={300}>
              <ActionIcon
                size="xs"
                variant="subtle"
                color="gray"
                className={classes.rowAction}
                aria-label={`${act.label} ${n.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  act.run();
                }}
              >
                {act.icon}
              </ActionIcon>
            </Tooltip>
          )}
          {isFile && (
            <span
              className={classes.treeGit}
              style={{ color: GIT_COLOR[n.code!] }}
            >
              {n.code}
            </span>
          )}
        </div>
        {open && sorted(n).map((c) => fileRow(repo, c, depth + 1, section))}
      </div>
    );
  };

  const section = (
    repo: GitRepoState,
    kind: "staged" | "changes" | "conflicts",
    files: GitFileChange[],
    depth: number,
  ) => {
    if (!files.length) return null;
    const key = `${kind}#${repo.root}`;
    const open = !closed.has(key);
    const title =
      kind === "staged"
        ? "Staged Changes"
        : kind === "conflicts"
          ? "Merge Conflicts"
          : "Changes";
    const tree = buildTree(files, repo.root);
    const paths = files.map((f) => f.path);
    return (
      <div key={key}>
        <div
          role="button"
          tabIndex={0}
          className={`${classes.treeRow} ${classes.scmSection}`}
          style={{ paddingLeft: 6 + depth * 12 }}
          onClick={() => toggle(key)}
          onKeyDown={(e) => e.key === "Enter" && toggle(key)}
        >
          <IconChevronRight
            size={12}
            className={classes.chevron}
            data-open={open || undefined}
          />
          <span className={classes.treeName}>{title}</span>
          {kind !== "conflicts" && (
            <Tooltip
              label={kind === "staged" ? "Unstage all" : "Stage all"}
              withArrow
              openDelay={300}
            >
              <ActionIcon
                size="xs"
                variant="subtle"
                color="gray"
                className={classes.rowAction}
                aria-label={
                  kind === "staged"
                    ? `Unstage all in ${repo.name}`
                    : `Stage all in ${repo.name}`
                }
                onClick={(e) => {
                  e.stopPropagation();
                  quiet(
                    op(repo, kind === "staged" ? "unstage" : "stage", {
                      paths,
                    }),
                  );
                }}
              >
                {kind === "staged" ? (
                  <IconMinus size={13} />
                ) : (
                  <IconPlus size={13} />
                )}
              </ActionIcon>
            </Tooltip>
          )}
          <Badge
            size="xs"
            variant="light"
            color="gray"
            circle={files.length < 10}
          >
            {files.length}
          </Badge>
        </div>
        {open && sorted(tree).map((n) => fileRow(repo, n, depth + 1, kind))}
      </div>
    );
  };

  const repoBlock = (repo: GitRepoState) => {
    const key = `repo#${repo.root}`;
    const open = !closed.has(key);
    const running = busy[repo.root];
    const head = repo.branch ?? (repo.detached ? repo.detached : "no branch");
    const depth = multi ? 1 : 0;
    const clean =
      !repo.staged.length && !repo.changes.length && !repo.conflicts.length;
    return (
      <div key={repo.root}>
        <div
          role="button"
          tabIndex={0}
          className={`${classes.treeRow} ${classes.scmRepo}`}
          onClick={() => toggle(key)}
          onKeyDown={(e) => e.key === "Enter" && toggle(key)}
          title={repo.root}
        >
          <IconChevronRight
            size={12}
            className={classes.chevron}
            data-open={open || undefined}
          />
          <span className={classes.treeName}>
            {repo.name}{" "}
            <span className={classes.scmBranch}>
              ({head}
              {repo.detached && !repo.branch ? ", detached" : ""})
            </span>
          </span>
          {repo.behind > 0 && (
            <span
              className={classes.scmSync}
              title={`${repo.behind} commit(s) to pull`}
            >
              {repo.behind}
              <IconArrowDown size={11} />
            </span>
          )}
          {repo.ahead > 0 && (
            <span
              className={classes.scmSync}
              title={`${repo.ahead} commit(s) to push`}
            >
              {repo.ahead}
              <IconArrowUp size={11} />
            </span>
          )}
          {running && <Loader size={10} />}
          <Menu position="bottom-end" withinPortal shadow="md" width={210}>
            <Menu.Target>
              <ActionIcon
                size="xs"
                variant="subtle"
                color="gray"
                aria-label={`Git actions for ${repo.name}`}
                onClick={(e) => e.stopPropagation()}
                disabled={!!running}
              >
                <IconDots size={14} />
              </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown onClick={(e) => e.stopPropagation()}>
              <Menu.Label>
                {repo.name} · {head}
                {repo.upstream ? ` → ${repo.upstream}` : ""}
              </Menu.Label>
              <Menu.Item
                leftSection={<IconCheck size={14} />}
                disabled={clean}
                onClick={() => setCommitting(repo)}
              >
                Commit…
              </Menu.Item>
              <Menu.Item
                leftSection={<IconCloudDownload size={14} />}
                disabled={!repo.upstream}
                onClick={() =>
                  quiet(
                    op<{ output: string }>(
                      repo,
                      "pull",
                      {},
                      (r) =>
                        `${repo.name}: ${r.output.split("\n").pop() || "pulled"}`,
                    ),
                  )
                }
              >
                Pull{repo.behind ? ` (${repo.behind})` : ""}
              </Menu.Item>
              <Menu.Item
                leftSection={<IconCloudUpload size={14} />}
                disabled={!repo.branch || repo.initial}
                onClick={() =>
                  quiet(
                    op<{ output: string }>(repo, "push", {}, () =>
                      repo.upstream
                        ? `${repo.name}: pushed to ${repo.upstream}`
                        : `${repo.name}: pushed to origin/${repo.branch} (upstream set)`,
                    ),
                  )
                }
              >
                {repo.upstream
                  ? `Push${repo.ahead ? ` (${repo.ahead})` : ""}`
                  : "Publish branch"}
              </Menu.Item>
              <Menu.Item
                leftSection={<IconGitBranch size={14} />}
                onClick={() => setCheckingOut(repo)}
              >
                Checkout…
              </Menu.Item>
              <Menu.Divider />
              <Menu.Item
                leftSection={<IconPlus size={14} />}
                disabled={!repo.changes.length}
                onClick={() =>
                  quiet(
                    op(repo, "stage", {
                      paths: repo.changes.map((c) => c.path),
                    }),
                  )
                }
              >
                Stage all changes
              </Menu.Item>
              <Menu.Item
                leftSection={<IconMinus size={14} />}
                disabled={!repo.staged.length}
                onClick={() =>
                  quiet(
                    op(repo, "unstage", {
                      paths: repo.staged.map((c) => c.path),
                    }),
                  )
                }
              >
                Unstage all
              </Menu.Item>
            </Menu.Dropdown>
          </Menu>
        </div>
        {open && (
          <>
            {section(repo, "conflicts", repo.conflicts, depth)}
            {section(repo, "staged", repo.staged, depth)}
            {section(repo, "changes", repo.changes, depth)}
            {clean && (
              <Text
                size="xs"
                c="dimmed"
                style={{ paddingLeft: 30 + depth * 12 }}
                py={2}
              >
                No changes
              </Text>
            )}
          </>
        )}
      </div>
    );
  };

  const total = useMemo(
    () =>
      all.reduce(
        (n, r) => n + r.staged.length + r.changes.length + r.conflicts.length,
        0,
      ),
    [all],
  );
  const allKeys = useMemo(() => all.flatMap((r) => [`repo#${r.root}`]), [all]);

  return (
    <div className={classes.treeView}>
      <div className={classes.treeHeader}>
        <Text size="xs" fw={700} tt="uppercase" c="dimmed" truncate>
          Source control
        </Text>
        <div className={classes.treeTools}>
          <Badge size="sm" variant="light" color="gray" mr={4}>
            {total}
          </Badge>
          {multi && (
            <Tooltip
              label={closed.size ? "Expand all" : "Collapse repositories"}
              withArrow
            >
              <ActionIcon
                variant="subtle"
                color="gray"
                size="sm"
                aria-label={
                  closed.size ? "Expand all" : "Collapse repositories"
                }
                onClick={() =>
                  setClosed(closed.size ? new Set() : new Set(allKeys))
                }
              >
                <IconListTree size={14} />
              </ActionIcon>
            </Tooltip>
          )}
          <Tooltip label="Refresh" withArrow>
            <ActionIcon
              variant="subtle"
              color="gray"
              size="sm"
              aria-label="Refresh changes"
              onClick={() => void refreshAll()}
            >
              <IconRefresh size={14} />
            </ActionIcon>
          </Tooltip>
        </div>
      </div>
      {notice && (
        <Alert
          color={notice.kind === "ok" ? "teal" : "red"}
          p={6}
          radius={0}
          withCloseButton
          onClose={() => setNotice(null)}
        >
          <Text
            size="xs"
            style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}
          >
            {notice.text}
          </Text>
        </Alert>
      )}
      <ScrollArea className={classes.treeScroll}>
        {repos.isLoading && <Loader size="xs" m="sm" />}
        {repos.error && (
          <Text size="xs" c="red" p="sm">
            {(repos.error as Error).message}
          </Text>
        )}
        {repos.data && !all.length && (
          <Text size="xs" c="dimmed" p="sm">
            No git repository in the workspace folders.
          </Text>
        )}
        {all.map(repoBlock)}
      </ScrollArea>

      <CommitDialog
        repo={committing}
        onClose={() => setCommitting(null)}
        onCommit={async (message, stageAll, andPush) => {
          const repo = committing!;
          const r = await op<{ commit: string; summary: string }>(
            repo,
            "commit",
            { message, all: stageAll },
          );
          setNotice({
            kind: "ok",
            text: `${repo.name}: committed ${r.commit}`,
          });
          if (andPush) {
            await op(
              repo,
              "push",
              {},
              () => `${repo.name}: committed ${r.commit} and pushed`,
            ).catch(() => undefined);
          }
        }}
      />
      <CheckoutDialog
        ws={props.ws}
        sid={props.sid}
        repo={checkingOut}
        onClose={() => setCheckingOut(null)}
        onCheckout={async (branch, create) => {
          const repo = checkingOut!;
          await op(repo, "checkout", { branch, create }, () =>
            create
              ? `${repo.name}: created and switched to ${branch}`
              : `${repo.name}: switched to ${branch}`,
          );
        }}
      />
    </div>
  );
}
