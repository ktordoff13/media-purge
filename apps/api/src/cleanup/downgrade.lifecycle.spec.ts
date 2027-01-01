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
import { ArrService, DowngradeBegin } from '../arr/arr.service';
import { AiAdvisorService } from '../ai/ai-advisor.service';
import { ProviderRegistry } from '../providers/provider-registry.service';
import {
  MediaServerProvider,
  RemoteMediaItem,
} from '../providers/media-server-provider.interface';
import { RulesService } from '../rules/rules.service';
import { SettingsService } from '../settings/settings.service';
import { SETTINGS_DEFAULTS } from '../settings/settings.types';
import { CleanupService } from './cleanup.service';
import { PurgeJobsService } from './purge-jobs.service';
import { ScanService } from '../scan/scan.service';

/**
 * Full downgrade lifecycle against a real in-memory SQLite database, real
 * files on disk, and the real scan/rules/cleanup services. Only the edges
 * are faked: the media server (an in-process provider whose movie shrinks on
 * demand) and the *arr HTTP calls (ArrService stub — its HTTP behavior is
 * covered by arr.service.spec.ts).
 *
 * The flow under test models what the *arrs actually do: they never replace
 * a file they still have, so a downgrade must park the original in the
 * recycle bin before the search.
 */
describe('Downgrade lifecycle', () => {
  const GB = 1024 ** 3;
  let ds: DataSource;
  let settings: SettingsService;
  let activity: ActivityService;
  let cleanup: CleanupService;
  let scanService: ScanService;
  let arrBegin: jest.Mock;
  let arrFinish: jest.Mock;
  let arrRevert: jest.Mock;

  let work: string;
  let moviePath: string;
  let binDir: string;

  /** The fake server's single movie; tests shrink it to simulate the *arr swap. */
  let movieSizeBytes = 40 * GB;
  /**
   * Mutable: Plex deletes a movie record whose files vanished and creates a
   * NEW one when the replacement imports, so the final scan reports a
   * different provider item id — only the external ids are stable.
   */
  let providerItemId = 'movie-1';

  const BEGIN: DowngradeBegin = {
    kind: 'radarr',
    arrId: 9,
    previousProfileId: 7,
    note: 'Switched "Big Remux" to profile "HD-1080p" in Radarr',
  };

  const runScan = async (): Promise<Scan> => {
    const scans = ds.getRepository(Scan);
    const scan = await scans.save(scans.create({}));
    const sources = await ds.getRepository(MediaSource).find();
    await (
      scanService as unknown as {
        run(scan: Scan, sources: MediaSource[]): Promise<void>;
      }
    ).run(scan, sources);
    return (await scans.findOneBy({ id: scan.id }))!;
  };

  const openRecs = () =>
    ds.getRepository(Recommendation).findBy({ status: 'open' });

  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), 'mp-lifecycle-'));
    binDir = join(work, 'bin');
    mkdirSync(join(work, 'media'), { recursive: true });
    mkdirSync(binDir, { recursive: true });
    moviePath = join(work, 'media', 'big.mkv');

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
      dryRun: true,
    });
    activity = new ActivityService(ds.getRepository(ActivityLog));
    const rules = new RulesService(
      ds.getRepository(RuleConfig),
      ds.getRepository(CustomRule),
    );
    await rules.onModuleInit();

    arrBegin = jest.fn();
    arrFinish = jest.fn();
    arrRevert = jest.fn();
    const arrStub = {
      beginDowngrade: arrBegin,
      finishDowngrade: arrFinish,
      revertProfile: arrRevert,
      unmonitor: jest.fn().mockResolvedValue(null),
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

    const twoYearsAgo = new Date(Date.now() - 730 * 86_400_000);
    const provider: MediaServerProvider = {
      type: 'fake',
      displayName: 'Fake',
      capabilities: { perUserHistory: true, labels: true, multiVersion: true },
      testConnection: () => Promise.resolve({ ok: true, message: 'ok' }),
      listLibraries: () =>
        Promise.resolve([
          { id: 'lib1', name: 'Movies', mediaType: 'movie' as const },
        ]),
      fetchItems: () =>
        Promise.resolve([
          {
            providerItemId,
            libraryId: 'lib1',
            libraryName: 'Movies',
            type: 'movie',
            title: 'Big Remux',
            year: 2019,
            addedAt: twoYearsAgo,
            lastPlayedAt: null,
            playCount: 0,
            ratingCritic: null,
            ratingAudience: null,
            filePaths: [moviePath],
            sizeBytes: movieSizeBytes,
            resolution: '4k',
            versionCount: 1,
            externalIds: { tmdb: '123' },
            labels: [],
            seriesStatus: null,
            episodeCount: null,
            watchedEpisodeCount: null,
            lastEpisodeAddedAt: null,
            thumbPath: null,
            providerData: null,
          } satisfies RemoteMediaItem,
        ]),
      imageUrl: () => null,
    };
    const registry = {
      get: () => provider,
    } as unknown as ProviderRegistry;
    const aiStub = {
      adviseAfterScan: jest.fn().mockResolvedValue(undefined),
    } as unknown as AiAdvisorService;

    scanService = new ScanService(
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
      aiStub,
      settings,
    );

    await ds.getRepository(MediaSource).save(
      ds.getRepository(MediaSource).create({
        name: 'Fake server',
        type: 'fake',
        baseUrl: 'http://fake',
        token: 't',
        enabled: true,
        excludedLibraryIds: [],
      }),
    );
  });

  afterAll(async () => {
    await ds.destroy();
    rmSync(work, { recursive: true, force: true });
  });

  let recId: number;

  it('a scan recommends the big unwatched movie', async () => {
    const scan = await runScan();
    expect(scan.status).toBe('completed');
    const recs = await openRecs();
    expect(recs).toHaveLength(1);
    expect(Number(recs[0].sizeBytes)).toBe(40 * GB);
    recId = recs[0].id;
  });

  it('downgrade in dry-run mode logs but touches nothing', async () => {
    writeFileSync(moviePath, 'fake 4k remux bytes');
    const res = await cleanup.downgrade(recId);
    expect(res.dryRun).toBe(true);
    expect(arrBegin).not.toHaveBeenCalled();
    expect(existsSync(moviePath)).toBe(true);
    const rec = await ds.getRepository(Recommendation).findOneBy({ id: recId });
    expect(rec!.status).toBe('open');
    const { items } = await activity.find({
      type: 'downgrade.requested',
      limit: 10,
      offset: 0,
    });
    expect(items).toHaveLength(1);
    expect(items[0].dryRun).toBe(true);
  });

  it('a failing *arr call aborts before any file is moved', async () => {
    await settings.set('general', {
      ...SETTINGS_DEFAULTS.general,
      recycleBinDir: binDir,
      dryRun: false,
    });
    arrBegin.mockRejectedValueOnce(new Error('Radarr is down'));
    await expect(cleanup.downgrade(recId)).rejects.toThrow(/Radarr is down/);
    expect(existsSync(moviePath)).toBe(true);
    const rec = await ds.getRepository(Recommendation).findOneBy({ id: recId });
    expect(rec!.status).toBe('open');
    expect(await ds.getRepository(RecycleBinEntry).count()).toBe(0);
  });

  it('a real downgrade parks the file in the bin, then rescans + searches', async () => {
    arrBegin.mockResolvedValue(BEGIN);
    // The search must happen only after the file is out of the library —
    // otherwise the *arr sees the existing file and rejects every release.
    arrFinish.mockImplementation(() => {
      expect(existsSync(moviePath)).toBe(false);
      return Promise.resolve(
        `${BEGIN.note} and triggered a search for a smaller release`,
      );
    });

    const res = await cleanup.downgrade(recId);
    expect(res.dryRun).toBe(false);
    expect(res.message).toContain('parked in the recycle bin');

    const rec = await ds.getRepository(Recommendation).findOneBy({ id: recId });
    expect(rec!.status).toBe('downgrading');

    const entries = await ds.getRepository(RecycleBinEntry).find();
    expect(entries).toHaveLength(1);
    expect(entries[0].origin).toBe('downgrade');
    expect(entries[0].previousQualityProfileId).toBe(7);
    expect(existsSync(entries[0].files[0].binPath)).toBe(true);
    expect(arrFinish).toHaveBeenCalledTimes(1);
  });

  it('retrying while downgrading reuses the existing bin entry', async () => {
    await cleanup.downgrade(recId);
    expect(arrBegin).toHaveBeenCalledTimes(3); // failed + first + retry
    expect(await ds.getRepository(RecycleBinEntry).count()).toBe(1);
    const rec = await ds.getRepository(Recommendation).findOneBy({ id: recId });
    expect(rec!.status).toBe('downgrading');
  });

  it('a concurrent downgrade of the same recommendation is rejected, not double-run', async () => {
    // Hold the first call open at the *arr step and fire a second one.
    let release!: (v: DowngradeBegin) => void;
    arrBegin.mockImplementationOnce(
      () => new Promise<DowngradeBegin>((r) => (release = r)),
    );
    const callsBefore = arrBegin.mock.calls.length;
    const first = cleanup.downgrade(recId);
    // The mutex engages synchronously, so the duplicate is rejected even
    // while the first call is still working through its earlier steps.
    await expect(cleanup.downgrade(recId)).rejects.toThrow(
      /already being processed/,
    );
    while (arrBegin.mock.calls.length === callsBefore) {
      await new Promise((r) => setTimeout(r, 5));
    }
    release(BEGIN);
    await first; // completes as a normal retry (files already parked)
  });

  it('a scan that still sees the full-size item leaves it downgrading, and does not re-suggest it', async () => {
    await runScan();
    const rec = await ds.getRepository(Recommendation).findOneBy({ id: recId });
    expect(rec!.status).toBe('downgrading');
    expect(await openRecs()).toHaveLength(0);
  });

  it('a scan that sees the smaller file marks it downgraded and credits the net saving — even under a new provider item id', async () => {
    movieSizeBytes = 5 * GB;
    providerItemId = 'movie-1-recreated'; // Plex re-created the record
    await runScan();

    const rec = await ds.getRepository(Recommendation).findOneBy({ id: recId });
    expect(rec!.status).toBe('downgraded');

    const { items } = await activity.find({
      type: 'downgrade.completed',
      limit: 10,
      offset: 0,
    });
    expect(items).toHaveLength(1);
    expect(Number(items[0].bytesFreed)).toBe(35 * GB);
    expect((await activity.bytesFreed()).media).toBe(35 * GB);

    // The user settled this item: no new suggestion at 5 GB, even though
    // "never watched, aging" alone (40 pts) would qualify it.
    expect(await openRecs()).toHaveLength(0);
  });

  it('purging the parked original credits nothing further (no double counting)', async () => {
    const entry = (await ds.getRepository(RecycleBinEntry).find())[0];
    await cleanup.purge(entry.id);
    expect(existsSync(entry.files[0].binPath)).toBe(false);
    expect((await activity.bytesFreed()).media).toBe(35 * GB);
    // The recommendation's downgrade outcome is preserved, not overwritten.
    const rec = await ds.getRepository(Recommendation).findOneBy({ id: recId });
    expect(rec!.status).toBe('downgraded');
  });

  it('restoring a parked original brings the file back and reverts the *arr profile', async () => {
    const recs = ds.getRepository(Recommendation);
    const bin = ds.getRepository(RecycleBinEntry);
    const main = await recs.findOneBy({ id: recId });

    const rec2 = await recs.save(
      recs.create({
        scanId: main!.scanId,
        mediaItemId: main!.mediaItemId,
        totalScore: 60,
        reasons: [],
        sizeBytes: 40 * GB,
        status: 'downgrading',
      }),
    );
    const originalPath = join(work, 'media', 'other.mkv');
    const binPath = join(binDir, 'other.mkv');
    writeFileSync(binPath, 'parked bytes');
    const entry = await bin.save(
      bin.create({
        recommendationId: rec2.id,
        title: 'Big Remux',
        files: [{ originalPath, binPath }],
        sizeBytes: 40 * GB,
        purgeAfter: new Date(Date.now() + 86_400_000),
        origin: 'downgrade',
        previousQualityProfileId: 7,
      }),
    );
    arrRevert.mockResolvedValue(
      'Switched "Big Remux" back to its previous quality profile in Radarr',
    );

    await cleanup.restore(entry.id);

    expect(existsSync(originalPath)).toBe(true);
    expect(existsSync(binPath)).toBe(false);
    expect(arrRevert).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Big Remux' }),
      7,
    );
    expect((await recs.findOneBy({ id: rec2.id }))!.status).toBe('restored');
  });

  it('prunes old scans while decisions stay durable', async () => {
    await settings.set('general', {
      ...SETTINGS_DEFAULTS.general,
      recycleBinDir: binDir,
      dryRun: false,
      scanRetentionCount: 2,
    });

    // The restore above un-settled the item, so it is suggestible again.
    await runScan();
    const open = await openRecs();
    expect(open).toHaveLength(1);
    await cleanup.dismiss(open[0].id);

    // The next scan prunes everything beyond the last two (no binned files
    // or pending downgrades remain to block it) — and the dismissal, which
    // lives in settled_item rather than in the pruned recommendations, still
    // suppresses the item.
    await runScan();
    expect(await openRecs()).toHaveLength(0);
    expect(await ds.getRepository(Scan).count()).toBeLessThanOrEqual(2);
    expect(await ds.getRepository(MediaItem).count()).toBeLessThanOrEqual(2);
    const settledRows = await ds.getRepository(SettledItem).find();
    expect(settledRows.some((s) => s.reason === 'dismissed')).toBe(true);
  });

  it('the queue runs downgrade jobs with progress and completion', async () => {
    const queue = new PurgeJobsService(
      ds.getRepository(PurgeJob),
      ds.getRepository(Recommendation),
      cleanup,
    );
    const recs = ds.getRepository(Recommendation);
    const latestItem = (
      await ds.getRepository(MediaItem).find({ order: { id: 'DESC' }, take: 1 })
    )[0];
    const rec = await recs.save(
      recs.create({
        scanId: latestItem.scanId,
        mediaItemId: latestItem.id,
        totalScore: 60,
        reasons: [],
        sizeBytes: 40 * GB,
        status: 'open',
      }),
    );
    writeFileSync(moviePath, 'bytes to park');
    arrBegin.mockResolvedValue(BEGIN);
    arrFinish.mockResolvedValue(`${BEGIN.note} and triggered a search`);

    await queue.enqueue([rec.id], 'downgrade');
    for (let i = 0; i < 200 && (await queue.state()).active; i++) {
      await new Promise((r) => setTimeout(r, 20));
    }

    expect((await recs.findOneBy({ id: rec.id }))!.status).toBe('downgrading');
    const job = await ds
      .getRepository(PurgeJob)
      .findOneBy({ recommendationId: rec.id });
    expect(job!.action).toBe('downgrade');
    expect(job!.status).toBe('done');
  });
});
