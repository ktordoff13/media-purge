import { Component, OnInit, computed, effect, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { ActivatedRoute } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSelectModule } from '@angular/material/select';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatTooltipModule } from '@angular/material/tooltip';
import { ApiService } from '../core/api.service';
import { PurgeQueueService } from '../core/purge-queue.service';
import { Recommendation, RecommendationStatus, SourceRef } from '../core/models';
import { BytesPipe, TimeAgoPipe } from '../core/pipes';

@Component({
  selector: 'app-recommendations-page',
  imports: [
    FormsModule,
    MatButtonModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatProgressBarModule,
    MatProgressSpinnerModule,
    MatSelectModule,
    MatTooltipModule,
    BytesPipe,
    TimeAgoPipe,
    DatePipe,
  ],
  template: `
    <div class="page">
      <div class="page-head">
        <div>
          <h1 class="page-title">Recommendations</h1>
          <p class="page-subtitle">
            Every suggestion is explained by the rules that matched it. Approving moves files to the
            recycle bin — nothing is permanently deleted until the retention window lapses.
          </p>
        </div>
        @if (status === 'open' && aiEnabled()) {
          <button
            matButton="outlined"
            (click)="askAi()"
            matTooltip="Ask your local AI to flag items you might regret deleting — display only, never changes scores"
          >
            <mat-icon>psychology</mat-icon> AI regret check
          </button>
        }
      </div>

      <div class="toolbar-card surface-card">
        <div class="filter-row">
          <mat-form-field appearance="outline" class="dense">
            <mat-label>Status</mat-label>
            <mat-select [(ngModel)]="status" (selectionChange)="load()">
              <mat-option value="open">Open</mat-option>
              <mat-option value="approved">Approved</mat-option>
              <mat-option value="dismissed">Dismissed</mat-option>
              <mat-option value="restored">Restored</mat-option>
              <mat-option value="purged">Purged</mat-option>
              <mat-option value="downgrading">Downgrading</mat-option>
              <mat-option value="downgraded">Downgraded</mat-option>
            </mat-select>
          </mat-form-field>
          <mat-form-field appearance="outline" class="dense">
            <mat-label>Sort by</mat-label>
            <mat-select [(ngModel)]="sort" (selectionChange)="load()">
              <mat-option value="score">Strongest case</mat-option>
              <mat-option value="size">Biggest win</mat-option>
            </mat-select>
          </mat-form-field>
          <mat-form-field appearance="outline" class="dense">
            <mat-label>Library</mat-label>
            <mat-select [(ngModel)]="library" (selectionChange)="load()">
              <mat-option [value]="''">All libraries</mat-option>
              @for (lib of libraries(); track lib) {
                <mat-option [value]="lib">{{ lib }}</mat-option>
              }
            </mat-select>
          </mat-form-field>
          @if (availableSources().length > 1) {
            <mat-form-field appearance="outline" class="dense">
              <mat-label>Server</mat-label>
              <mat-select [ngModel]="sourceFilter()" (ngModelChange)="sourceFilter.set($event)">
                <mat-option [value]="null">All servers</mat-option>
                @for (src of availableSources(); track src.id) {
                  <mat-option [value]="src.id">{{ src.name }} ({{ src.type }})</mat-option>
                }
              </mat-select>
            </mat-form-field>
          }
          <mat-form-field appearance="outline" class="search-field">
            <mat-label>Search title</mat-label>
            <mat-icon matPrefix class="search-icon">search</mat-icon>
            <input matInput [ngModel]="search()" (ngModelChange)="search.set($event)" placeholder="Filter by title…" />
            @if (search()) {
              <button matIconButton matSuffix aria-label="Clear search" (click)="search.set('')">
                <mat-icon>close</mat-icon>
              </button>
            }
          </mat-form-field>
        </div>

        <div class="toolbar-foot">
          @if (status === 'open' && filteredRecs().length) {
            <mat-checkbox
              [checked]="allVisibleSelected()"
              [indeterminate]="someVisibleSelected()"
              (change)="toggleAllVisible($event.checked)"
            >
              Select all visible ({{ filteredRecs().length }})
            </mat-checkbox>
          }
          <span class="spacer"></span>
          <div class="summary-pills">
            <span class="mp-pill">{{ filteredRecs().length }} items</span>
            <span class="mp-pill accent">{{ totalBytes() | bytes }} total</span>
          </div>
        </div>
      </div>

      @if (selected().size && status === 'open') {
        <div class="bulk-bar">
          <div class="bulk-info">
            <mat-icon>checklist</mat-icon>
            <span><b>{{ selected().size }}</b> selected · <b>{{ selectedBytes() | bytes }}</b></span>
          </div>
          <span class="spacer"></span>
          <button matButton (click)="bulk('protect')" [disabled]="bulkActing() !== null">
            @if (bulkActing() === 'protect') {
              <mat-progress-spinner mode="indeterminate" diameter="16" />
            } @else {
              <mat-icon>shield</mat-icon>
            }
            Protect
          </button>
          <button matButton (click)="bulk('dismiss')" [disabled]="bulkActing() !== null">
            @if (bulkActing() === 'dismiss') {
              <mat-progress-spinner mode="indeterminate" diameter="16" />
            } @else {
              <mat-icon>close</mat-icon>
            }
            Dismiss
          </button>
          @if (selectedDowngradeIds().length) {
            <button
              matButton="outlined"
              class="downgrade-btn"
              (click)="bulkDowngrade()"
              [disabled]="bulkActing() !== null || purge.active()"
              [matTooltip]="'Queue downgrade for ' + selectedDowngradeIds().length + ' eligible item(s)'"
            >
              <mat-icon>compress</mat-icon>
              Downgrade ({{ selectedDowngradeIds().length }})
            </button>
          }
          <button matButton="filled" class="approve-btn" (click)="bulk('approve')" [disabled]="bulkActing() !== null || purge.active()">
            <mat-icon>delete_sweep</mat-icon>
            Approve deletion
          </button>
        </div>
      }

      @if (loading()) {
        <mat-progress-bar mode="indeterminate" class="load-bar" />
      } @else if (!filteredRecs().length) {
        <div class="mp-empty">
          <mat-icon>task_alt</mat-icon>
          <p>
            @if (recs().length && search()) {
              No items match "{{ search() }}".
            } @else {
              Nothing here. Run a scan from the dashboard, or adjust your rules.
            }
          </p>
        </div>
      }

      <div class="rec-list">
        @for (rec of filteredRecs(); track rec.id) {
          <div class="rec-card surface-card" [class.expanded]="expanded() === rec.id" [class.selected]="selected().has(rec.id)">
            <div class="rec-main">
              @if (status === 'open') {
                <mat-checkbox
                  [checked]="selected().has(rec.id)"
                  (change)="toggle(rec.id)"
                  class="rec-check"
                />
              }

              <div class="poster-wrap">
                <mat-icon class="poster-fallback">{{ rec.mediaItem.type === 'show' ? 'tv' : 'movie' }}</mat-icon>
                <img
                  class="poster"
                  [src]="api.posterUrl(rec.mediaItem.id)"
                  loading="lazy"
                  alt=""
                  (error)="hidePoster($event)"
                />
              </div>

              <div class="rec-body" (click)="expand(rec.id)">
                <div class="rec-title-row">
                  <span class="rec-title">{{ rec.mediaItem.title }}</span>
                  @if (rec.mediaItem.year) {
                    <span class="rec-year">{{ rec.mediaItem.year }}</span>
                  }
                  <span class="mp-pill">{{ rec.mediaItem.type }}</span>
                  @if (rec.mediaItem.resolution) {
                    <span class="mp-pill accent">{{ rec.mediaItem.resolution }}</span>
                  }
                  @if (availableSources().length > 1 && rec.sources?.length) {
                    @for (src of rec.sources; track src.id) {
                      <span
                        class="mp-pill"
                        [class.plex]="src.type === 'plex'"
                        [class.jellyfin]="src.type === 'jellyfin'"
                        [matTooltip]="src.name + ' (' + src.type + ')'"
                      >
                        {{ src.name }}
                      </span>
                    }
                  }
                </div>
                <div class="rec-meta muted">
                  <span>{{ rec.mediaItem.libraryName }}</span>
                  <span>·</span>
                  <span>{{ rec.mediaItem.playCount }} play{{ rec.mediaItem.playCount === 1 ? '' : 's' }}</span>
                  <span>·</span>
                  <span>last played {{ rec.mediaItem.lastPlayedAt | timeAgo }}</span>
                  <span>·</span>
                  <span>added {{ rec.mediaItem.addedAt | timeAgo }}</span>
                </div>
                @if (rec.aiNote) {
                  <div class="ai-note" matTooltip="A local AI's opinion — display only, never affects scoring">
                    <mat-icon inline>psychology</mat-icon>
                    <span>{{ rec.aiNote }}</span>
                  </div>
                }
                <div class="reason-pills">
                  @for (reason of rec.reasons; track reason.ruleKey) {
                    <span class="reason-pill" [matTooltip]="reason.reason">
                      {{ reason.ruleName }}
                      <span class="reason-pts">+{{ reason.points }}</span>
                    </span>
                  }
                </div>
              </div>

              <div class="rec-side">
                <div class="rec-metrics">
                  <div class="rec-size">{{ rec.sizeBytes | bytes }}</div>
                  <div class="score-badge" [class.high]="rec.totalScore >= 50" matTooltip="Aggregate rule score">
                    {{ rec.totalScore }} pts
                  </div>
                </div>
                @if (status === 'open') {
                  <div class="rec-actions">
                    <button matIconButton matTooltip="Protect — never suggest again" (click)="protect(rec)" [disabled]="acting().has(rec.id) || purge.pending().has(rec.id)">
                      <mat-icon>shield</mat-icon>
                    </button>
                    <button matIconButton matTooltip="Dismiss" (click)="dismiss(rec)" [disabled]="acting().has(rec.id) || purge.pending().has(rec.id)">
                      <mat-icon>close</mat-icon>
                    </button>
                    @if (downgradeTooltip(rec); as tip) {
                      <button matIconButton [matTooltip]="tip" class="downgrade" (click)="downgrade(rec)" [disabled]="acting().has(rec.id) || purge.pending().has(rec.id)">
                        <mat-icon>compress</mat-icon>
                      </button>
                    }
                    <button matIconButton matTooltip="Approve deletion" class="approve" (click)="approve(rec)" [disabled]="acting().has(rec.id) || purge.pending().has(rec.id)">
                      @if (purge.pending().has(rec.id)) {
                        <mat-progress-spinner mode="indeterminate" diameter="20" />
                      } @else {
                        <mat-icon>delete</mat-icon>
                      }
                    </button>
                  </div>
                } @else if (status === 'downgrading' && downgradeTooltip(rec)) {
                  <div class="rec-actions">
                    <button
                      matIconButton
                      matTooltip="Retry downgrade — re-runs *arr rescan & search (already parked files are reused)"
                      class="downgrade"
                      (click)="downgrade(rec)"
                      [disabled]="acting().has(rec.id) || purge.pending().has(rec.id)"
                    >
                      @if (purge.pending().has(rec.id)) {
                        <mat-progress-spinner mode="indeterminate" diameter="20" />
                      } @else {
                        <mat-icon>refresh</mat-icon>
                      }
                    </button>
                  </div>
                }
              </div>
            </div>

            @if (expanded() === rec.id) {
              <div class="rec-detail">
                <div class="detail-grid">
                  <div>
                    <div class="detail-label">Matched rules</div>
                    @for (reason of rec.reasons; track reason.ruleKey) {
                      <div class="detail-reason">• {{ reason.reason }} <span class="muted">(+{{ reason.points }})</span></div>
                    }
                  </div>
                  <div>
                    <div class="detail-label">Files ({{ rec.mediaItem.filePaths.length }})</div>
                    @for (path of rec.mediaItem.filePaths.slice(0, 8); track path) {
                      <div class="detail-path">{{ path }}</div>
                    }
                    @if (rec.mediaItem.filePaths.length > 8) {
                      <div class="muted detail-more">…and {{ rec.mediaItem.filePaths.length - 8 }} more</div>
                    }
                  </div>
                  <div>
                    <div class="detail-label">Metadata</div>
                    <div class="detail-kv">Rating: <b>{{ rec.mediaItem.ratingAudience ?? rec.mediaItem.ratingCritic ?? '—' }}</b></div>
                    @if (rec.mediaItem.type === 'show') {
                      <div class="detail-kv">Episodes: <b>{{ rec.mediaItem.watchedEpisodeCount }}/{{ rec.mediaItem.episodeCount }}</b> watched</div>
                    }
                    <div class="detail-kv">Versions: <b>{{ rec.mediaItem.versionCount }}</b></div>
                    @if (rec.mediaItem.addedAt) {
                      <div class="detail-kv">Added: <b>{{ rec.mediaItem.addedAt | date: 'mediumDate' }}</b></div>
                    }
                    @if (rec.mediaItem.providerData?.mergedSources; as sources) {
                      @if (sources.length > 1) {
                        <div class="detail-kv merged-sources" matTooltip="Watch stats combined across all matching media servers">
                          Combined:
                          <b>
                            @for (src of sources; track src.sourceId; let last = $last) {
                              {{ src.sourceName }} ({{ src.playCount }}){{ last ? '' : ' + ' }}
                            }
                          </b>
                        </div>
                      }
                    }
                  </div>
                </div>
              </div>
            }
          </div>
        }
      </div>
    </div>
  `,
  styles: `
    .page-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
    .toolbar-card { padding: 14px 16px 10px; margin-bottom: 14px; }
    .filter-row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
    .dense { width: 165px; }
    .search-field { flex: 1; min-width: 210px; }
    .search-icon { color: var(--mp-text-faint); margin-right: 4px; font-size: 19px; width: 19px; height: 19px; }
    .toolbar-foot { display: flex; align-items: center; gap: 12px; flex-wrap: wrap;
      margin-top: 10px; padding-top: 8px; border-top: 1px solid var(--mp-border); }
    .summary-pills { display: flex; gap: 8px; align-items: center; font-variant-numeric: tabular-nums; }
    .bulk-bar { position: sticky; top: 10px; z-index: 5; display: flex; align-items: center; gap: 8px;
      padding: 10px 16px; margin-bottom: 14px; flex-wrap: wrap; border-radius: 14px;
      background: var(--mp-surface); border: 1px solid var(--mp-accent-border); box-shadow: var(--mp-shadow-md); }
    .bulk-info { display: flex; align-items: center; gap: 8px; font-size: 0.88rem; color: var(--mp-accent);
      font-variant-numeric: tabular-nums; }
    .downgrade-btn { color: var(--mp-good); border-color: var(--mp-good-border) !important; }
    .load-bar { border-radius: 999px; margin-bottom: 14px; }
    button mat-progress-spinner { display: inline-block; vertical-align: middle;
      --mdc-circular-progress-active-indicator-color: currentColor; }
    .bulk-bar button mat-progress-spinner { margin-right: 6px; }
    .rec-list { display: flex; flex-direction: column; gap: 10px; }
    .rec-card { overflow: hidden; transition: border-color 140ms ease, background 140ms ease;
      &:hover { border-color: var(--mp-border-strong); }
      &.selected { border-color: var(--mp-accent-border); background: color-mix(in srgb, var(--mp-accent) 4%, var(--mp-surface)); }
      &.expanded { border-color: var(--mp-accent-border); } }
    .rec-main { display: flex; align-items: center; gap: 14px; padding: 13px 16px; }
    .rec-check { flex: none; }
    .poster-wrap { position: relative; width: 50px; height: 74px; border-radius: 9px; overflow: hidden;
      background: var(--mp-surface-raised); border: 1px solid var(--mp-border); flex: none;
      display: flex; align-items: center; justify-content: center; }
    .poster-fallback { color: var(--mp-text-faint); opacity: 0.55; }
    .poster { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
    .rec-body { flex: 1; min-width: 0; cursor: pointer; }
    .rec-title-row { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
    .rec-title { font-family: var(--mp-font-display); font-size: 1rem; font-weight: 700; letter-spacing: -0.015em; }
    .rec-year { font-size: 0.85rem; color: var(--mp-text-muted); }
    .rec-meta { display: flex; gap: 6px; flex-wrap: wrap; font-size: 0.8rem; margin: 4px 0 8px; }
    .ai-note { display: inline-flex; align-items: center; gap: 6px; font-size: 0.78rem; padding: 4px 10px;
      border-radius: 8px; background: var(--mp-good-soft); border: 1px solid var(--mp-good-border);
      color: var(--mp-good); margin: 0 0 8px; }
    .reason-pills { display: flex; flex-wrap: wrap; gap: 6px; }
    .reason-pill { display: inline-flex; align-items: center; gap: 6px; font-size: 0.74rem; font-weight: 500;
      padding: 3px 9px; border-radius: 8px; background: var(--mp-surface-raised);
      border: 1px solid var(--mp-border); color: var(--mp-text); }
    .reason-pts { font-family: var(--mp-font-mono); font-size: 0.7rem; color: var(--mp-accent); font-weight: 600; }
    .rec-side { display: flex; flex-direction: column; align-items: flex-end; gap: 6px; flex: none; }
    .rec-metrics { display: flex; align-items: center; gap: 8px; }
    .rec-size { font-family: var(--mp-font-display); font-size: 1rem; font-weight: 700; font-variant-numeric: tabular-nums; }
    .score-badge { font-family: var(--mp-font-mono); font-size: 0.72rem; font-weight: 600;
      padding: 2px 7px; border-radius: 7px; background: var(--mp-surface-raised);
      color: var(--mp-text-muted); border: 1px solid var(--mp-border); }
    .score-badge.high { background: var(--mp-warn-soft); border-color: var(--mp-warn-border); color: var(--mp-warn); }
    .rec-actions { display: flex; gap: 0; }
    .approve { color: var(--mp-danger); }
    .downgrade { color: var(--mp-good); }
    .rec-detail { border-top: 1px solid var(--mp-border); padding: 16px 20px; background: var(--mp-surface-subtle); }
    .detail-grid { display: grid; grid-template-columns: 1fr 1.45fr 0.85fr; gap: 22px; font-size: 0.84rem; }
    .detail-label { font-size: 0.7rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em;
      color: var(--mp-text-faint); margin-bottom: 8px; }
    .detail-path { font-family: var(--mp-font-mono); font-size: 0.74rem; overflow-wrap: anywhere;
      color: var(--mp-text-muted); padding: 2px 0; }
    .detail-reason { margin-bottom: 5px; line-height: 1.45; }
    .detail-kv { margin-bottom: 5px; color: var(--mp-text-muted); b { color: var(--mp-text); font-weight: 600; } }
    .detail-more { font-size: 0.76rem; margin-top: 4px; }
    @media (max-width: 900px) { .detail-grid { grid-template-columns: 1fr; } }
    @media (max-width: 599px) {
      .rec-main { flex-wrap: wrap; }
      .rec-side { width: 100%; flex-direction: row; align-items: center; justify-content: space-between; }
    }
  `,
})
export class RecommendationsPage implements OnInit {
  readonly api = inject(ApiService);
  readonly purge = inject(PurgeQueueService);
  private readonly snack = inject(MatSnackBar);
  private readonly route = inject(ActivatedRoute);

