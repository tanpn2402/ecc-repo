import {
  Anchor,
  Badge,
  Button,
  Divider,
  Group,
  Paper,
  SimpleGrid,
  Stack,
  Text,
  Title,
} from "@mantine/core";
import {
  IconArrowRight,
  IconBrain,
  IconSparkles,
} from "@tabler/icons-react";
import { Link } from "react-router-dom";
import type { DashboardSummary } from "@/types";
import { compactRelativeTime } from "@/utils/datetime.utils";
import ReviewStatusBadge from "@/components/badges/ReviewStatusBadge";

interface ReviewAndAnalysisPanelProps {
  mergeRequests: DashboardSummary["mergeRequests"];
  analysis: DashboardSummary["analysis"];
}

export function ReviewAndAnalysisPanel({
  mergeRequests,
  analysis,
}: ReviewAndAnalysisPanelProps) {
  const { reviewVerdicts, recentReviews } = mergeRequests;

  const verdictTiles = [
    { label: "Approved", value: reviewVerdicts.approved, color: "green" },
    {
      label: "Req. Changes",
      value: reviewVerdicts.requestChanges,
      color: "orange",
    },
    { label: "Comment", value: reviewVerdicts.comment, color: "blue" },
    { label: "Running", value: reviewVerdicts.running, color: "cyan" },
    { label: "Failed", value: reviewVerdicts.failed, color: "red" },
    { label: "Unreviewed", value: reviewVerdicts.unreviewed, color: "gray" },
  ];

  return (
    <Stack gap="md" h="100%">
      <Paper withBorder p="md" radius="md">
        <Stack gap="md">
          <Group justify="space-between" align="center">
            <Group gap="xs">
              <IconSparkles size={18} />
              <Title order={4}>MR AI Reviews</Title>
            </Group>
            <Button
              component={Link}
              to="/merge-requests"
              variant="subtle"
              size="xs"
              rightSection={<IconArrowRight size={14} />}
            >
              Merge Requests
            </Button>
          </Group>

          <SimpleGrid cols={{ base: 2, sm: 3 }} spacing="xs">
            {verdictTiles.map((tile) => (
              <Paper key={tile.label} withBorder p="xs" radius="sm">
                <Stack gap={2}>
                  <Text size="xs" c="dimmed">
                    {tile.label}
                  </Text>
                  <Group gap={6} align="center">
                    <Text fw={700} size="md">
                      {tile.value}
                    </Text>
                    <Badge size="xs" variant="dot" color={tile.color}>
                      MRs
                    </Badge>
                  </Group>
                </Stack>
              </Paper>
            ))}
          </SimpleGrid>

          <Divider />

          <Stack gap="xs">
            <Text size="xs" fw={600} c="dimmed" tt="uppercase">
              Recent Review Runs
            </Text>

            {recentReviews.length === 0 ? (
              <Text size="sm" c="dimmed">
                No AI review runs recorded yet.
              </Text>
            ) : (
              <Stack gap="xs">
                {recentReviews.map((run) => (
                  <Group
                    key={run.id}
                    justify="space-between"
                    align="center"
                    wrap="nowrap"
                    gap="xs"
                  >
                    <Stack gap={2} style={{ minWidth: 0, flex: 1 }}>
                      <Group gap={6} wrap="nowrap">
                        <Anchor
                          href={run.gitlabUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          size="xs"
                          fw={600}
                        >
                          {run.gitlabMrIid !== null
                            ? `!${run.gitlabMrIid}`
                            : "MR"}
                        </Anchor>
                        {run.gitlabProject && (
                          <Text size="xs" c="dimmed" lineClamp={1}>
                            {run.gitlabProject}
                          </Text>
                        )}
                        {run.jiraKey && (
                          <Badge size="xs" variant="outline" color="gray">
                            {run.jiraKey}
                          </Badge>
                        )}
                      </Group>
                      <Text size="xs" c="dimmed">
                        by {run.execBy}
                      </Text>
                    </Stack>

                    <div style={{ flexShrink: 0 }}>
                      {run.verdict || run.status === "running" ? (
                        <ReviewStatusBadge
                          status={run.status}
                          verdict={run.verdict}
                          completedAt={run.completedAt || run.createdAt}
                        />
                      ) : (
                        <Badge
                          size="xs"
                          variant="light"
                          color={run.status === "failed" ? "red" : "gray"}
                        >
                          {run.status}
                        </Badge>
                      )}
                    </div>
                  </Group>
                ))}
              </Stack>
            )}
          </Stack>
        </Stack>
      </Paper>

      <Paper withBorder p="md" radius="md" style={{ flex: 1 }}>
        <Stack gap="md">
          <Group justify="space-between" align="center">
            <Group gap="xs">
              <IconBrain size={18} />
              <Title order={4}>Analysis Workspaces & Threads</Title>
            </Group>
            <Button
              component={Link}
              to="/analysis"
              variant="subtle"
              size="xs"
              rightSection={<IconArrowRight size={14} />}
            >
              Open Analysis
            </Button>
          </Group>

          <SimpleGrid cols={3} spacing="xs">
            <Paper withBorder p="xs" radius="sm">
              <Text size="xs" c="dimmed">
                Workspaces
              </Text>
              <Text fw={700} size="md">
                {analysis.workspaceCount}
              </Text>
            </Paper>
            <Paper withBorder p="xs" radius="sm">
              <Text size="xs" c="dimmed">
                Total Turns
              </Text>
              <Text fw={700} size="md">
                {analysis.totalTurns}
              </Text>
            </Paper>
            <Paper withBorder p="xs" radius="sm">
              <Text size="xs" c="dimmed">
                Total Cost
              </Text>
              <Text fw={700} size="md">
                ${analysis.totalCostUsd.toFixed(2)}
              </Text>
            </Paper>
          </SimpleGrid>

          <Divider />

          <Stack gap="xs">
            <Text size="xs" fw={600} c="dimmed" tt="uppercase">
              Recent Threads
            </Text>

            {analysis.recentThreads.length === 0 ? (
              <Text size="sm" c="dimmed">
                No analysis threads yet.
              </Text>
            ) : (
              <Stack gap="xs">
                {analysis.recentThreads.map((thread) => (
                  <Group
                    key={thread.sessionId}
                    justify="space-between"
                    align="flex-start"
                    wrap="nowrap"
                    gap="xs"
                  >
                    <Stack gap={2} style={{ minWidth: 0, flex: 1 }}>
                      <Anchor
                        component={Link}
                        to={`/analysis/${thread.workspaceId}/${thread.sessionId}`}
                        size="xs"
                        fw={600}
                        lineClamp={1}
                      >
                        {thread.title}
                      </Anchor>
                      <Group gap={6}>
                        <Badge size="xs" variant="light" color="grape">
                          {thread.workspaceName}
                        </Badge>
                        <Text size="xs" c="dimmed">
                          {thread.turns} turns · ${thread.costUsd.toFixed(2)}
                        </Text>
                      </Group>
                    </Stack>

                    <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
                      {compactRelativeTime(thread.updatedAt)}
                    </Text>
                  </Group>
                ))}
              </Stack>
            )}
          </Stack>
        </Stack>
      </Paper>
    </Stack>
  );
}
