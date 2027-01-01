import { Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSelectModule } from '@angular/material/select';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatTooltipModule } from '@angular/material/tooltip';
import { ApiService } from '../core/api.service';
import { MaintenanceOperation, MediaSource } from '../core/models';

@Component({
  selector: 'app-maintenance-page',
  imports: [FormsModule, MatButtonModule, MatFormFieldModule, MatIconModule, MatProgressBarModule, MatSelectModule, MatTooltipModule],
  template: `
    <div class="page">
      <h1 class="page-title">Server maintenance</h1>
      <p class="page-subtitle">
        Shrink your media server's appdata: purge regenerable image caches (often 50–100+ GB on
        long-lived Plex servers) and trigger the server's own housekeeping tasks. Cache purges
        honor dry-run mode.
      </p>

      @if (!sources().length) {
        <div class="mp-empty">
          <mat-icon>dns</mat-icon>
          <p>No media sources configured yet — add one in Settings.</p>
        </div>
      } @else {
        <mat-form-field appearance="outline" class="source-select">
          <mat-label>Media source</mat-label>
          <mat-select [(ngModel)]="sourceId" (selectionChange)="loadOps()">
            @for (source of sources(); track source.id) {
              <mat-option [value]="source.id">{{ source.name }} ({{ source.type }})</mat-option>
            }
          </mat-select>
        </mat-form-field>

        <div class="ops-grid">
          @for (op of ops(); track op.key) {
            <div class="op-card surface-card" [class.unavailable]="!op.available">
              <div class="op-head">
                <div>
                  <div class="op-name">{{ op.name }}</div>
                  <div class="op-badges">
                    @if (op.filesystem) {
                      <span class="mp-pill good" matTooltip="Deletes files from the mounted appdata dir — honors dry-run">
                        <mat-icon>folder</mat-icon> Disk cache · dry-run aware
                      </span>
                    } @else {
                      <span class="mp-pill">
                        <mat-icon>cloud</mat-icon> Server API task
                      </span>
                    }
                  </div>
                </div>
                <button
                  matButton="filled"
                  [disabled]="!op.available || running() === op.key"
                  (click)="run(op)"
                >
                  {{ running() === op.key ? 'Running…' : 'Run' }}
                </button>
              </div>
              <p class="muted op-desc">{{ op.description }}</p>
              @if (!op.available && op.unavailableReason) {
                <p class="op-warn">
                  <mat-icon inline>info</mat-icon> {{ op.unavailableReason }}
                </p>
              }
            </div>
          }
        </div>
      }
    </div>
  `,
  styles: `
    .source-select { width: 320px; max-width: 100%; margin-bottom: 16px; }
    .ops-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 380px), 1fr)); gap: 14px; }
    .op-card { padding: 18px 20px; display: flex; flex-direction: column; transition: border-color 140ms ease;
      &:hover { border-color: var(--mp-border-strong); } }
    .op-card.unavailable { opacity: 0.65; }
    .op-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
    .op-name { font-family: var(--mp-font-display); font-size: 1rem; font-weight: 700; }
    .op-badges { margin-top: 6px; }
    .op-desc { font-size: 0.86rem; line-height: 1.5; margin: 12px 0 0; }
    .op-warn { display: flex; align-items: center; gap: 6px; font-size: 0.8rem; color: var(--mp-warn);
      margin: 10px 0 0; padding: 7px 10px; border-radius: 8px; background: var(--mp-warn-soft);
      border: 1px solid var(--mp-warn-border); }
  `,
})
export class MaintenancePage implements OnInit {
  private readonly api = inject(ApiService);
  private readonly snack = inject(MatSnackBar);

  sourceId: number | null = null;
  readonly sources = signal<MediaSource[]>([]);
  readonly ops = signal<MaintenanceOperation[]>([]);
  readonly running = signal<string | null>(null);

  ngOnInit(): void {
    this.api.sources().subscribe((sources) => {
      this.sources.set(sources);
      if (sources.length) {
        this.sourceId = sources[0].id;
        this.loadOps();
      }
    });
  }

  loadOps(): void {
    if (this.sourceId == null) return;
    this.api.maintenanceOps(this.sourceId).subscribe((ops) => this.ops.set(ops));
  }

  run(op: MaintenanceOperation): void {
    if (this.sourceId == null) return;
    this.running.set(op.key);
    this.api.runMaintenance(this.sourceId, op.key).subscribe({
      next: (res) => {
        this.running.set(null);
        this.snack.open(res.message, 'OK', { duration: 8000 });
      },
      error: (err) => {
        this.running.set(null);
        this.snack.open(err?.error?.message ?? 'Operation failed', 'OK', { duration: 8000 });
      },
    });
  }
}
