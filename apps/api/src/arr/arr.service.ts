import { Injectable, Logger } from '@nestjs/common';
import { getJson, sendJson } from '../common/http.util';
import { SettingsService } from '../settings/settings.service';
import { MediaItem } from '../database/entities/media-item.entity';
import { ConnectionTestResult } from '../providers/media-server-provider.interface';
import { ArrSettings } from '../settings/settings.types';

interface RadarrMovie {
  id: number;
  title: string;
  monitored: boolean;
  qualityProfileId?: number;
  tmdbId?: number;
  imdbId?: string;
}
interface SonarrSeries {
  id: number;
  title: string;
  monitored: boolean;
  qualityProfileId?: number;
  tvdbId?: number;
}

export interface QualityProfile {
  id: number;
  name: string;
}

/** Result of beginDowngrade(): what finishDowngrade() and undo need to know. */
export interface DowngradeBegin {
  kind: 'radarr' | 'sonarr';
  arrId: number;
  previousProfileId: number | null;
  note: string;
}

/**
 * Radarr/Sonarr integration. On approval we UNMONITOR the entry by default
 * so the *arr will not re-download the files this app moves to the recycle
 * bin — and the entry survives in case the user restores. With the opt-in
 * removeOnApproval setting the entry is deleted from the *arr instead
 * (never its files — those are already in this app's recycle bin).
 */
@Injectable()
export class ArrService {
  private readonly logger = new Logger(ArrService.name);

  constructor(private readonly settings: SettingsService) {}

  private headers(s: ArrSettings): Record<string, string> {
    return { 'X-Api-Key': s.apiKey, Accept: 'application/json' };
  }

  private url(
    s: ArrSettings,
    path: string,
    params: Record<string, string> = {},
  ): string {
    const u = new URL(
      path,
      s.baseUrl.endsWith('/') ? s.baseUrl : s.baseUrl + '/',
    );
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    return u.toString();
  }

  async testRadarr(): Promise<ConnectionTestResult> {
    return this.testArr(await this.settings.get('radarr'), 'Radarr');
  }

  async testSonarr(): Promise<ConnectionTestResult> {
    return this.testArr(await this.settings.get('sonarr'), 'Sonarr');
  }

  private async testArr(
    s: ArrSettings,
    name: string,
  ): Promise<ConnectionTestResult> {
    if (!s.baseUrl || !s.apiKey)
      return { ok: false, message: `${name} is not configured` };
    try {
      const status = await getJson<{ appName?: string; version?: string }>(
        this.url(s, 'api/v3/system/status'),
        this.headers(s),
        15_000,
      );
      return {
        ok: true,
        message: 'Connected',
        serverName: status.appName,
        version: status.version,
      };
    } catch (err) {
      return { ok: false, message: (err as Error).message };
    }
  }

  /** Quality profiles configured in the *arr, for the settings dropdown. */
  async qualityProfiles(kind: 'radarr' | 'sonarr'): Promise<QualityProfile[]> {
    const s = await this.settings.get(kind);
    if (!s.baseUrl || !s.apiKey)
      throw new Error(
        `${kind === 'radarr' ? 'Radarr' : 'Sonarr'} is not configured`,
      );
    const profiles = await getJson<QualityProfile[]>(
      this.url(s, 'api/v3/qualityprofile'),
      this.headers(s),
      15_000,
    );
    return profiles.map((p) => ({ id: p.id, name: p.name }));
  }

