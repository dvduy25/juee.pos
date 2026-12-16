import {
  ConflictException, Controller, ForbiddenException, Get, Header, HttpCode, NotFoundException, Param, Post, Body, Query, Req,
  type OnModuleDestroy, type OnModuleInit,
} from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { authenticate, verifyOrigin } from '../middleware/auth';
import { desktopBindings, withDesktopCloudAccount } from '../services/desktop-account';
import { backupBusy, cloudManifest, cloudWorkspace, desktopDatabase, runBackupTask, stageRestore, uploadBackup } from '../services/desktop-archives';
import { DesktopAutoBackup } from '../services/desktop-auto-backup';
import { localDesktop } from '../services/desktop-mode';
import { desktopDataSettings, discardDesktopRecovery, emptyDesktopWorkspace, findDesktopRecovery } from '../services/desktop-recovery';
import { accountPassword, read } from '../validators/common';
import { DesktopRetailWorker } from '../services/desktop-retail-worker';
import { pendingRetailSales } from '../services/desktop-retail-sync';
import { access } from '../middleware/business-access';
import { requestHeldSaleRetry, saleQueue, saleScopeId } from '../services/desktop-sales-journal';
import { pageSchema } from '../validators/sales';

const queueQuery = z.object({ page: pageSchema, channel: z.enum(['retail', 'restaurant']).default('retail') });

async function owner(req: Request) {
  if (!localDesktop) throw new NotFoundException();
  const current = await authenticate(req, { management: true });
  const binding = await desktopBindings().findOne({ _id: 'owner', localId: current.userId });
  if (!binding) throw new ForbiddenException('Hãy đăng nhập bằng tài khoản cloud đã liên kết với máy này.');
  return { user: current.user, binding, sessionId: current.id };
}

async function withVerifiedAccount<T>(current: Awaited<ReturnType<typeof owner>>, password: string, use: (token: string) => Promise<T>) {
  const { user, binding } = current;
  if (!user.registrationPhone && !user.email) throw new ForbiddenException('Tài khoản chưa có thông tin đăng nhập.');
  const credentials = user.registrationPhone ? { phone: user.registrationPhone, password } : { email: user.email!, password };
  return withDesktopCloudAccount(credentials, (account, token) => {
    if (account.id !== binding.cloudId) throw new ForbiddenException('Tài khoản cloud không khớp với dữ liệu trên máy.');
    return use(token);
  });
}

@Controller('desktop-backups')
export class DesktopBackupsController implements OnModuleInit, OnModuleDestroy {
  private readonly automatic = new DesktopAutoBackup();
  private readonly retailSync = new DesktopRetailWorker();

  onModuleInit() {
    if (!localDesktop) return;
    this.automatic.start();
    this.retailSync.start();
  }

  async onModuleDestroy() {
    if (!localDesktop) return;
    this.retailSync.stop();
    await this.automatic.stop();
  }

  @Get('sync')
  async syncStatus(@Req() req: Request) {
    const { binding } = await owner(req);
    const [state, waiting] = await Promise.all([
      desktopDataSettings().findOne({ _id: 'workspace' }), pendingRetailSales(),
    ]);
    const config = state?.retailSync?.cloudId === binding.cloudId && state.retailSync.database === desktopDatabase()
      ? state.retailSync : undefined;
    const branches = new Set([...(config?.scopes ?? []), ...(config?.restaurantScopes ?? [])].map(scope => scope.branchId));
    return { enabled: !!config, waiting, branches: branches.size, syncedAt: config?.syncedAt,
      error: config?.error, detail: config?.detail, running: this.retailSync.busy };
  }

