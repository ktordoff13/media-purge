import { DataSource } from 'typeorm';
import { MediaSource } from '../database/entities/media-source.entity';
import { RemoteMediaItem } from '../providers/media-server-provider.interface';
import { mergeCrossSourceItems } from './cross-source-merge';
import { ActivityLog } from '../database/entities/activity-log.entity';
import { AppSetting } from '../database/entities/app-setting.entity';
import { CustomRule } from '../database/entities/custom-rule.entity';
import { MediaItem } from '../database/entities/media-item.entity';
import { ProtectedItem } from '../database/entities/protected-item.entity';
import { PurgeJob } from '../database/entities/purge-job.entity';
import { Recommendation } from '../database/entities/recommendation.entity';
import { RecycleBinEntry } from '../database/entities/recycle-bin-entry.entity';
import { RuleConfig } from '../database/entities/rule-config.entity';
import { Scan } from '../database/entities/scan.entity';
import { SettledItem } from '../database/entities/settled-item.entity';
import { ActivityService } from '../activity/activity.service';
import { AiAdvisorService } from '../ai/ai-advisor.service';
import { ProviderRegistry } from '../providers/provider-registry.service';
import { RulesService } from '../rules/rules.service';
import { SettingsService } from '../settings/settings.service';
import { ScanService } from './scan.service';

const GB = 1024 ** 3;

const plexSource = {
  id: 1,
  name: 'Living-room Plex',
  type: 'plex',
  baseUrl: 'http://plex:32400',
  token: 'p',
  enabled: true,
  excludedLibraryIds: [],
} as MediaSource;

const jellyfinSource = {
  id: 2,
  name: 'Home Jellyfin',
  type: 'jellyfin',
  baseUrl: 'http://jellyfin:8096',
  token: 'j',
  enabled: true,
  excludedLibraryIds: [],
} as MediaSource;

function makeItem(overrides: Partial<RemoteMediaItem> = {}): RemoteMediaItem {
  return {
    providerItemId: 'id-1',
    libraryId: 'lib1',
    libraryName: 'Movies',
    type: 'movie',
    title: 'The Matrix',
    year: 1999,
    addedAt: new Date('2023-01-01T00:00:00Z'),
    lastPlayedAt: null,
    playCount: 0,
    ratingCritic: null,
    ratingAudience: 8.7,
    filePaths: ['/media/movies/The Matrix.mkv'],
    sizeBytes: 20 * GB,
    resolution: '4k',
    versionCount: 1,
    externalIds: { tmdb: '603' },
    labels: [],
    seriesStatus: null,
    episodeCount: null,
    watchedEpisodeCount: null,
    lastEpisodeAddedAt: null,
    thumbPath: '/library/metadata/1/thumb',
    providerData: null,
    ...overrides,
  };
}

