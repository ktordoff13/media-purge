import { DataSource } from 'typeorm';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { ActivityLog } from '../database/entities/activity-log.entity';
import { AppSetting } from '../database/entities/app-setting.entity';
import { CustomRule } from '../database/entities/custom-rule.entity';
import { MediaItem } from '../database/entities/media-item.entity';
import { MediaSource } from '../database/entities/media-source.entity';
import { ProtectedItem } from '../database/entities/protected-item.entity';
import { PurgeJob } from '../database/entities/purge-job.entity';
import { Recommendation } from '../database/entities/recommendation.entity';
import { RecycleBinEntry } from '../database/entities/recycle-bin-entry.entity';
import { RuleConfig } from '../database/entities/rule-config.entity';
import { Scan } from '../database/entities/scan.entity';
import { SettledItem } from '../database/entities/settled-item.entity';
import { ActivityService } from '../activity/activity.service';
import { ArrService } from '../arr/arr.service';
import { AiAdvisorService } from '../ai/ai-advisor.service';
import { ProviderRegistry } from '../providers/provider-registry.service';
import { RulesService } from '../rules/rules.service';
import { SettingsService } from '../settings/settings.service';
import { SETTINGS_DEFAULTS } from '../settings/settings.types';
import { CleanupService } from './cleanup.service';
import { PurgeJobsService } from './purge-jobs.service';
import { ScanService } from '../scan/scan.service';

