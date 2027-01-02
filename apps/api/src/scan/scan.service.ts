import {
  ConflictException,
  Injectable,
  Logger,
  OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Scan } from '../database/entities/scan.entity';
import { MediaItem } from '../database/entities/media-item.entity';
import { MediaSource } from '../database/entities/media-source.entity';
import { ProtectedItem } from '../database/entities/protected-item.entity';
import { SettledItem } from '../database/entities/settled-item.entity';
import { RecycleBinEntry } from '../database/entities/recycle-bin-entry.entity';
import { Recommendation } from '../database/entities/recommendation.entity';
import { ProviderRegistry } from '../providers/provider-registry.service';
import { RemoteMediaItem } from '../providers/media-server-provider.interface';
import {
  RulesService,
  KEEP_LABEL,
  MIN_RECOMMENDATION_SCORE,
} from '../rules/rules.service';
import { ActivityService } from '../activity/activity.service';
import { AiAdvisorService } from '../ai/ai-advisor.service';
import { SettingsService } from '../settings/settings.service';
import { gb } from '../rules/rule.interface';
import {
  mergeCrossSourceItems,
  MergedSourceSummary,
  ScannedRemoteItem,
} from './cross-source-merge';

@Injectable()
export class ScanService implements OnModuleInit {
  private readonly logger = new Logger(ScanService.name);
  private running = false;

  constructor(
    @InjectRepository(Scan) private readonly scans: Repository<Scan>,
    @InjectRepository(MediaItem) private readonly items: Repository<MediaItem>,
    @InjectRepository(MediaSource)
    private readonly sources: Repository<MediaSource>,
    @InjectRepository(Recommendation)
    private readonly recommendations: Repository<Recommendation>,
    @InjectRepository(ProtectedItem)
    private readonly protectedItems: Repository<ProtectedItem>,
    @InjectRepository(SettledItem)
    private readonly settledItems: Repository<SettledItem>,
    @InjectRepository(RecycleBinEntry)
    private readonly binEntries: Repository<RecycleBinEntry>,
    private readonly registry: ProviderRegistry,
    private readonly rules: RulesService,
    private readonly activity: ActivityService,
    private readonly aiAdvisor: AiAdvisorService,
    private readonly settings: SettingsService,
  ) {}

  get isRunning(): boolean {
    return this.running;
  }

  /** Recover from a container restart mid-scan so rows never stay 'running'. */
  async onModuleInit(): Promise<void> {
    const stale = await this.scans.update(
      { status: 'running' },
      {
        status: 'failed',
        error: 'Interrupted by server restart',
        finishedAt: new Date(),
      },
    );
    if (stale.affected) {
      this.logger.warn(
        `Marked ${stale.affected} interrupted scan(s) as failed after restart`,
      );
    }
  }

  /** Kick off a scan in the background; returns the scan row immediately. */
  async start(): Promise<Scan> {
    if (this.running) throw new ConflictException('A scan is already running');
    const enabledSources = await this.sources.find({
      where: { enabled: true },
      order: { id: 'ASC' },
    });
    if (enabledSources.length === 0) {
      throw new ConflictException('No enabled media sources configured');
    }
    this.running = true;
    const scan = await this.scans.save(this.scans.create({}));
    await this.activity.log('scan.started', `Scan #${scan.id} started`);
    void this.run(scan, enabledSources)
      .catch(async (err: Error) => {
        this.logger.error(`Scan #${scan.id} failed: ${err.message}`, err.stack);
        await this.scans.update(scan.id, {
          status: 'failed',
          error: err.message,
          finishedAt: new Date(),
        });
        await this.activity.log(
          'scan.failed',
          `Scan #${scan.id} failed: ${err.message}`,
        );
      })
      .finally(() => (this.running = false));
    return scan;
  }

