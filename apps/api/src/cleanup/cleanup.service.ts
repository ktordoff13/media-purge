import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { promises as fs } from 'fs';
import * as path from 'path';
import { Recommendation } from '../database/entities/recommendation.entity';
import {
  MovedFile,
  RecycleBinEntry,
} from '../database/entities/recycle-bin-entry.entity';
import { SettledItem } from '../database/entities/settled-item.entity';
import { ProtectedItem } from '../database/entities/protected-item.entity';
import { MediaItem } from '../database/entities/media-item.entity';
import { SettingsService } from '../settings/settings.service';
import { ActivityService } from '../activity/activity.service';
import { ArrService, DowngradeBegin } from '../arr/arr.service';
import { gb } from '../rules/rule.interface';

@Injectable()
export class CleanupService implements OnModuleInit {
  private readonly logger = new Logger(CleanupService.name);

  constructor(
    @InjectRepository(Recommendation)
    private readonly recs: Repository<Recommendation>,
    @InjectRepository(RecycleBinEntry)
    private readonly bin: Repository<RecycleBinEntry>,
    @InjectRepository(SettledItem)
    private readonly settled: Repository<SettledItem>,
    @InjectRepository(ProtectedItem)
    private readonly protectedItems: Repository<ProtectedItem>,
    @InjectRepository(MediaItem)
    private readonly items: Repository<MediaItem>,
    private readonly settings: SettingsService,
    private readonly activity: ActivityService,
    private readonly arr: ArrService,
  ) {}

  /**
   * Backfill the durable decision tables from data written by older
   * versions. Idempotent; runs at every startup, does nothing once caught up.
   */
  async onModuleInit(): Promise<void> {
    // Older protections lack external ids; capture them from scan data first.
    const bare = await this.protectedItems.findBy({ externalIds: IsNull() });
    for (const p of bare) {
      const item = await this.items.findOne({
        where: { sourceId: p.sourceId, providerItemId: p.providerItemId },
        order: { id: 'DESC' },
      });
      if (item && Object.keys(item.externalIds ?? {}).length) {
        await this.protectedItems.update(p.id, {
          externalIds: item.externalIds,
        });
      }
    }

    // Items on the protected list also have their recommendation marked
    // 'dismissed' — skip them here so removing protection later does not
    // leave a permanent settled_item suppression behind.
    const protectedKeys = new Set(
      (await this.protectedItems.find()).map(
        (p) => `${p.sourceId}:${p.providerItemId}`,
      ),
    );

    const decided = await this.recs.find({
      where: [
        { status: 'dismissed' },
        { status: 'downgrading' },
        { status: 'downgraded' },
      ],
      relations: { mediaItem: true },
    });
    let added = 0;
    for (const rec of decided) {
      if (
        rec.status === 'dismissed' &&
        protectedKeys.has(
          `${rec.mediaItem.sourceId}:${rec.mediaItem.providerItemId}`,
        )
      ) {
        continue;
      }
      const created = await this.settle(
        rec.mediaItem,
        rec.status === 'dismissed' ? 'dismissed' : 'downgraded',
      );
      if (created) added++;
    }
    if (added)
      this.logger.log(
        `Backfilled ${added} settled item(s) from recommendation history`,
      );
  }

  /**
   * Record a settled decision durably (survives scan pruning and the media
   * server re-creating the item). Returns whether a new row was created.
   */
  private async settle(
    item: MediaItem,
    reason: 'dismissed' | 'downgraded',
  ): Promise<boolean> {
    const existing = await this.settled.findOneBy({
      sourceId: item.sourceId,
      providerItemId: item.providerItemId,
    });
    if (existing) {
      if (existing.reason !== reason)
        await this.settled.update(existing.id, { reason });
      return false;
    }
    await this.settled.save(
      this.settled.create({
        sourceId: item.sourceId,
        providerItemId: item.providerItemId,
        externalIds: item.externalIds ?? {},
        title: item.title,
        reason,
      }),
    );
    return true;
  }

  private async unsettle(item: MediaItem): Promise<void> {
    await this.settled.delete({
      sourceId: item.sourceId,
      providerItemId: item.providerItemId,
    });
  }