  /**
   * Downgrade step 1 of 2: switch the matching *arr entry to the configured
   * downgrade profile and re-monitor it, remembering the previous profile so
   * a restore can undo it. The *arr never replaces a file it already has —
   * the caller must park the file elsewhere, then call finishDowngrade() so
   * the *arr notices the gap and grabs a smaller release. Throws when the
   * integration or item can't do it — unlike unmonitor(), this is an
   * explicit user action and failures must surface.
   */
  async beginDowngrade(item: MediaItem): Promise<DowngradeBegin> {
    const kind = item.type === 'movie' ? 'radarr' : 'sonarr';
    const s = await this.settings.get(kind);
    if (!s.enabled || !s.baseUrl || s.downgradeProfileId == null)
      throw new Error(
        `${kind === 'radarr' ? 'Radarr' : 'Sonarr'} downgrade is not configured (Settings → Integrations)`,
      );
    const entry = await this.findEntry(item, s);
    const previousProfileId = entry.qualityProfileId ?? null;
    await sendJson(
      'PUT',
      this.url(
        s,
        `api/v3/${item.type === 'movie' ? 'movie' : 'series'}/${entry.id}`,
      ),
      { ...entry, qualityProfileId: s.downgradeProfileId, monitored: true },
      this.headers(s),
    );
    return {
      kind,
      arrId: entry.id,
      previousProfileId,
      note: `Switched "${entry.title}" to profile "${s.downgradeProfileName ?? s.downgradeProfileId}" in ${kind === 'radarr' ? 'Radarr' : 'Sonarr'}`,
    };
  }

  /**
   * Downgrade step 2 of 2, after the caller moved the files away: make the
   * *arr rescan the entry so it notices the missing file (it decides from
   * its database, not the disk), then trigger a search for a replacement.
   */
  async finishDowngrade(
    item: MediaItem,
    begin: DowngradeBegin,
  ): Promise<string> {
    const s = await this.settings.get(begin.kind);
    const isMovie = begin.kind === 'radarr';
    const rescan = await sendJson<{ id: number }>(
      'POST',
      this.url(s, 'api/v3/command'),
      isMovie
        ? { name: 'RescanMovie', movieId: begin.arrId }
        : { name: 'RescanSeries', seriesId: begin.arrId },
      this.headers(s),
    );
    const rescanned = await this.waitForCommand(s, rescan?.id);
    if (!rescanned)
      this.logger.warn(
        `"${item.title}": ${begin.kind} rescan did not finish in time — searching anyway`,
      );
    await sendJson(
      'POST',
      this.url(s, 'api/v3/command'),
      isMovie
        ? { name: 'MoviesSearch', movieIds: [begin.arrId] }
        : { name: 'SeriesSearch', seriesId: begin.arrId },
      this.headers(s),
    );
    return `${begin.note} and triggered a search for a smaller release`;
  }

  /**
   * Undo a downgrade's profile switch (used when a binned original is
   * restored). Best-effort like unmonitor(): returns a note or a warning,
   * never throws — the file restore must not fail on an *arr hiccup.
   */
  async revertProfile(
    item: MediaItem,
    previousProfileId: number,
  ): Promise<string | null> {
    const kind = item.type === 'movie' ? 'radarr' : 'sonarr';
    try {
      const s = await this.settings.get(kind);
      if (!s.enabled || !s.baseUrl) return null;
      const entry = await this.findEntry(item, s);
      await sendJson(
        'PUT',
        this.url(
          s,
          `api/v3/${item.type === 'movie' ? 'movie' : 'series'}/${entry.id}`,
        ),
        { ...entry, qualityProfileId: previousProfileId },
        this.headers(s),
      );
      return `Switched "${entry.title}" back to its previous quality profile in ${kind === 'radarr' ? 'Radarr' : 'Sonarr'}`;
    } catch (err) {
      this.logger.warn(
        `Profile revert failed for "${item.title}": ${(err as Error).message}`,
      );
      return `WARNING: could not restore the previous quality profile in ${kind === 'radarr' ? 'Radarr' : 'Sonarr'}: ${(err as Error).message}`;
    }
  }

  /** Look up the *arr entry for an item by its external id. Throws if absent. */
  private async findEntry(
    item: MediaItem,
    s: ArrSettings,
  ): Promise<RadarrMovie | SonarrSeries> {
    if (item.type === 'movie') {
      const movie = await this.findRadarrMovie(item, s);
      if (!item.externalIds.tmdb && !item.externalIds.imdb)
        throw new Error(
          `"${item.title}" has no TMDB or IMDB id to match against Radarr`,
        );
      if (!movie) throw new Error(`"${item.title}" was not found in Radarr`);
      return movie;
    }
    if (!item.externalIds.tvdb)
      throw new Error(`"${item.title}" has no TVDB id to match against Sonarr`);
    const series = await getJson<SonarrSeries[]>(
      this.url(s, 'api/v3/series', { tvdbId: item.externalIds.tvdb }),
      this.headers(s),
    );
    if (!series[0]) throw new Error(`"${item.title}" was not found in Sonarr`);
    return series[0];
  }

