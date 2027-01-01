import { Component, OnInit, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatSelectModule } from '@angular/material/select';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatTooltipModule } from '@angular/material/tooltip';
import { ApiService } from '../core/api.service';
import { ActivityEntry } from '../core/models';
import { BytesPipe } from '../core/pipes';

const TYPE_ICONS: Record<string, string> = {
  'scan.started': 'radar',
  'scan.completed': 'radar',
  'scan.failed': 'error',
  'scan.pruned': 'auto_delete',
  'recommendation.created': 'lightbulb',
  'recommendation.approved': 'check_circle',
  'recommendation.dismissed': 'do_not_disturb_on',
  'item.protected': 'shield',
  'item.unprotected': 'remove_moderator',
  'bin.moved': 'delete',
  'bin.restored': 'restore',
  'bin.purged': 'delete_forever',
  'arr.deleted': 'link',
  'downgrade.requested': 'compress',
  'downgrade.completed': 'compress',
  'ai.advised': 'psychology',
  'maintenance.cache-purged': 'cleaning_services',
  'maintenance.task-run': 'build',
  'settings.updated': 'settings',
};

@Component({
  selector: 'app-activity-page',
  imports: [FormsModule, MatButtonModule, MatFormFieldModule, MatIconModule, MatSelectModule, MatTooltipModule, BytesPipe, DatePipe],
  template: `
    <div class="page">
      <div class="header-row">
        <div>
          <h1 class="page-title">Activity log</h1>
          <p class="page-subtitle">The permanent audit trail: what was deleted, when, and why.</p>
        </div>
        <button matButton="outlined" (click)="exportCsv()" [disabled]="exporting()">
          <mat-icon>download</mat-icon> {{ exporting() ? 'Exporting…' : 'Export CSV' }}
        </button>
      </div>

      <div class="filter-bar">
        <mat-form-field appearance="outline" class="type-filter">
          <mat-label>Filter by event type</mat-label>
          <mat-select [(ngModel)]="type" (selectionChange)="load()">
            <mat-option [value]="''">All activity</mat-option>
            @for (t of types; track t) {
              <mat-option [value]="t">{{ t }}</mat-option>
            }
          </mat-select>
        </mat-form-field>
        <span class="spacer"></span>
        <span class="mp-pill">{{ items().length }} events</span>
      </div>

      @if (!items().length) {
        <div class="mp-empty">
          <mat-icon>history</mat-icon>
          <p>No activity recorded yet.</p>
        </div>
      } @else {
        <div class="timeline surface-card">
          @for (entry of items(); track entry.id) {
            <div class="event">
              <div
                class="event-badge"
                [class.dry]="entry.dryRun"
                [class.destructive]="entry.type === 'bin.purged' || entry.type === 'scan.failed'"
                [class.good]="entry.type === 'downgrade.completed' || entry.type === 'bin.restored' || entry.type === 'item.protected'"
              >
                <mat-icon>{{ icon(entry.type) }}</mat-icon>
              </div>
              <div class="event-body">
                <div class="event-message">
                  @if (entry.dryRun) {
                    <span class="mp-pill accent dry-pill">DRY RUN</span>
                  }
                  <span>{{ entry.message }}</span>
                </div>
                <div class="event-meta muted">
                  <span>{{ entry.createdAt | date: 'medium' }}</span>
                  <span class="type-code">{{ entry.type }}</span>
                  @if (entry.bytesFreed > 0) {
                    <span class="mp-pill good">freed {{ entry.bytesFreed | bytes }}</span>
                  }
                </div>
              </div>
            </div>
          }
        </div>
      }
    </div>
  `,
  styles: `
    .header-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
    .filter-bar { display: flex; align-items: center; gap: 12px; margin-bottom: 14px; flex-wrap: wrap; }
    .type-filter { width: 280px; max-width: 100%; }
    .timeline { overflow: hidden; }
    .event { display: flex; gap: 14px; padding: 13px 18px; border-bottom: 1px solid var(--mp-border);
      transition: background 120ms ease;
      &:last-child { border-bottom: none; }
      &:hover { background: var(--mp-surface-subtle); } }
    .event-badge { width: 34px; height: 34px; border-radius: 10px; flex: none;
      display: flex; align-items: center; justify-content: center;
      background: var(--mp-surface-raised); color: var(--mp-text-muted);
      mat-icon { font-size: 18px; width: 18px; height: 18px; }
      &.destructive { background: var(--mp-danger-soft); color: var(--mp-danger); }
      &.good { background: var(--mp-good-soft); color: var(--mp-good); }
      &.dry { background: var(--mp-accent-soft); color: var(--mp-accent); } }
    .event-body { flex: 1; min-width: 0; }
    .event-message { font-size: 0.9rem; line-height: 1.45; display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
    .dry-pill { font-size: 0.65rem; }
    .event-meta { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; font-size: 0.78rem; margin-top: 4px; }
    .type-code { font-family: var(--mp-font-mono); font-size: 0.72rem; padding: 1px 6px; border-radius: 5px;
      background: var(--mp-surface-raised); color: var(--mp-text-muted); }
  `,
})
export class ActivityPage implements OnInit {
  private readonly api = inject(ApiService);
  private readonly snack = inject(MatSnackBar);

  type = '';
  readonly types = Object.keys(TYPE_ICONS);
  readonly items = signal<ActivityEntry[]>([]);
  readonly exporting = signal(false);

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    this.api.activity(this.type || undefined).subscribe(({ items }) => this.items.set(items));
  }

  exportCsv(): void {
    this.exporting.set(true);
    this.api.exportActivityCsv().subscribe({
      next: (blob) => {
        this.exporting.set(false);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'media-purge-activity.csv';
        a.click();
        URL.revokeObjectURL(url);
      },
      error: (err) => {
        this.exporting.set(false);
        this.snack.open(err?.error?.message ?? 'CSV export failed', 'OK', { duration: 6000 });
      },
    });
  }

  icon(type: string): string {
    return TYPE_ICONS[type] ?? 'circle';
  }
}