  // Reload the list whenever the purge queue finishes an item, so approved
  // rows disappear as they complete (including while a batch is running).
  private lastCompletion = -1;
  private readonly reloadOnCompletion = effect(() => {
    const c = this.purge.completions();
    if (this.lastCompletion >= 0 && c !== this.lastCompletion) this.load();
    this.lastCompletion = c;
  });

  status: RecommendationStatus = 'open';
  sort: 'score' | 'size' = 'score';
  library = '';

  readonly recs = signal<Recommendation[]>([]);
  readonly search = signal('');
  readonly sourceFilter = signal<number | null>(null);
  readonly loading = signal(false);
  readonly selected = signal<Set<number>>(new Set());
  /** Rec ids with an in-flight action — their row buttons are disabled meanwhile. */
  readonly acting = signal<ReadonlySet<number>>(new Set());
  readonly bulkActing = signal<'approve' | 'dismiss' | 'protect' | null>(null);
  readonly expanded = signal<number | null>(null);
  private readonly knownLibraries = signal<string[]>([]);
  private readonly knownSources = signal<SourceRef[]>([]);
  readonly availableSources = computed(() => {
    const map = new Map<number, SourceRef>();
    for (const s of this.knownSources()) map.set(s.id, s);
    for (const r of this.recs()) {
      for (const s of r.sources ?? []) map.set(s.id, s);
    }
    return [...map.values()].sort((a, b) => a.id - b.id);
  });
  readonly libraries = computed(() => {
    const set = new Set(this.knownLibraries());
    for (const r of this.recs()) set.add(r.mediaItem.libraryName);
    if (this.library) set.add(this.library);
    return [...set].sort();
  });
  readonly filteredRecs = computed(() => {
    const q = this.search().trim().toLowerCase();
    const sid = this.sourceFilter();
    return this.recs().filter((r) => {
      if (q && !r.mediaItem.title.toLowerCase().includes(q)) return false;
      if (sid != null && !(r.sources ?? []).some((s) => s.id === sid)) return false;
      return true;
    });
  });
  readonly totalBytes = computed(() => this.filteredRecs().reduce((sum, r) => sum + Number(r.sizeBytes), 0));
  readonly selectedBytes = computed(() =>
    this.recs()
      .filter((r) => this.selected().has(r.id))
      .reduce((sum, r) => sum + Number(r.sizeBytes), 0),
  );
  readonly selectedDowngradeIds = computed(() =>
    this.recs()
      .filter((r) => this.selected().has(r.id) && !!this.downgradeProfiles()[r.mediaItem.type])
      .map((r) => r.id),
  );
  readonly allVisibleSelected = computed(() => {
    const visible = this.filteredRecs();
    return visible.length > 0 && visible.every((r) => this.selected().has(r.id));
  });
  readonly someVisibleSelected = computed(() => {
    const visible = this.filteredRecs();
    const count = visible.filter((r) => this.selected().has(r.id)).length;
    return count > 0 && count < visible.length;
  });

