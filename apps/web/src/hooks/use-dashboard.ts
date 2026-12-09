import { useQuery } from "@tanstack/react-query";
import { fetchDashboardSummary } from "@/api/dashboard.api";
import type { DashboardSummary } from "@/types";

export const DASHBOARD_SUMMARY_QUERY_KEY = ["dashboard", "summary"] as const;

export function useDashboardSummary() {
  return useQuery<DashboardSummary, Error>({
    queryKey: DASHBOARD_SUMMARY_QUERY_KEY,
    queryFn: fetchDashboardSummary,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });
}
