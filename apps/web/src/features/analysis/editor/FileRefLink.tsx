import type { ReactNode } from "react";
import { Tooltip } from "@mantine/core";
import { relPath, useMaybeThreadActions } from "../thread-context";
import { useResolvedRef, type FileRef } from "./file-refs";
import classes from "../analysis.module.css";

function lines(ref: FileRef): string {
  if (!ref.line) return "";
  return ref.endLine && ref.endLine !== ref.line
    ? ` · lines ${ref.line}–${ref.endLine}`
    : ` · line ${ref.line}`;
}

/**
 * A code reference in the chat. Shown as a link only once the backend found
 * the file in the workspace (by path, else by file name in the repository);
 * otherwise the original inline code is rendered unchanged.
 */
export function FileRefLink({
  fileRef,
  children,
}: {
  fileRef: FileRef;
  children: ReactNode;
}) {
  const actions = useMaybeThreadActions();
  const found = useResolvedRef(
    actions?.workspaceId ?? null,
    actions?.sid ?? null,
    fileRef.path,
  );
  if (!actions || !found || found.type !== "file") return <>{children}</>;
  const label =
    `Open ${relPath(found.path, actions.cwd)}${lines(fileRef)}` +
    (found.matches && found.matches > 1
      ? ` (${found.matches} files have this name, showing the first)`
      : "");
  return (
    <Tooltip label={label} withArrow openDelay={300} maw={520} multiline>
      <a
        href={`#${encodeURIComponent(found.path)}`}
        className={classes.fileRef}
        onClick={(e) => {
          e.preventDefault();
          actions.openFile({
            path: found.path,
            line: fileRef.line,
            endLine: fileRef.endLine,
          });
        }}
      >
        {children}
      </a>
    </Tooltip>
  );
}
