// "View diff" of an Edit / MultiEdit tool call: old_string -> new_string.
// Lazy chunk (Monaco).
import { SafeDiffEditor } from "./SafeDiffEditor";
import { Modal, Text, useComputedColorScheme } from "@mantine/core";
import { monaco } from "./monaco-setup";

export interface EditDiff {
  path: string;
  edits: Array<{ old: string; new: string }>;
}

export default function EditDiffModal(props: {
  diff: EditDiff | null;
  onClose(): void;
}) {
  const scheme = useComputedColorScheme("dark");
  const d = props.diff;
  const sep = "\n\n⋯\n\n";
  const lang = d
    ? monaco.languages
        .getLanguages()
        .find((l) =>
          l.extensions?.some((e) => d.path.toLowerCase().endsWith(e)),
        )?.id
    : undefined;
  return (
    <Modal
      opened={!!d}
      onClose={props.onClose}
      size="90%"
      title={
        <Text size="sm" ff="monospace">
          {d?.path}
        </Text>
      }
    >
      {d && (
        <div style={{ height: "70vh" }}>
          <SafeDiffEditor
            theme={scheme === "dark" ? "vs-dark" : "vs"}
            original={d.edits.map((e) => e.old).join(sep)}
            modified={d.edits.map((e) => e.new).join(sep)}
            language={lang}
            options={{
              readOnly: true,
              renderSideBySide: true,
              minimap: { enabled: false },
              scrollBeyondLastLine: false,
            }}
          />
        </div>
      )}
    </Modal>
  );
}
