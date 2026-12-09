import {
  Badge,
  Group,
  Paper,
  SimpleGrid,
  Stack,
  Text,
  ThemeIcon,
} from "@mantine/core";
import {
  IconBrain,
  IconGitMerge,
  IconListCheck,
  IconUserExclamation,
} from "@tabler/icons-react";
import { useNavigate } from "react-router-dom";
import type { DashboardSummary } from "@/types";

interface DashboardKpiCardsProps {
  summary: DashboardSummary;
  onSelectAssignedToMe: () => void;
}

export function DashboardKpiCards({
  summary,
  onSelectAssignedToMe,
}: DashboardKpiCardsProps) {
  const navigate = useNavigate();

  const { jira, mergeRequests, analysis, currentUserId } = summary;
  const aiPassPct =
    jira.total > 0 ? Math.round((jira.reviewedPassByAI / jira.total) * 100) : 0;
  const hasMyPending = mergeRequests.counts.assignedToMe > 0;

  return (
    <SimpleGrid cols={{ base: 1, sm: 2, lg: 4 }} spacing="md">
      <Paper
        withBorder
        p="md"
        radius="md"
        onClick={onSelectAssignedToMe}
        style={{
          cursor: "pointer",
          borderColor: hasMyPending
            ? "var(--mantine-color-orange-6)"
            : undefined,
        }}
      >
        <Stack gap="xs">
          <Group justify="space-between" wrap="nowrap">
            <Text size="xs" tt="uppercase" fw={700} c="dimmed">
              Assigned to Me (Unmerged)
            </Text>
            <ThemeIcon
              variant="light"
              color={hasMyPending ? "orange" : "gray"}
              size="md"
              radius="md"
            >
              <IconUserExclamation size={18} />
            </ThemeIcon>
          </Group>

          <Group align="baseline" gap="xs">
            <Text size="xl" fw={700} lh={1}>
              {currentUserId === null
                ? "–"
                : mergeRequests.counts.assignedToMe}
            </Text>
            {hasMyPending && (
              <Badge size="xs" color="orange" variant="filled">
                Priority
              </Badge>
            )}
          </Group>

          <Text size="xs" c="dimmed">
            {currentUserId === null
              ? "Set GITLAB_CURRENT_USER_ID in .env"
              : `GitLab user #${currentUserId} · click to filter`}
          </Text>
        </Stack>
      </Paper>

      <Paper
        withBorder
        p="md"
        radius="md"
        onClick={() => navigate("/merge-requests")}
        style={{ cursor: "pointer" }}
      >
        <Stack gap="xs">
          <Group justify="space-between" wrap="nowrap">
            <Text size="xs" tt="uppercase" fw={700} c="dimmed">
              Open Unmerged MRs
            </Text>
            <ThemeIcon variant="light" color="blue" size="md" radius="md">
              <IconGitMerge size={18} />
            </ThemeIcon>
          </Group>

          <Text size="xl" fw={700} lh={1}>
            {mergeRequests.counts.open}
          </Text>

          <Text size="xs" c="dimmed">
            {mergeRequests.counts.merged} merged ·{" "}
            {mergeRequests.counts.totalTracked} tracked
          </Text>
        </Stack>
      </Paper>

      <Paper
        withBorder
        p="md"
        radius="md"
        onClick={() => navigate("/issues")}
        style={{ cursor: "pointer" }}
      >
        <Stack gap="xs">
          <Group justify="space-between" wrap="nowrap">
            <Text size="xs" tt="uppercase" fw={700} c="dimmed">
              Synced Jira Issues
            </Text>
            <ThemeIcon variant="light" color="green" size="md" radius="md">
              <IconListCheck size={18} />
            </ThemeIcon>
          </Group>

          <Group align="baseline" gap="xs">
            <Text size="xl" fw={700} lh={1}>
              {jira.total}
            </Text>
            <Badge size="xs" variant="light" color="green">
              {aiPassPct}% AI Pass
            </Badge>
          </Group>

          <Text size="xs" c="dimmed">
            {jira.reviewedPassByAI} of {jira.total} passed AI review
          </Text>
        </Stack>
      </Paper>

      <Paper
        withBorder
        p="md"
        radius="md"
        onClick={() => navigate("/analysis")}
        style={{ cursor: "pointer" }}
      >
        <Stack gap="xs">
          <Group justify="space-between" wrap="nowrap">
            <Text size="xs" tt="uppercase" fw={700} c="dimmed">
              Analysis Activity
            </Text>
            <ThemeIcon variant="light" color="grape" size="md" radius="md">
              <IconBrain size={18} />
            </ThemeIcon>
          </Group>

          <Group align="baseline" gap="xs">
            <Text size="xl" fw={700} lh={1}>
              {analysis.threadCount}
            </Text>
            <Text size="xs" c="dimmed">
              threads
            </Text>
          </Group>

          <Text size="xs" c="dimmed">
            {analysis.workspaceCount} workspaces · {analysis.totalTurns} turns ·{" "}
            ${analysis.totalCostUsd.toFixed(2)}
          </Text>
        </Stack>
      </Paper>
    </SimpleGrid>
  );
}
