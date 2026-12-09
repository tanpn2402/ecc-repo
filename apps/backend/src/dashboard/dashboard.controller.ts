import { Controller, Get } from '@nestjs/common';
import { DashboardService } from './dashboard.service';
import type { DashboardSummaryDto } from './dashboard.types';

@Controller('api/dashboard')
export class DashboardController {
  constructor(private readonly dashboardService: DashboardService) {}

  @Get('summary')
  async getSummary(): Promise<DashboardSummaryDto> {
    return this.dashboardService.getSummary();
  }
}
