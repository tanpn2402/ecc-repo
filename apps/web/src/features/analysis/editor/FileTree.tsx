import { useEffect, useRef, useState, type MouseEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ActionIcon,
  Loader,
  Menu,
  ScrollArea,
  Text,
  Tooltip,
  UnstyledButton,
} from "@mantine/core";
import {
  IconChevronRight,
  IconCopy,
  IconFile,
  IconFilePlus,
  IconFolder,
  IconFolderOpen,
  IconFolderPlus,
  IconFoldDown,
  IconPencil,
  IconRefresh,
  IconTrash,
} from "@tabler/icons-react";
import { fsApi, type FsEntry } from "./fs-api";
import classes from "../analysis.module.css";

export type TreeAction =
  "newFile" | "newFolder" | "rename" | "delete" | "copyPath" | "copyRelPath";

export const treeKey = (ws: number, sid: string | null, dir: string) => [
  "ws-tree",
  ws,
  sid,
  dir,
];

export const GIT_COLOR: Record<string, string> = {
  M: "var(--mantine-color-yellow-5)",
  A: "var(--mantine-color-green-5)",
  U: "var(--mantine-color-green-5)",
  D: "var(--mantine-color-red-5)",
  R: "var(--mantine-color-blue-4)",
  C: "var(--mantine-color-red-5)",
};

interface Props {
  ws: number;
  sid: string | null;
  expanded: Set<string>;
  activePath: string | null;
  git: Record<string, string>;
  onToggle(path: string): void;
  onOpen(path: string): void;
  onAction(action: TreeAction, entry: FsEntry | null, root: string): void;
  onRefresh(): void;
  onCollapseAll(): void;
}

interface MenuState {
  x: number;
  y: number;
  entry: FsEntry | null;
  root: string;
}

/** Explorer: one query per expanded folder; right click for file actions. */
export function FileTree(props: Props) {
  const roots = useQuery({
    queryKey: ["ws-tree-roots", props.ws, props.sid],
    queryFn: () => fsApi.tree(props.ws, props.sid),
  });
  const [menu, setMenu] = useState<MenuState | null>(null);

  const openMenu = (e: MouseEvent, entry: FsEntry | null, root: string) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, entry, root });
  };

  const list = roots.data?.roots ?? [];
  const single = list.length === 1 ? list[0] : null;
  const firstRoot = list[0] ?? "";

  return (
    <div className={classes.treeView}>
      <div className={classes.treeHeader}>
        <Text size="xs" fw={700} tt="uppercase" c="dimmed" truncate>
          {single ? single.split("/").pop() : "Folders"}
        </Text>
        <div className={classes.treeTools}>
          <Tooltip label="New file" withArrow>
            <ActionIcon
              variant="subtle"
              color="gray"
              size="sm"
              aria-label="New file"
              onClick={() => props.onAction("newFile", null, firstRoot)}
            >
              <IconFilePlus size={14} />
            </ActionIcon>
          </Tooltip>
          <Tooltip label="New folder" withArrow>
            <ActionIcon
              variant="subtle"
              color="gray"
              size="sm"
              aria-label="New folder"
              onClick={() => props.onAction("newFolder", null, firstRoot)}
            >
              <IconFolderPlus size={14} />
            </ActionIcon>
          </Tooltip>
          <Tooltip label="Refresh" withArrow>
            <ActionIcon
              variant="subtle"
              color="gray"
              size="sm"
              aria-label="Refresh"
              onClick={props.onRefresh}
            >
              <IconRefresh size={14} />
            </ActionIcon>
          </Tooltip>
          <Tooltip label="Collapse folders" withArrow>
            <ActionIcon
              variant="subtle"
              color="gray"
              size="sm"
              aria-label="Collapse folders"
              onClick={props.onCollapseAll}
            >
              <IconFoldDown size={14} />
            </ActionIcon>
          </Tooltip>
        </div>
      </div>
      <ScrollArea
        className={classes.treeScroll}
        onContextMenu={(e) => firstRoot && openMenu(e, null, firstRoot)}
      >
        {roots.isLoading && <Loader size="xs" m="sm" />}
        {roots.error && (
          <Text size="xs" c="red" p="sm">
            {(roots.error as Error).message}
          </Text>
        )}
        {single ? (
          <TreeDir
            {...props}
            dir={single}
            root={single}
            depth={0}
            openMenu={openMenu}
          />
        ) : (
          list.map((r) => (
            <TreeRow
              key={r}
              {...props}
              entry={{ name: r, path: r, type: "dir", size: 0, mtime: 0 }}
              root={r}
              depth={0}
              openMenu={openMenu}
            />
          ))
        )}
      </ScrollArea>

      <Menu
        opened={!!menu}
        onChange={(o) => !o && setMenu(null)}
        position="bottom-start"
        withinPortal
        shadow="md"
      >
        <Menu.Target>
          <div
            style={{
              position: "fixed",
              left: menu?.x ?? 0,
              top: menu?.y ?? 0,
              width: 1,
              height: 1,
            }}
          />
        </Menu.Target>
        <Menu.Dropdown>
          {(["newFile", "newFolder"] as const).map((a) => (
            <Menu.Item
              key={a}
              leftSection={
                a === "newFile" ? (
                  <IconFilePlus size={14} />
                ) : (
                  <IconFolderPlus size={14} />
                )
              }
              onClick={() => menu && props.onAction(a, menu.entry, menu.root)}
            >
              {a === "newFile" ? "New file…" : "New folder…"}
            </Menu.Item>
          ))}
          {menu?.entry && menu.entry.path !== menu.root && (
            <>
              <Menu.Divider />
              <Menu.Item
                leftSection={<IconPencil size={14} />}
                onClick={() => props.onAction("rename", menu.entry, menu.root)}
              >
                Rename…
              </Menu.Item>
              <Menu.Item
                color="red"
                leftSection={<IconTrash size={14} />}
                onClick={() => props.onAction("delete", menu.entry, menu.root)}
              >
                Delete
              </Menu.Item>
            </>
          )}
          {menu?.entry && (
            <>
              <Menu.Divider />
              <Menu.Item
                leftSection={<IconCopy size={14} />}
                onClick={() =>
                  props.onAction("copyPath", menu.entry, menu.root)
                }
              >
                Copy path
              </Menu.Item>
              <Menu.Item
                leftSection={<IconCopy size={14} />}
                onClick={() =>
                  props.onAction("copyRelPath", menu.entry, menu.root)
                }
              >
                Copy relative path
              </Menu.Item>
            </>
          )}
        </Menu.Dropdown>
      </Menu>
    </div>
  );
}