  @Get('sync/:tenantId/:branchId')
  @Header('Cache-Control', 'no-store')
  async saleQueue(@Req() req: Request, @Param() route: { tenantId: string; branchId: string }, @Query() query: unknown) {
    if (!localDesktop) throw new NotFoundException();
    await access(req, route.tenantId, route.branchId, 'bills.read');
    const { channel, page } = read(queueQuery, query);
    const [data, config] = await Promise.all([saleQueue(saleScopeId(route, channel), page), this.linkedSync(route, channel)]);
    return { ...data, enabled: !!config, running: !!config && this.retailSync.busy, syncedAt: config?.syncedAt,
      error: config?.error === 'conflict' ? undefined : config?.error };
  }

  @Post('sync/:tenantId/:branchId/retry')
  @HttpCode(200)
  async retrySync(@Req() req: Request, @Param() route: { tenantId: string; branchId: string }, @Query() query: unknown) {
    if (!localDesktop) throw new NotFoundException();
    verifyOrigin(req);
    await access(req, route.tenantId, route.branchId, 'payments.collect');
    const { channel } = read(queueQuery, query);
    const config = await this.linkedSync(route, channel);
    if (!config || config.error === 'permission') throw new ConflictException('Hãy kết nối lại đồng bộ trong Sao lưu đám mây.');
    await requestHeldSaleRetry(saleScopeId(route, channel));
    this.retailSync.schedule();
    return { ok: true };
  }

  private async linkedSync(scope: { tenantId: string; branchId: string }, channel: 'retail' | 'restaurant') {
    const settings = await desktopDataSettings().findOne({ _id: 'workspace' });
    const config = settings?.retailSync;
    if (!config || config.database !== desktopDatabase() || settings?.pending) return;
    const scopes = channel === 'retail' ? config.scopes : config.restaurantScopes ?? [];
    if (scopes.some(item => item.tenantId === scope.tenantId && item.branchId === scope.branchId)) return config;
  }

  @Post('sync')
  @HttpCode(200)
  async setSync(@Req() req: Request, @Body() body: unknown) {
    verifyOrigin(req);
    const current = await owner(req);
    const change = read(z.discriminatedUnion('enabled', [
      z.object({ enabled: z.literal(false) }).strict(),
      z.object({ enabled: z.literal(true), password: accountPassword }).strict(),
    ]), body);
    await runBackupTask(() => change.enabled
      ? withVerifiedAccount(current, change.password, token => this.retailSync.enable(token, current.binding.cloudId, current.binding.localId))
      : this.retailSync.disable(current.binding.cloudId));
    return { enabled: change.enabled };
  }

  @Get('status')
  async status(@Req() req: Request) {
    const { binding } = await owner(req);
    const [state, empty] = await Promise.all([
      desktopDataSettings().findOne({ _id: 'workspace' }), emptyDesktopWorkspace(),
    ]);
    const automatic = state?.automatic?.cloudId === binding.cloudId && state.automatic.database === desktopDatabase()
      ? state.automatic : undefined;
    return {
      restartRequired: !!state?.pending, empty, running: backupBusy(),
      automatic: !!automatic, automaticError: automatic?.lastError,
      savedAt: state?.lastBackup?.database === desktopDatabase() ? state.lastBackup.savedAt : undefined,
    };
  }

  @Get('setup')
  async setup(@Req() req: Request) {
    const { sessionId, binding } = await owner(req);
    const state = await desktopDataSettings().findOne({ _id: 'workspace' });
    if (state?.pending) return { state: 'restart' };
    const offer = findDesktopRecovery(sessionId);
    if (!offer || offer.cloud.account.id !== binding.cloudId || !await emptyDesktopWorkspace()) {
      discardDesktopRecovery(sessionId);
      return { state: 'none' };
    }
    const backup = await cloudManifest(offer.cloud.token);
    if (backup) {
      offer.backup = backup;
      return { state: 'available', bytes: offer.backup.size };
    }
    const web = await cloudWorkspace(offer.cloud.token);
    if (web.stores) {
      offer.webAvailable = true;
      return { state: 'web', stores: web.stores, branches: web.branches };
    }
    discardDesktopRecovery(sessionId);
    return { state: 'none' };
  }