  private async run(scan: Scan, enabledSources: MediaSource[]): Promise<void> {
    const startedAt = Date.now();
    this.logger.log(
      `Scan #${scan.id}: starting over ${enabledSources.length} source(s): ${enabledSources
        .map((s) => `${s.name} (${s.type})`)
        .join(', ')}`,
    );

    const scanned: ScannedRemoteItem[] = [];
    for (const source of enabledSources) {
      const provider = this.registry.get(source.type);
      const libraries = (await provider.listLibraries(source)).filter(
        (lib) => !source.excludedLibraryIds.includes(lib.id),
      );
      this.logger.log(
        `Scan #${scan.id}: ${source.name} has ${libraries.length} librar${libraries.length === 1 ? 'y' : 'ies'} to scan`,
      );
      for (const library of libraries) {
        const remote = await provider.fetchItems(source, library);
        for (const item of remote) scanned.push({ source, item });
        this.logger.log(
          `Scan #${scan.id}: ${source.name}/${library.name} → ${remote.length} items`,
        );
      }
    }

    const mappings = await this.settings.get('pathMappings');
    const { items: merged, mergedCount } = mergeCrossSourceItems(scanned, (p) =>
      this.settings.translatePath(p, mappings),
    );
    if (mergedCount > 0) {
      this.logger.log(
        `Scan #${scan.id}: combined ${mergedCount} item(s) seen across multiple sources`,
      );
    }

    // Drop empty ghost entries with no media files and 0 bytes (e.g. leftover
    // empty show folders that Jellyfin still indexes after episodes are gone).
    // Filtering happens *after* cross-source merging so any watch history on a
    // 0-file entry still folds into its populated twin on another server first.
    const populated = merged.filter(
      (m) => m.item.filePaths.length > 0 || m.item.sizeBytes > 0,
    );
    const emptyCount = merged.length - populated.length;
    if (emptyCount > 0) {
      this.logger.log(
        `Scan #${scan.id}: skipped ${emptyCount} empty item(s) with no media files (0 B)`,
      );
    }

    const rows = populated.map((m) =>
      this.toEntity(m.item, scan.id, m.sourceId),
    );
    for (let i = 0; i < rows.length; i += 200) {
      await this.items.save(rows.slice(i, i + 200));
    }
    const itemCount = rows.length;
    const totalSizeBytes = rows.reduce(
      (sum, r) => sum + Number(r.sizeBytes),
      0,
    );

    await this.resolveDowngrades(scan);
    const { count, bytes } = await this.generateRecommendations(scan);
    this.logger.log(
      `Scan #${scan.id}: completed in ${Math.round((Date.now() - startedAt) / 1000)}s — ` +
        `${itemCount} items (${gb(totalSizeBytes)}), ${count} recommendations (${gb(bytes)} reclaimable)`,
    );

    await this.scans.update(scan.id, {
      status: 'completed',
      itemCount,
      totalSizeBytes,
      recommendationCount: count,
      reclaimableBytes: bytes,
      finishedAt: new Date(),
    });
    await this.aiAdvisor.adviseAfterScan(scan.id);
    try {
      await this.pruneOldScans();
    } catch (err) {
      this.logger.error(`Scan pruning failed: ${(err as Error).message}`);
    }
    await this.activity.log(
      'scan.completed',
      `Scan #${scan.id} finished: ${itemCount} items, ${count} recommendations, ${gb(bytes)} reclaimable`,
      {
        scanId: scan.id,
        itemCount,
        recommendationCount: count,
        reclaimableBytes: bytes,
      },
    );
  }

