import { Component, OnInit, computed, effect, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { ActivatedRoute } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatChipsModule } from '@angular/material/chips';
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
import { Recommendation, RecommendationStatus } from '../core/models';
import { BytesPipe, TimeAgoPipe } from '../core/pipes';

@Component({
  selector: 'app-recommendations-page',
  imports: [
    FormsModule,
    MatButtonModule,
    MatCheckboxModule,
    MatChipsModule,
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
      <h1 class="page-title">Recommendations</h1>
      <p class="page-subtitle">
        Every suggestion is explained by the rules that matched it. Approving moves files to the
        recycle bin — nothing is permanently deleted until the retention window lapses.
      </p>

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
            <mat-option [value]="''">All</mat-option>
            @for (lib of libraries(); track lib) {
              <mat-option [value]="lib">{{ lib }}</mat-option>
            }
          </mat-select>
        </mat-form-field>
        <mat-form-field appearance="outline" class="search-field">
          <mat-label>Search title</mat-label>
          <input matInput [ngModel]="search()" (ngModelChange)="search.set($event)" placeholder="Filter by title…" />
          @if (search()) {
            <button matIconButton matSuffix aria-label="Clear search" (click)="search.set('')">
              <mat-icon>close</mat-icon>
            </button>
          }
        </mat-form-field>
        <div class="spacer"></div>
        <div class="total muted">
          {{ filteredRecs().length }} items · {{ totalBytes() | bytes }} total
        </div>
        @if (status === 'open' && aiEnabled()) {
          <button matButton (click)="askAi()" matTooltip="Ask your local AI to flag items you might regret deleting — just for fun, never changes scores">
            <mat-icon>psychology</mat-icon> AI regret check
          </button>
        }
      </div>

      @if (status === 'open' && filteredRecs().length) {
        <div class="select-all-row">
          <mat-checkbox
            [checked]="allVisibleSelected()"
            [indeterminate]="someVisibleSelected()"
            (change)="toggleAllVisible($event.checked)"
          >
            Select all visible ({{ filteredRecs().length }})
          </mat-checkbox>
        </div>
      }

      @if (selected().size && status === 'open') {
        <div class="bulk-bar">
          <span>{{ selected().size }} selected · {{ selectedBytes() | bytes }}</span>
          <span class="spacer"></span>
          <button matButton (click)="bulk('protect')" [disabled]="bulkActing() !== null">
            @if (bulkActing() === 'protect') {
              <mat-progress-spinner mode="indeterminate" diameter="18" />
            } @else {
              <mat-icon>shield</mat-icon>
            }
            Protect
          </button>
          <button matButton (click)="bulk('dismiss')" [disabled]="bulkActing() !== null">
            @if (bulkActing() === 'dismiss') {
              <mat-progress-spinner mode="indeterminate" diameter="18" />
            } @else {
              <mat-icon>close</mat-icon>
            }
            Dismiss
          </button>
          @if (selectedDowngradeIds().length) {
            <button
              matButton
              class="downgrade"
              (click)="bulkDowngrade()"
              [disabled]="bulkActing() !== null || purge.active()"
              [matTooltip]="'Queue downgrade for ' + selectedDowngradeIds().length + ' eligible item(s)'"
            >
              <mat-icon>compress</mat-icon>
              Downgrade ({{ selectedDowngradeIds().length }})
            </button>
          }
          <button matButton="filled" (click)="bulk('approve')" [disabled]="bulkActing() !== null || purge.active()">
            <mat-icon>delete_sweep</mat-icon>
            Approve deletion
          </button>
        </div>
      }

      @if (loading()) {
        <mat-progress-bar mode="indeterminate" />
      } @else if (!filteredRecs().length) {
        <div class="empty">
          <mat-icon>task_alt</mat-icon>
          <p>
            @if (recs().length && search()) {
              No items match "{{ search() }}".
            } @else {
              Nothing here. Run a scan from the dashboard, or relax your rules.
            }
          </p>
        </div>
      }

      <div class="rec-list">
        @for (rec of filteredRecs(); track rec.id) {
          <div class="rec-card" [class.expanded]="expanded() === rec.id">
            <div class="rec-main">
              @if (status === 'open') {
                <mat-checkbox
                  [checked]="selected().has(rec.id)"
                  (change)="toggle(rec.id)"
                  class="rec-check"
                />
              }
              <img
                class="poster"
                [src]="api.posterUrl(rec.mediaItem.id)"
                loading="lazy"
                alt=""
                (error)="hidePoster($event)"
              />
              <div class="rec-body" (click)="expand(rec.id)">
                <div class="rec-title-row">
                  <span class="rec-title">{{ rec.mediaItem.title }}</span>
                  @if (rec.mediaItem.year) {
                    <span class="muted">({{ rec.mediaItem.year }})</span>
                  }
                  <span class="type-chip">{{ rec.mediaItem.type }}</span>
                  @if (rec.mediaItem.resolution) {
                    <span class="type-chip">{{ rec.mediaItem.resolution }}</span>
                  }
                </div>
                <div class="rec-meta muted">
                  {{ rec.mediaItem.libraryName }} ·
                  {{ rec.mediaItem.playCount }} plays ·
                  last played {{ rec.mediaItem.lastPlayedAt | timeAgo }} ·
                  added {{ rec.mediaItem.addedAt | timeAgo }}
                </div>
                @if (rec.aiNote) {
                  <div class="ai-note" matTooltip="A local AI's opinion — display only, never affects scoring">
                    <mat-icon inline>psychology</mat-icon> {{ rec.aiNote }}
                  </div>
                }
                <mat-chip-set class="reason-chips">
                  @for (reason of rec.reasons; track reason.ruleKey) {
                    <mat-chip [matTooltip]="reason.reason" disableRipple>
                      {{ reason.ruleName }} · {{ reason.points }}
                    </mat-chip>
                  }
                </mat-chip-set>
              </div>
              <div class="rec-side">
                <div class="rec-size">{{ rec.sizeBytes | bytes }}</div>
                <div class="rec-score muted" matTooltip="Aggregate rule score">score {{ rec.totalScore }}</div>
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
                    <div class="detail-label">Why</div>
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
                      <div class="muted">…and {{ rec.mediaItem.filePaths.length - 8 }} more</div>
                    }
                  </div>
                  <div>
                    <div class="detail-label">Details</div>
                    <div>Rating: {{ rec.mediaItem.ratingAudience ?? rec.mediaItem.ratingCritic ?? '—' }}</div>
                    @if (rec.mediaItem.type === 'show') {
                      <div>Episodes: {{ rec.mediaItem.watchedEpisodeCount }}/{{ rec.mediaItem.episodeCount }} watched</div>
                    }
                    <div>Versions: {{ rec.mediaItem.versionCount }}</div>
                    @if (rec.mediaItem.addedAt) {
                      <div>Added: {{ rec.mediaItem.addedAt | date: 'mediumDate' }}</div>
                    }
                    @if (rec.mediaItem.providerData?.mergedSources; as sources) {
                      @if (sources.length > 1) {
                        <div class="merged-sources" matTooltip="Watch stats combined across all matching media servers">
                          Combined:
                          @for (src of sources; track src.sourceId; let last = $last) {
                            {{ src.sourceName }} ({{ src.playCount }}){{ last ? '' : ' + ' }}
                          }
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
    .filter-row { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
    .dense { width: 170px; }
    .search-field { width: 220px; }
    .select-all-row { margin: 4px 0 8px 16px; }
    .total { font-variant-numeric: tabular-nums; }
    .bulk-bar { display: flex; align-items: center; gap: 12px; padding: 8px 16px; margin-bottom: 12px; flex-wrap: wrap;
      border-radius: 12px; background: color-mix(in srgb, var(--mat-sys-primary) 15%, transparent); }
    button mat-progress-spinner { display: inline-block; vertical-align: middle;
      --mdc-circular-progress-active-indicator-color: currentColor; }
    .bulk-bar button mat-progress-spinner { margin-right: 8px; }
    .rec-list { display: flex; flex-direction: column; gap: 10px; }
    .rec-card { border-radius: 14px; background: var(--mat-sys-surface-container); overflow: hidden; }
    .rec-main { display: flex; align-items: center; gap: 14px; padding: 12px 16px; }
    .rec-check { flex: none; }
    .poster { width: 46px; height: 68px; object-fit: cover; border-radius: 8px; background: var(--mat-sys-surface-container-high); flex: none; }
    .rec-body { flex: 1; min-width: 0; cursor: pointer; }
    .rec-title-row { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
    .rec-title { font: var(--mat-sys-title-medium); }
    .type-chip { font: var(--mat-sys-label-small); border: 1px solid var(--mat-sys-outline-variant);
      padding: 1px 8px; border-radius: 999px; color: var(--mat-sys-on-surface-variant); text-transform: uppercase; }
    .rec-meta { font: var(--mat-sys-body-small); margin: 2px 0 6px; }
    .reason-chips { --mdc-chip-container-height: 24px; }
    .ai-note { display: flex; align-items: center; gap: 6px; font: var(--mat-sys-body-small);
      font-style: italic; color: var(--mat-sys-tertiary); margin: 2px 0 6px; }
    .rec-side { text-align: right; flex: none; }
    .rec-size { font: var(--mat-sys-title-medium); font-variant-numeric: tabular-nums; }
    .rec-score { font: var(--mat-sys-body-small); }
    .rec-actions { display: flex; gap: 0; margin-top: 4px; }
    .approve { color: var(--mat-sys-error); }
    .downgrade { color: var(--mat-sys-tertiary); }
    .rec-detail { border-top: 1px solid var(--mat-sys-outline-variant); padding: 14px 20px; background: var(--mat-sys-surface-container-low); }
    .detail-grid { display: grid; grid-template-columns: 1fr 1.4fr 0.8fr; gap: 20px; font: var(--mat-sys-body-medium); }
    .detail-label { font: var(--mat-sys-label-medium); text-transform: uppercase; letter-spacing: 0.08em;
      color: var(--mat-sys-on-surface-variant); margin-bottom: 6px; }
    .detail-path { font-family: monospace; font-size: 12px; overflow-wrap: anywhere; color: var(--mat-sys-on-surface-variant); }
    .detail-reason { margin-bottom: 4px; }
    .empty { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 64px 0;
      color: var(--mat-sys-on-surface-variant);
      mat-icon { font-size: 44px; width: 44px; height: 44px; } }
    @media (max-width: 900px) { .detail-grid { grid-template-columns: 1fr; } }
    @media (max-width: 599px) {
      .rec-main { flex-wrap: wrap; }
      .rec-side { width: 100%; display: flex; align-items: center; gap: 12px; text-align: left; }
      .rec-actions { margin-top: 0; margin-left: auto; }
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
  readonly loading = signal(false);
  readonly selected = signal<Set<number>>(new Set());
  /** Rec ids with an in-flight action — their row buttons are disabled meanwhile. */
  readonly acting = signal<ReadonlySet<number>>(new Set());
  readonly bulkActing = signal<'approve' | 'dismiss' | 'protect' | null>(null);
  readonly expanded = signal<number | null>(null);
  private readonly knownLibraries = signal<string[]>([]);
  readonly libraries = computed(() => {
    const set = new Set(this.knownLibraries());
    for (const r of this.recs()) set.add(r.mediaItem.libraryName);
    if (this.library) set.add(this.library);
    return [...set].sort();
  });
  readonly filteredRecs = computed(() => {
    const q = this.search().trim().toLowerCase();
    if (!q) return this.recs();
    return this.recs().filter((r) => r.mediaItem.title.toLowerCase().includes(q));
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
    // Runs through the server-side queue: the park step can take minutes for
    // a big remux, so the click returns immediately and progress shows in
    // the sidenav — same as approvals.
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
      // Approvals run through the server-side purge queue; progress shows in
      // the sidenav and the batch survives closing the tab.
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

  /** Reload periodically while the background advisory pass fills in notes. */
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
    (event.target as HTMLImageElement).style.visibility = 'hidden';
  }
}