  @Post('setup/skip')
  @HttpCode(200)
  async skipSetup(@Req() req: Request) {
    verifyOrigin(req);
    const { sessionId } = await owner(req);
    discardDesktopRecovery(sessionId);
    return { ok: true };
  }

  @Post('setup/restore')
  @HttpCode(200)
  async restoreSetup(@Req() req: Request) {
    verifyOrigin(req);
    const { sessionId, binding } = await owner(req);
    const offer = findDesktopRecovery(sessionId);
    if (!offer || (!offer.backup && !offer.webAvailable) || offer.cloud.account.id !== binding.cloudId) {
      throw new ConflictException('Yêu cầu tải dữ liệu đã hết hạn. Hãy mở mục Sao lưu đám mây để tải.');
    }
    const expected = offer.backup ?? 'web';
    return runBackupTask(async () => {
      if (!await emptyDesktopWorkspace()) {
        throw new ConflictException('Máy đã có dữ liệu. Hãy dùng mục Sao lưu đám mây để khôi phục.');
      }
      const result = await stageRestore(offer.cloud.token, binding.cloudId, expected, true);
      discardDesktopRecovery(sessionId);
      return result;
    });
  }

  @Post('check')
  @HttpCode(200)
  async check(@Req() req: Request, @Body() body: unknown) {
    verifyOrigin(req);
    const current = await owner(req);
    const { password } = read(z.object({ password: accountPassword }).strict(), body);
    return withVerifiedAccount(current, password, async token => {
      const [backup, web] = await Promise.all([cloudManifest(token), cloudWorkspace(token)]);
      return { backup, web };
    });
  }

  @Post('import-web')
  @HttpCode(200)
  async importWeb(@Req() req: Request, @Body() body: unknown) {
    verifyOrigin(req);
    const current = await owner(req);
    const { password } = read(z.object({ password: accountPassword }).strict(), body);
    return runBackupTask(() => withVerifiedAccount(current, password, token =>
      stageRestore(token, current.binding.cloudId, 'web')));
  }

  @Post('backup')
  @HttpCode(200)
  backup(@Req() req: Request, @Body() body: unknown) {
    return this.run(req, body, false);
  }

  @Post('restore')
  @HttpCode(200)
  restore(@Req() req: Request, @Body() body: unknown) {
    return this.run(req, body, true);
  }

  @Post('automatic')
  @HttpCode(200)
  async setAutomatic(@Req() req: Request, @Body() body: unknown) {
    verifyOrigin(req);
    const current = await owner(req);
    const change = read(z.discriminatedUnion('enabled', [
      z.object({ enabled: z.literal(false) }).strict(),
      z.object({ enabled: z.literal(true), password: accountPassword }).strict(),
    ]), body);
    await runBackupTask(() => change.enabled
      ? withVerifiedAccount(current, change.password, token => this.automatic.enable(token, current.binding.cloudId))
      : this.automatic.disable(current.binding.cloudId));
    if (change.enabled) this.automatic.schedule();
    return { enabled: change.enabled };
  }

  private async run(req: Request, body: unknown, restore: boolean) {
    verifyOrigin(req);
    const current = await owner(req);
    const { password } = read(z.object({ password: accountPassword }).strict(), body);
    return runBackupTask(() => withVerifiedAccount(current, password, async token => {
      if ((await desktopDataSettings().findOne({ _id: 'workspace' }))?.pending) {
        throw new ConflictException('Hãy mở lại ứng dụng để dùng bản khôi phục đã tải.');
      }
      const backup = await cloudManifest(token);
      if (!restore) return uploadBackup(token, backup);
      if (!backup) throw new NotFoundException('Tài khoản này chưa có bản sao lưu cloud.');
      return stageRestore(token, current.binding.cloudId, backup);
    }));
  }
}