describe('mergeCrossSourceItems', () => {
  it('passes through single-source scans untouched', () => {
    const item = makeItem();
    const res = mergeCrossSourceItems([{ source: plexSource, item }], (p) => p);
    expect(res.mergedCount).toBe(0);
    expect(res.items).toHaveLength(1);
    expect(res.items[0].item).toBe(item);
  });

  it('combines playCount, latest lastPlayedAt, earliest addedAt, labels, and externalIds across Plex and Jellyfin', () => {
    const plexItem = makeItem({
      providerItemId: 'plex-101',
      addedAt: new Date('2022-06-01T00:00:00Z'),
      lastPlayedAt: new Date('2023-01-10T00:00:00Z'),
      playCount: 1,
      filePaths: ['/data/movies/The Matrix.mkv'],
      externalIds: { tmdb: '603' },
      labels: ['sci-fi'],
      thumbPath: '/library/metadata/101/thumb',
    });
    const jfItem = makeItem({
      providerItemId: 'jf-abc',
      addedAt: new Date('2026-12-30T00:00:00Z'),
      lastPlayedAt: new Date('2026-12-28T00:00:00Z'),
      playCount: 3,
      filePaths: ['/media/movies/The Matrix.mkv'],
      externalIds: { tmdb: '603', imdb: 'tt0133093' },
      labels: ['Sci-Fi', 'keep'],
      thumbPath: 'Items/jf-abc/Images/Primary',
    });

    const res = mergeCrossSourceItems(
      [
        { source: plexSource, item: plexItem },
        { source: jellyfinSource, item: jfItem },
      ],
      (p) => p,
    );

    expect(res.mergedCount).toBe(1);
    expect(res.items).toHaveLength(1);
    const merged = res.items[0].item;
    expect(res.items[0].sourceId).toBe(plexSource.id);
    expect(merged.playCount).toBe(4);
    expect(merged.lastPlayedAt?.toISOString()).toBe('2026-12-28T00:00:00.000Z');
    expect(merged.addedAt?.toISOString()).toBe('2022-06-01T00:00:00.000Z');
    expect(merged.externalIds).toEqual({ tmdb: '603', imdb: 'tt0133093' });
    expect(merged.labels).toEqual(['sci-fi', 'keep']);
    // Keeps primary's paths & thumbPath so cleanup and poster proxy stay consistent.
    expect(merged.filePaths).toEqual(['/data/movies/The Matrix.mkv']);
    expect(merged.thumbPath).toBe('/library/metadata/101/thumb');
    expect(
      (merged.providerData as { mergedSources: unknown[] }).mergedSources,
    ).toHaveLength(2);
  });

  it('fills in seriesStatus and takes max watchedEpisodeCount for shows', () => {
    const plexShow = makeItem({
      type: 'show',
      title: 'Dark',
      providerItemId: 'p-show',
      externalIds: { tvdb: '334824' },
      seriesStatus: null,
      episodeCount: 26,
      watchedEpisodeCount: 10,
      playCount: 10,
      lastPlayedAt: new Date('2024-01-01T00:00:00Z'),
    });
    const jfShow = makeItem({
      type: 'show',
      title: 'Dark',
      providerItemId: 'j-show',
      externalIds: { tvdb: '334824' },
      seriesStatus: 'ended',
      episodeCount: 26,
      watchedEpisodeCount: 26,
      playCount: 16,
      lastPlayedAt: new Date('2026-12-20T00:00:00Z'),
    });

    const res = mergeCrossSourceItems(
      [
        { source: plexSource, item: plexShow },
        { source: jellyfinSource, item: jfShow },
      ],
      (p) => p,
    );

    expect(res.items).toHaveLength(1);
    expect(res.items[0].item.seriesStatus).toBe('ended');
    expect(res.items[0].item.watchedEpisodeCount).toBe(26);
    expect(res.items[0].item.playCount).toBe(26);
    expect(res.items[0].item.lastPlayedAt?.toISOString()).toBe(
      '2026-12-20T00:00:00.000Z',
    );
  });

  it('matches items without external IDs by translated file path', () => {
    const plexHome = makeItem({
      providerItemId: 'p-home',
      title: 'Home Video',
      externalIds: {},
      filePaths: ['/data/home/trip.mp4'],
      playCount: 0,
    });
    const jfHome = makeItem({
      providerItemId: 'j-home',
      title: 'Home Video',
      externalIds: {},
      filePaths: ['/media/home/trip.mp4'],
      playCount: 2,
      lastPlayedAt: new Date('2026-11-01T00:00:00Z'),
    });

    const res = mergeCrossSourceItems(
      [
        { source: plexSource, item: plexHome },
        { source: jellyfinSource, item: jfHome },
      ],
      (p) =>
        p.startsWith('/data/') ? '/media/' + p.slice('/data/'.length) : p,
    );

    expect(res.mergedCount).toBe(1);
    expect(res.items).toHaveLength(1);
    expect(res.items[0].item.playCount).toBe(2);
  });

  it('never merges two copies from the same source and pairs 4K vs 1080p libraries cleanly', () => {
    const plex1080 = makeItem({
      providerItemId: 'p-1080',
      libraryName: 'Movies',
      filePaths: ['/media/movies/matrix-1080.mkv'],
      sizeBytes: 5 * GB,
      resolution: '1080',
      playCount: 1,
    });
    const plex4k = makeItem({
      providerItemId: 'p-4k',
      libraryName: '4K Movies',
      filePaths: ['/media/movies-4k/matrix-4k.mkv'],
      sizeBytes: 40 * GB,
      resolution: '4k',
      playCount: 0,
    });
    const jf1080 = makeItem({
      providerItemId: 'j-1080',
      libraryName: 'Movies',
      filePaths: ['/media/movies/matrix-1080.mkv'],
      sizeBytes: 5 * GB,
      resolution: '1080',
      playCount: 2,
    });
    const jf4k = makeItem({
      providerItemId: 'j-4k',
      libraryName: '4K Movies',
      filePaths: ['/media/movies-4k/matrix-4k.mkv'],
      sizeBytes: 40 * GB,
      resolution: '4k',
      playCount: 1,
    });

    const res = mergeCrossSourceItems(
      [
        { source: plexSource, item: plex1080 },
        { source: plexSource, item: plex4k },
        { source: jellyfinSource, item: jf1080 },
        { source: jellyfinSource, item: jf4k },
      ],
      (p) => p,
    );

    expect(res.mergedCount).toBe(2);
    expect(res.items).toHaveLength(2);
    const lib1080 = res.items.find((i) => i.item.libraryName === 'Movies')!;
    const lib4k = res.items.find((i) => i.item.libraryName === '4K Movies')!;
    expect(lib1080.item.playCount).toBe(3);
    expect(lib4k.item.playCount).toBe(1);
  });

  it('matches items under different mount prefixes via relative path suffix without colliding generic season folders', () => {
    const plexShowA = makeItem({
      type: 'show',
      providerItemId: 'p-a',
      title: 'Show A',
      year: null,
      externalIds: {},
      filePaths: ['/data/tvshows/Show A/Season 01/S01E01.mkv'],
      playCount: 1,
    });
    const jfShowA = makeItem({
      type: 'show',
      providerItemId: 'j-a',
      title: 'Show A',
      year: null,
      externalIds: {},
      filePaths: ['/media/shows/Show A/Season 01/S01E01.mkv'],
      playCount: 2,
    });
    const jfShowB = makeItem({
      type: 'show',
      providerItemId: 'j-b',
      title: 'Show B',
      year: null,
      externalIds: {},
      filePaths: ['/media/shows/Show B/Season 01/S01E01.mkv'],
      playCount: 0,
    });

    const res = mergeCrossSourceItems(
      [
        { source: plexSource, item: plexShowA },
        { source: jellyfinSource, item: jfShowA },
        { source: jellyfinSource, item: jfShowB },
      ],
      (p) => p,
    );

    expect(res.mergedCount).toBe(1);
    expect(res.items).toHaveLength(2);
    const mergedA = res.items.find((i) => i.item.title === 'Show A')!;
    expect(mergedA.item.playCount).toBe(3);
    expect(mergedA.mergedSources).toHaveLength(2);
  });

  it('falls back to normalized title + exact year when external IDs are disjoint, while rejecting conflicting IDs or different years', () => {
    const plexShameless = makeItem({
      type: 'show',
      providerItemId: 'p-sh',
      title: 'Shameless (US)',
      year: 2011,
      externalIds: { tmdb: '34307' },
      filePaths: ['/data/tv/shameless/s01e01.mkv'],
      playCount: 4,
    });
    const jfShameless = makeItem({
      type: 'show',
      providerItemId: 'j-sh',
      title: 'Shameless',
      year: 2011,
      externalIds: { tvdb: '161511' },
      filePaths: [],
      sizeBytes: 0,
      playCount: 2,
    });
    // Same title, different year -> must NOT merge.
    const plexHocUs = makeItem({
      type: 'show',
      providerItemId: 'p-hoc-us',
      title: 'House of Cards',
      year: 2013,
      externalIds: { tvdb: '262980' },
      filePaths: ['/data/tv/hoc-us/s01e01.mkv'],
    });
    const jfHocUk = makeItem({
      type: 'show',
      providerItemId: 'j-hoc-uk',
      title: 'House of Cards',
      year: 1990,
      externalIds: { tvdb: '79861' },
      filePaths: ['/media/shows/hoc-uk/s01e01.mkv'],
    });
    // Same title + year, but conflicting TVDB ID -> must NOT merge.
    const plexConflict = makeItem({
      type: 'show',
      providerItemId: 'p-c1',
      title: 'Duplicate Name',
      year: 2020,
      externalIds: { tvdb: '111' },
      filePaths: ['/data/tv/dup1/ep.mkv'],
    });
    const jfConflict = makeItem({
      type: 'show',
      providerItemId: 'j-c2',
      title: 'Duplicate Name',
      year: 2020,
      externalIds: { tvdb: '222' },
      filePaths: ['/media/shows/dup2/ep.mkv'],
    });

    const res = mergeCrossSourceItems(
      [
        { source: plexSource, item: plexShameless },
        { source: jellyfinSource, item: jfShameless },
        { source: plexSource, item: plexHocUs },
        { source: jellyfinSource, item: jfHocUk },
        { source: plexSource, item: plexConflict },
        { source: jellyfinSource, item: jfConflict },
      ],
      (p) => p,
    );

    expect(res.mergedCount).toBe(1);
    expect(res.items).toHaveLength(5);
    const shameless = res.items.find((i) => i.item.title === 'Shameless (US)')!;
    expect(shameless.item.playCount).toBe(6);
    expect(shameless.item.externalIds).toEqual({
      tmdb: '34307',
      tvdb: '161511',
    });
    expect(shameless.mergedSources).toHaveLength(2);
  });
});

