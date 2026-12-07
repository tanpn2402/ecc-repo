// VS Code-like activity bar (Files, Git) and the resizable side panel it controls.
import {
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { ActionIcon, Indicator, Tooltip } from "@mantine/core";
import { IconFiles, IconGitBranch, type Icon } from "@tabler/icons-react";
import classes from "../analysis.module.css";

export type SideView = "files" | "git";

const VIEW_KEY = "ecc.analysis.sideView";
const WIDTH_KEY = "ecc.analysis.treeWidth";
const WIDTH_DEFAULT = 220;
const WIDTH_MIN = 140;
/** Room the editor keeps when the panel is dragged wide. */
const EDITOR_MIN = 240;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* resets on reload */
  }
}

/** The open view, or null when the panel is hidden; remembered across reloads. */
export function useSideView() {
  const [view, setView] = useState<SideView | null>(() => {
    const v = read(VIEW_KEY);
    // "none" = hidden; nothing stored yet = the explorer
    return v === "git" ? "git" : v === "none" ? null : "files";
  });
  /** Clicking the open view's icon hides the panel, like VS Code. */
  const toggle = (v: SideView) => {
    const next = view === v ? null : v;
    setView(next);
    write(VIEW_KEY, next ?? "none");
  };
  return { view, toggle };
}

const ITEMS: { view: SideView; label: string; icon: Icon }[] = [
  { view: "files", label: "Explorer", icon: IconFiles },
  { view: "git", label: "Source control", icon: IconGitBranch },
];

export function ActivityBar(props: {
  view: SideView | null;
  changes: number;
  onToggle(v: SideView): void;
}) {
  return (
    <div
      className={classes.activityBar}
      role="tablist"
      aria-orientation="vertical"
    >
      {ITEMS.map((it) => {
        const active = props.view === it.view;
        const count = it.view === "git" ? props.changes : 0;
        return (
          <Tooltip
            key={it.view}
            label={
              active
                ? `Hide ${it.label.toLowerCase()}`
                : count
                  ? `${it.label} (${count} changed)`
                  : it.label
            }
            position="right"
            withArrow
          >
            <Indicator
              label={count > 99 ? "99+" : count}
              size={14}
              disabled={!count}
              offset={6}
              color="blue"
            >
              <ActionIcon
                variant="subtle"
                color={active ? "gray.0" : "gray"}
                size="lg"
                className={classes.activityItem}
                data-active={active || undefined}
                role="tab"
                aria-selected={active}
                aria-label={it.label}
                onClick={() => props.onToggle(it.view)}
              >
                <it.icon size={20} stroke={1.5} />
              </ActionIcon>
            </Indicator>
          </Tooltip>
        );
      })}
    </div>
  );
}

/** Panel next to the activity bar: drag its right edge to resize, double click to reset. */
export function SidePanel({ children }: { children: ReactNode }) {
  const [width, setWidth] = useState(() => {
    const v = Number(read(WIDTH_KEY));
    return v >= WIDTH_MIN ? v : WIDTH_DEFAULT;
  });
  const [dragging, setDragging] = useState(false);
  const paneRef = useRef<HTMLDivElement>(null);
  const lastDown = useRef(0);

  const start = (e: ReactPointerEvent) => {
    e.preventDefault();
    // a double click: detected here, as each press would otherwise start a drag
    const now = Date.now();
    if (now - lastDown.current < 350) {
      lastDown.current = 0;
      setWidth(WIDTH_DEFAULT);
      write(WIDTH_KEY, String(WIDTH_DEFAULT));
      return;
    }
    lastDown.current = now;
    const startX = e.clientX;
    const startW = paneRef.current?.offsetWidth ?? width;
    const parentW = paneRef.current?.parentElement?.offsetWidth ?? 0;
    const max = Math.max(WIDTH_MIN, parentW - EDITOR_MIN);
    let w = startW;
    const move = (ev: PointerEvent) => {
      w = Math.round(
        Math.min(max, Math.max(WIDTH_MIN, startW + ev.clientX - startX)),
      );
      setWidth(w);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      setDragging(false);
      write(WIDTH_KEY, String(w));
    };
    setDragging(true);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <div
      ref={paneRef}
      className={classes.treePane}
      style={{ "--tree-w": `${width}px` } as CSSProperties}
    >
      <div
        className={classes.treeResizer}
        data-dragging={dragging || undefined}
        onPointerDown={start}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize panel (double click to reset)"
        title="Drag to resize, double click to reset"
      />
      {children}
    </div>
  );
}