  readonly aiEnabled = signal(false);
  /** Per media type: the downgrade profile name when the action is available. */
  readonly downgradeProfiles = signal<{ movie: string | null; show: string | null }>({
    movie: null,
    show: null,
  });

  ngOnInit(): void {
    const libParam = this.route.snapshot.queryParamMap.get('library');
    if (libParam) this.library = libParam;
    this.load();
    this.api.dashboard().subscribe((d) => {
      this.knownLibraries.set(d.libraries.map((l) => l.libraryName));
      const sources = new Map<number, SourceRef>();
      for (const l of d.libraries) {
        for (const s of l.sources ?? []) sources.set(s.id, s);
      }
      this.knownSources.set([...sources.values()]);
    });
    // Capabilities come from setupStatus — no raw *arr secrets ever fetched here.
    this.api.setupStatus().subscribe((s) => {
      this.aiEnabled.set(s.aiEnabled);
      this.downgradeProfiles.set({
        movie: s.radarrDowngradeProfileName ?? null,
        show: s.sonarrDowngradeProfileName ?? null,
      });
    });
  }

  load(): void {
    this.loading.set(true);
    this.selected.set(new Set());
    this.api
      .recommendations({ status: this.status, sort: this.sort, library: this.library || undefined })
      .subscribe({
        next: (recs) => {
          this.recs.set(recs);
          this.loading.set(false);
        },
        error: () => this.loading.set(false),
      });
  }

