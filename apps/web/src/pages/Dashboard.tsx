import { useMemo, useRef, useState } from "react";
import {
  Alert,
  Button,
  SimpleGrid,
  Skeleton,
  Stack,
  Text,
} from "@mantine/core";
import {
  IconAlertTriangle,
  IconInfoCircle,
  IconRefresh,
} from "@tabler/icons-react";
import { PageContent } from "@/components/page-content/PageContent";
import { PageHeader } from "@/components/page-header/PageHeader";
import { MRDetailDrawer } from "@/components/mr-table/MRDetailDrawer";
import { MRReviewDialog } from "@/components/mr-table/MRReviewDialog";
import { DashboardKpiCards } from "@/components/dashboard/DashboardKpiCards";
import {
  UnmergedMrsCard,
  type UnmergedFilterMode,
} from "@/components/dashboard/UnmergedMrsCard";
import { JiraSummaryCard } from "@/components/dashboard/JiraSummaryCard";
import { ReviewAndAnalysisPanel } from "@/components/dashboard/ReviewAndAnalysisPanel";
import { useDashboardSummary } from "@/hooks/use-dashboard";
import { compactRelativeTime } from "@/utils/datetime.utils";

export function Dashboard() {
  const { data, isLoading, isFetching, error, refetch } = useDashboardSummary();
  const [unmergedFilter, setUnmergedFilter] =
    useState<UnmergedFilterMode>("all");
  const [detailMrId, setDetailMrId] = useState<string | null>(null);
  const [reviewMrId, setReviewMrId] = useState<string | null>(null);
  const unmergedRef = useRef<HTMLDivElement | null>(null);

  const unmergedMrs = data?.mergeRequests.unmerged ?? [];

  const detailMr = useMemo(
    () => unmergedMrs.find((mr) => mr.mrId === detailMrId) ?? null,
    [unmergedMrs, detailMrId],
  );

  const reviewMr = useMemo(
    () => unmergedMrs.find((mr) => mr.mrId === reviewMrId) ?? null,
    [unmergedMrs, reviewMrId],
  );

  const handleSelectAssignedToMe = () => {
    setUnmergedFilter("mine");
    unmergedRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div>
      <PageHeader
        title="Dashboard"
        actions={[
          data?.generatedAt ? (
            <Text key="updated" size="xs" c="dimmed">
              Updated {compactRelativeTime(data.generatedAt)}
            </Text>
          ) : null,
          <Button
            key="refresh"
            size="xs"
            variant="default"
            leftSection={<IconRefresh size={14} />}
            loading={isFetching}
            onClick={() => void refetch()}
          >
            Refresh
          </Button>,
        ].filter(Boolean)}
      />

      <PageContent>
        <Stack gap="md">
          {error && (
            <Alert
              color="red"
              icon={<IconAlertTriangle size={16} />}
              title="Failed to load dashboard"
            >
              <Stack gap="xs">
                <Text size="sm">{error.message}</Text>
                <div>
                  <Button
                    size="xs"
                    variant="light"
                    color="red"
                    onClick={() => void refetch()}
                  >
                    Retry
                  </Button>
                </div>
              </Stack>
            </Alert>
          )}

          {isLoading && !data && (
            <Stack gap="md">
              <SimpleGrid cols={{ base: 1, sm: 2, lg: 4 }} spacing="md">
                {Array.from({ length: 4 }).map((_, idx) => (
                  <Skeleton key={idx} height={116} radius="md" />
                ))}
              </SimpleGrid>
              <Skeleton height={280} radius="md" />
              <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="md">
                <Skeleton height={340} radius="md" />
                <Skeleton height={340} radius="md" />
              </SimpleGrid>
            </Stack>
          )}

          {data && (
            <>
              {data.currentUserId === null && (
                <Alert
                  color="blue"
                  variant="light"
                  icon={<IconInfoCircle size={16} />}
                  title="Prioritize MRs assigned to you"
                >
                  Set <code>GITLAB_CURRENT_USER_ID</code> in{" "}
                  <code>apps/backend/.env</code> to your numeric GitLab user ID
                  to fetch live open MRs assigned to you and pin them to the top
                  of Unmerged Merge Requests.
                </Alert>
              )}

              {data.warnings.length > 0 && (
                <Alert
                  color="yellow"
                  variant="light"
                  icon={<IconAlertTriangle size={16} />}
                  title="Partial live data unavailable"
                >
                  <Stack gap={4}>
                    {data.warnings.map((warning, idx) => (
                      <Text key={idx} size="xs">
                        • {warning}
                      </Text>
                    ))}
                  </Stack>
                </Alert>
              )}

              <DashboardKpiCards
                summary={data}
                onSelectAssignedToMe={handleSelectAssignedToMe}
              />

              <div ref={unmergedRef}>
                <UnmergedMrsCard
                  mrs={data.mergeRequests.unmerged}
                  assignedToMeCount={data.mergeRequests.counts.assignedToMe}
                  currentUserId={data.currentUserId}
                  filter={unmergedFilter}
                  onFilterChange={setUnmergedFilter}
                  onOpenDetail={(mr) => setDetailMrId(mr.mrId)}
                  onOpenReview={(mr) => setReviewMrId(mr.mrId)}
                />
              </div>

              <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="md">
                <JiraSummaryCard jira={data.jira} />
                <ReviewAndAnalysisPanel
                  mergeRequests={data.mergeRequests}
                  analysis={data.analysis}
                />
              </SimpleGrid>
            </>
          )}
        </Stack>
      </PageContent>

      <MRDetailDrawer
        mr={detailMr}
        opened={!!detailMr}
        onClose={() => setDetailMrId(null)}
      />

      <MRReviewDialog
        mr={reviewMr}
        opened={!!reviewMr}
        onClose={() => setReviewMrId(null)}
      />
    </div>
  );
}
