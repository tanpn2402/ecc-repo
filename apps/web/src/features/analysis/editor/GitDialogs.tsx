// Commit and checkout dialogs of the Changes view.
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Alert,
  Badge,
  Button,
  Group,
  Kbd,
  Loader,
  Modal,
  ScrollArea,
  Stack,
  Text,
  Textarea,
  TextInput,
  UnstyledButton,
} from "@mantine/core";
import {
  IconCheck,
  IconCloud,
  IconGitBranch,
  IconPlus,
} from "@tabler/icons-react";
import { fsApi, type GitRepoState } from "./fs-api";
import classes from "../analysis.module.css";

const headLabel = (r: GitRepoState) =>
  r.branch ?? (r.detached ? `detached at ${r.detached}` : "no branch");

/** Commit message; with nothing staged, every change is staged and committed. */
export function CommitDialog(props: {
  repo: GitRepoState | null;
  onClose(): void;
  onCommit(message: string, all: boolean, andPush: boolean): Promise<unknown>;
}) {
  return (
    <Modal
      opened={!!props.repo}
      onClose={props.onClose}
      title={
        props.repo
          ? `Commit to ${props.repo.name} (${headLabel(props.repo)})`
          : ""
      }
      size="lg"
    >
      {props.repo && <CommitForm {...props} repo={props.repo} />}
    </Modal>
  );
}

function CommitForm(props: {
  repo: GitRepoState;
  onClose(): void;
  onCommit(message: string, all: boolean, andPush: boolean): Promise<unknown>;
}) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState<"commit" | "push" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const staged = props.repo.staged.length;
  const all = staged === 0;
  const total = new Set(props.repo.changes.map((c) => c.path)).size;
  const canCommit = !!message.trim() && (staged > 0 || total > 0);

  const submit = async (andPush: boolean) => {
    if (!canCommit || busy) return;
    setBusy(andPush ? "push" : "commit");
    setError(null);
    try {
      await props.onCommit(message, all, andPush);
      props.onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Stack gap="sm">
      <Textarea
        data-autofocus
        autosize
        minRows={4}
        maxRows={14}
        placeholder="Message (first line = summary)"
        value={message}
        onChange={(e) => setMessage(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void submit(false);
          }
        }}
        styles={{
          input: { fontFamily: "var(--mantine-font-family-monospace)" },
        }}
      />
      <Text size="xs" c={all ? "yellow" : "dimmed"}>
        {all
          ? `Nothing is staged: all ${total} changed file(s) will be staged and committed.`
          : `${staged} staged file(s) will be committed${total ? `; ${total} unstaged change(s) stay out` : ""}.`}
      </Text>
      {error && (
        <Alert color="red" p="xs">
          <Text size="xs" style={{ whiteSpace: "pre-wrap" }}>
            {error}
          </Text>
        </Alert>
      )}
      <Group justify="space-between">
        <Text size="xs" c="dimmed">
          <Kbd size="xs">Ctrl</Kbd> + <Kbd size="xs">Enter</Kbd> to commit
        </Text>
        <Group gap="xs">
          <Button variant="default" onClick={props.onClose} disabled={!!busy}>
            Cancel
          </Button>
          <Button
            variant="light"
            disabled={!canCommit || (!!busy && busy !== "push")}
            loading={busy === "push"}
            onClick={() => void submit(true)}
          >
            Commit & Push
          </Button>
          <Button
            leftSection={<IconCheck size={14} />}
            disabled={!canCommit || (!!busy && busy !== "commit")}
            loading={busy === "commit"}
            onClick={() => void submit(false)}
          >
            Commit
          </Button>
        </Group>
      </Group>
    </Stack>
  );
}

/** Pick a local or remote branch, or type a new name to create it from HEAD. */
export function CheckoutDialog(props: {
  ws: number;
  sid: string | null;
  repo: GitRepoState | null;
  onClose(): void;
  onCheckout(branch: string, create: boolean): Promise<unknown>;
}) {
  return (
    <Modal
      opened={!!props.repo}
      onClose={props.onClose}
      title={props.repo ? `Checkout in ${props.repo.name}` : ""}
      size="md"
    >
      {props.repo && <CheckoutForm {...props} repo={props.repo} />}
    </Modal>
  );
}