  private async findRadarrMovie(
    item: MediaItem,
    s: ArrSettings,
  ): Promise<RadarrMovie | null> {
    if (item.externalIds.tmdb) {
      const byTmdb = await getJson<RadarrMovie[]>(
        this.url(s, 'api/v3/movie', { tmdbId: item.externalIds.tmdb }),
        this.headers(s),
      );
      if (byTmdb[0]) return byTmdb[0];
    }
    if (item.externalIds.imdb) {
      const byImdb = await getJson<RadarrMovie[]>(
        this.url(s, 'api/v3/movie', { imdbId: item.externalIds.imdb }),
        this.headers(s),
      );
      if (byImdb[0]) return byImdb[0];
    }
    return null;
  }

  /** Poll a command until it finishes; false when it hasn't within the timeout. */
  private async waitForCommand(
    s: ArrSettings,
    commandId: number | undefined,
    timeoutMs = 30_000,
  ): Promise<boolean> {
    if (commandId == null) return false;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const cmd = await getJson<{ status: string }>(
        this.url(s, `api/v3/command/${commandId}`),
        this.headers(s),
        15_000,
      );
      if (cmd.status === 'completed') return true;
      if (cmd.status === 'failed' || cmd.status === 'aborted') return false;
      await new Promise((r) => setTimeout(r, 1000));
    }
    return false;
  }

  /**
   * Unmonitor the *arr entry matching this item, if the integration is
   * enabled and a match exists. Returns a description of what happened for
   * the activity log, or null when nothing applied.
   */
  async unmonitor(item: MediaItem): Promise<string | null> {
    try {
      if (item.type === 'movie') return await this.unmonitorMovie(item);
      return await this.unmonitorSeries(item);
    } catch (err) {
      // Never block a cleanup on an *arr hiccup; surface it in the log instead.
      this.logger.warn(
        `*arr unmonitor failed for "${item.title}": ${(err as Error).message}`,
      );
      return `WARNING: failed to unmonitor in ${item.type === 'movie' ? 'Radarr' : 'Sonarr'}: ${(err as Error).message}`;
    }
  }

  private async unmonitorMovie(item: MediaItem): Promise<string | null> {
    const s = await this.settings.get('radarr');
    if (!s.enabled || !s.baseUrl) return null;
    const movie = await this.findRadarrMovie(item, s);
    if (!movie) return null;
    if (s.removeOnApproval) {
      await sendJson(
        'DELETE',
        this.url(s, `api/v3/movie/${movie.id}`, {
          deleteFiles: 'false',
          addImportExclusion: 'false',
        }),
        undefined,
        this.headers(s),
      );
      return `Removed "${movie.title}" from Radarr (re-add it manually if you restore)`;
    }
    if (movie.monitored) {
      await sendJson(
        'PUT',
        this.url(s, `api/v3/movie/${movie.id}`),
        { ...movie, monitored: false },
        this.headers(s),
      );
    }
    return `Unmonitored "${movie.title}" in Radarr (prevents re-download)`;
  }

  private async unmonitorSeries(item: MediaItem): Promise<string | null> {
    const s = await this.settings.get('sonarr');
    if (!s.enabled || !s.baseUrl) return null;
    if (!item.externalIds.tvdb) return null;
    const series = await getJson<SonarrSeries[]>(
      this.url(s, 'api/v3/series', { tvdbId: item.externalIds.tvdb }),
      this.headers(s),
    );
    const match = series[0];
    if (!match) return null;
    if (s.removeOnApproval) {
      await sendJson(
        'DELETE',
        this.url(s, `api/v3/series/${match.id}`, { deleteFiles: 'false' }),
        undefined,
        this.headers(s),
      );
      return `Removed "${match.title}" from Sonarr (re-add it manually if you restore)`;
    }
    if (match.monitored) {
      await sendJson(
        'PUT',
        this.url(s, `api/v3/series/${match.id}`),
        { ...match, monitored: false },
        this.headers(s),
      );
    }
    return `Unmonitored "${match.title}" in Sonarr (prevents re-download)`;
  }
}