  /**
   * Close the loop on pending downgrades: when this scan sees the item with
   * a smaller file than the recommendation was computed from, the *arr has
   * replaced it — mark the recommendation downgraded and credit the size
   * difference as reclaimed space. Items still at full size (the *arr hasn't
   * found a release yet, or the target profile still allows the current
   * quality) simply stay in 'downgrading' until a later scan.
   */
  private async resolveDowngrades(scan: Scan): Promise<void> {
    const pending = await this.recommendations.find({
      where: { status: 'downgrading' },
      relations: { mediaItem: true },
    });
    for (const rec of pending) {
      let fresh = await this.items.findOneBy({
        scanId: scan.id,
        sourceId: rec.mediaItem.sourceId,
        providerItemId: rec.mediaItem.providerItemId,
      });
      // Plex deletes a movie record whose files all vanished and creates a
      // NEW one when the replacement imports, so the provider item id does
      // not survive a downgrade — fall back to the external ids, which do.
      if (!fresh) fresh = await this.findByExternalIds(scan.id, rec.mediaItem);
      if (!fresh) continue; // source disabled or item gone — leave pending
      const before = Number(rec.mediaItem.sizeBytes);
      const after = Number(fresh.sizeBytes);
      if (after <= 0 || after >= before) continue;
      const freed = before - after;
      await this.recommendations.update(rec.id, {
        status: 'downgraded',
        resolvedAt: new Date(),
      });
      await this.activity.log(
        'downgrade.completed',
        `Downgrade of "${rec.mediaItem.title}" completed: ${gb(before)} → ${gb(after)}, freed ${gb(freed)}`,
        {
          recommendationId: rec.id,
          title: rec.mediaItem.title,
          beforeBytes: before,
          afterBytes: after,
        },
        freed,
      );
      this.logger.log(
        `Scan #${scan.id}: "${rec.mediaItem.title}" downgraded, freed ${gb(freed)}`,
      );
    }
  }

  /**
   * Keep the database bounded: every scan stores a full copy of the library,
   * so scans beyond the configured retention are deleted (their items and
   * recommendations cascade away; settled/protected decisions live in their
   * own tables and the activity log keeps the audit trail). A scan is kept
   * while any of its recommendations still has live work attached — a
   * pending downgrade, or files sitting in the recycle bin — because
   * deleting those rows would cascade away the bin bookkeeping while the
   * files are still on disk.
   */
  private async pruneOldScans(): Promise<void> {
    const general = await this.settings.get('general');
    const keep = Math.max(2, general.scanRetentionCount);
    const recent = await this.scans.find({
      order: { id: 'DESC' },
      take: keep,
      select: { id: true },
    });
    if (recent.length < keep) return;
    const cutoff = recent[recent.length - 1].id;
    const candidates = await this.scans
      .createQueryBuilder('s')
      .where('s.id < :cutoff', { cutoff })
      .getMany();
    let pruned = 0;
    let blocked = 0;
    for (const old of candidates) {
      const blocking = await this.recommendations
        .createQueryBuilder('r')
        .where('r.scanId = :id', { id: old.id })
        .andWhere(
          "(r.status = 'downgrading' OR EXISTS (SELECT 1 FROM recycle_bin_entry b WHERE b.recommendationId = r.id AND b.status = 'binned'))",
        )
        .getCount();
      if (blocking > 0) {
        blocked++;
        continue;
      }
      await this.scans.delete(old.id);
      pruned++;
    }
    if (pruned) {
      this.logger.log(
        `Pruned ${pruned} old scan(s) beyond the last ${keep}` +
          (blocked ? ` (${blocked} kept: live work attached)` : ''),
      );
      await this.activity.log(
        'scan.pruned',
        `Pruned ${pruned} old scan(s) beyond the last ${keep} — settled decisions and this audit trail are unaffected`,
        { pruned, blocked, keep },
      );
    }
  }

  /** Find an item in this scan by any of another item's external ids. */
  private async findByExternalIds(
    scanId: number,
    old: MediaItem,
  ): Promise<MediaItem | null> {
    for (const sameSourceOnly of [true, false]) {
      for (const [kind, value] of Object.entries(old.externalIds ?? {})) {
        if (!value) continue;
        const qb = this.items
          .createQueryBuilder('i')
          .where('i.scanId = :scanId', { scanId })
          .andWhere('i.type = :type', { type: old.type })
          .andWhere('i.externalIds LIKE :pattern', {
            pattern: `%"${kind}":"${value}"%`,
          });
        if (sameSourceOnly) {
          qb.andWhere('i.sourceId = :sourceId', { sourceId: old.sourceId });
        }
        const found = await qb.getOne();
        if (found) return found;
      }
    }
    return null;
  }