describe('ScanService cross-source aggregation integration', () => {
  let ds: DataSource;
  let scanService: ScanService;

  beforeEach(async () => {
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

    const settings = new SettingsService(ds.getRepository(AppSetting));
    const activity = new ActivityService(ds.getRepository(ActivityLog));
    const rules = new RulesService(
      ds.getRepository(RuleConfig),
      ds.getRepository(CustomRule),
    );
    await rules.onModuleInit();

    const twoYearsAgo = new Date(Date.now() - 730 * 86_400_000);
    const yesterday = new Date(Date.now() - 86_400_000);

    const plexItems: RemoteMediaItem[] = [
      // Unwatched on Plex, but watched yesterday on Jellyfin → must NOT be flagged.
      makeItem({
        providerItemId: 'p-watched-on-jf',
        title: 'Watched On Jellyfin',
        externalIds: { tmdb: '100' },
        addedAt: twoYearsAgo,
        playCount: 0,
        lastPlayedAt: null,
        sizeBytes: 25 * GB,
        filePaths: ['/media/watched.mkv'],
      }),
      // Unwatched on both → must produce ONE recommendation, not two.
      makeItem({
        providerItemId: 'p-unwatched',
        title: 'Nobody Watched Anywhere',
        externalIds: { tmdb: '200' },
        addedAt: twoYearsAgo,
        playCount: 0,
        lastPlayedAt: null,
        sizeBytes: 30 * GB,
        filePaths: ['/media/unwatched.mkv'],
      }),
      // Tagged 'keep' on Jellyfin only → must NOT be flagged.
      makeItem({
        providerItemId: 'p-keep-jf',
        title: 'Tagged Keep On Jellyfin',
        externalIds: { tmdb: '300' },
        addedAt: twoYearsAgo,
        playCount: 0,
        lastPlayedAt: null,
        sizeBytes: 10 * GB,
        filePaths: ['/media/keep.mkv'],
      }),
    ];

    const jfItems: RemoteMediaItem[] = [
      makeItem({
        providerItemId: 'j-watched-on-jf',
        title: 'Watched On Jellyfin',
        externalIds: { tmdb: '100' },
        addedAt: twoYearsAgo,
        playCount: 2,
        lastPlayedAt: yesterday,
        sizeBytes: 25 * GB,
        filePaths: ['/media/watched.mkv'],
      }),
      makeItem({
        providerItemId: 'j-unwatched',
        title: 'Nobody Watched Anywhere',
        externalIds: { tmdb: '200' },
        addedAt: twoYearsAgo,
        playCount: 0,
        lastPlayedAt: null,
        sizeBytes: 30 * GB,
        filePaths: ['/media/unwatched.mkv'],
      }),
      makeItem({
        providerItemId: 'j-keep-jf',
        title: 'Tagged Keep On Jellyfin',
        externalIds: { tmdb: '300' },
        addedAt: twoYearsAgo,
        playCount: 0,
        lastPlayedAt: null,
        sizeBytes: 10 * GB,
        labels: ['keep'],
        filePaths: ['/media/keep.mkv'],
      }),
      // Empty 0 B ghost folder left behind in Jellyfin only → must be skipped
      // and never recommended for deletion.
      makeItem({
        providerItemId: 'j-empty-ghost',
        type: 'show',
        libraryName: 'Shows',
        title: 'Empty Ghost Show',
        year: 2016,
        externalIds: { tvdb: '999999' },
        addedAt: twoYearsAgo,
        playCount: 0,
        lastPlayedAt: null,
        sizeBytes: 0,
        resolution: null,
        filePaths: [],
      }),
    ];

    const registry = {
      get: (type: string) => ({
        type,
        displayName: type,
        capabilities: {
          perUserHistory: true,
          labels: true,
          multiVersion: true,
        },
        testConnection: () => Promise.resolve({ ok: true, message: 'ok' }),
        listLibraries: () =>
          Promise.resolve([
            { id: 'lib1', name: 'Movies', mediaType: 'movie' as const },
          ]),
        fetchItems: () =>
          Promise.resolve(type === 'plex' ? plexItems : jfItems),
        imageUrl: () => null,
      }),
    } as unknown as ProviderRegistry;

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
      {
        adviseAfterScan: jest.fn().mockResolvedValue(undefined),
      } as unknown as AiAdvisorService,
      settings,
    );

    await ds.getRepository(MediaSource).save([
      ds.getRepository(MediaSource).create({
        name: 'Plex',
        type: 'plex',
        baseUrl: 'http://plex',
        token: 'p',
        enabled: true,
        excludedLibraryIds: [],
      }),
      ds.getRepository(MediaSource).create({
        name: 'Jellyfin',
        type: 'jellyfin',
        baseUrl: 'http://jellyfin',
        token: 'j',
        enabled: true,
        excludedLibraryIds: [],
      }),
    ]);
  });

  afterEach(async () => {
    await ds.destroy();
  });

  it('merges watch state and deduplicates items, size totals, and recommendations across Plex and Jellyfin', async () => {
    const scans = ds.getRepository(Scan);
    const scan = await scans.save(scans.create({}));
    const sources = await ds
      .getRepository(MediaSource)
      .find({ order: { id: 'ASC' } });
    await (
      scanService as unknown as {
        run(scan: Scan, sources: MediaSource[]): Promise<void>;
      }
    ).run(scan, sources);

    const finished = (await scans.findOneBy({ id: scan.id }))!;
    expect(finished.status).toBe('completed');
    // 3 unique movies, NOT 6, and 65 GB total, NOT 130 GB.
    expect(finished.itemCount).toBe(3);
    expect(Number(finished.totalSizeBytes)).toBe(65 * GB);

    const recs = await ds.getRepository(Recommendation).find({
      where: { scanId: scan.id },
      relations: { mediaItem: true },
    });
    expect(recs).toHaveLength(1);
    expect(recs[0].mediaItem.title).toBe('Nobody Watched Anywhere');
  });
});