  toggle(id: number): void {
    const next = new Set(this.selected());
    if (next.has(id)) next.delete(id);
    else next.add(id);
    this.selected.set(next);
  }

  toggleAllVisible(checked: boolean): void {
    const next = new Set(this.selected());
    for (const r of this.filteredRecs()) {
      if (checked) next.add(r.id);
      else next.delete(r.id);
    }
    this.selected.set(next);
  }

  expand(id: number): void {
    this.expanded.set(this.expanded() === id ? null : id);
  }

  approve(rec: Recommendation): void {
    this.purge.enqueue([rec.id]);
  }

  /** Tooltip for the downgrade button, or null when the action is unavailable. */
  downgradeTooltip(rec: Recommendation): string | null {
    const profile = this.downgradeProfiles()[rec.mediaItem.type];
    if (!profile) return null;
    const arr = rec.mediaItem.type === 'movie' ? 'Radarr' : 'Sonarr';
    return `Downgrade — keep it, but ask ${arr} to replace the file with a smaller "${profile}" release`;
  }

  downgrade(rec: Recommendation): void {
    this.purge.enqueue([rec.id], 'downgrade');
  }

  dismiss(rec: Recommendation): void {
    if (this.acting().has(rec.id)) return;
    this.setActing(rec.id, true);
    this.api.dismiss(rec.id).subscribe({
      next: () => {
        this.setActing(rec.id, false);
        this.load();
      },
      error: (err) => {
        this.setActing(rec.id, false);
        this.snack.open(err?.error?.message ?? 'Dismiss failed', 'OK', { duration: 8000 });
      },
    });
  }

