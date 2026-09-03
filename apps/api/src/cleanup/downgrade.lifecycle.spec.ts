import { DataSource } from 'typeorm';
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
import { ActivityService } from '../activity/activity.service';
import { ArrService } from '../arr/arr.service';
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
import { ScanService } from '../scan/scan.service';

/**
 * Full downgrade lifecycle against a real in-memory SQLite database and the
 * real scan/rules/cleanup services. Only the edges are faked: the media
 * server (an in-process provider whose movie shrinks on demand) and the
 * Radarr HTTP calls (ArrService stub — its HTTP behavior is covered by
 * arr.service.spec.ts).
 */
describe('Downgrade lifecycle', () => {
  const GB = 1024 ** 3;
  let ds: DataSource;
  let settings: SettingsService;
  let activity: ActivityService;
  let cleanup: CleanupService;
  let scanService: ScanService;
  let arrDowngrade: jest.Mock;

  /** The fake server's single movie; tests shrink it to simulate the *arr swap. */
  let movieSizeBytes = 40 * GB;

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
      ],
    });
    await ds.initialize();

    settings = new SettingsService(ds.getRepository(AppSetting));
    activity = new ActivityService(ds.getRepository(ActivityLog));
    const rules = new RulesService(
      ds.getRepository(RuleConfig),
      ds.getRepository(CustomRule),
    );
    await rules.onModuleInit();

    arrDowngrade = jest.fn();
    const arrStub = {
      downgrade: arrDowngrade,
      unmonitor: jest.fn().mockResolvedValue(null),
    } as unknown as ArrService;

    cleanup = new CleanupService(
      ds.getRepository(Recommendation),
      ds.getRepository(RecycleBinEntry),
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
            providerItemId: 'movie-1',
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
            filePaths: ['/media/movies/Big Remux (2019)/big.mkv'],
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
      registry,
      rules,
      activity,
      aiStub,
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

  it('downgrade in dry-run mode logs but changes nothing', async () => {
    await settings.set('general', {
      ...SETTINGS_DEFAULTS.general,
      dryRun: true,
    });
    const res = await cleanup.downgrade(recId);
    expect(res.dryRun).toBe(true);
    expect(arrDowngrade).not.toHaveBeenCalled();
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

  it('downgrade for real marks the recommendation downgrading', async () => {
    await settings.set('general', {
      ...SETTINGS_DEFAULTS.general,
      dryRun: false,
    });
    arrDowngrade.mockResolvedValue(
      'Switched "Big Remux" to profile "HD-1080p" in Radarr and triggered a search',
    );
    const res = await cleanup.downgrade(recId);
    expect(res.dryRun).toBe(false);
    expect(arrDowngrade).toHaveBeenCalledTimes(1);
    const rec = await ds.getRepository(Recommendation).findOneBy({ id: recId });
    expect(rec!.status).toBe('downgrading');
  });

  it('rejects a second downgrade of the same recommendation', async () => {
    await expect(cleanup.downgrade(recId)).rejects.toThrow(
      /already downgrading/,
    );
  });

  it('keeps the recommendation open when the *arr call fails', async () => {
    // Fresh open recommendation via a fresh scan is suppressed (item is
    // downgrading), so exercise the error path on a synthetic open rec.
    const recs = ds.getRepository(Recommendation);
    const rec = await recs.findOneBy({ id: recId });
    const clone = await recs.save(
      recs.create({
        scanId: rec!.scanId,
        mediaItemId: rec!.mediaItemId,
        totalScore: 60,
        reasons: [],
        sizeBytes: rec!.sizeBytes,
        status: 'open',
      }),
    );
    arrDowngrade.mockRejectedValueOnce(new Error('Radarr is down'));
    await expect(cleanup.downgrade(clone.id)).rejects.toThrow(/Radarr is down/);
    expect((await recs.findOneBy({ id: clone.id }))!.status).toBe('open');
    await recs.delete(clone.id);
  });

  it('a scan that still sees the full-size file leaves it downgrading, and does not re-suggest the item', async () => {
    await runScan();
    const rec = await ds.getRepository(Recommendation).findOneBy({ id: recId });
    expect(rec!.status).toBe('downgrading');
    expect(await openRecs()).toHaveLength(0);
  });

  it('a scan that sees the smaller file marks it downgraded and credits the freed bytes', async () => {
    movieSizeBytes = 5 * GB;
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

    const freed = await activity.bytesFreed();
    expect(freed.media).toBe(35 * GB);

    // The user settled this item: still no new suggestion at 5 GB, even
    // though "never watched, aging" alone (40 pts) would qualify it.
    expect(await openRecs()).toHaveLength(0);
  });
});
