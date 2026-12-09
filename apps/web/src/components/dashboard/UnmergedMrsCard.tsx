import {
  Anchor,
  Badge,
  Button,
  Code,
  Group,
  Paper,
  ScrollArea,
  SegmentedControl,
  Stack,
  Table,
  Text,
  Title,
  Tooltip,
} from "@mantine/core";
import {
  IconArrowRight,
  IconCircleCheck,
  IconExternalLink,
  IconGitMerge,
  IconMenuDeep,
  IconPlayerPlay,
} from "@tabler/icons-react";
import { Link } from "react-router-dom";
import type { DashboardUnmergedMr, MyMrRole } from "@/types";
import { compactRelativeTime } from "@/utils/datetime.utils";
import ReviewStatusBadge from "@/components/badges/ReviewStatusBadge";

const JIRA_BASE_URL = "https://tx-tech.atlassian.net/browse";

export type UnmergedFilterMode = "all" | "mine";

interface UnmergedMrsCardProps {
  mrs: DashboardUnmergedMr[];
  assignedToMeCount: number;
  currentUserId: number | null;
  filter: UnmergedFilterMode;
  onFilterChange: (value: UnmergedFilterMode) => void;
  onOpenDetail: (mr: DashboardUnmergedMr) => void;
  onOpenReview: (mr: DashboardUnmergedMr) => void;
}

function PriorityRoleBadge({ role }: { role: MyMrRole }) {
  if (role === "both") {
    return (
      <Badge color="orange" variant="filled" size="sm">
        Assignee & Reviewer
      </Badge>
    );
  }
  if (role === "assignee") {
    return (
      <Badge color="orange" variant="filled" size="sm">
        Assignee
      </Badge>
    );
  }
  if (role === "reviewer") {
    return (
      <Badge color="yellow" variant="light" size="sm">
        Reviewer
      </Badge>
    );
  }
  return (
    <Badge color="gray" variant="outline" size="sm">
      Other
    </Badge>
  );
}

function formatPeopleList(people: Array<{ id: number; name: string }>): string {
  if (!people.length) return "–";
  if (people.length <= 2) return people.map((p) => p.name).join(", ");
  return `${people[0].name}, ${people[1].name} +${people.length - 2}`;
}

