// Code references in Claude's markdown (`src/a.ts:42-51`, [a.ts](src/a.ts#L42))
// become `#file:` links; FileRefLink checks them against the workspace before
// showing them as links, so a path that does not exist stays plain code.
import { useEffect, useReducer } from "react";
import { fsApi, type RefResult } from "./fs-api";

export interface FileRef {
  path: string;
  line?: number;
  endLine?: number;
}

export const FILE_HREF = "#file:";

const REF_RE =
  /^((?:\.\/)?[\w@.+-]+(?:\/[\w@.+-]+)*|\/[\w@.+-]+(?:\/[\w@.+-]+)+)(?::(\d+)(?:-(\d+))?|#L(\d+)(?:-L?(\d+))?)?$/;
const CONT_RE = /^:(\d+)(?:-(\d+))?$/;
const HAS_EXT = /\.[A-Za-z][A-Za-z0-9]{0,9}$/;

const num = (s?: string) => (s ? Number(s) : undefined);

/** `src/a.ts`, `a.ts:42`, `a.ts:42-51`, `src/a.ts#L42-L51`, `/abs/x.java:3` -> FileRef. */
export function parseFileRef(raw: string): FileRef | null {
  const s = raw.trim();
  const m = REF_RE.exec(s);
  if (!m) return null;
  const path = m[1].replace(/^\.\//, "");
  const last = path.split("/").pop() ?? "";
  // A file name with an extension, or a path with folders: not `foo`, `1.2.3`, `a..b`.
  if (!HAS_EXT.test(last) && !path.includes("/")) return null;
  if (/^[\d.]+$/.test(last) || path.includes("..")) return null;
  const line = num(m[2] ?? m[4]);
  const endLine = num(m[3] ?? m[5]);
  return {
    path,
    line,
    endLine: endLine && line && endLine >= line ? endLine : undefined,
  };
}

export function encodeRef(ref: FileRef): string {
  return `${FILE_HREF}${encodeURIComponent(ref.path)}:${ref.line ?? ""}:${ref.endLine ?? ""}`;
}

export function decodeRef(href: string): FileRef | null {
  if (!href.startsWith(FILE_HREF)) return null;
  const [p, l, e] = href.slice(FILE_HREF.length).split(":");
  try {
    return { path: decodeURIComponent(p), line: num(l), endLine: num(e) };
  } catch {
    return null;
  }
}

interface MdNode {
  type: string;
  value?: string;
  url?: string;
  children?: MdNode[];
}

const isExternal = (url: string) =>
  /^[a-z][a-z0-9+.-]*:/i.test(url) ||
  url.startsWith("#") ||
  url.startsWith("//");

/**
 * remark plugin: inline code that is a file reference, and links whose target
 * is a path, become `#file:` links. `:72-75` right after a reference points
 * into the same file. Text inside existing links (Jira keys) is left alone.
 */
export function remarkFileRefs() {
  return () => (tree: MdNode) => {
    let lastPath: string | null = null;
    const walk = (node: MdNode) => {
      if (!node.children) return;
      node.children = node.children.map((child) => {
        if (child.type === "inlineCode" && child.value) {
          const ref = parseFileRef(child.value);
          if (ref) {
            lastPath = ref.path;
            return { type: "link", url: encodeRef(ref), children: [child] };
          }
          const cont = CONT_RE.exec(child.value.trim());
          if (cont && lastPath) {
            return {
              type: "link",
              url: encodeRef({
                path: lastPath,
                line: num(cont[1]),
                endLine: num(cont[2]),
              }),
              children: [child],
            };
          }
          return child;
        }
        if (child.type === "link") {
          if (child.url && !isExternal(child.url)) {
            let url = child.url;
            try {
              url = decodeURI(url);
            } catch {
              /* keep as is */
            }
            const ref = parseFileRef(url);
            if (ref) {
              lastPath = ref.path;
              return { ...child, url: encodeRef(ref) };
            }
          }
          return child;
        }
        walk(child);
        return child;
      });
    };
    walk(tree);
  };
}

// ---------------------------------------------------------------- resolving

const cache = new Map<string, RefResult | undefined>();
const queues = new Map<string, Set<string>>();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | null = null;

const keyOf = (ws: number, sid: string | null, path: string) =>
  `${ws}|${sid ?? ""}|${path}`;

function flush() {
  timer = null;
  const batches = [...queues.entries()];
  queues.clear();
  for (const [scope, paths] of batches) {
    const [ws, sid] = scope.split("|");
    const list = [...paths];
    fsApi
      .stat(Number(ws), sid || null, list)
      .then(
        (res) =>
          list.forEach((p) =>
            cache.set(keyOf(Number(ws), sid || null, p), res[p] ?? null),
          ),
        () =>
          list.forEach((p) => cache.delete(keyOf(Number(ws), sid || null, p))),
      )
      .finally(() => listeners.forEach((l) => l()));
  }
}

/** Where `path` is in the workspace: undefined while checking, null when not found. */
export function useResolvedRef(
  ws: number | null,
  sid: string | null,
  path: string,
): RefResult | undefined {
  const [, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    listeners.add(bump);
    return () => {
      listeners.delete(bump);
    };
  }, []);
  if (ws === null) return null;
  const key = keyOf(ws, sid, path);
  if (!cache.has(key)) {
    cache.set(key, undefined);
    const scope = `${ws}|${sid ?? ""}`;
    if (!queues.has(scope)) queues.set(scope, new Set());
    queues.get(scope)!.add(path);
    timer ??= setTimeout(flush, 40);
  }
  return cache.get(key);
}

/** Forget resolved references (files were created / deleted). */
export function clearRefCache() {
  cache.clear();
  listeners.forEach((l) => l());
}
