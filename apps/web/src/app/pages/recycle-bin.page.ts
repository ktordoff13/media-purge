import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatTooltipModule } from '@angular/material/tooltip';
import { ApiService } from '../core/api.service';
import { RecycleBinEntry } from '../core/models';
import { BytesPipe } from '../core/pipes';

@Component({
  selector: 'app-recycle-bin-page',
  imports: [MatButtonModule, MatIconModule, MatTooltipModule, BytesPipe, DatePipe],
  template: `
    <div class="page">
      <div class="page-head">
        <div>
          <h1 class="page-title">Recycle bin</h1>
          <p class="page-subtitle">
            Approved deletions and downgrade backups wait here. Restore anything you regret — files
            move back to their original paths. After the retention window they are purged for good.
          </p>
        </div>
        @if (binnedCount() > 0) {
          <div class="summary-pills">
            <span class="mp-pill warn">{{ binnedCount() }} waiting</span>
            <span class="mp-pill accent">{{ binnedBytes() | bytes }}</span>
          </div>
        }
      </div>

      @if (!entries().length) {
        <div class="mp-empty">
          <mat-icon>delete_outline</mat-icon>
          <p>The recycle bin is empty.</p>
        </div>
      }

      <div class="bin-list">
        @for (entry of entries(); track entry.id) {
          <div class="bin-card surface-card" [class.resolved]="entry.status !== 'binned'">
            <div class="bin-icon" [class.downgrade]="entry.origin === 'downgrade'">
              <mat-icon>{{ entry.origin === 'downgrade' ? 'compress' : 'delete_outline' }}</mat-icon>
            </div>
            <div class="bin-body">
              <div class="bin-title-row">
                <span class="bin-title">{{ entry.title }}</span>
                @if (entry.origin === 'downgrade') {
                  <span class="mp-pill good" matTooltip="Original file parked during a downgrade; restoring also reverts the Radarr/Sonarr quality profile">
                    Downgrade backup
                  </span>
                }
                @if (entry.status === 'binned') {
                  <span class="mp-pill" [class.danger]="daysLeft(entry) <= 3" [class.warn]="daysLeft(entry) > 3 && daysLeft(entry) <= 7">
                    purges in {{ daysLeft(entry) }}d
                  </span>
                } @else {
                  <span class="mp-pill">{{ entry.status }}</span>
                }
              </div>
              <div class="muted bin-meta">
                {{ entry.files.length }} file{{ entry.files.length === 1 ? '' : 's' }} · moved {{ entry.movedAt | date: 'medium' }}
              </div>
            </div>
            <div class="bin-size">{{ entry.sizeBytes | bytes }}</div>
            @if (entry.status === 'binned') {
              <div class="bin-actions">
                <button
                  matButton="outlined"
                  [matTooltip]="entry.origin === 'downgrade'
                    ? 'Move original file(s) back and revert the Radarr/Sonarr quality profile'
                    : 'Move file(s) back to their original paths'"
                  (click)="restore(entry)"
                >
                  <mat-icon>restore</mat-icon> Restore
                </button>
                <button matButton matTooltip="Skip retention and delete now" class="danger" (click)="purge(entry)">
                  <mat-icon>delete_forever</mat-icon> Purge now
                </button>
              </div>
            }
          </div>
        }
      </div>
    </div>
  `,
  styles: `
    .page-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
    .summary-pills { display: flex; gap: 8px; align-items: center; font-variant-numeric: tabular-nums; }
    .bin-list { display: flex; flex-direction: column; gap: 10px; }
    .bin-card { display: flex; align-items: center; gap: 14px; padding: 14px 18px; flex-wrap: wrap;
      transition: border-color 140ms ease;
      &:hover { border-color: var(--mp-border-strong); } }
    .bin-card.resolved { opacity: 0.55; }
    .bin-icon { width: 38px; height: 38px; border-radius: 10px; display: flex; align-items: center;
      justify-content: center; background: var(--mp-warn-soft); color: var(--mp-warn); flex: none;
      &.downgrade { background: var(--mp-good-soft); color: var(--mp-good); } }
    .bin-body { flex: 1; min-width: 200px; }
    .bin-title-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .bin-title { font-family: var(--mp-font-display); font-size: 0.98rem; font-weight: 700; }
    .bin-meta { font-size: 0.8rem; margin-top: 3px; }
    .bin-size { font-family: var(--mp-font-display); font-size: 0.98rem; font-weight: 700;
      font-variant-numeric: tabular-nums; }
    .bin-actions { display: flex; gap: 6px; align-items: center; }
    .danger { color: var(--mp-danger); }
  `,
})
export class RecycleBinPage implements OnInit {
  private readonly api = inject(ApiService);
  private readonly snack = inject(MatSnackBar);

  readonly entries = signal<RecycleBinEntry[]>([]);
  readonly binnedCount = computed(() => this.entries().filter((e) => e.status === 'binned').length);
  readonly binnedBytes = computed(() =>
    this.entries()
      .filter((e) => e.status === 'binned')
      .reduce((sum, e) => sum + Number(e.sizeBytes), 0),
  );

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    this.api.recycleBin().subscribe((entries) => this.entries.set(entries));
  }

  daysLeft(entry: RecycleBinEntry): number {
    return Math.max(0, Math.ceil((new Date(entry.purgeAfter).getTime() - Date.now()) / 86_400_000));
  }

  restore(entry: RecycleBinEntry): void {
    if (
      entry.origin === 'downgrade' &&
      !confirm(
        `Restore "${entry.title}" from the recycle bin and switch its Radarr/Sonarr quality profile back?`,
      )
    ) {
      return;
    }
    this.api.restore(entry.id).subscribe({
      next: () => {
        this.snack.open(`Restored "${entry.title}"`, 'OK', { duration: 4000 });
        this.load();
      },
      error: (err) => this.snack.open(err?.error?.message ?? 'Restore failed', 'OK', { duration: 8000 }),
    });
  }

  purge(entry: RecycleBinEntry): void {
    if (!confirm(`Permanently delete "${entry.title}" (${entry.files.length} files)? This cannot be undone.`)) {
      return;
    }
    this.api.purge(entry.id).subscribe({
      next: (res) => {
        this.snack.open(res?.message ?? `Purged "${entry.title}"`, 'OK', {
          duration: res?.dryRun ? 7000 : 4000,
        });
        this.load();
      },
      error: (err) => this.snack.open(err?.error?.message ?? 'Purge failed', 'OK', { duration: 8000 }),
    });
  }
}