describe('Cleanup & Scan safety invariants', () => {
  let ds: DataSource;
  let settings: SettingsService;
  let activity: ActivityService;
  let cleanup: CleanupService;
  let scanService: ScanService;
  let work: string;
  let mediaDir: string;
  let binDir: string;
  let source: MediaSource;

  beforeEach(async () => {
    work = mkdtempSync(join(tmpdir(), 'mp-safety-'));
    mediaDir = join(work, 'media');
    binDir = join(work, 'bin');
    mkdirSync(mediaDir, { recursive: true });
    mkdirSync(binDir, { recursive: true });

    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      synchronize: true,
      entities: [
        ActivityLog,
        AppSetting,
        CustomRule,
        MediaItem,
        MediaSource,
        ProtectedItem,
        PurgeJob,
        Recommendation,
        RecycleBinEntry,
        RuleConfig,
        Scan,
        SettledItem,
      ],
    });
    await ds.initialize();

    settings = new SettingsService(ds.getRepository(AppSetting));
    await settings.set('general', {
      ...SETTINGS_DEFAULTS.general,
      recycleBinDir: binDir,
      dryRun: false,
    });
    activity = new ActivityService(ds.getRepository(ActivityLog));
    const arrStub = {
      unmonitor: jest.fn().mockResolvedValue(null),
      revertProfile: jest.fn().mockResolvedValue(null),
    } as unknown as ArrService;
    cleanup = new CleanupService(
      ds.getRepository(Recommendation),
      ds.getRepository(RecycleBinEntry),
      ds.getRepository(SettledItem),
      ds.getRepository(ProtectedItem),
      ds.getRepository(MediaItem),
      settings,
      activity,
      arrStub,
    );
    const rules = new RulesService(
      ds.getRepository(RuleConfig),
      ds.getRepository(CustomRule),
    );
    scanService = new ScanService(
      ds.getRepository(Scan),
      ds.getRepository(MediaItem),
      ds.getRepository(MediaSource),
      ds.getRepository(Recommendation),
      ds.getRepository(ProtectedItem),
      ds.getRepository(SettledItem),
      ds.getRepository(RecycleBinEntry),
      {} as ProviderRegistry,
      rules,
      activity,
      { adviseAfterScan: jest.fn() } as unknown as AiAdvisorService,
      settings,
    );

    source = await ds.getRepository(MediaSource).save(
      ds.getRepository(MediaSource).create({
        name: 'Test',
        type: 'plex',
        baseUrl: 'http://plex',
        token: 'tok',
        enabled: true,
        excludedLibraryIds: [],
      }),
    );
  });

  afterEach(async () => {
    await ds.destroy();
    rmSync(work, { recursive: true, force: true });
  });

  async function seedRec(
    filePaths: string[],
    status: Recommendation['status'] = 'open',
  ) {
    const scan = await ds
      .getRepository(Scan)
      .save(ds.getRepository(Scan).create({ status: 'completed' }));
    const item = await ds.getRepository(MediaItem).save(
      ds.getRepository(MediaItem).create({
        scanId: scan.id,
        sourceId: source.id,
        providerItemId: `item-${scan.id}`,
        libraryId: '1',
        libraryName: 'Movies',
        type: 'movie',
        title: 'Safety Movie',
        filePaths,
        sizeBytes: 1024,
        externalIds: { tmdb: '999' },
        labels: [],
      }),
    );
    const rec = await ds.getRepository(Recommendation).save(
      ds.getRepository(Recommendation).create({
        scanId: scan.id,
        mediaItemId: item.id,
        status,
        totalScore: 40,
        reasons: [],
        sizeBytes: 1024,
      }),
    );
    return { scan, item, rec };
  }

  it('purge() and purgeExpired() honor dry-run mode without deleting files', async () => {
    const binFile = join(binDir, 'movie.mkv');
    writeFileSync(binFile, 'keep me');
    const { rec } = await seedRec([join(mediaDir, 'movie.mkv')], 'approved');
    const entry = await ds.getRepository(RecycleBinEntry).save(
      ds.getRepository(RecycleBinEntry).create({
        recommendationId: rec.id,
        title: 'Safety Movie',
        files: [
          { originalPath: join(mediaDir, 'movie.mkv'), binPath: binFile },
        ],
        sizeBytes: 1024,
        purgeAfter: new Date(Date.now() - 10_000),
      }),
    );

    await settings.set('general', {
      ...SETTINGS_DEFAULTS.general,
      recycleBinDir: binDir,
      dryRun: true,
    });

    await cleanup.purgeExpired();
    expect(existsSync(binFile)).toBe(true);
    expect(
      (await ds.getRepository(RecycleBinEntry).findOneBy({ id: entry.id }))!
        .status,
    ).toBe('binned');

    const res = await cleanup.purge(entry.id);
    expect(res.dryRun).toBe(true);
    expect(existsSync(binFile)).toBe(true);
    expect(
      (await ds.getRepository(RecycleBinEntry).findOneBy({ id: entry.id }))!
        .status,
    ).toBe('binned');
  });

  it('rolls back already-moved files when a multi-file batch fails mid-way', async () => {
    const f1 = join(mediaDir, 'ep1.mkv');
    const f2 = join(mediaDir, 'ep2.mkv');
    writeFileSync(f1, 'episode 1');
    writeFileSync(f2, 'episode 2');
    const { rec } = await seedRec([f1, f2]);

    const originalMove = (
      CleanupService.prototype as unknown as {
        moveFile: (
          this: CleanupService,
          from: string,
          to: string,
          warn: boolean,
        ) => Promise<boolean>;
      }
    ).moveFile;
    let calls = 0;
    jest
      .spyOn(
        cleanup as unknown as {
          moveFile: (
            from: string,
            to: string,
            warn: boolean,
          ) => Promise<boolean>;
        },
        'moveFile',
      )
      .mockImplementation((from, to, warn) => {
        calls++;
        if (calls === 2)
          return Promise.reject(new Error('Simulated disk full'));
        return originalMove.call(cleanup, from, to, warn) as Promise<boolean>;
      });

    await expect(cleanup.approve(rec.id)).rejects.toThrow(
      /Simulated disk full/,
    );

    expect(existsSync(f1)).toBe(true);
    expect(existsSync(f2)).toBe(true);
    expect(await ds.getRepository(RecycleBinEntry).count()).toBe(0);
    expect(
      (await ds.getRepository(Recommendation).findOneBy({ id: rec.id }))!
        .status,
    ).toBe('open');
  });

  it('does not backfill protected items into settled_item on restart', async () => {
    const { item } = await seedRec([join(mediaDir, 'p.mkv')], 'dismissed');
    await ds.getRepository(ProtectedItem).save(
      ds.getRepository(ProtectedItem).create({
        sourceId: item.sourceId,
        providerItemId: item.providerItemId,
        title: item.title,
        externalIds: item.externalIds,
      }),
    );

    await cleanup.onModuleInit();

    expect(await ds.getRepository(SettledItem).count()).toBe(0);
  });

  it('marks stale running scans as failed on startup', async () => {
    const stale = await ds
      .getRepository(Scan)
      .save(ds.getRepository(Scan).create({ status: 'running' }));

    await scanService.onModuleInit();

    const updated = await ds.getRepository(Scan).findOneBy({ id: stale.id });
    expect(updated!.status).toBe('failed');
    expect(updated!.error).toContain('restart');
    expect(updated!.finishedAt).not.toBeNull();
  });

  it('tracks canceling state and dropped count when queue is canceled mid-item', async () => {
    let releaseFirst!: () => void;
    const blockingCleanup = {
      approve: jest.fn(
        () =>
          new Promise<{ dryRun: boolean; message: string }>((resolve) => {
            releaseFirst = () => resolve({ dryRun: false, message: 'done' });
          }),
      ),
    } as unknown as CleanupService;

    const queue = new PurgeJobsService(
      ds.getRepository(PurgeJob),
      ds.getRepository(Recommendation),
      blockingCleanup,
    );
    const r1 = await seedRec([join(mediaDir, 'a.mkv')]);
    const r2 = await seedRec([join(mediaDir, 'b.mkv')]);

    await queue.enqueue([r1.rec.id, r2.rec.id]);
    // Wait until job 1 enters approve()
    while (!releaseFirst) await new Promise((r) => setTimeout(r, 5));

    const canceledState = await queue.cancel();
    expect(canceledState.active).toBe(true);
    expect(canceledState.canceling).toBe(true);
    expect(canceledState.canceled).toBe(1);
    expect(canceledState.total).toBe(1);

    releaseFirst();
    for (let i = 0; i < 100 && (await queue.state()).active; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }

    const finalState = await queue.state();
    expect(finalState.active).toBe(false);
    expect(finalState.canceling).toBe(false);
    expect(finalState.canceled).toBe(1);
    expect(finalState.approved).toBe(1);
  });

  it('auto-creates .plexignore and .ignore inside the recycle bin root on move', async () => {
    const f = join(mediaDir, 'ignored.mkv');
    writeFileSync(f, 'movie bytes');
    const { rec } = await seedRec([f]);

    await cleanup.approve(rec.id);

    expect(existsSync(join(binDir, '.plexignore'))).toBe(true);
    expect(existsSync(join(binDir, '.ignore'))).toBe(true);
  });

  it('increments completedSeq monotonically across separate instant batches', async () => {
    const instantCleanup = {
      approve: jest.fn().mockResolvedValue({ dryRun: false, message: 'moved' }),
    } as unknown as CleanupService;

    const queue = new PurgeJobsService(
      ds.getRepository(PurgeJob),
      ds.getRepository(Recommendation),
      instantCleanup,
    );
    const r1 = await seedRec([join(mediaDir, 'fast1.mkv')]);
    const r2 = await seedRec([join(mediaDir, 'fast2.mkv')]);

    await queue.enqueue([r1.rec.id]);
    for (let i = 0; i < 50 && (await queue.state()).active; i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    const afterFirst = await queue.state();
    expect(afterFirst.done).toBe(1);
    expect(afterFirst.completedSeq).toBe(1);

    await queue.enqueue([r2.rec.id]);
    for (let i = 0; i < 50 && (await queue.state()).active; i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    const afterSecond = await queue.state();
    // Batch-local `done` is 1 again, but monotonic `completedSeq` advanced.
    expect(afterSecond.done).toBe(1);
    expect(afterSecond.completedSeq).toBe(2);
  });

  it('does not re-recommend binned or stale purged items on scan, while allowing restored or re-added copies', async () => {
    const GB = 1024 ** 3;
    const oldAddedAt = new Date(Date.now() - 400 * 86_400_000);
    const moviePath = join(mediaDir, 'Shameless.mkv');
    writeFileSync(moviePath, 'episodes');

    let remoteAddedAt = oldAddedAt;
    let remoteProviderId = 'plex-shameless';
    const registry = {
      get: () => ({
        type: 'plex',
        displayName: 'Plex',
        capabilities: {
          perUserHistory: true,
          labels: true,
          multiVersion: true,
        },
        testConnection: () => Promise.resolve({ ok: true, message: 'ok' }),
        listLibraries: () =>
          Promise.resolve([
            { id: 'lib1', name: 'TV Shows', mediaType: 'show' as const },
          ]),
        fetchItems: () =>
          Promise.resolve([
            {
              providerItemId: remoteProviderId,
              libraryId: 'lib1',
              libraryName: 'TV Shows',
              type: 'show' as const,
              title: 'Shameless (US)',
              year: 2011,
              addedAt: remoteAddedAt,
              lastPlayedAt: null,
              playCount: 0,
              ratingCritic: null,
              ratingAudience: null,
              filePaths: [moviePath],
              sizeBytes: 50 * GB,
              resolution: '1080',
              versionCount: 1,
              externalIds: { tvdb: '161511' },
              labels: [],
              seriesStatus: 'ended' as const,
              episodeCount: 10,
              watchedEpisodeCount: 0,
              lastEpisodeAddedAt: remoteAddedAt,
              thumbPath: null,
              providerData: null,
            },
          ]),
        imageUrl: () => null,
      }),
    } as unknown as ProviderRegistry;

    const rules = new RulesService(
      ds.getRepository(RuleConfig),
      ds.getRepository(CustomRule),
    );
    const scanner = new ScanService(
      ds.getRepository(Scan),
      ds.getRepository(MediaItem),
      ds.getRepository(MediaSource),
      ds.getRepository(Recommendation),
      ds.getRepository(ProtectedItem),
      ds.getRepository(SettledItem),
      ds.getRepository(RecycleBinEntry),
      registry,
      rules,
      activity,
      {
        adviseAfterScan: jest.fn().mockResolvedValue(undefined),
      } as unknown as AiAdvisorService,
      settings,
    );

    const runScan = async () => {
      const scan = await scanner.start();
      for (let i = 0; i < 100 && scanner.isRunning; i++) {
        await new Promise((r) => setTimeout(r, 10));
      }
      return ds
        .getRepository(Recommendation)
        .find({ where: { scanId: scan.id } });
    };

    // 1. Initial scan recommends Shameless.
    const initialRecs = await runScan();
    expect(initialRecs).toHaveLength(1);

    // 2. Approve moves it to the recycle bin. Next scan while Plex still
    //    returns the stale record must NOT re-recommend it.
    await cleanup.approve(initialRecs[0].id);
    expect(await runScan()).toHaveLength(0);

    // 3. Restoring makes it eligible again on a subsequent scan.
    const binEntry = (await ds.getRepository(RecycleBinEntry).find())[0];
    await cleanup.restore(binEntry.id);
    const afterRestoreRecs = await runScan();
    expect(afterRestoreRecs).toHaveLength(1);

    // 4. Approve + permanently purge: stale ghost with old addedAt stays
    //    suppressed, while a fresh re-import with a newer addedAt is evaluated.
    await cleanup.approve(afterRestoreRecs[0].id);
    const secondBin = (
      await ds
        .getRepository(RecycleBinEntry)
        .find({ where: { status: 'binned' } })
    )[0];
    await cleanup.purge(secondBin.id);
    expect(await runScan()).toHaveLength(0);

    // Re-added copy imported after the purge (and aged enough to trigger rules).
    await ds.getRepository(RecycleBinEntry).update(secondBin.id, {
      movedAt: new Date(Date.now() - 420 * 86_400_000),
    });
    remoteProviderId = 'plex-shameless-readded';
    remoteAddedAt = new Date(Date.now() - 380 * 86_400_000);
    expect(await runScan()).toHaveLength(1);
  });
});
