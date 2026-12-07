import { Module } from '@nestjs/common';
import { JiraCacheModule } from '../jira-cache/jira-cache.module';
import { AnalysisController, FsController } from './analysis.controller';
import { AnalysisGateway } from './analysis.gateway';
import { AnalysisRepository } from './analysis.repository';
import { AnalysisService } from './analysis.service';
import { FsDirsService } from './fs-dirs.service';
import { LocalOnlyGuard } from './local-only';
import { WorkspaceFsController } from '../workspace-fs/workspace-fs.controller';
import { WorkspaceFsService } from '../workspace-fs/workspace-fs.service';

/**
 * Analysis tab (docs/epics/EPIC-001-analysis-tab.md) and its code editor
 * (EPIC-002, workspace-fs/). New agent tools are
 * registered in AnalysisService's constructor (ToolRegistry).
 */
@Module({
  imports: [JiraCacheModule],
  controllers: [AnalysisController, FsController, WorkspaceFsController],
  providers: [AnalysisRepository, FsDirsService, LocalOnlyGuard, AnalysisService, WorkspaceFsService, AnalysisGateway],
})
export class AnalysisModule {}
