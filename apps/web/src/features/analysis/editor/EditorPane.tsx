// Code tab of the right panel (EPIC-002): explorer + tabs + Monaco, synced
// with the files on disk. Lazy chunk: imports Monaco.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Editor, { type OnMount } from "@monaco-editor/react";
import { SafeDiffEditor } from "./SafeDiffEditor";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ActionIcon,
  Alert,
  Button,
  Center,
  Loader,
  Text,
  Tooltip,
  useComputedColorScheme,
} from "@mantine/core";
import {
  IconAlertTriangle,
  IconArrowsMaximize,
  IconArrowsMinimize,
  IconDeviceFloppy,
  IconGitCompare,
  IconX,
} from "@tabler/icons-react";
import { monaco } from "./monaco-setup";
import { editorBus, type OpenRequest } from "./editor-bus";
import { FileTree, treeKey, type TreeAction } from "./FileTree";
import { ActivityBar, SidePanel, useSideView } from "./SidePanel";
import { ChangesView } from "./ChangesView";
import { GitDiffView } from "./GitDiffView";
import { changeCount, useGitRepos } from "./git-changes";
import {
  fsApi,
  fsWatch,
  FsApiError,
  type FileContent,
  type FsEntry,
} from "./fs-api";
import { clearRefCache } from "./file-refs";
import { RenameDialog } from "../components/dialogs";
import { copyText } from "../clipboard";
import classes from "../analysis.module.css";

type CodeEditor = monaco.editor.IStandaloneCodeEditor;

interface Tab {
  path: string;
  state: "unloaded" | "loading" | "ready" | "error";
  kind?: FileContent["kind"];
  size?: number;
  error?: string;
  dirty: boolean;
  /** Disk and buffer disagree: changed (diskHash) or deleted on disk. */
  conflict: { diskHash: string | null; deleted: boolean } | null;
  /** Shown as a diff against HEAD instead of the plain editor. */
  gitDiff?: boolean;
}

interface Meta {
  /** Hash of the disk content the buffer is based on (baseHash when saving). */
  hash: string | null;
  /** Model version at the last load / save: dirty = the version moved. */
  savedVersion: number;
}

interface Props {
  workspaceId: number;
  sid: string | null;
  /** Folder paths are shown relative to. */
  cwd: string;
  maximized: boolean;
  onToggleMaximize(): void;
}

const uriOf = (path: string) => monaco.Uri.file(path);
const baseName = (p: string) => p.split("/").pop() ?? p;
const parentOf = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
const rel = (p: string, cwd: string) =>
  cwd && p.startsWith(cwd + "/") ? p.slice(cwd.length + 1) : p;
const storeKey = (ws: number) => `ecc.editor.tabs.${ws}`;

function loadStored(ws: number): {
  tabs: string[];
  active: string | null;
  expanded: string[];
} {
  try {
    const v = JSON.parse(localStorage.getItem(storeKey(ws)) ?? "{}");
    return {
      tabs: Array.isArray(v.tabs) ? v.tabs.slice(0, 30) : [],
      active: typeof v.active === "string" ? v.active : null,
      expanded: Array.isArray(v.expanded) ? v.expanded.slice(0, 200) : [],
    };
  } catch {
    return { tabs: [], active: null, expanded: [] };
  }
}

/** Replaces the whole text, keeping undo history (Ctrl+Z returns to the old text). */
function replaceAll(model: monaco.editor.ITextModel, text: string) {
  if (model.getValue() === text) return;
  model.pushEditOperations(
    [],
    [{ range: model.getFullModelRange(), text }],
    () => null,
  );
  model.pushStackElement();
}

