import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatTooltipModule } from '@angular/material/tooltip';
import { DatePipe, DecimalPipe } from '@angular/common';
import { ApiService } from '../core/api.service';
import { Dashboard, SetupStatus } from '../core/models';
import { BytesPipe, TimeAgoPipe } from '../core/pipes';

@Component({
  selector: 'app-dashboard-page',
  imports: [MatButtonModule, MatIconModule, MatProgressBarModule, MatTooltipModule, RouterLink, BytesPipe, TimeAgoPipe, DatePipe, DecimalPipe],
  template: `
    <div class="page">
      <div class="header-row">
        <div>
          <h1 class="page-title">Dashboard</h1>
          <p class="page-subtitle">What your libraries hold and how much space you can reclaim.</p>
        </div>
        <button matButton="filled" class="scan-btn" (click)="scan()" [disabled]="scanning()">
          <mat-icon>{{ scanning() ? 'hourglass_top' : 'radar' }}</mat-icon>
          {{ scanning() ? 'Scanning…' : 'Scan now' }}
        </button>
      </div>

      @if (scanning()) {
        <div class="scan-banner">
          <mat-progress-bar mode="indeterminate" />
          <div class="scan-banner-text">
            <mat-icon inline>radar</mat-icon>
            Scanning enabled media sources and evaluating cleanup rules…
          </div>
        </div>
      }

      @if (showSetup() && setup(); as s) {
        <div class="setup-card surface-card">
          <div class="setup-head">
            <div>
              <div class="setup-title">
                <mat-icon>rocket_launch</mat-icon>
                Get set up
                <span class="mp-pill accent">{{ setupProgress(s) }} of 5 complete</span>
              </div>
              <div class="muted setup-sub">A few connections make cleanup safe and useful.</div>
            </div>
            @if (coreDone(s)) {
              <button matButton (click)="dismissSetup()">Dismiss</button>
            }
          </div>

          <div class="setup-step" [class.done]="s.sources > 0">
            <mat-icon>{{ s.sources > 0 ? 'check_circle' : 'radio_button_unchecked' }}</mat-icon>
            <div class="step-body">
              <div class="step-title">Connect your media server</div>
              <div class="step-why muted">
                Plex or Jellyfin — this is what gets scanned. Plex needs an X-Plex-Token; Jellyfin
                needs an <b>admin</b> API key so watch history covers every user in the house.
              </div>
            </div>
            <a matButton routerLink="/settings">Settings</a>
          </div>

          <div class="setup-step" [class.done]="s.pathMappings > 0">
            <mat-icon>{{ s.pathMappings > 0 ? 'check_circle' : 'radio_button_unchecked' }}</mat-icon>
            <div class="step-body">
              <div class="step-title">Map file paths</div>
              <div class="step-why muted">
                Your media server and this container usually mount the same share at different
                paths. Cleanup refuses to touch files it can't find — mappings translate the
                server's paths into this container's. Skip only if both containers mount media
                identically.
              </div>
            </div>
            <a matButton routerLink="/settings">Settings</a>
          </div>

          <div class="setup-step" [class.done]="arrConnected(s)">
            <mat-icon>{{ arrConnected(s) ? 'check_circle' : 'radio_button_unchecked' }}</mat-icon>
            <div class="step-body">
              <div class="step-title">Connect Sonarr / Radarr <span class="mp-pill">if you run them</span></div>
              <div class="step-why muted">
                Important: if the *arrs monitor your library, they'll quietly <b>re-download
                everything you delete</b>. When connected, Media Purge unmonitors items on
                approval so deleted stays deleted. Skip entirely if you don't use them.
              </div>
              @if (arrConnected(s) && !s.radarrEnabled && !s.sonarrEnabled) {
                <div class="step-caution">
                  <mat-icon>warning_amber</mat-icon> Connected, but "Unmonitor on approve" is
                  switched off — deleted items can still be re-downloaded.
                </div>
              }
            </div>
            <a matButton routerLink="/settings">Settings</a>
          </div>

          <div class="setup-step" [class.done]="s.completedScans > 0">
            <mat-icon>{{ s.completedScans > 0 ? 'check_circle' : 'radio_button_unchecked' }}</mat-icon>
            <div class="step-body">
              <div class="step-title">Run your first scan</div>
              <div class="step-why muted">
                Read-only against your server. It snapshots your libraries and produces
                recommendations, each explained by the rules that matched it.
              </div>
            </div>
            <button matButton (click)="scan()" [disabled]="scanning() || s.sources === 0">Scan now</button>
          </div>

          <div class="setup-step" [class.done]="!s.dryRun">
            <mat-icon>{{ !s.dryRun ? 'check_circle' : 'radio_button_unchecked' }}</mat-icon>
            <div class="step-body">
              <div class="step-title">Review in dry-run, then go live</div>
              <div class="step-why muted">
                Dry-run is ON by default: approvals only log what <i>would</i> happen. Approve a
                few items, confirm the file paths in the Activity log look right, then disable
                dry-run. Even live, deletions sit in the recycle bin for the retention window.
              </div>
            </div>
            <a matButton routerLink="/settings">Settings</a>
          </div>

          <div class="setup-extras muted">
            Also worth a look: a scan <a routerLink="/settings">schedule</a> (cron), appdata
            <a routerLink="/maintenance">maintenance</a> to shrink server caches, and the optional
            local <a routerLink="/settings">AI regret check</a>.
          </div>
        </div>
      }

      @if (data(); as d) {
        <div class="stat-grid">
          <div class="stat-tile accent">
            <div class="stat-top">
              <div class="stat-label">Reclaimable now</div>
              <div class="stat-icon"><mat-icon>auto_awesome</mat-icon></div>
            </div>
            <div class="stat-value">{{ d.reclaimableBytes | bytes }}</div>
            <div class="stat-hint">
              <a routerLink="/recommendations">{{ d.openRecommendations }} open recommendations →</a>
            </div>
          </div>

          <div class="stat-tile good">
            <div class="stat-top">
              <div class="stat-label">
                Storage reclaimed
                <button
                  class="stat-reset"
                  matTooltip="Reset — the counter starts again from now (activity history is kept)"
                  aria-label="Reset reclaimed counter"
                  (click)="resetReclaimed()"
                >
                  <mat-icon>restart_alt</mat-icon>
                </button>
              </div>
              <div class="stat-icon"><mat-icon>savings</mat-icon></div>
            </div>
            <div class="stat-value">{{ d.spaceSavedBytes | bytes }}</div>
            <div class="stat-hint">
              {{ d.spaceSavedMediaBytes | bytes }} media · {{ d.spaceSavedMaintenanceBytes | bytes }} caches ·
              {{ d.spaceSavedSince ? 'since ' + (d.spaceSavedSince | date: 'mediumDate') : 'all time' }}
            </div>
          </div>

          @if (d.binPendingBytes > 0) {
            <div class="stat-tile warn">
              <div class="stat-top">
                <div class="stat-label">In recycle bin</div>
                <div class="stat-icon"><mat-icon>delete_outline</mat-icon></div>
              </div>
              <div class="stat-value">{{ d.binPendingBytes | bytes }}</div>
              <div class="stat-hint">
                <a routerLink="/recycle-bin">Restorable until retention lapses →</a>
              </div>
            </div>
          }

          <div class="stat-tile">
            <div class="stat-top">
              <div class="stat-label">Library footprint</div>
              <div class="stat-icon"><mat-icon>storage</mat-icon></div>
            </div>
            <div class="stat-value">{{ totalLibBytes() > 1 ? (totalLibBytes() | bytes) : (d.lastScan?.totalSizeBytes ?? 0 | bytes) }}</div>
            <div class="stat-hint">{{ d.lastScan?.itemCount ?? 0 }} movies & shows</div>
          </div>

          <div class="stat-tile">
            <div class="stat-top">
              <div class="stat-label">Last scan</div>
              <div class="stat-icon"><mat-icon>schedule</mat-icon></div>
            </div>
            <div class="stat-value stat-value-small">
              @if (d.lastScan) {
                {{ d.lastScan.startedAt | timeAgo }}
              } @else {
                Never
              }
            </div>
            <div class="stat-hint">
              @if (d.lastScan) {
                <span class="status-word" [class.failed]="d.lastScan.status === 'failed'">{{ d.lastScan.status }}</span>
                · {{ d.lastScan.startedAt | date: 'medium' }}
              } @else {
                Configure a source in Settings, then scan
              }
            </div>
          </div>
        </div>

        @if (d.libraries.length) {
          <div class="section-head">
            <h2 class="section-title">Storage by library</h2>
            <span class="muted section-meta">{{ d.libraries.length }} libraries · {{ totalLibBytes() | bytes }} total</span>
          </div>

          <div class="stack-bar-wrap surface-card">
            <div class="stack-bar">
              @for (lib of d.libraries; track lib.libraryName; let i = $index) {
                <div
                  class="stack-seg"
                  [style.width.%]="(lib.sizeBytes / totalLibBytes()) * 100"
                  [style.background]="libColor(i)"
                  [matTooltip]="lib.libraryName + ' · ' + (lib.sizeBytes | bytes) + ' (' + ((lib.sizeBytes / totalLibBytes()) * 100).toFixed(0) + '%)'"
                ></div>
              }
            </div>
          </div>

          <div class="lib-grid">
            @for (lib of d.libraries; track lib.libraryName; let i = $index) {
              <div class="lib-card surface-card">
                <div class="lib-head">
                  <span class="lib-dot" [style.background]="libColor(i)"></span>
                  <span class="lib-name" [matTooltip]="lib.libraryName">{{ lib.libraryName }}</span>
                  <span class="lib-share">{{ (lib.sizeBytes / totalLibBytes()) * 100 | number: '1.0-0' }}%</span>
                </div>
                @if (hasMultipleSources() && lib.sources?.length) {
                  <div class="lib-sources">
                    @for (src of lib.sources; track src.id) {
                      <span
                        class="mp-pill source-pill"
                        [class.plex]="src.type === 'plex'"
                        [class.jellyfin]="src.type === 'jellyfin'"
                        [matTooltip]="src.name + ' (' + src.type + ')'"
                      >
                        {{ src.name }}
                      </span>
                    }
                  </div>
                }
                <div class="lib-size-line">
                  <span class="lib-size">{{ lib.sizeBytes | bytes }}</span>
                  <span class="muted">· {{ lib.itemCount }} items</span>
                </div>
                @if (lib.reclaimableBytes > 0) {
                  <div class="lib-reclaim">
                    <div class="reclaim-track">
                      <div
                        class="reclaim-fill"
                        [style.width.%]="(lib.reclaimableBytes / lib.sizeBytes) * 100"
                        [style.background]="libColor(i)"
                      ></div>
                    </div>
                    <div class="reclaim-foot">
                      <a routerLink="/recommendations" [queryParams]="{ library: lib.libraryName }" class="reclaim-text">
                        {{ lib.reclaimableBytes | bytes }} reclaimable
                      </a>
                      <a routerLink="/recommendations" [queryParams]="{ library: lib.libraryName }" class="reclaim-count">
                        {{ lib.openRecommendations }} items →
                      </a>
                    </div>
                  </div>
                } @else {
                  <div class="lib-reclaim muted none">
                    <mat-icon inline>check_circle</mat-icon> Nothing flagged for cleanup
                  </div>
                }
              </div>
            }
          </div>
        } @else if (!d.lastScan) {
          <div class="mp-empty">
            <mat-icon>satellite_alt</mat-icon>
            <p>No scans yet. Add your Plex or Jellyfin server under <a routerLink="/settings">Settings</a>, then hit <b>Scan now</b>.</p>
          </div>
        }
      }
    </div>
  `,
  styles: `
    .header-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
    .scan-banner { margin-bottom: 20px; border-radius: 12px; overflow: hidden; background: var(--mp-accent-soft);
      border: 1px solid var(--mp-accent-border); }
    .scan-banner-text { display: flex; align-items: center; gap: 8px; padding: 10px 14px; font-size: 0.84rem;
      font-weight: 500; color: var(--mp-accent); }
    .setup-card { padding: 20px 24px; margin-bottom: 26px; }
    .setup-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; margin-bottom: 10px; }
    .setup-title { display: flex; align-items: center; gap: 9px; font-family: var(--mp-font-display);
      font-size: 1.05rem; font-weight: 700; color: var(--mp-text); flex-wrap: wrap;
      mat-icon { color: var(--mp-accent); } }
    .setup-sub { font-size: 0.86rem; margin-top: 3px; }
    .setup-step { display: flex; gap: 14px; align-items: flex-start; padding: 12px 0;
      border-top: 1px solid var(--mp-border); }
    .setup-step mat-icon { margin-top: 1px; color: var(--mp-text-faint); flex: none; }
    .setup-step.done mat-icon { color: var(--mp-good); }
    .setup-step.done .step-title { text-decoration: line-through; opacity: 0.65; }
    .step-body { flex: 1; }
    .step-title { font-size: 0.9rem; font-weight: 600; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .step-why { font-size: 0.82rem; margin-top: 3px; max-width: 660px; line-height: 1.5; }
    .step-caution { display: flex; align-items: center; gap: 6px; font-size: 0.82rem;
      color: var(--mp-danger); margin-top: 6px;
      mat-icon { font-size: 16px; width: 16px; height: 16px; margin: 0; color: inherit; } }
    .setup-extras { font-size: 0.82rem; padding-top: 12px; border-top: 1px solid var(--mp-border); }
    .stat-value-small { font-size: 1.4rem !important; margin-top: 12px !important; }
    .status-word { text-transform: capitalize; font-weight: 600; color: var(--mp-good); }
    .status-word.failed { color: var(--mp-danger); }
    .stat-reset { display: inline-flex; align-items: center; justify-content: center;
      width: 22px; height: 22px; padding: 0; border: none; border-radius: 6px;
      background: transparent; color: var(--mp-text-muted); cursor: pointer;
      mat-icon { font-size: 15px; width: 15px; height: 15px; }
      &:hover { background: var(--mp-surface-hover); color: var(--mp-text); } }
    .section-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px;
      margin: 28px 0 12px; flex-wrap: wrap; }
    .section-title { font-family: var(--mp-font-display); font-size: 1.08rem; font-weight: 700; margin: 0; letter-spacing: -0.015em; }
    .section-meta { font-size: 0.82rem; font-variant-numeric: tabular-nums; }
    .stack-bar-wrap { padding: 10px; margin-bottom: 14px; }
    .stack-bar { display: flex; height: 18px; border-radius: 8px; overflow: hidden; gap: 3px;
      background: var(--mp-surface-raised); }
    .stack-seg { min-width: 6px; height: 100%; border-radius: 4px; transition: opacity 120ms ease;
      &:hover { opacity: 0.85; } }
    .lib-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(255px, 1fr)); gap: 14px; }
    .lib-card { padding: 16px 18px; transition: border-color 140ms ease, transform 140ms ease;
      &:hover { border-color: var(--mp-border-strong); transform: translateY(-1px); } }
    .lib-head { display: flex; align-items: center; gap: 9px; }
    .lib-dot { width: 10px; height: 10px; border-radius: 3px; flex: none; }
    .lib-name { font-weight: 600; font-size: 0.94rem; overflow: hidden; text-overflow: ellipsis;
      white-space: nowrap; min-width: 0; }
    .lib-share { margin-left: auto; font-family: var(--mp-font-mono); font-size: 0.74rem;
      padding: 2px 7px; border-radius: 6px; background: var(--mp-surface-raised); color: var(--mp-text-muted); }
    .lib-sources { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 8px; }
    .source-pill { font-size: 0.68rem; padding: 1px 8px; }
    .lib-size-line { font-size: 0.86rem; margin: 8px 0 12px; font-variant-numeric: tabular-nums; }
    .lib-size { font-weight: 600; color: var(--mp-text); margin-right: 4px; }
    .lib-reclaim { font-size: 0.8rem; }
    .lib-reclaim.none { display: flex; align-items: center; gap: 5px; opacity: 0.8;
      mat-icon { font-size: 15px; width: 15px; height: 15px; color: var(--mp-good); } }
    .reclaim-track { background: var(--mp-surface-raised); border-radius: 999px;
      height: 6px; overflow: hidden; margin-bottom: 8px; }
    .reclaim-fill { height: 100%; border-radius: 999px; min-width: 3px; }
    .reclaim-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .reclaim-text { color: var(--mp-text); font-weight: 500; text-decoration: none;
      &:hover { color: var(--mp-accent); } }
    .reclaim-count { color: var(--mp-accent); font-weight: 600; text-decoration: none;
      &:hover { text-decoration: underline; } }
    a { color: var(--mp-accent); text-decoration: none; &:hover { text-decoration: underline; } }
  `,
})
export class DashboardPage implements OnInit, OnDestroy {
  private readonly api = inject(ApiService);
  private readonly snack = inject(MatSnackBar);