  /**
   * Identity keys for the settled/protected checks: the provider's item id
   * plus every external id (for this source and any merged cross-source
   * identities), so a decision survives the media server re-creating the item
   * or adding a second media server against the same library.
   */
  private itemKeys(item: {
    sourceId: number;
    providerItemId: string;
    type?: MediaItem['type'];
    externalIds: MediaItem['externalIds'] | null;
    providerData?: Record<string, unknown> | null;
  }): string[] {
    const keys = new Set<string>([`${item.sourceId}:${item.providerItemId}`]);
    const sourceIds = new Set<number>([item.sourceId]);

    const merged = item.providerData?.mergedSources as
      MergedSourceSummary[] | undefined;
    if (Array.isArray(merged)) {
      for (const m of merged) {
        keys.add(`${m.sourceId}:${m.providerItemId}`);
        sourceIds.add(m.sourceId);
      }
    }

    for (const [kind, value] of Object.entries(item.externalIds ?? {}) as [
      keyof MediaItem['externalIds'],
      string | undefined,
    ][]) {
      if (!value) continue;
      for (const sid of sourceIds) keys.add(`${sid}:${kind}:${value}`);
      // IMDB and TVDB ids are globally unique across media types, so a
      // protection/dismissal survives even if the original source is removed.
      if (kind === 'imdb' || kind === 'tvdb') {
        keys.add(`ext:${kind}:${value.toLowerCase()}`);
      } else if (kind === 'tmdb' && item.type) {
        keys.add(`ext:${item.type}:tmdb:${value.toLowerCase()}`);
      }
    }
    return [...keys];
  }