  /**
   * Approve a recommendation: unmonitor in Radarr/Sonarr (when configured),
   * then move the item's files into the recycle bin. In dry-run mode nothing
   * is touched — the would-be actions are logged and the recommendation
   * stays open.
   */
  async approve(
    recommendationId: number,
    onFileProgress?: (done: number, total: number) => void,
  ): Promise<{ dryRun: boolean; message: string }> {
    // The file move can take minutes across filesystems; a second approve for
    // the same recommendation meanwhile would copy the files again.
    if (this.approving.has(recommendationId)) {
      throw new ConflictException(
        `Recommendation ${recommendationId} is already being processed — the files are on their way to the recycle bin`,
      );
    }
    this.approving.add(recommendationId);
    try {
      return await this.doApprove(recommendationId, onFileProgress);
    } finally {
      this.approving.delete(recommendationId);
    }
  }

  private readonly approving = new Set<number>();
  private readonly binBusy = new Set<number>();

  private async doApprove(
    recommendationId: number,
    onFileProgress?: (done: number, total: number) => void,
  ): Promise<{ dryRun: boolean; message: string }> {
    const rec = await this.recs.findOne({
      where: { id: recommendationId },
      relations: { mediaItem: true },
    });
    if (!rec)
      throw new NotFoundException(
        `Recommendation ${recommendationId} not found`,
      );
    if (rec.status !== 'open') {
      throw new BadRequestException(
        `Recommendation ${recommendationId} is already ${rec.status}`,
      );
    }

    const general = await this.settings.get('general');
    const mappings = await this.settings.get('pathMappings');
    const item = rec.mediaItem;
    const localPaths = item.filePaths.map((p) =>
      this.settings.translatePath(p, mappings),
    );

    if (general.dryRun) {
      await this.activity.log(
        'recommendation.approved',
        `[DRY RUN] Would move "${item.title}" (${gb(Number(item.sizeBytes))}, ${localPaths.length} files) to the recycle bin`,
        {
          recommendationId: rec.id,
          title: item.title,
          paths: localPaths,
          reasons: rec.reasons,
        },
        0,
        true,
      );
      return {
        dryRun: true,
        message: `Dry run: would move ${localPaths.length} file(s) to the recycle bin. Disable dry-run in Settings to act for real.`,
      };
    }

    const missing: string[] = [];
    for (const p of localPaths) {
      try {
        await fs.access(p);
      } catch {
        missing.push(p);
      }
    }
    if (missing.length === localPaths.length && localPaths.length > 0) {
      throw new BadRequestException(
        `None of the item's files are reachable from this container (checked ${missing[0]}). ` +
          'Check your path mappings in Settings and that the media share is mounted.',
      );
    }

    if (missing.length) {
      this.logger.warn(
        `"${item.title}": ${missing.length}/${localPaths.length} file(s) unreachable, skipping them (first: ${missing[0]})`,
      );
    }

    const arrNote = await this.arr.unmonitor(item);
    if (arrNote) this.logger.log(`"${item.title}": ${arrNote}`);

    const toMove = localPaths.filter((p) => !missing.includes(p));
    const moved = await this.moveBatchToBin(
      rec.id,
      item.title,
      toMove,
      general.recycleBinDir,
      onFileProgress,
    );

    const purgeAfter = new Date(
      Date.now() + general.retentionDays * 86_400_000,
    );
    const entry = await this.bin.save(
      this.bin.create({
        recommendationId: rec.id,
        title: item.title,
        files: moved,
        sizeBytes: item.sizeBytes,
        purgeAfter,
      }),
    );
    await this.recs.update(rec.id, {
      status: 'approved',
      resolvedAt: new Date(),
    });
    await this.activity.log(
      'bin.moved',
      `Moved "${item.title}" (${gb(Number(item.sizeBytes))}, ${moved.length} files) to the recycle bin — purges ${purgeAfter.toISOString().slice(0, 10)}`,
      {
        recommendationId: rec.id,
        binEntryId: entry.id,
        title: item.title,
        files: moved,
        reasons: rec.reasons,
        skippedMissing: missing,
        arrNote,
      },
    );
    return {
      dryRun: false,
      message: `Moved ${moved.length} file(s) to the recycle bin.${arrNote ? ' ' + arrNote : ''}`,
    };
  }