  readonly data = signal<Dashboard | null>(null);
  readonly setup = signal<SetupStatus | null>(null);
  readonly setupDismissed = signal(localStorage.getItem('mp.setupDismissed') === '1');
  readonly scanning = signal(false);
  readonly totalLibBytes = computed(() =>
    Math.max(1, (this.data()?.libraries ?? []).reduce((sum, l) => sum + l.sizeBytes, 0)),
  );
  readonly hasMultipleSources = computed(() => {
    const ids = new Set<number>();
    for (const lib of this.data()?.libraries ?? []) {
      for (const s of lib.sources ?? []) ids.add(s.id);
    }
    return ids.size > 1;
  });
  // Cohesive jewel tones that read cleanly on both dark and light surfaces.
  private readonly libPalette = ['#6366f1', '#14b8a6', '#f43f5e', '#f59e0b', '#3b82f6', '#10b981', '#a855f7', '#f97316'];
  private pollTimer: ReturnType<typeof setInterval> | null = null;

  libColor(i: number): string {
    return this.libPalette[i % this.libPalette.length];
  }

  ngOnInit(): void {
    this.refresh();
  }

  ngOnDestroy(): void {
    this.stopPolling();
  }

  showSetup(): boolean {
    const s = this.setup();
    if (!s || this.setupDismissed()) return false;
    return true;
  }