  private async generateRecommendations(
    scan: Scan,
  ): Promise<{ count: number; bytes: number }> {
    const configs = new Map(
      (await this.rules.getConfigs()).map((c) => [c.key, c]),
    );
    const customRules = await this.rules.getEnabledCustomRules();
    const protectedSet = new Set(
      (await this.protectedItems.find()).flatMap((p) => this.itemKeys(p)),
    );
    // Respect earlier decisions: an item the user rejected stays rejected,
    // and an item they chose to downgrade (pending or confirmed) is settled —
    // re-suggesting its deletion would second-guess the user. The durable
    // settled_item table survives scan pruning; keys cover both the provider
    // item id and external ids (see itemKeys).
    const dismissed = new Set(
      (await this.settledItems.find()).flatMap((s) => this.itemKeys(s)),
    );

    // Do not re-suggest items already sitting in the recycle bin (or already
    // purged while Plex/Jellyfin still holds a stale ghost entry before its
    // own library scan / trash empty completes). Restored items become
    // eligible again; a freshly re-downloaded copy with a newer addedAt after
    // a purge is also evaluated normally.
    const binHistory = await this.binEntries.find({
      where: { status: In(['binned', 'purged']) },
      relations: { recommendation: { mediaItem: true } },
    });
    const binnedSet = new Set<string>();
    const purgedMovedAtByKey = new Map<string, number>();
    for (const entry of binHistory) {
      const prev = entry.recommendation?.mediaItem;
      if (!prev) continue;
      const entryKeys = this.itemKeys(prev);
      if (entry.status === 'binned') {
        for (const k of entryKeys) binnedSet.add(k);
      } else if (entry.status === 'purged' && entry.origin === 'delete') {
        const movedMs = new Date(entry.movedAt).getTime();
        for (const k of entryKeys) {
          const existing = purgedMovedAtByKey.get(k) ?? 0;
          if (movedMs > existing) purgedMovedAtByKey.set(k, movedMs);
        }
      }
    }

    const items = await this.items.findBy({ scanId: scan.id });
    this.logger.log(
      `Scan #${scan.id}: evaluating rules for ${items.length} items ` +
        `(${protectedSet.size} protected, ${dismissed.size} previously dismissed, ${binnedSet.size ? `${binHistory.filter((b) => b.status === 'binned').length} binned, ` : ''}${customRules.length} custom rule(s))`,
    );
    const sourceRows = await this.sources.findBy({
      id: In([...new Set(items.map((i) => i.sourceId))]),
    });
    const capsBySource = new Map(
      sourceRows.map((s) => [s.id, this.registry.get(s.type).capabilities]),
    );

    let count = 0;
    let bytes = 0;
    const now = new Date();
    const toSave: Recommendation[] = [];
    for (const item of items) {
      // Never suggest deleting an item with no files or 0 bytes to reclaim.
      if (item.filePaths.length === 0 || Number(item.sizeBytes) <= 0) continue;
      const keys = this.itemKeys(item);
      if (
        keys.some(
          (k) => protectedSet.has(k) || dismissed.has(k) || binnedSet.has(k),
        )
      ) {
        continue;
      }
      let purgedMovedMs = 0;
      for (const k of keys) {
        const ms = purgedMovedAtByKey.get(k);
        if (ms && ms > purgedMovedMs) purgedMovedMs = ms;
      }
      if (purgedMovedMs > 0) {
        const newestImportMs = Math.max(
          item.addedAt ? new Date(item.addedAt).getTime() : 0,
          item.lastEpisodeAddedAt
            ? new Date(item.lastEpisodeAddedAt).getTime()
            : 0,
        );
        if (newestImportMs <= purgedMovedMs) continue;
      }
      if (item.labels.some((l) => l.toLowerCase() === KEEP_LABEL)) continue;
      const caps = capsBySource.get(item.sourceId);
      if (!caps) continue;
      const reasons = this.rules.evaluateItem(
        item,
        caps,
        configs,
        customRules,
        now,
      );
      const totalScore = reasons.reduce((sum, r) => sum + r.points, 0);
      if (totalScore < MIN_RECOMMENDATION_SCORE) continue;
      toSave.push(
        this.recommendations.create({
          scanId: scan.id,
          mediaItemId: item.id,
          totalScore,
          reasons,
          sizeBytes: item.sizeBytes,
        }),
      );
      count += 1;
      bytes += Number(item.sizeBytes);
    }
    for (let i = 0; i < toSave.length; i += 200) {
      await this.recommendations.save(toSave.slice(i, i + 200));
    }
    if (count > 0) {
      await this.activity.log(
        'recommendation.created',
        `Scan #${scan.id} produced ${count} cleanup recommendations (${gb(bytes)})`,
        { scanId: scan.id, count, bytes },
      );
    }
    return { count, bytes };
  }

  private toEntity(
    r: RemoteMediaItem,
    scanId: number,
    sourceId: number,
  ): MediaItem {
    return this.items.create({
      scanId,
      sourceId,
      providerItemId: r.providerItemId,
      libraryId: r.libraryId,
      libraryName: r.libraryName,
      type: r.type,
      title: r.title,
      year: r.year,
      addedAt: r.addedAt,
      lastPlayedAt: r.lastPlayedAt,
      playCount: r.playCount,
      ratingCritic: r.ratingCritic,
      ratingAudience: r.ratingAudience,
      filePaths: r.filePaths,
      sizeBytes: r.sizeBytes,
      resolution: r.resolution,
      versionCount: r.versionCount,
      externalIds: r.externalIds,
      labels: r.labels,
      seriesStatus: r.seriesStatus,
      episodeCount: r.episodeCount,
      watchedEpisodeCount: r.watchedEpisodeCount,
      lastEpisodeAddedAt: r.lastEpisodeAddedAt,
      thumbPath: r.thumbPath,
      providerData: r.providerData,
    });
  }

  async list(limit = 20): Promise<Scan[]> {
    return this.scans.find({ order: { id: 'DESC' }, take: limit });
  }

  async latest(): Promise<Scan | null> {
    return this.scans.findOne({ where: {}, order: { id: 'DESC' } });
  }
}
