import {
  Anchor,
  Badge,
  Button,
  Divider,
  Group,
  Paper,
  Progress,
  Stack,
  Text,
  Title,
} from "@mantine/core";
import {
  IconArrowRight,
  IconCircleCheck,
  IconListCheck,
} from "@tabler/icons-react";
import { Link } from "react-router-dom";
import type { DashboardSummary } from "@/types";
import { compactRelativeTime } from "@/utils/datetime.utils";

const JIRA_BASE_URL = "https://tx-tech.atlassian.net/browse";

const STATUS_COLORS: Record<string, string> = {
  "Development Done": "green",
  "Delivered To PDM": "blue",
  "Dev Change Reviewed": "teal",
  "In Progress": "yellow",
  Backlog: "indigo",
  Open: "gray",
};

interface JiraSummaryCardProps {
  jira: DashboardSummary["jira"];
}

export function JiraSummaryCard({ jira }: JiraSummaryCardProps) {
  const passPct =
    jira.total > 0 ? Math.round((jira.reviewedPassByAI / jira.total) * 100) : 0;

  return (
    <Paper withBorder p="md" radius="md" h="100%">
      <Stack gap="md">
        <Group justify="space-between" align="center">
          <Group gap="xs">
            <IconListCheck size={18} />
            <Title order={4}>Synced Jira Issues</Title>
          </Group>
          <Button
            component={Link}
            to="/issues"
            variant="subtle"
            size="xs"
            rightSection={<IconArrowRight size={14} />}
          >
            View Issues
          </Button>
        </Group>

        <Stack gap={6}>
          <Group justify="space-between">
            <Text size="xs" fw={600} c="dimmed" tt="uppercase">
              AI Review Pass Rate
            </Text>
            <Text size="xs" fw={600}>
              {jira.reviewedPassByAI} / {jira.total} ({passPct}%)
            </Text>
          </Group>
          <Progress value={passPct} color="green" size="sm" radius="xl" />
        </Stack>

        {jira.byStatus.length > 0 && (
          <Stack gap="xs">
            <Text size="xs" fw={600} c="dimmed" tt="uppercase">
              By Status
            </Text>
            <Stack gap={6}>
              {jira.byStatus.map((item) => {
                const pct =
                  jira.total > 0 ? (item.count / jira.total) * 100 : 0;
                const color = STATUS_COLORS[item.status] ?? "gray";
                return (
                  <Stack key={item.status} gap={3}>
                    <Group justify="space-between">
                      <Badge size="xs" variant="light" color={color}>
                        {item.status}
                      </Badge>
                      <Text size="xs" fw={500}>
                        {item.count}
                      </Text>
                    </Group>
                    <Progress value={pct} color={color} size={4} radius="xl" />
                  </Stack>
                );
              })}
            </Stack>
          </Stack>
        )}

        {jira.byGroup.length > 0 && (
          <Stack gap="xs">
            <Text size="xs" fw={600} c="dimmed" tt="uppercase">
              By Group
            </Text>
            <Group gap="xs" wrap="wrap">
              {jira.byGroup.map((grp) => {
                const targetUrl = grp.groupId
                  ? `/issues?tab=synced&group=${encodeURIComponent(grp.groupId)}`
                  : "/issues?tab=synced";
                return (
                  <Button
                    key={grp.groupId || "__unassigned__"}
                    component={Link}
                    to={targetUrl}
                    variant="light"
                    color="gray"
                    size="compact-xs"
                  >
                    {grp.groupName} ({grp.count})
                  </Button>
                );
              })}
            </Group>
          </Stack>
        )}

        <Divider />

        <Stack gap="xs">
          <Text size="xs" fw={600} c="dimmed" tt="uppercase">
            Recently Updated Issues
          </Text>

          {jira.recentIssues.length === 0 ? (
            <Text size="sm" c="dimmed">
              No synced Jira issues yet.
            </Text>
          ) : (
            <Stack gap="xs">
              {jira.recentIssues.map((issue) => (
                <Group
                  key={issue.key}
                  justify="space-between"
                  align="flex-start"
                  wrap="nowrap"
                  gap="xs"
                >
                  <Stack gap={2} style={{ minWidth: 0, flex: 1 }}>
                    <Group gap={6} wrap="nowrap">
                      <Anchor
                        href={`${JIRA_BASE_URL}/${issue.key}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        size="xs"
                        fw={600}
                        style={{ flexShrink: 0 }}
                      >
                        {issue.key}
                      </Anchor>
                      <Text size="xs" lineClamp={1}>
                        {issue.summary}
                      </Text>
                    </Group>
                    <Group gap="xs">
                      <Badge
                        size="xs"
                        variant="light"
                        color={STATUS_COLORS[issue.status] ?? "gray"}
                      >
                        {issue.status}
                      </Badge>
                      <Text size="xs" c="dimmed">
                        {issue.groupName} · {issue.assignee}
                      </Text>
                    </Group>
                  </Stack>

                  <Group gap={6} wrap="nowrap" style={{ flexShrink: 0 }}>
                    {issue.reviewedPassByAI && (
                      <IconCircleCheck
                        size={15}
                        color="var(--mantine-color-green-5)"
                      />
                    )}
                    <Text size="xs" c="dimmed">
                      {issue.updated ? compactRelativeTime(issue.updated) : "–"}
                    </Text>
                  </Group>
                </Group>
              ))}
            </Stack>
          )}
        </Stack>
      </Stack>
    </Paper>
  );
}
