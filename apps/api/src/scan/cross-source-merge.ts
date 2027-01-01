import { MediaSource } from '../database/entities/media-source.entity';
import { ExternalIds } from '../database/entities/media-item.entity';
import { RemoteMediaItem } from '../providers/media-server-provider.interface';
import { bestResolution } from '../common/http.util';

export interface ScannedRemoteItem {
  source: MediaSource;
  item: RemoteMediaItem;
}

export interface MergedSourceSummary {
  sourceId: number;
  sourceName: string;
  sourceType: string;
  providerItemId: string;
  playCount: number;
  lastPlayedAt: string | null;
}

export interface MergedRemoteItem {
  sourceId: number;
  item: RemoteMediaItem;
  /** Every source identity that contributed to this item (length >= 1). */
  mergedSources: MergedSourceSummary[];
}

export interface CrossSourceMergeResult {
  items: MergedRemoteItem[];
  /** Number of duplicate cross-source entries folded into another item. */
  mergedCount: number;
}

interface ItemGroup {
  sourceIds: Set<number>;
  members: ScannedRemoteItem[];
  translatedPaths: Set<string>;
  extKeys: Set<string>;
}

/**
 * Combine items seen across multiple media sources (e.g. Plex + Jellyfin
 * pointing at the same media share) so watch state is aggregated across every
 * server and the same files are not double-counted or recommended twice.
 *
 * Matching never merges two items from the same source. Across different
 * sources, items match first by overlapping translated file paths (exact
 * physical match, handling multi-library 4K/1080p setups) and second by shared
 * external IDs (type + TMDB/TVDB/IMDB), preferring matching library name or
 * closest size when a source holds more than one copy.
 */
export function mergeCrossSourceItems(
  scanned: ScannedRemoteItem[],
  translatePath: (serverPath: string) => string,
): CrossSourceMergeResult {
  const uniqueSources = new Set(scanned.map((s) => s.source.id));
  if (uniqueSources.size <= 1) {
    return {
      items: scanned.map((s) => ({
        sourceId: s.source.id,
        item: s.item,
        mergedSources: [toSummary(s)],
      })),
      mergedCount: 0,
    };
  }

  const groups: ItemGroup[] = [];
  const byPath = new Map<string, ItemGroup[]>();
  const byExt = new Map<string, ItemGroup[]>();

  const registerGroup = (group: ItemGroup) => {
    groups.push(group);
    for (const p of group.translatedPaths) pushIndex(byPath, p, group);
    for (const k of group.extKeys) pushIndex(byExt, k, group);
  };

  for (const entry of scanned) {
    const paths = new Set(
      entry.item.filePaths
        .map((p) => normalizePath(translatePath(p)))
        .filter(Boolean),
    );
    const extKeys = externalIdKeys(entry.item.type, entry.item.externalIds);

    // 1. Prefer an exact physical file overlap on another source.
    let target = findBestGroup(
      collectCandidates(byPath, paths),
      entry,
      /* requireSameType */ true,
    );

    // 2. Fall back to shared external IDs (handles unmapped paths / slight differences).
    if (!target) {
      target = findBestGroup(
        collectCandidates(byExt, extKeys),
        entry,
        /* requireSameType */ true,
      );
    }

    if (target) {
      target.sourceIds.add(entry.source.id);
      target.members.push(entry);
      for (const p of paths) {
        if (!target.translatedPaths.has(p)) {
          target.translatedPaths.add(p);
          pushIndex(byPath, p, target);
        }
      }
      for (const k of extKeys) {
        if (!target.extKeys.has(k)) {
          target.extKeys.add(k);
          pushIndex(byExt, k, target);
        }
      }
    } else {
      registerGroup({
        sourceIds: new Set([entry.source.id]),
        members: [entry],
        translatedPaths: paths,
        extKeys,
      });
    }
  }

  let mergedCount = 0;
  const items: MergedRemoteItem[] = groups.map((group) => {
    if (group.members.length === 1) {
      const only = group.members[0];
      return {
        sourceId: only.source.id,
        item: only.item,
        mergedSources: [toSummary(only)],
      };
    }
    mergedCount += group.members.length - 1;
    return combineGroup(group.members);
  });

  return { items, mergedCount };
}