  setupProgress(s: SetupStatus): number {
    return [
      s.sources > 0,
      s.pathMappings > 0,
      this.arrConnected(s),
      s.completedScans > 0,
      !s.dryRun,
    ].filter(Boolean).length;
  }

  coreDone(s: SetupStatus): boolean {
    return s.sources > 0 && s.completedScans > 0;
  }

  arrConnected(s: SetupStatus): boolean {
    return s.radarrConfigured || s.sonarrConfigured || s.radarrEnabled || s.sonarrEnabled;
  }

  resetReclaimed(): void {
    const ok = confirm(
      'Reset the reclaimed-storage counter? It starts counting again from now — the activity log keeps the full history.',
    );
    if (!ok) return;
    this.api.resetReclaimed().subscribe({
      next: () => {
        this.snack.open('Reclaimed-storage counter reset', 'OK', { duration: 4000 });
        this.refresh();
      },
      error: () => this.snack.open('Failed to reset the counter', 'OK', { duration: 6000 }),
    });
  }

  dismissSetup(): void {
    localStorage.setItem('mp.setupDismissed', '1');
    this.setupDismissed.set(true);
  }

  refresh(): void {
    this.api.setupStatus().subscribe((s) => this.setup.set(s));
    this.api.dashboard().subscribe((d) => {
      this.data.set(d);
      if (d.lastScan?.status === 'running') this.startPolling();
    });
  }

  scan(): void {
    this.scanning.set(true);
    this.api.startScan().subscribe({
      next: () => this.startPolling(),
      error: (err) => {
        this.scanning.set(false);
        this.snack.open(err?.error?.message ?? 'Could not start scan', 'OK', { duration: 6000 });
      },
    });
  }

  private startPolling(): void {
    this.scanning.set(true);
    this.stopPolling();
    this.pollTimer = setInterval(() => {
      this.api.latestScan().subscribe(({ running }) => {
        if (!running) {
          this.stopPolling();
          this.scanning.set(false);
          this.refresh();
          this.snack.open('Scan finished', 'OK', { duration: 4000 });
        }
      });
    }, 2500);
  }

  private stopPolling(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
  }
}
