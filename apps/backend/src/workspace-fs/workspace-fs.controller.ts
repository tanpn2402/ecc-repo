import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { APP_CONFIG } from '../config/config.module';
import type { AppConfig } from '../config/configuration';
import { toHttpError } from '../analysis/analysis.service';
import { isLocalRequest, LocalOnlyGuard } from '../analysis/local-only';
import { WsFsError } from './workspace-fs';
import { WorkspaceFsService } from './workspace-fs.service';

async function run<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw toHttpError(err);
  }
}

const sidOf = (sid?: string) => (sid ? String(sid) : null);

/**
 * Files of a workspace for the code editor (EPIC-002). Paths are absolute or
 * relative to the thread's cwd (else the workspace folder). Reads follow
 * LocalOnlyGuard like the rest of the Analysis API; writes additionally need
 * a local client unless WORKSPACE_FS_ALLOW_REMOTE_WRITE=true.
 */
@Controller('api/analysis/workspaces/:id/fs')
@UseGuards(LocalOnlyGuard)
export class WorkspaceFsController {
  constructor(
    private readonly files: WorkspaceFsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private assertCanWrite(req: Request): void {
    if (this.config.analysis.allowRemoteWrite) return;
    if (isLocalRequest(req.socket?.remoteAddress, req.headers ?? {})) return;
    throw new WsFsError(
      'Editing files is only allowed from the machine running the backend (WORKSPACE_FS_ALLOW_REMOTE_WRITE).',
      'forbidden',
      403,
    );
  }

  @Get('tree')
  tree(@Param('id', ParseIntPipe) id: number, @Query('sid') sid?: string, @Query('path') p?: string) {
    return run(() => this.files.tree(id, sidOf(sid), p));
  }

  @Get('git-status')
  gitStatus(@Param('id', ParseIntPipe) id: number, @Query('sid') sid?: string) {
    return run(() => this.files.gitStatus(id, sidOf(sid)));
  }

  @Get('git/repos')
  gitRepos(@Param('id', ParseIntPipe) id: number, @Query('sid') sid?: string) {
    return run(() => this.files.gitRepos(id, sidOf(sid)));
  }

  @Get('git/branches')
  gitBranches(@Param('id', ParseIntPipe) id: number, @Query('repo') repo: string, @Query('sid') sid?: string) {
    return run(() => this.files.gitBranches(id, sidOf(sid), repo));
  }

  /** stage | unstage | commit | pull | push | checkout; same local-only rule as editing files. */
  @Post('git/:op')
  gitOp(
    @Param('id', ParseIntPipe) id: number,
    @Param('op') op: string,
    @Req() req: Request,
    @Body() body: Record<string, unknown> & { sid?: string },
  ) {
    return run(() => {
      this.assertCanWrite(req);
      return this.files.gitOp(id, sidOf(body?.sid), op, body ?? {});
    });
  }

  /** The file as committed in HEAD, for the diff view. */
  @Get('git-head')
  gitHead(@Param('id', ParseIntPipe) id: number, @Query('path') p: string, @Query('sid') sid?: string) {
    return run(() => this.files.gitHead(id, sidOf(sid), p));
  }

  @Get('file')
  read(@Param('id', ParseIntPipe) id: number, @Query('path') p: string, @Query('sid') sid?: string) {
    return run(() => this.files.forWorkspace(id, sidOf(sid)).read(p));
  }

  /** Raw bytes (image preview). */
  @Get('raw')
  async raw(@Param('id', ParseIntPipe) id: number, @Query('path') p: string, @Query('sid') sid: string | undefined, @Res() res: Response) {
    const abs = await run(() => this.files.forWorkspace(id, sidOf(sid)).read(p).path);
    res.sendFile(abs, { dotfiles: 'allow' });
  }

  @Put('file')
  write(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: Request,
    @Body() body: { path: string; content: string; baseHash: string | null; sid?: string },
  ) {
    return run(() => {
      this.assertCanWrite(req);
      const base = body?.baseHash === undefined ? undefined : body.baseHash;
      if (base === undefined) throw new WsFsError('baseHash is required (null to create a new file)');
      return this.files.forWorkspace(id, sidOf(body?.sid)).write(body.path, body.content, base);
    });
  }

  @Post('mkdir')
  mkdir(@Param('id', ParseIntPipe) id: number, @Req() req: Request, @Body() body: { path: string; sid?: string }) {
    return run(() => {
      this.assertCanWrite(req);
      return this.files.forWorkspace(id, sidOf(body?.sid)).mkdir(body?.path);
    });
  }

  @Post('rename')
  rename(@Param('id', ParseIntPipe) id: number, @Req() req: Request, @Body() body: { from: string; to: string; sid?: string }) {
    return run(() => {
      this.assertCanWrite(req);
      return this.files.forWorkspace(id, sidOf(body?.sid)).rename(body?.from, body?.to);
    });
  }

  @Delete('file')
  remove(@Param('id', ParseIntPipe) id: number, @Req() req: Request, @Query('path') p: string, @Query('sid') sid?: string) {
    return run(() => {
      this.assertCanWrite(req);
      return this.files.forWorkspace(id, sidOf(sid)).trash(p);
    });
  }

  @Post('restore')
  restore(@Param('id', ParseIntPipe) id: number, @Req() req: Request, @Body() body: { trashId: string; sid?: string }) {
    return run(() => {
      this.assertCanWrite(req);
      return this.files.forWorkspace(id, sidOf(body?.sid)).restore(body?.trashId);
    });
  }

  @Post('stat')
  stat(@Param('id', ParseIntPipe) id: number, @Body() body: { paths: string[]; sid?: string }) {
    return run(() => this.files.resolveRefs(id, sidOf(body?.sid), Array.isArray(body?.paths) ? body.paths.map(String).slice(0, 200) : []));
  }
}