function combineGroup(members: ScannedRemoteItem[]): MergedRemoteItem {
  // Prefer the first source (stable ordering) that actually has file paths and
  // non-zero size so existing source-keyed paths/posters stay predictable.
  const primary =
    members.find((m) => m.item.filePaths.length > 0 && m.item.sizeBytes > 0) ??
    members.find((m) => m.item.filePaths.length > 0) ??
    members[0];

  const summaries = members.map(toSummary);

  let playCount = 0;
  let lastPlayedAt: Date | null = null;
  let addedAt: Date | null = null;
  let lastEpisodeAddedAt: Date | null = null;
  let ratingCritic: number | null = primary.item.ratingCritic;
  let ratingAudience: number | null = primary.item.ratingAudience;
  let seriesStatus: 'ended' | 'continuing' | null = primary.item.seriesStatus;
  let episodeCount: number | null = primary.item.episodeCount;
  let watchedEpisodeCount: number | null = primary.item.watchedEpisodeCount;
  let resolution: string | null = primary.item.resolution;
  let versionCount = primary.item.versionCount;
  let year: number | null = primary.item.year;
  const externalIds: ExternalIds = {};
  const labelMap = new Map<string, string>();

  for (const { item } of members) {
    playCount += item.playCount;

    if (
      item.lastPlayedAt &&
      (!lastPlayedAt || item.lastPlayedAt > lastPlayedAt)
    ) {
      lastPlayedAt = item.lastPlayedAt;
    }
    // Earliest addedAt preserves true library age when a second server is added
    // later against an existing library.
    if (item.addedAt && (!addedAt || item.addedAt < addedAt)) {
      addedAt = item.addedAt;
    }
    if (
      item.lastEpisodeAddedAt &&
      (!lastEpisodeAddedAt || item.lastEpisodeAddedAt > lastEpisodeAddedAt)
    ) {
      lastEpisodeAddedAt = item.lastEpisodeAddedAt;
    }

    if (ratingCritic == null && item.ratingCritic != null)
      ratingCritic = item.ratingCritic;
    if (ratingAudience == null && item.ratingAudience != null)
      ratingAudience = item.ratingAudience;
    if (seriesStatus == null && item.seriesStatus != null)
      seriesStatus = item.seriesStatus;
    if (item.episodeCount != null) {
      episodeCount =
        episodeCount == null
          ? item.episodeCount
          : Math.max(episodeCount, item.episodeCount);
    }
    if (item.watchedEpisodeCount != null) {
      watchedEpisodeCount =
        watchedEpisodeCount == null
          ? item.watchedEpisodeCount
          : Math.max(watchedEpisodeCount, item.watchedEpisodeCount);
    }
    resolution = bestResolution(resolution, item.resolution);
    versionCount = Math.max(versionCount, item.versionCount);
    if (year == null && item.year != null) year = item.year;

    for (const [k, v] of Object.entries(item.externalIds ?? {}) as [
      keyof ExternalIds,
      string | undefined,
    ][]) {
      if (v && !externalIds[k]) {
        externalIds[k] = v;
      }
    }
    for (const label of item.labels ?? []) {
      const key = label.toLowerCase();
      if (!labelMap.has(key)) labelMap.set(key, label);
    }
  }

  if (
    episodeCount != null &&
    watchedEpisodeCount != null &&
    watchedEpisodeCount > episodeCount
  ) {
    watchedEpisodeCount = episodeCount;
  }

  const merged: RemoteMediaItem = {
    ...primary.item,
    year,
    addedAt,
    lastPlayedAt,
    playCount,
    ratingCritic,
    ratingAudience,
    resolution,
    versionCount,
    externalIds,
    labels: [...labelMap.values()],
    seriesStatus,
    episodeCount,
    watchedEpisodeCount,
    lastEpisodeAddedAt,
    thumbPath: primary.item.thumbPath,
    providerData: {
      ...(primary.item.providerData ?? {}),
      mergedSources: summaries,
    },
  };

  return {
    sourceId: primary.source.id,
    item: merged,
    mergedSources: summaries,
  };
}

function findBestGroup(
  candidates: Set<ItemGroup>,
  entry: ScannedRemoteItem,
  requireSameType: boolean,
): ItemGroup | null {
  let best: ItemGroup | null = null;
  let bestScore = -Infinity;
  for (const group of candidates) {
    if (group.sourceIds.has(entry.source.id)) continue;
    const head = group.members[0].item;
    if (requireSameType && head.type !== entry.item.type) continue;

    let score = 0;
    if (
      head.libraryName.toLowerCase() === entry.item.libraryName.toLowerCase()
    ) {
      score += 100;
    }
    const maxBytes = Math.max(head.sizeBytes, entry.item.sizeBytes, 1);
    const sizeDeltaRatio =
      Math.abs(head.sizeBytes - entry.item.sizeBytes) / maxBytes;
    score -= sizeDeltaRatio * 50;

    if (score > bestScore) {
      bestScore = score;
      best = group;
    }
  }
  return best;
}

function collectCandidates(
  index: Map<string, ItemGroup[]>,
  keys: Set<string>,
): Set<ItemGroup> {
  const out = new Set<ItemGroup>();
  for (const k of keys) {
    const list = index.get(k);
    if (!list) continue;
    for (const g of list) out.add(g);
  }
  return out;
}

function pushIndex(
  index: Map<string, ItemGroup[]>,
  key: string,
  group: ItemGroup,
): void {
  const list = index.get(key);
  if (list) {
    if (!list.includes(group)) list.push(group);
  } else {
    index.set(key, [group]);
  }
}

function externalIdKeys(
  type: string,
  ids: ExternalIds | undefined,
): Set<string> {
  const out = new Set<string>();
  if (!ids) return out;
  for (const [kind, raw] of Object.entries(ids) as [
    keyof ExternalIds,
    string | undefined,
  ][]) {
    const value = raw?.trim().toLowerCase();
    if (value) out.add(`${type}:${kind}:${value}`);
  }
  return out;
}

function normalizePath(p: string): string {
  return p.trim().replace(/\\/g, '/').replace(/\/+/g, '/');
}

function toSummary(entry: ScannedRemoteItem): MergedSourceSummary {
  return {
    sourceId: entry.source.id,
    sourceName: entry.source.name,
    sourceType: entry.source.type,
    providerItemId: entry.item.providerItemId,
    playCount: entry.item.playCount,
    lastPlayedAt: entry.item.lastPlayedAt
      ? entry.item.lastPlayedAt.toISOString()
      : null,
  };
}