export default function EditorPane(props: Props) {
  const { workspaceId: ws, sid, cwd } = props;
  const qc = useQueryClient();
  const scheme = useComputedColorScheme("dark");

  const stored = useMemo(() => loadStored(ws), [ws]);
  const side = useSideView();
  const [tabs, setTabs] = useState<Tab[]>(() =>
    stored.tabs.map((path) => ({
      path,
      state: "unloaded",
      dirty: false,
      conflict: null,
    })),
  );
  const [active, setActive] = useState<string | null>(stored.active);
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(stored.expanded),
  );
  const [cursor, setCursor] = useState<{ line: number; col: number } | null>(
    null,
  );
  const [diff, setDiff] = useState<{
    path: string;
    disk: string;
    mine: string;
  } | null>(null);
  const [dialog, setDialog] = useState<
    | { kind: "newFile" | "newFolder"; dir: string }
    | { kind: "rename"; entry: FsEntry }
    | null
  >(null);
  const [undo, setUndo] = useState<{ id: string; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const metas = useRef(new Map<string, Meta>());
  /** Paths being saved: their own change event must not look like a conflict. */
  const saving = useRef(new Set<string>());
  const editorRef = useRef<CodeEditor | null>(null);
  const decorations = useRef<monaco.editor.IEditorDecorationsCollection | null>(
    null,
  );
  const pendingReveal = useRef<OpenRequest | null>(null);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const activeRef = useRef(active);
  activeRef.current = active;

  const git = useQuery({
    queryKey: ["ws-git", ws, sid],
    queryFn: () => fsApi.gitStatus(ws, sid),
    staleTime: 5_000,
  });
  const gitRepos = useGitRepos(ws, sid);
  const changes = changeCount(gitRepos.data);
  const roots = useQuery({
    queryKey: ["ws-tree-roots", ws, sid],
    queryFn: () => fsApi.tree(ws, sid),
  });
  const rootsRef = useRef<string[]>([]);
  rootsRef.current = roots.data?.roots ?? [];

  // ------------------------------------------------------------ persistence

  useEffect(() => {
    try {
      localStorage.setItem(
        storeKey(ws),
        JSON.stringify({
          tabs: tabs.map((t) => t.path),
          active,
          expanded: [...expanded],
        }),
      );
    } catch {
      /* storage unavailable */
    }
  }, [ws, tabs, active, expanded]);

  const patchTab = useCallback((path: string, patch: Partial<Tab>) => {
    setTabs((ts) => ts.map((t) => (t.path === path ? { ...t, ...patch } : t)));
  }, []);

  // ------------------------------------------------------------ load / reveal

  const reveal = useCallback((req: OpenRequest) => {
    const ed = editorRef.current;
    const model = ed?.getModel();
    if (!ed || !model || model.uri.toString() !== uriOf(req.path).toString()) {
      pendingReveal.current = req;
      return;
    }
    pendingReveal.current = null;
    let start = req.line;
    let end = req.endLine ?? req.line;
    if (req.find) {
      const m = model.findMatches(
        req.find.slice(0, 2000),
        false,
        false,
        true,
        null,
        false,
        1,
      )[0];
      if (m) {
        start = m.range.startLineNumber;
        end = m.range.endLineNumber;
      }
    }
    if (!start) return;
    const last = model.getLineCount();
    start = Math.min(Math.max(1, start), last);
    end = Math.min(Math.max(start, end ?? start), last);
    ed.revealLinesInCenter(start, end, monaco.editor.ScrollType.Smooth);
    ed.setSelection(new monaco.Selection(start, 1, start, 1));
    decorations.current?.clear();
    decorations.current = ed.createDecorationsCollection([
      {
        range: new monaco.Range(start, 1, end, 1),
        options: {
          isWholeLine: true,
          className: "ecc-reveal-line",
          linesDecorationsClassName: "ecc-reveal-gutter",
          overviewRuler: {
            color: "#5fd97a99",
            position: monaco.editor.OverviewRulerLane.Full,
          },
        },
      },
    ]);
    ed.focus();
  }, []);

  const load = useCallback(
    async (path: string, opts: { keepUndo?: boolean } = {}) => {
      patchTab(path, { state: "loading" });
      try {
        const f = await fsApi.read(ws, sid, path);
        if (f.kind === "text") {
          const uri = uriOf(path);
          let model = monaco.editor.getModel(uri);
          if (!model)
            model = monaco.editor.createModel(f.content ?? "", undefined, uri);
          else if (opts.keepUndo) replaceAll(model, f.content ?? "");
          else model.setValue(f.content ?? "");
          metas.current.set(path, {
            hash: f.hash,
            savedVersion: model.getAlternativeVersionId(),
          });
        }
        patchTab(path, {
          state: "ready",
          kind: f.kind,
          size: f.size,
          dirty: false,
          conflict: null,
          error: undefined,
        });
        return f;
      } catch (e) {
        patchTab(path, { state: "error", error: (e as Error).message });
        return null;
      }
    },
    [ws, sid, patchTab],
  );

  const openFile = useCallback(
    (req: OpenRequest) => {
      const exists = tabsRef.current.some((t) => t.path === req.path);
      if (!exists) {
        setTabs((ts) => [
          ...ts,
          {
            path: req.path,
            state: "unloaded",
            dirty: false,
            conflict: null,
            gitDiff: !!req.diff,
          },
        ]);
      } else if (req.diff !== undefined) {
        // the Changes list opens the diff, the explorer the plain editor
        setTabs((ts) =>
          ts.map((t) =>
            t.path === req.path ? { ...t, gitDiff: req.diff } : t,
          ),
        );
      }
      setActive(req.path);
      // Reveal in the explorer: expand the folders down to the file.
      const rs = rootsRef.current;
      const root = rs
        .filter((r) => req.path.startsWith(r + "/"))
        .sort((a, b) => b.length - a.length)[0];
      if (root) {
        setExpanded((s) => {
          const n = new Set(s);
          if (rs.length > 1) n.add(root);
          for (
            let d = parentOf(req.path);
            d.length > root.length;
            d = parentOf(d)
          )
            n.add(d);
          return n.size === s.size ? s : n;
        });
      }
      pendingReveal.current = req.line || req.find ? req : null;
      if (activeRef.current === req.path && (req.line || req.find)) reveal(req);
    },
    [reveal],
  );

  useEffect(() => editorBus.subscribe(openFile), [openFile]);

  // Load the active tab when first shown.
  const activeTab = tabs.find((t) => t.path === active) ?? null;
  useEffect(() => {
    if (activeTab?.state === "unloaded") void load(activeTab.path);
  }, [activeTab?.path, activeTab?.state, load]);

  // ------------------------------------------------------------ dirty / save

  const updateDirty = useCallback(
    (path: string) => {
      const model = monaco.editor.getModel(uriOf(path));
      const meta = metas.current.get(path);
      if (!model || !meta) return;
      const dirty = model.getAlternativeVersionId() !== meta.savedVersion;
      const tab = tabsRef.current.find((t) => t.path === path);
      if (tab && tab.dirty !== dirty) patchTab(path, { dirty });
    },
    [patchTab],
  );

  const save = useCallback(
    async (path: string, baseOverride?: string | null) => {
      const model = monaco.editor.getModel(uriOf(path));
      const meta = metas.current.get(path);
      if (!model || !meta) return;
      const version = model.getAlternativeVersionId();
      saving.current.add(path);
      try {
        const res = await fsApi.write(
          ws,
          sid,
          path,
          model.getValue(),
          baseOverride !== undefined ? baseOverride : meta.hash,
        );
        metas.current.set(path, { hash: res.hash, savedVersion: version });
        patchTab(path, { conflict: null });
        updateDirty(path);
        if (baseOverride === null) clearRefCache();
        void qc.invalidateQueries({ queryKey: ["ws-git", ws] });
      } catch (e) {
        if (e instanceof FsApiError && e.status === 409) {
          patchTab(path, {
            conflict: {
              diskHash: e.currentHash ?? null,
              deleted: e.code === "missing",
            },
          });
        } else setError((e as Error).message);
      } finally {
        setTimeout(() => saving.current.delete(path), 400);
      }
    },
    [ws, sid, patchTab, updateDirty, qc],
  );

  const saveRef = useRef(save);
  saveRef.current = save;

  const onMount: OnMount = (ed) => {
    editorRef.current = ed;
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      const p = activeRef.current;
      if (p) void saveRef.current(p);
    });
    ed.onDidChangeModelContent(() => {
      const p = activeRef.current;
      if (p) updateDirty(p);
    });
    ed.onDidChangeCursorPosition((e) =>
      setCursor({ line: e.position.lineNumber, col: e.position.column }),
    );
    ed.onDidChangeModel(() => {
      decorations.current?.clear();
      const req = pendingReveal.current;
      if (req) setTimeout(() => reveal(req), 0);
    });
    const req = pendingReveal.current;
    if (req) setTimeout(() => reveal(req), 0);
  };

  // Reveal once the requested tab's model is in the editor.
  useEffect(() => {
    const req = pendingReveal.current;
    if (req && activeTab?.state === "ready" && req.path === activeTab.path) {
      setTimeout(() => reveal(req), 0);
    }
  }, [activeTab?.state, activeTab?.path, reveal]);

  // Warn before leaving with unsaved edits.
  const anyDirty = tabs.some((t) => t.dirty);
  useEffect(() => {
    if (!anyDirty) return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [anyDirty]);

  // ------------------------------------------------------------ close tabs

  const closeTab = useCallback(
    (path: string, force = false) => {
      const tab = tabsRef.current.find((t) => t.path === path);
      if (!tab) return;
      if (
        !force &&
        tab.dirty &&
        !window.confirm(`Discard unsaved changes to ${baseName(path)}?`)
      )
        return;
      monaco.editor.getModel(uriOf(path))?.dispose();
      metas.current.delete(path);
      setTabs((ts) => {
        const i = ts.findIndex((t) => t.path === path);
        const next = ts.filter((t) => t.path !== path);
        if (activeRef.current === path)
          setActive(next[Math.min(i, next.length - 1)]?.path ?? null);
        return next;
      });
      if (diff?.path === path) setDiff(null);
    },
    [diff],
  );

  // ------------------------------------------------------------ disk sync

  const watched = useRef(new Set<string>());
  const wanted = useMemo(() => {
    const s = new Set<string>([...tabs.map((t) => t.path), ...expanded]);
    for (const r of roots.data?.roots ?? []) s.add(r);
    return s;
  }, [tabs, expanded, roots.data]);

  useEffect(() => {
    const add = [...wanted].filter((p) => !watched.current.has(p));
    const del = [...watched.current].filter((p) => !wanted.has(p));
    if (add.length) void fsWatch.watch(ws, sid, add).catch(() => undefined);
    if (del.length) void fsWatch.unwatch(del);
    watched.current = new Set(wanted);
  }, [wanted, ws, sid]);

  useEffect(
    () =>
      fsWatch.onReconnect(() => {
        if (watched.current.size)
          void fsWatch
            .watch(ws, sid, [...watched.current])
            .catch(() => undefined);
      }),
    [ws, sid],
  );

  // Unwatch everything when the workspace / thread changes or the pane unmounts.
  useEffect(
    () => () => {
      if (watched.current.size) void fsWatch.unwatch([...watched.current]);
      watched.current = new Set();
    },
    [ws, sid],
  );

  useEffect(
    () =>
      fsWatch.onChange((c) => {
        // Explorer and git colours.
        void qc.invalidateQueries({ queryKey: treeKey(ws, sid, c.dir) });
        if (c.type === "dir" || !c.exists)
          void qc.invalidateQueries({ queryKey: treeKey(ws, sid, c.path) });
        void qc.invalidateQueries({ queryKey: ["ws-git", ws] });

        if (saving.current.has(c.path)) return;
        const tab = tabsRef.current.find((t) => t.path === c.path);
        const meta = metas.current.get(c.path);
        if (!tab || !meta || tab.state !== "ready" || tab.kind !== "text") {
          if (tab && tab.state === "ready" && tab.kind !== "text" && c.exists)
            void load(c.path);
          return;
        }
        if (!c.exists) {
          patchTab(c.path, { conflict: { diskHash: null, deleted: true } });
          return;
        }
        if (!c.hash || c.hash === meta.hash) {
          if (tab.conflict?.deleted) patchTab(c.path, { conflict: null });
          return;
        }
        if (tab.dirty) {
          patchTab(c.path, { conflict: { diskHash: c.hash, deleted: false } });
        } else {
          // Clean buffer: follow the disk, keep the cursor and undo.
          const ed = editorRef.current;
          const isActive =
            ed?.getModel()?.uri.toString() === uriOf(c.path).toString();
          const view = isActive ? ed!.saveViewState() : null;
          void load(c.path, { keepUndo: true }).then(() => {
            if (view && editorRef.current)
              editorRef.current.restoreViewState(view);
          });
        }
      }),
    [ws, sid, qc, load, patchTab],
  );

  // ------------------------------------------------------------ conflicts

  const showDiff = async (path: string) => {
    const model = monaco.editor.getModel(uriOf(path));
    try {
      const f = await fsApi.read(ws, sid, path);
      setDiff({ path, disk: f.content ?? "", mine: model?.getValue() ?? "" });
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const takeDisk = async (path: string) => {
    setDiff(null);
    await load(path, { keepUndo: true });
  };

  const keepMine = async (path: string) => {
    const tab = tabsRef.current.find((t) => t.path === path);
    setDiff(null);
    await save(
      path,
      tab?.conflict?.deleted ? null : (tab?.conflict?.diskHash ?? null),
    );
  };

  // ------------------------------------------------------------ explorer actions

  const onTreeAction = async (
    action: TreeAction,
    entry: FsEntry | null,
    root: string,
  ) => {
    const dirOf = (e: FsEntry | null) =>
      !e ? root : e.type === "dir" ? e.path : parentOf(e.path);
    if (action === "newFile" || action === "newFolder") {
      setDialog({ kind: action, dir: dirOf(entry) });
    } else if (action === "rename" && entry) {
      setDialog({ kind: "rename", entry });
    } else if (action === "delete" && entry) {
      const inside = tabsRef.current.filter(
        (t) => t.path === entry.path || t.path.startsWith(entry.path + "/"),
      );
      if (
        inside.some((t) => t.dirty) &&
        !window.confirm(`${entry.name} has unsaved changes. Delete anyway?`)
      )
        return;
      try {
        const res = await fsApi.remove(ws, sid, entry.path);
        inside.forEach((t) => closeTab(t.path, true));
        setUndo({ id: res.id, name: entry.name });
        clearRefCache();
        void qc.invalidateQueries({
          queryKey: treeKey(ws, sid, parentOf(entry.path)),
        });
      } catch (e) {
        setError((e as Error).message);
      }
    } else if (action === "copyPath" && entry) {
      void copyText(entry.path);
    } else if (action === "copyRelPath" && entry) {
      void copyText(rel(entry.path, cwd));
    }
  };

  const submitDialog = async (name: string) => {
    if (!dialog) return;
    if (dialog.kind === "rename") {
      const to = parentOf(dialog.entry.path) + "/" + name;
      const res = await fsApi.rename(ws, sid, dialog.entry.path, to);
      const moved = tabsRef.current.filter(
        (t) =>
          t.path === dialog.entry.path ||
          t.path.startsWith(dialog.entry.path + "/"),
      );
      moved.forEach((t) => closeTab(t.path, true));
      if (dialog.entry.type === "file" && moved.length)
        openFile({ path: res.path });
      void qc.invalidateQueries({
        queryKey: treeKey(ws, sid, parentOf(dialog.entry.path)),
      });
      void qc.invalidateQueries({
        queryKey: treeKey(ws, sid, parentOf(res.path)),
      });
    } else {
      const path = dialog.dir + "/" + name;
      if (dialog.kind === "newFile") {
        await fsApi.write(ws, sid, path, "", null);
        openFile({ path });
      } else {
        await fsApi.mkdir(ws, sid, path);
      }
      setExpanded((s) => new Set(s).add(dialog.dir));
      void qc.invalidateQueries({ queryKey: treeKey(ws, sid, dialog.dir) });
    }
    clearRefCache();
  };

  const restore = async () => {
    if (!undo) return;
    try {
      const res = await fsApi.restore(ws, sid, undo.id);
      void qc.invalidateQueries({
        queryKey: treeKey(ws, sid, parentOf(res.path)),
      });
      clearRefCache();
    } catch (e) {
      setError((e as Error).message);
    }
    setUndo(null);
  };

  useEffect(() => {
    if (!undo) return;
    const t = setTimeout(() => setUndo(null), 10_000);
    return () => clearTimeout(t);
  }, [undo]);

  // ------------------------------------------------------------ render

  const theme = scheme === "dark" ? "vs-dark" : "vs";
  const model = active ? monaco.editor.getModel(uriOf(active)) : null;
  const crumbs = active ? rel(active, cwd).split("/") : [];

  return (
    <div className={classes.editorPane}>
      <ActivityBar view={side.view} changes={changes} onToggle={side.toggle} />
      {side.view === "git" && (
        <SidePanel>
          <ChangesView
            ws={ws}
            sid={sid}
            activePath={active}
            onOpen={(path) => openFile({ path, diff: true })}
          />
        </SidePanel>
      )}
      {side.view === "files" && (
        <SidePanel>
          <FileTree
            ws={ws}
            sid={sid}
            expanded={expanded}
            activePath={active}
            git={git.data ?? {}}
            onToggle={(p) =>
              setExpanded((s) => {
                const n = new Set(s);
                if (n.has(p)) n.delete(p);
                else n.add(p);
                return n;
              })
            }
            onOpen={(path) => openFile({ path })}
            onAction={(a, e, r) => void onTreeAction(a, e, r)}
            onRefresh={() => {
              void qc.invalidateQueries({ queryKey: ["ws-tree", ws] });
              void qc.invalidateQueries({ queryKey: ["ws-tree-roots", ws] });
              void qc.invalidateQueries({ queryKey: ["ws-git", ws] });
            }}
            onCollapseAll={() => setExpanded(new Set())}
          />
        </SidePanel>
      )}

      <div className={classes.editorMain}>
        <div className={classes.editorTabs} role="tablist">
          {tabs.map((t) => (
            <div
              key={t.path}
              role="tab"
              tabIndex={0}
              aria-selected={t.path === active}
              className={classes.editorTab}
              data-active={t.path === active || undefined}
              data-conflict={t.conflict ? true : undefined}
              title={t.path}
              onClick={() => setActive(t.path)}
              onKeyDown={(e) => e.key === "Enter" && setActive(t.path)}
              onAuxClick={(e) => e.button === 1 && closeTab(t.path)}
            >
              <span className={classes.editorTabName}>{baseName(t.path)}</span>
              <ActionIcon
                size="xs"
                variant="subtle"
                color="gray"
                aria-label={
                  t.dirty
                    ? `Close ${baseName(t.path)} (unsaved)`
                    : `Close ${baseName(t.path)}`
                }
                className={classes.editorTabClose}
                data-dirty={t.dirty || undefined}
                onClick={(e) => {
                  e.stopPropagation();
                  closeTab(t.path);
                }}
              >
                <span className={classes.dirtyDot} />
                <IconX size={12} />
              </ActionIcon>
            </div>
          ))}
          <div style={{ flex: 1 }} />
          <Tooltip
            label={props.maximized ? "Show chat" : "Maximize editor"}
            withArrow
          >
            <ActionIcon
              variant="subtle"
              color="gray"
              m={4}
              aria-label={props.maximized ? "Show chat" : "Maximize editor"}
              onClick={props.onToggleMaximize}
            >
              {props.maximized ? (
                <IconArrowsMinimize size={16} />
              ) : (
                <IconArrowsMaximize size={16} />
              )}
            </ActionIcon>
          </Tooltip>
        </div>

        {active && (
          <div className={classes.breadcrumb}>
            {crumbs.map((c, i) => (
              <span key={i}>
                {i > 0 && <span className={classes.breadcrumbSep}>›</span>}
                {c}
              </span>
            ))}
            {activeTab?.kind === "text" && git.data?.[active] && (
              <Button
                size="compact-xs"
                variant={activeTab.gitDiff ? "light" : "subtle"}
                color={activeTab.gitDiff ? "blue" : "gray"}
                ml="auto"
                leftSection={<IconGitCompare size={12} />}
                onClick={() =>
                  patchTab(activeTab.path, { gitDiff: !activeTab.gitDiff })
                }
              >
                {activeTab.gitDiff ? "Hide changes" : "Show changes"}
              </Button>
            )}
          </div>
        )}

        {error && (
          <Alert
            color="red"
            p={6}
            radius={0}
            withCloseButton
            onClose={() => setError(null)}
          >
            <Text size="xs">{error}</Text>
          </Alert>
        )}

        {activeTab?.conflict && (
          <div className={classes.conflictBanner} role="alert">
            <IconAlertTriangle
              size={18}
              color="var(--mantine-color-yellow-5)"
            />
            <Text size="sm" style={{ flex: 1 }}>
              {activeTab.conflict.deleted ? (
                <>
                  <b>This file was deleted on disk.</b>
                  {activeTab.dirty ? " Your unsaved edits are still here." : ""}
                </>
              ) : (
                <>
                  <b>This file changed on disk while you had unsaved edits.</b>{" "}
                  Saving is blocked until you pick a version.
                </>
              )}
            </Text>
            {activeTab.conflict.deleted ? (
              <>
                <Button
                  size="xs"
                  variant="default"
                  onClick={() => closeTab(activeTab.path, true)}
                >
                  Close tab
                </Button>
                <Button
                  size="xs"
                  color="green"
                  onClick={() => void keepMine(activeTab.path)}
                >
                  Save to recreate
                </Button>
              </>
            ) : (
              <>
                {diff?.path === activeTab.path ? (
                  <Button
                    size="xs"
                    variant="default"
                    onClick={() => setDiff(null)}
                  >
                    Hide comparison
                  </Button>
                ) : (
                  <Button
                    size="xs"
                    variant="default"
                    onClick={() => void showDiff(activeTab.path)}
                  >
                    Compare
                  </Button>
                )}
                <Button
                  size="xs"
                  variant="default"
                  onClick={() => void takeDisk(activeTab.path)}
                >
                  Take version on disk
                </Button>
                <Button
                  size="xs"
                  color="green"
                  onClick={() => void keepMine(activeTab.path)}
                >
                  Keep mine and save
                </Button>
              </>
            )}
          </div>
        )}

        <div className={classes.editorBody}>
          {!activeTab ? (
            <Center h="100%">
              <EmptyHint />
            </Center>
          ) : activeTab.state === "loading" ||
            activeTab.state === "unloaded" ? (
            <Center h="100%">
              <Loader size="sm" />
            </Center>
          ) : activeTab.state === "error" ? (
            <Center h="100%">
              <Text size="sm" c="red" maw={480} ta="center">
                {activeTab.error}
              </Text>
            </Center>
          ) : activeTab.kind === "image" ? (
            <Center h="100%" p="md">
              <img
                src={
                  fsApi.rawUrl(ws, sid, activeTab.path) +
                  `&v=${activeTab.size ?? 0}`
                }
                alt={baseName(activeTab.path)}
                style={{ maxWidth: "100%", maxHeight: "100%" }}
              />
            </Center>
          ) : activeTab.kind !== "text" ? (
            <Center h="100%">
              <Text size="sm" c="dimmed">
                {activeTab.kind === "too_large"
                  ? `This file is ${(activeTab.size! / 1024 / 1024).toFixed(1)} MB; the editor opens files up to 2 MB.`
                  : "Binary file: not shown."}
              </Text>
            </Center>
          ) : diff?.path === activeTab.path ? (
            <div className={classes.diffWrap}>
              <div className={classes.diffHeads}>
                <Text size="xs">
                  <span className={classes.diffDisk}>Red: on disk</span>
                  {"  ·  "}
                  <span className={classes.diffMine}>
                    Green: your unsaved changes
                  </span>
                </Text>
              </div>
              <SafeDiffEditor
                theme={theme}
                original={diff.disk}
                modified={diff.mine}
                language={model?.getLanguageId()}
                options={{
                  readOnly: true,
                  renderSideBySide: true,
                  minimap: { enabled: false },
                }}
              />
            </div>
          ) : activeTab.gitDiff && model ? (
            <GitDiffView
              key={activeTab.path}
              ws={ws}
              sid={sid}
              path={activeTab.path}
              model={model}
              theme={theme}
              onSave={() => void saveRef.current(activeTab.path)}
              onChange={() => updateDirty(activeTab.path)}
            />
          ) : (
            <Editor
              theme={theme}
              path={uriOf(activeTab.path).toString()}
              keepCurrentModel
              onMount={onMount}
              options={{
                fontSize: 13,
                minimap: { enabled: true },
                scrollBeyondLastLine: false,
                automaticLayout: true,
                renderWhitespace: "selection",
                smoothScrolling: true,
              }}
            />
          )}
        </div>

        {undo && (
          <div className={classes.undoToast} role="status">
            <Text size="xs">
              Moved <b>{undo.name}</b> to the trash.
            </Text>
            <Button
              size="compact-xs"
              variant="light"
              onClick={() => void restore()}
            >
              Undo
            </Button>
          </div>
        )}

        <div
          className={classes.statusBar}
          data-state={
            activeTab?.conflict
              ? "conflict"
              : activeTab?.dirty
                ? "dirty"
                : undefined
          }
        >
          {activeTab?.kind === "text" ? (
            <>
              <span>
                {activeTab.conflict
                  ? "Conflict with disk"
                  : activeTab.dirty
                    ? "Unsaved changes"
                    : "Synced with disk"}
              </span>
              {cursor && (
                <span>
                  Ln {cursor.line}, Col {cursor.col}
                </span>
              )}
              <span style={{ flex: 1 }} />
              {model && (
                <span>{model.getEOL() === "\r\n" ? "CRLF" : "LF"}</span>
              )}
              {model && <span>{model.getLanguageId()}</span>}
              {activeTab.dirty && !activeTab.conflict && (
                <UnstyledSave onClick={() => void save(activeTab.path)} />
              )}
            </>
          ) : (
            <span>
              {roots.data?.roots.length ? rel(roots.data.roots[0], "") : ""}
            </span>
          )}
        </div>
      </div>

      <RenameDialog
        opened={!!dialog}
        title={
          dialog?.kind === "rename"
            ? "Rename"
            : dialog?.kind === "newFolder"
              ? "New folder"
              : "New file"
        }
        label={
          dialog?.kind === "rename"
            ? "New name"
            : `Name (in ${dialog && "dir" in dialog ? rel(dialog.dir, cwd) || "." : ""})`
        }
        initial={dialog?.kind === "rename" ? dialog.entry.name : ""}
        maxLength={255}
        onClose={() => setDialog(null)}
        onSubmit={submitDialog}
      />
    </div>
  );
}

function EmptyHint() {
  return (
    <Text size="sm" c="dimmed" ta="center" maw={360}>
      Open a file from the explorer, or click a code reference in the chat (for
      example <code>src/app.ts:42</code>).
    </Text>
  );
}

function UnstyledSave({ onClick }: { onClick(): void }) {
  return (
    <button type="button" onClick={onClick} className={classes.statusSave}>
      <IconDeviceFloppy size={12} /> Save (Ctrl+S)
    </button>
  );
}
