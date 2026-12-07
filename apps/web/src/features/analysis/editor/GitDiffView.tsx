// HEAD on the left, the file's live buffer on the right (editable, Ctrl+S
// saves): the view a file opens in from the Changes list.
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Center, Group, Loader, SegmentedControl, Text } from "@mantine/core";
import { monaco } from "./monaco-setup";
import { fsApi } from "./fs-api";
import classes from "../analysis.module.css";

export function GitDiffView(props: {
  ws: number;
  sid: string | null;
  path: string;
  /** The tab's model: the right side edits it directly. */
  model: monaco.editor.ITextModel;
  theme: string;
  onSave(): void;
  /** The buffer changed (dirty tracking). */
  onChange(): void;
}) {
  const head = useQuery({
    queryKey: ["ws-git-head", props.ws, props.sid, props.path],
    queryFn: () => fsApi.gitHead(props.ws, props.sid, props.path),
    staleTime: 10_000,
  });
  const [sideBySide, setSideBySide] = useState(true);
  const host = useRef<HTMLDivElement>(null);
  const onSave = useRef(props.onSave);
  onSave.current = props.onSave;
  const onChange = useRef(props.onChange);
  onChange.current = props.onChange;
  useEffect(() => {
    const sub = props.model.onDidChangeContent(() => onChange.current());
    return () => sub.dispose();
  }, [props.model]);

  const ready = head.data && !head.data.binary && !head.data.tooLarge;
  const original = ready ? head.data!.content : null;

  useEffect(() => {
    if (original === null || !host.current) return;
    const ed = monaco.editor.createDiffEditor(host.current, {
      theme: props.theme,
      automaticLayout: true,
      renderSideBySide: sideBySide,
      useInlineViewWhenSpaceIsLimited: false,
      originalEditable: false,
      fontSize: 13,
      scrollBeyondLastLine: false,
      minimap: { enabled: false },
      renderOverviewRuler: true,
    });
    const left = monaco.editor.createModel(
      original,
      props.model.getLanguageId(),
    );
    ed.setModel({ original: left, modified: props.model });
    ed.getModifiedEditor().addCommand(
      monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS,
      () => onSave.current(),
    );
    // Jump to the first change once the diff is computed.
    const once = ed.onDidUpdateDiff(() => {
      once.dispose();
      const first = ed.getLineChanges()?.[0];
      if (first)
        ed.revealLineInCenter(
          Math.max(
            1,
            first.modifiedStartLineNumber || first.originalStartLineNumber,
          ),
        );
    });
    return () => {
      once.dispose();
      // The right model belongs to the tab: detach it before the editor goes.
      ed.setModel(null);
      ed.dispose();
      left.dispose();
    };
  }, [original, props.model, props.theme, sideBySide]);

  if (head.isLoading) {
    return (
      <Center h="100%">
        <Loader size="sm" />
      </Center>
    );
  }
  if (head.error || !head.data) {
    return (
      <Center h="100%">
        <Text size="sm" c="red">
          {(head.error as Error)?.message ?? "Cannot read HEAD"}
        </Text>
      </Center>
    );
  }
  if (!ready) {
    return (
      <Center h="100%">
        <Text size="sm" c="dimmed">
          {head.data.binary
            ? "Binary file: no diff."
            : "The HEAD version is larger than 2 MB: no diff."}
        </Text>
      </Center>
    );
  }

  return (
    <div className={classes.diffWrap}>
      <Group
        className={classes.diffHeads}
        justify="space-between"
        wrap="nowrap"
      >
        <Text size="xs" c="dimmed" truncate>
          {head.data.inHead ? (
            <>
              <span className={classes.diffDisk}>HEAD</span> ↔{" "}
              <span className={classes.diffMine}>working tree</span> (editable)
            </>
          ) : (
            "New file: not in HEAD"
          )}
        </Text>
        <SegmentedControl
          size="xs"
          value={sideBySide ? "split" : "inline"}
          onChange={(v) => setSideBySide(v === "split")}
          data={[
            { value: "split", label: "Side by side" },
            { value: "inline", label: "Inline" },
          ]}
        />
      </Group>
      <div ref={host} style={{ flex: 1, minHeight: 0 }} />
    </div>
  );
}