  /**
   * Downgrade instead of delete. The *arr never replaces a file it already
   * considers good enough — even a disallowed higher quality "meets cutoff" —
   * so the flow is: switch the *arr entry to the smaller profile, park the
   * original files in THIS app's recycle bin (restorable for the retention
   * window), make the *arr rescan so it notices the gap, and trigger a
   * search. The next scan confirms the smaller file and credits the size
   * difference as reclaimed space. Honors dry-run mode. May be called again
   * while 'downgrading' to retry a stalled attempt.
   */
  async downgrade(
    recommendationId: number,
    onFileProgress?: (done: number, total: number) => void,
  ): Promise<{ dryRun: boolean; message: string }> {
    // The park step can take minutes for a big remux; a client that times
    // out and retries meanwhile must not start a second move of the same
    // files. Same guard approve() uses.
    if (this.approving.has(recommendationId)) {
      throw new ConflictException(
        `Recommendation ${recommendationId} is already being processed — the files are on their way to the recycle bin`,
      );
    }
    this.approving.add(recommendationId);
    try {
      return await this.doDowngrade(recommendationId, onFileProgress);
    } finally {
      this.approving.delete(recommendationId);
    }
  }

  private async doDowngrade(
    recommendationId: number,
    onFileProgress?: (done: number, total: number) => void,
  ): Promise<{ dryRun: boolean; message: string }> {
    const rec = await this.recs.findOne({
      where: { id: recommendationId },
      relations: { mediaItem: true },
    });
    if (!rec)
      throw new NotFoundException(
        `Recommendation ${recommendationId} not found`,
      );
    if (rec.status !== 'open' && rec.status !== 'downgrading') {
      throw new BadRequestException(
        `Recommendation ${recommendationId} is already ${rec.status}`,
      );
    }
    const item = rec.mediaItem;
    const arrName = item.type === 'movie' ? 'Radarr' : 'Sonarr';

    const general = await this.settings.get('general');
    const mappings = await this.settings.get('pathMappings');
    const localPaths = item.filePaths.map((p) =>
      this.settings.translatePath(p, mappings),
    );

    if (general.dryRun) {
      await this.activity.log(
        'downgrade.requested',
        `[DRY RUN] Would move "${item.title}" (${gb(Number(item.sizeBytes))}, ${localPaths.length} files) to the recycle bin and ask ${arrName} to grab a smaller release`,
        {
          recommendationId: rec.id,
          title: item.title,
          paths: localPaths,
          reasons: rec.reasons,
        },
        0,
        true,
      );
      return {
        dryRun: true,
        message: `Dry run: would park ${localPaths.length} file(s) in the recycle bin and ask ${arrName} to replace "${item.title}" with a smaller release. Disable dry-run in Settings to act for real.`,
      };
    }

    const missing: string[] = [];
    for (const p of localPaths) {
      try {
        await fs.access(p);
      } catch {
        missing.push(p);
      }
    }
    // A retry after the files were already binned is fine; otherwise a fully
    // unreachable item points at a mount/mapping problem.
    let existingEntry: RecycleBinEntry | null = null;
    if (missing.length === localPaths.length && localPaths.length > 0) {
      existingEntry = await this.bin.findOneBy({
        recommendationId: rec.id,
        origin: 'downgrade',
        status: 'binned',
      });
      if (!existingEntry) {
        throw new BadRequestException(
          `None of the item's files are reachable from this container (checked ${missing[0]}). ` +
            'Check your path mappings in Settings and that the media share is mounted.',
        );
      }
    } else if (missing.length) {
      this.logger.warn(
        `"${item.title}": ${missing.length}/${localPaths.length} file(s) unreachable, skipping them (first: ${missing[0]})`,
      );
    }

    // Switch the profile first — if the *arr can't do it, nothing has moved.
    let begin: DowngradeBegin;
    try {
      begin = await this.arr.beginDowngrade(item);
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
    this.logger.log(`"${item.title}": ${begin.note}`);

    let entry = existingEntry;
    if (!entry) {
      const toMove = localPaths.filter((p) => !missing.includes(p));
      const moved = await this.moveBatchToBin(
        rec.id,
        item.title,
        toMove,
        general.recycleBinDir,
        onFileProgress,
      );
      entry = await this.bin.save(
        this.bin.create({
          recommendationId: rec.id,
          title: item.title,
          files: moved,
          sizeBytes: item.sizeBytes,
          purgeAfter: new Date(Date.now() + general.retentionDays * 86_400_000),
          origin: 'downgrade',
          previousQualityProfileId: begin.previousProfileId,
        }),
      );
    }

    // Rescan + search. If this fails the files stay safely in the bin and
    // the action can be retried; don't undo the work already done.
    let arrNote: string;
    try {
      arrNote = await this.arr.finishDowngrade(item, begin);
    } catch (err) {
      arrNote = `${begin.note}, but the rescan/search failed: ${(err as Error).message}. Retry the downgrade or restore from the recycle bin.`;
      this.logger.warn(`"${item.title}": ${arrNote}`);
    }
    await this.recs.update(rec.id, {
      status: 'downgrading',
      resolvedAt: new Date(),
    });
    await this.settle(item, 'downgraded');
    await this.activity.log(
      'downgrade.requested',
      `Downgrade requested for "${item.title}" (${gb(Number(item.sizeBytes))} parked in the recycle bin) — ${arrNote}`,
      {
        recommendationId: rec.id,
        binEntryId: entry.id,
        title: item.title,
        previousProfileId: begin.previousProfileId,
        reasons: rec.reasons,
      },
    );
    return {
      dryRun: false,
      message: `Original parked in the recycle bin (restorable for ${general.retentionDays} days). ${arrNote}. The next scan confirms the swap and credits the space saved.`,
    };
  }

  async dismiss(recommendationId: number): Promise<void> {
    const rec = await this.recs.findOne({
      where: { id: recommendationId },
      relations: { mediaItem: true },
    });
    if (!rec)
      throw new NotFoundException(
        `Recommendation ${recommendationId} not found`,
      );
    if (rec.status !== 'open') {
      throw new BadRequestException(
        `Recommendation ${recommendationId} is already ${rec.status}`,
      );
    }
    await this.recs.update(rec.id, {
      status: 'dismissed',
      resolvedAt: new Date(),
    });
    await this.settle(rec.mediaItem, 'dismissed');
    await this.activity.log(
      'recommendation.dismissed',
      `Dismissed suggestion for "${rec.mediaItem.title}"`,
      {
        recommendationId: rec.id,
      },
    );
  }

  async restore(binEntryId: number): Promise<void> {
    if (this.binBusy.has(binEntryId)) {
      throw new ConflictException(
        `Recycle bin entry ${binEntryId} is already being processed`,
      );
    }
    this.binBusy.add(binEntryId);
    try {
      const entry = await this.mustFindBinned(binEntryId);
      this.logger.log(
        `Restoring "${entry.title}" (${entry.files.length} file(s)) from the recycle bin`,
      );
      let warnedCrossFilesystem = false;
      for (const f of entry.files) {
        await fs.mkdir(path.dirname(f.originalPath), { recursive: true });
        const crossFilesystem = await this.moveFile(
          f.binPath,
          f.originalPath,
          !warnedCrossFilesystem,
        );
        if (crossFilesystem) warnedCrossFilesystem = true;
      }
      await this.cleanupEmptyDir(entry);
      await this.bin.update(entry.id, {
        status: 'restored',
        resolvedAt: new Date(),
      });
      await this.recs.update(entry.recommendationId, {
        status: 'restored',
        resolvedAt: new Date(),
      });
      // Undo a downgrade's profile switch, so the *arr doesn't keep hunting
      // for a smaller release of an item the user decided to keep as-is.
      let revertNote: string | null = null;
      if (
        entry.origin === 'downgrade' &&
        entry.previousQualityProfileId != null
      ) {
        const rec = await this.recs.findOne({
          where: { id: entry.recommendationId },
          relations: { mediaItem: true },
        });
        if (rec) {
          revertNote = await this.arr.revertProfile(
            rec.mediaItem,
            entry.previousQualityProfileId,
          );
          if (revertNote) this.logger.log(`"${entry.title}": ${revertNote}`);
          // The user changed their mind — the item may be suggested again.
          await this.unsettle(rec.mediaItem);
        }
      }
      await this.activity.log(
        'bin.restored',
        `Restored "${entry.title}" (${entry.files.length} files) from the recycle bin${revertNote ? ` — ${revertNote}` : ''}`,
        { binEntryId: entry.id, files: entry.files, revertNote },
      );
    } finally {
      this.binBusy.delete(binEntryId);
    }
  }

  async purge(
    binEntryId: number,
  ): Promise<{ dryRun: boolean; message: string }> {
    if (this.binBusy.has(binEntryId)) {
      throw new ConflictException(
        `Recycle bin entry ${binEntryId} is already being processed`,
      );
    }
    this.binBusy.add(binEntryId);
    try {
      const entry = await this.mustFindBinned(binEntryId);
      return await this.purgeEntry(entry);
    } finally {
      this.binBusy.delete(binEntryId);
    }
  }

  /** Hourly retention job: permanently delete bin entries past their date. */
  @Cron(CronExpression.EVERY_HOUR)
  async purgeExpired(): Promise<void> {
    const due = await this.bin
      .createQueryBuilder('b')
      .where("b.status = 'binned'")
      .andWhere('b.purgeAfter <= :now', { now: new Date().toISOString() })
      .getMany();
    if (due.length === 0) return;
    const { dryRun } = await this.settings.get('general');
    if (dryRun) {
      this.logger.log(
        `[DRY RUN] Skipping retention purge for ${due.length} expired recycle-bin entry(s) while dry-run is enabled`,
      );
      return;
    }
    for (const entry of due) {
      if (this.binBusy.has(entry.id)) continue;
      this.binBusy.add(entry.id);
      try {
        await this.purgeEntry(entry);
      } catch (err) {
        this.logger.error(
          `Retention purge failed for bin entry ${entry.id}: ${(err as Error).message}`,
        );
      } finally {
        this.binBusy.delete(entry.id);
      }
    }
  }

  private async purgeEntry(
    entry: RecycleBinEntry,
  ): Promise<{ dryRun: boolean; message: string }> {
    const { dryRun } = await this.settings.get('general');
    if (dryRun) {
      const message = `Dry run: would permanently delete "${entry.title}" (${entry.files.length} file(s), ${gb(Number(entry.sizeBytes))}). Disable dry-run in Settings to purge for real.`;
      await this.activity.log(
        'bin.purged',
        `[DRY RUN] Would permanently delete "${entry.title}" (${entry.files.length} file(s), ${gb(Number(entry.sizeBytes))})`,
        {
          binEntryId: entry.id,
          files: entry.files.map((f) => f.originalPath),
        },
        0,
        true,
      );
      return { dryRun: true, message };
    }
    this.logger.log(
      `Purging "${entry.title}" permanently (${entry.files.length} file(s), ${gb(Number(entry.sizeBytes))})`,
    );
    for (const f of entry.files) {
      await fs.rm(f.binPath, { force: true });
    }
    await this.cleanupEmptyDir(entry);
    await this.bin.update(entry.id, {
      status: 'purged',
      resolvedAt: new Date(),
    });
    // A downgrade's recommendation lifecycle is driven by scans (downgrading
    // → downgraded), not by the bin purge; and its net saving was already
    // credited by 'downgrade.completed', so the purge credits nothing.
    const isDowngrade = entry.origin === 'downgrade';
    if (!isDowngrade) {
      await this.recs.update(entry.recommendationId, {
        status: 'purged',
        resolvedAt: new Date(),
      });
    }
    await this.activity.log(
      'bin.purged',
      isDowngrade
        ? `Purged the pre-downgrade original of "${entry.title}" from the recycle bin (saving was credited when the downgrade completed)`
        : `Permanently deleted "${entry.title}" — freed ${gb(Number(entry.sizeBytes))}`,
      { binEntryId: entry.id, files: entry.files.map((f) => f.originalPath) },
      isDowngrade ? 0 : Number(entry.sizeBytes),
    );
    return {
      dryRun: false,
      message: `Permanently deleted "${entry.title}"`,
    };
  }

  async listBin(): Promise<RecycleBinEntry[]> {
    return this.bin.find({ order: { id: 'DESC' } });
  }

  private async mustFindBinned(id: number): Promise<RecycleBinEntry> {
    const entry = await this.bin.findOneBy({ id });
    if (!entry)
      throw new NotFoundException(`Recycle bin entry ${id} not found`);
    if (entry.status !== 'binned') {
      throw new BadRequestException(
        `Recycle bin entry ${id} is already ${entry.status}`,
      );
    }
    return entry;
  }

  /** Move files into a per-recommendation folder inside the recycle bin. */
  private async moveBatchToBin(
    recId: number,
    title: string,
    paths: string[],
    binDir: string,
    onFileProgress?: (done: number, total: number) => void,
  ): Promise<MovedFile[]> {
    const dir = path.join(
      binDir,
      `${recId}-${title.replace(/[^\w.-]+/g, '_').slice(0, 60)}`,
    );
    this.logger.log(`"${title}": moving ${paths.length} file(s) to ${dir}`);
    await fs.mkdir(dir, { recursive: true });
    await this.ensureIgnoreMarkers(binDir);
    const moved: MovedFile[] = [];
    let crossFilesystemCount = 0;
    let warnedCrossFilesystem = false;
    try {
      for (const [i, p] of paths.entries()) {
        const target = await this.uniquePath(path.join(dir, path.basename(p)));
        const started = Date.now();
        const crossFilesystem = await this.moveFile(
          p,
          target,
          !warnedCrossFilesystem,
        );
        if (crossFilesystem) {
          crossFilesystemCount++;
          warnedCrossFilesystem = true;
        }
        this.logger.log(
          `"${title}": moved ${p} (${Math.round((Date.now() - started) / 1000)}s)`,
        );
        moved.push({ originalPath: p, binPath: target });
        onFileProgress?.(i + 1, paths.length);
      }
    } catch (err) {
      // Never leave half-moved files stranded in the bin without a DB row:
      // roll back anything already moved in this batch before rethrowing.
      if (moved.length) {
        this.logger.warn(
          `"${title}": move failed after ${moved.length}/${paths.length} file(s) — rolling back already-moved files`,
        );
        for (const f of [...moved].reverse()) {
          try {
            await fs.mkdir(path.dirname(f.originalPath), { recursive: true });
            await this.moveFile(f.binPath, f.originalPath, false);
          } catch (rollbackErr) {
            this.logger.error(
              `"${title}": rollback failed for ${f.binPath} → ${f.originalPath}: ${(rollbackErr as Error).message}`,
            );
          }
        }
      }
      try {
        await fs.rmdir(dir);
      } catch {
        // non-empty or already removed
      }
      throw err;
    }
    if (crossFilesystemCount) {
      this.logger.warn(
        `"${title}": ${crossFilesystemCount}/${paths.length} file(s) needed a slow cross-mount copy instead of an instant move — ` +
          'make sure Recycle bin directory (Settings → General) is inside the SAME Docker mount as your media (e.g. /media/.media-purge-bin, not a separate /recycle-bin bind mount). See docs/path-mapping.md#recycle-bin-placement.',
      );
    }
    return moved;
  }

  /**
   * Drop .plexignore and .ignore into the recycle bin root so Plex and
   * Jellyfin never index binned files when the bin lives inside /media.
   */
  private async ensureIgnoreMarkers(binDir: string): Promise<void> {
    const markers: [string, string][] = [
      ['.plexignore', '*\n'],
      ['.ignore', ''],
    ];
    for (const [name, content] of markers) {
      try {
        await fs.writeFile(path.join(binDir, name), content, { flag: 'wx' });
      } catch {
        // already exists or read-only — ignore
      }
    }
  }

  /**
   * rename() when possible, copy+delete across filesystems (EXDEV). Returns
   * whether the fallback was used, so callers can summarize rather than log
   * per-file — normal on a multi-disk unraid array where two paths under the
   * same user share can still resolve to different physical disks.
   */
  private async moveFile(
    from: string,
    to: string,
    warn: boolean,
  ): Promise<boolean> {
    try {
      await fs.rename(from, to);
      return false;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
      if (warn) {
        this.logger.warn(
          `${from} is on a different mount/filesystem than the recycle bin — falling back to a slower copy. ` +
            'On Docker/unraid, keep Recycle bin directory inside the same /media mount (e.g. /media/.media-purge-bin) instead of a separate /recycle-bin bind mount for instant moves.',
        );
      } else {
        this.logger.debug(`${from}: cross-disk copy fallback`);
      }
      await fs.copyFile(from, to);
      await fs.rm(from, { force: true });
      return true;
    }
  }

  private async uniquePath(target: string): Promise<string> {
    let candidate = target;
    for (let i = 1; ; i++) {
      try {
        await fs.access(candidate);
        const ext = path.extname(target);
        candidate = target.slice(0, target.length - ext.length) + `.${i}` + ext;
      } catch {
        return candidate;
      }
    }
  }

  private async cleanupEmptyDir(entry: RecycleBinEntry): Promise<void> {
    const dirs = new Set(entry.files.map((f) => path.dirname(f.binPath)));
    for (const dir of dirs) {
      try {
        await fs.rmdir(dir);
      } catch {
        // not empty or already gone — fine
      }
    }
  }
}