  protect(rec: Recommendation): void {
    if (this.acting().has(rec.id)) return;
    this.setActing(rec.id, true);
    this.api.protect(rec.id).subscribe({
      next: () => {
        this.setActing(rec.id, false);
        this.snack.open(`"${rec.mediaItem.title}" is now protected`, 'OK', { duration: 4000 });
        this.load();
      },
      error: (err) => {
        this.setActing(rec.id, false);
        this.snack.open(err?.error?.message ?? 'Protect failed', 'OK', { duration: 8000 });
      },
    });
  }

  bulkDowngrade(): void {
    const ids = this.selectedDowngradeIds();
    if (!ids.length) return;
    this.selected.set(new Set());
    this.purge.enqueue(ids, 'downgrade');
  }

  bulk(action: 'approve' | 'dismiss' | 'protect'): void {
    if (this.bulkActing()) return;
    if (action === 'approve') {
      const ids = [...this.selected()];
      this.selected.set(new Set());
      this.purge.enqueue(ids);
      return;
    }
    const ids = [...this.selected()];
    this.bulkActing.set(action);
    this.api.bulk(ids, action).subscribe({
      next: ({ results }) => {
        this.bulkActing.set(null);
        const failed = results.filter((r) => !r.ok);
        const verb = action === 'protect' ? 'protected' : `${action}ed`;
        const note = failed.length ? ` (${failed.length} failed: ${failed[0].message})` : '';
        this.snack.open(`${results.length - failed.length} ${verb}${note}`, 'OK', { duration: 6000 });
        this.load();
      },
      error: (err) => {
        this.bulkActing.set(null);
        this.snack.open(err?.error?.message ?? `Bulk ${action} failed`, 'OK', { duration: 8000 });
      },
    });
  }

  private setActing(id: number, on: boolean): void {
    const next = new Set(this.acting());
    if (on) next.add(id);
    else next.delete(id);
    this.acting.set(next);
  }

  askAi(): void {
    this.api.aiAdvise().subscribe({
      next: (res) => {
        this.snack.open(res.message, 'OK', { duration: 6000 });
        if (res.started) this.pollForNotes();
      },
      error: (err) => this.snack.open(err?.error?.message ?? 'AI advisor unavailable', 'OK', { duration: 7000 }),
    });
  }

  private pollForNotes(attempt = 0): void {
    if (attempt >= 20) return;
    setTimeout(() => {
      const before = this.recs().filter((r) => r.aiNote).length;
      this.api
        .recommendations({ status: this.status, sort: this.sort, library: this.library || undefined })
        .subscribe((recs) => {
          this.recs.set(recs);
          const after = recs.filter((r) => r.aiNote).length;
          if (after === before) this.pollForNotes(attempt + 1);
        });
    }, 6000);
  }

  hidePoster(event: Event): void {
    (event.target as HTMLImageElement).style.display = 'none';
  }
}