type RowProps = Props & {
  root: string;
  depth: number;
  openMenu(e: MouseEvent, entry: FsEntry | null, root: string): void;
};

function TreeDir(props: RowProps & { dir: string }) {
  const q = useQuery({
    queryKey: treeKey(props.ws, props.sid, props.dir),
    queryFn: () => fsApi.tree(props.ws, props.sid, props.dir),
  });
  if (q.isLoading)
    return (
      <div style={{ paddingLeft: 12 + props.depth * 12 }}>
        <Loader size={10} />
      </div>
    );
  if (q.error)
    return (
      <Text size="xs" c="red" style={{ paddingLeft: 12 + props.depth * 12 }}>
        {(q.error as Error).message}
      </Text>
    );
  return (
    <>
      {q.data?.entries.map((e) => (
        <TreeRow key={e.path} {...props} entry={e} />
      ))}
      {q.data?.truncated && (
        <Text
          size="xs"
          c="dimmed"
          style={{ paddingLeft: 12 + props.depth * 12 }}
        >
          (first 2000 entries)
        </Text>
      )}
    </>
  );
}

function TreeRow(props: RowProps & { entry: FsEntry }) {
  const { entry, depth } = props;
  const isDir = entry.type === "dir";
  const open = isDir && props.expanded.has(entry.path);
  const git = props.git[entry.path];
  const active = props.activePath === entry.path;
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: "nearest" });
  }, [active]);
  return (
    <>
      <UnstyledButton
        ref={ref}
        className={classes.treeRow}
        data-active={active || undefined}
        data-ignored={entry.ignored || undefined}
        style={{ paddingLeft: 6 + depth * 12 }}
        onClick={() =>
          isDir ? props.onToggle(entry.path) : props.onOpen(entry.path)
        }
        onContextMenu={(e) => props.openMenu(e, entry, props.root)}
        title={entry.path}
      >
        {isDir ? (
          <IconChevronRight
            size={12}
            className={classes.chevron}
            data-open={open || undefined}
          />
        ) : (
          <span style={{ width: 12, flexShrink: 0 }} />
        )}
        {isDir ? (
          open ? (
            <IconFolderOpen size={14} className={classes.treeIcon} />
          ) : (
            <IconFolder size={14} className={classes.treeIcon} />
          )
        ) : (
          <IconFile size={14} className={classes.treeIcon} />
        )}
        <span
          className={classes.treeName}
          style={git ? { color: GIT_COLOR[git] } : undefined}
        >
          {entry.name}
        </span>
        {git && !isDir && (
          <span className={classes.treeGit} style={{ color: GIT_COLOR[git] }}>
            {git}
          </span>
        )}
      </UnstyledButton>
      {open && <TreeDir {...props} dir={entry.path} depth={depth + 1} />}
    </>
  );
}