function CheckoutForm(props: {
  ws: number;
  sid: string | null;
  repo: GitRepoState;
  onClose(): void;
  onCheckout(branch: string, create: boolean): Promise<unknown>;
}) {
  const q = useQuery({
    queryKey: ["ws-git", props.ws, props.sid, "branches", props.repo.root],
    queryFn: () => fsApi.gitBranches(props.ws, props.sid, props.repo.root),
  });
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const filter = text.trim().toLowerCase();
  const local = useMemo(
    () => (q.data?.local ?? []).filter((b) => b.toLowerCase().includes(filter)),
    [q.data, filter],
  );
  const remote = useMemo(
    () =>
      (q.data?.remote ?? []).filter((b) => b.toLowerCase().includes(filter)),
    [q.data, filter],
  );
  const name = text.trim();
  const canCreate =
    !!name &&
    !(q.data?.local ?? []).includes(name) &&
    !(q.data?.remote ?? []).includes(name);
  const dirty = props.repo.staged.length + props.repo.changes.length > 0;

  const go = async (branch: string, create: boolean) => {
    setBusy(branch);
    setError(null);
    try {
      await props.onCheckout(branch, create);
      props.onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const item = (b: string, remoteRef: boolean) => {
    const current = !remoteRef && b === q.data?.current;
    return (
      <UnstyledButton
        key={(remoteRef ? "r:" : "l:") + b}
        className={classes.branchItem}
        data-current={current || undefined}
        disabled={current || !!busy}
        onClick={() => void go(b, false)}
      >
        {remoteRef ? <IconCloud size={14} /> : <IconGitBranch size={14} />}
        <Text size="sm" ff="monospace" truncate style={{ flex: 1 }}>
          {b}
        </Text>
        {current && (
          <Badge size="xs" variant="light">
            current
          </Badge>
        )}
        {busy === b && <Loader size={12} />}
      </UnstyledButton>
    );
  };

  return (
    <Stack gap="xs">
      <TextInput
        data-autofocus
        placeholder="Filter, or type a new branch name"
        value={text}
        onChange={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          if (local.length + remote.length === 1)
            void go(local[0] ?? remote[0], false);
          else if (canCreate) void go(name, true);
        }}
      />
      {dirty && (
        <Text size="xs" c="dimmed">
          Uncommitted changes are carried over; git refuses the checkout if they
          would be overwritten.
        </Text>
      )}
      {error && (
        <Alert color="red" p="xs">
          <Text size="xs" style={{ whiteSpace: "pre-wrap" }}>
            {error}
          </Text>
        </Alert>
      )}
      <ScrollArea.Autosize mah={360} type="auto">
        {canCreate && (
          <UnstyledButton
            className={classes.branchItem}
            disabled={!!busy}
            onClick={() => void go(name, true)}
          >
            <IconPlus size={14} />
            <Text size="sm" truncate style={{ flex: 1 }}>
              Create branch <b>{name}</b> from {q.data?.current ?? "HEAD"}
            </Text>
            {busy === name && <Loader size={12} />}
          </UnstyledButton>
        )}
        {q.isLoading && <Loader size="xs" m="sm" />}
        {q.error && (
          <Text size="xs" c="red" p="xs">
            {(q.error as Error).message}
          </Text>
        )}
        {local.length > 0 && (
          <Text size="xs" fw={700} c="dimmed" tt="uppercase" px={8} pt={6}>
            Local
          </Text>
        )}
        {local.map((b) => item(b, false))}
        {remote.length > 0 && (
          <Text size="xs" fw={700} c="dimmed" tt="uppercase" px={8} pt={6}>
            Remote
          </Text>
        )}
        {remote.map((b) => item(b, true))}
        {q.data && !local.length && !remote.length && !canCreate && (
          <Text size="xs" c="dimmed" p="xs">
            No branch matches.
          </Text>
        )}
      </ScrollArea.Autosize>
    </Stack>
  );
}