export function UnmergedMrsCard({
  mrs,
  assignedToMeCount,
  currentUserId,
  filter,
  onFilterChange,
  onOpenDetail,
  onOpenReview,
}: UnmergedMrsCardProps) {
  const visibleMrs =
    filter === "mine" ? mrs.filter((mr) => mr.assignedToMe) : mrs;

  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap="md">
        <Group justify="space-between" align="center" wrap="wrap" gap="sm">
          <Group gap="xs" align="center">
            <IconGitMerge size={20} />
            <Title order={4}>Unmerged Merge Requests</Title>
            <Badge variant="light" color="blue" size="sm">
              {mrs.length} open
            </Badge>
            {currentUserId !== null && (
              <Badge
                variant={assignedToMeCount > 0 ? "filled" : "light"}
                color={assignedToMeCount > 0 ? "orange" : "gray"}
                size="sm"
              >
                {assignedToMeCount} assigned to me
              </Badge>
            )}
          </Group>

          <Group gap="sm" wrap="wrap">
            <SegmentedControl
              size="xs"
              value={filter}
              onChange={(v) => onFilterChange(v as UnmergedFilterMode)}
              data={[
                { label: `All Open (${mrs.length})`, value: "all" },
                {
                  label: `Assigned to Me (${assignedToMeCount})`,
                  value: "mine",
                },
              ]}
            />

            <Button
              component={Link}
              to="/merge-requests"
              variant="subtle"
              size="xs"
              rightSection={<IconArrowRight size={14} />}
            >
              All MRs
            </Button>
          </Group>
        </Group>

        {visibleMrs.length === 0 ? (
          <Group
            justify="center"
            py="xl"
            gap="xs"
            c="dimmed"
            style={{
              border: "1px dashed var(--mantine-color-default-border)",
              borderRadius: "var(--mantine-radius-md)",
            }}
          >
            <IconCircleCheck size={18} />
            <Text size="sm">
              {filter === "mine"
                ? currentUserId === null
                  ? "Configure GITLAB_CURRENT_USER_ID in apps/backend/.env to track MRs assigned to you."
                  : "No unmerged MRs currently assigned to you."
                : "No open unmerged MRs found."}
            </Text>
          </Group>
        ) : (
          <ScrollArea>
            <Table verticalSpacing="xs" horizontalSpacing="sm" highlightOnHover>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th style={{ width: 155 }}>Priority</Table.Th>
                  <Table.Th style={{ minWidth: 280 }}>Merge Request</Table.Th>
                  <Table.Th style={{ width: 115 }}>Jira</Table.Th>
                  <Table.Th style={{ width: 170 }}>Author / Assignees</Table.Th>
                  <Table.Th style={{ width: 200 }}>AI Review</Table.Th>
                  <Table.Th style={{ width: 105 }}>Updated</Table.Th>
                  <Table.Th style={{ width: 175 }}>Action</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {visibleMrs.map((mr) => {
                  const isPriority = mr.assignedToMe;
                  const timestamp = mr.updatedAt || mr.createdAt;
                  return (
                    <Table.Tr
                      key={mr.mrId}
                      style={
                        isPriority
                          ? {
                              backgroundColor: "rgba(253, 126, 20, 0.08)",
                              boxShadow:
                                "inset 3px 0 0 var(--mantine-color-orange-6)",
                            }
                          : undefined
                      }
                    >
                      <Table.Td>
                        <PriorityRoleBadge role={mr.myRole} />
                      </Table.Td>

                      <Table.Td>
                        <Stack gap={2}>
                          <Group gap={6} wrap="nowrap">
                            <Anchor
                              href={mr.gitlabUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              size="sm"
                              fw={600}
                              style={{ flexShrink: 0 }}
                            >
                              !{mr.gitlabMrIid}
                            </Anchor>
                            <Tooltip
                              label={mr.title || mr.jiraTitle || mr.gitlabUrl}
                              multiline
                              maw={420}
                            >
                              <Text size="sm" lineClamp={1}>
                                {mr.title || mr.jiraTitle || "(Untitled MR)"}
                              </Text>
                            </Tooltip>
                            <Anchor
                              href={mr.gitlabUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              c="dimmed"
                              style={{ display: "inline-flex", flexShrink: 0 }}
                              aria-label={`Open MR !${mr.gitlabMrIid} in GitLab`}
                            >
                              <IconExternalLink size={13} />
                            </Anchor>
                          </Group>

                          <Group gap={6} wrap="wrap">
                            <Code fz={11}>{mr.gitlabProject}</Code>
                            {mr.targetBranch && (
                              <Text size="xs" c="dimmed">
                                → {mr.targetBranch}
                              </Text>
                            )}
                            {mr.source === "gitlab_live" && (
                              <Badge size="xs" variant="dot" color="cyan">
                                GitLab Live
                              </Badge>
                            )}
                          </Group>
                        </Stack>
                      </Table.Td>

                      <Table.Td>
                        {mr.jiraKey ? (
                          <Tooltip
                            label={mr.jiraTitle || mr.jiraKey}
                            disabled={!mr.jiraTitle}
                            multiline
                            maw={320}
                          >
                            <Anchor
                              href={`${JIRA_BASE_URL}/${mr.jiraKey}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              size="xs"
                              fw={500}
                            >
                              {mr.jiraKey}
                            </Anchor>
                          </Tooltip>
                        ) : (
                          <Text size="xs" c="dimmed">
                            –
                          </Text>
                        )}
                      </Table.Td>

                      <Table.Td>
                        <Stack gap={2}>
                          <Text size="xs" fw={500} lineClamp={1}>
                            {mr.author || "Unknown"}
                          </Text>
                          {mr.assignees.length > 0 && (
                            <Text size="xs" c="dimmed" lineClamp={1}>
                              A: {formatPeopleList(mr.assignees)}
                            </Text>
                          )}
                          {mr.reviewers.length > 0 && (
                            <Text size="xs" c="dimmed" lineClamp={1}>
                              R: {formatPeopleList(mr.reviewers)}
                            </Text>
                          )}
                        </Stack>
                      </Table.Td>

                      <Table.Td>
                        {mr.reviewStatus ? (
                          <ReviewStatusBadge
                            status={mr.reviewStatus}
                            verdict={mr.reviewVerdict}
                            completedAt={mr.reviewCompletedAt}
                          />
                        ) : (
                          <Text size="xs" c="dimmed">
                            Not reviewed
                          </Text>
                        )}
                      </Table.Td>

                      <Table.Td>
                        <Text size="xs" c="dimmed">
                          {timestamp ? compactRelativeTime(timestamp) : "–"}
                        </Text>
                      </Table.Td>

                      <Table.Td>
                        <Group gap="xs" wrap="nowrap">
                          <Button
                            size="compact-xs"
                            variant="default"
                            leftSection={<IconMenuDeep size={14} />}
                            onClick={() => onOpenDetail(mr)}
                          >
                            Detail
                          </Button>
                          <Button
                            size="compact-xs"
                            variant="default"
                            leftSection={<IconPlayerPlay size={14} />}
                            onClick={() => onOpenReview(mr)}
                          >
                            Review
                          </Button>
                        </Group>
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          </ScrollArea>
        )}
      </Stack>
    </Paper>
  );
}
