import { Module } from '@nestjs/common';
import { JiraIssuesModule } from '@/jira-issues/jira-issues.module';
import { MrModule } from '@/mr/mr.module';
import { DashboardController } from './dashboard.controller';
import { DashboardRepository } from './dashboard.repository';
import { DashboardService } from './dashboard.service';

@Module({
  imports: [JiraIssuesModule, MrModule],
  controllers: [DashboardController],
  providers: [DashboardRepository, DashboardService],
})
export class DashboardModule {}
