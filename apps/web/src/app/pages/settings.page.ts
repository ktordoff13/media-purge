import { Component, HostListener, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatTabsModule } from '@angular/material/tabs';
import { MatTooltipModule } from '@angular/material/tooltip';
import { ApiKeyService } from '../core/api-key.service';
import { ApiService } from '../core/api.service';
import { DryRunStateService } from '../core/dry-run-state.service';
import {
  AiSettings,
  ArrSettings,
  GeneralSettings,
  MaintenanceSettings,
  MediaSource,
  PathMapping,
  ProtectedItem,
  ProviderType,
  QualityProfile,
  RemoteLibrary,
  SecuritySettings,
} from '../core/models';

const SECRET_MASK = '••••••••';

interface EditableSource extends Partial<MediaSource> {
  testResult?: string;
  testOk?: boolean;
  dirty?: boolean;
  /** Fingerprint of the last loaded/saved state; dirty = current differs. */
  pristine?: string;
  libraries?: RemoteLibrary[];
  loadingLibraries?: boolean;
}

@Component({
  selector: 'app-settings-page',
  imports: [
    FormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatSelectModule,
    MatSlideToggleModule,
    MatTabsModule,
    MatTooltipModule,
  ],
  template: `
    <div class="page">
      <h1 class="page-title">Settings</h1>
      <p class="page-subtitle">Connections, safety switches, and path mappings.</p>

      <mat-tab-group>
        <!-- ─────────── Media sources ─────────── -->
        <mat-tab label="Media sources">
          <div class="tab-body">
            @for (source of sources(); track source.id ?? $index) {
              <div class="card">
                <div class="row">
                  <mat-form-field appearance="outline" class="grow">
                    <mat-label>Name</mat-label>
                    <input matInput [(ngModel)]="source.name" (ngModelChange)="markSourceDirty(source)" placeholder="Living-room Plex" />
                  </mat-form-field>
                  <mat-form-field appearance="outline">
                    <mat-label>Type</mat-label>
                    <mat-select [(ngModel)]="source.type" (ngModelChange)="markSourceDirty(source)">
                      @for (pt of providerTypes(); track pt.type) {
                        <mat-option [value]="pt.type">{{ pt.displayName }}</mat-option>
                      }
                    </mat-select>
                  </mat-form-field>
                  <mat-slide-toggle [(ngModel)]="source.enabled" (ngModelChange)="markSourceDirty(source)">Enabled</mat-slide-toggle>
                </div>
                <div class="row">
                  <mat-form-field appearance="outline" class="grow">
                    <mat-label>Server URL</mat-label>
                    <input matInput [(ngModel)]="source.baseUrl" (ngModelChange)="markSourceDirty(source)" placeholder="http://192.168.1.10:32400" />
                  </mat-form-field>
                  <mat-form-field appearance="outline" class="grow">
                    <mat-label>{{ source.type === 'plex' ? 'X-Plex-Token' : 'API key (admin)' }}</mat-label>
                    <input matInput [(ngModel)]="source.token" (ngModelChange)="markSourceDirty(source)" type="password" />
                    <mat-icon
                      matSuffix
                      [matTooltip]="source.type === 'plex'
                        ? 'Find it via Plex Web: play an item → ⋮ → Get Info → View XML → X-Plex-Token in the URL'
                        : 'Jellyfin Dashboard → Advanced → API Keys. Must be an admin key so watch state can be read for all users.'"
                    >help</mat-icon>
                  </mat-form-field>
                </div>
                @if (source.id) {
                  <div class="row">
                    <mat-form-field appearance="outline" class="grow">
                      <mat-label>Excluded libraries</mat-label>
                      <mat-select
                        multiple
                        [ngModel]="source.excludedLibraryIds ?? []"
                        (ngModelChange)="source.excludedLibraryIds = $event; markSourceDirty(source)"
                        placeholder="All libraries scanned"
                      >
                        @for (lib of libraryOptions(source); track lib.id) {
                          <mat-option [value]="lib.id">{{ lib.name }}</mat-option>
                        }
                      </mat-select>
                      <mat-icon matSuffix matTooltip="Selected libraries are skipped during scans. Click Load libraries to fetch the live list from this server.">filter_list_off</mat-icon>
                    </mat-form-field>
                    <button matButton (click)="loadLibraries(source)" [disabled]="source.loadingLibraries">
                      <mat-icon>refresh</mat-icon>
                      {{ source.loadingLibraries ? 'Loading…' : 'Load libraries' }}
                    </button>
                  </div>
                }
                <div class="row actions-row">
                  @if (source.testResult) {
                    <span [class.ok]="source.testOk" [class.fail]="!source.testOk" class="test-result">
                      {{ source.testResult }}
                    </span>
                  }
                  <span class="spacer"></span>
                  @if (source.dirty) {
                    <span class="unsaved-hint"><mat-icon>edit</mat-icon> Unsaved changes</span>
                  }
                  <button matButton (click)="testSource(source)" [disabled]="!source.baseUrl || !source.token">
                    <mat-icon>network_check</mat-icon> Test
                  </button>
                  @if (source.id) {
                    <button matButton class="danger" (click)="deleteSource(source)"><mat-icon>delete</mat-icon> Remove</button>
                  }
                  <button matButton="filled" [class.attention]="source.dirty" (click)="saveSource(source)">
                    {{ source.id ? (source.dirty ? 'Save changes' : 'Save') : 'Add source' }}
                  </button>
                </div>
              </div>
            }
            <button matButton (click)="addSource()"><mat-icon>add</mat-icon> Add media source</button>
          </div>
        </mat-tab>

        <!-- ─────────── General ─────────── -->
        <mat-tab label="General">
          <div class="tab-body">
            @if (general(); as g) {
              <div class="card">
                <div class="dry-run-row" [class.armed]="!g.dryRun">
                  <div>
                    <div class="dry-run-title">
                      <mat-icon>{{ g.dryRun ? 'science' : 'warning' }}</mat-icon>
                      Dry-run mode {{ g.dryRun ? 'ON' : 'OFF' }}
                    </div>
                    <div class="muted">
                      @if (g.dryRun) {
                        Approvals and maintenance are simulated and logged — no file is touched. Turn off when you trust your setup.
                      } @else {
                        Deletions are live. Approved items move to the recycle bin and purge after {{ g.retentionDays }} days.
                      }
                    </div>
                  </div>
                  <mat-slide-toggle [ngModel]="g.dryRun" (ngModelChange)="g.dryRun = $event; saveGeneral()" />
                </div>
              </div>
              <div class="card">
                <div class="row">
                  <mat-form-field appearance="outline" class="grow">
                    <mat-label>Recycle bin directory</mat-label>
                    <input matInput [(ngModel)]="g.recycleBinDir" (change)="saveGeneral()" />
                    <mat-icon matSuffix matTooltip="Keep this INSIDE the same Docker mount as your media (default: /media/.media-purge-bin) so moves are instant atomic renames instead of slow full-file copies. See docs/path-mapping.md">info</mat-icon>
                  </mat-form-field>
                  <mat-form-field appearance="outline">
                    <mat-label>Retention (days)</mat-label>
                    <input matInput type="number" min="1" [(ngModel)]="g.retentionDays" (change)="saveGeneral()" />
                  </mat-form-field>
                  <mat-form-field appearance="outline">
                    <mat-label>Scan schedule (cron)</mat-label>
                    <input matInput [ngModel]="g.scanCron" (ngModelChange)="g.scanCron = $event || null" (change)="saveGeneral()" placeholder="0 3 * * 0" />
                    <mat-icon matSuffix matTooltip="Standard 5-field cron, e.g. '0 3 * * 0' = Sundays 03:00. Empty = disabled.">schedule</mat-icon>
                  </mat-form-field>
                  <mat-form-field appearance="outline">
                    <mat-label>Scans to keep</mat-label>
                    <input matInput type="number" min="2" [(ngModel)]="g.scanRetentionCount" (change)="saveGeneral()" />
                    <mat-icon matSuffix matTooltip="Each scan stores a full library snapshot; older scans are pruned to keep the database lean. Dismissals, downgrades, protections, and the activity log are never pruned.">history</mat-icon>
                  </mat-form-field>
                </div>
              </div>
            }
          </div>
        </mat-tab>

        <!-- ─────────── Path mappings ─────────── -->
        <mat-tab label="Path mappings">
          <div class="tab-body">
            <p class="muted explain">
              Your media server reports file paths in <i>its</i> container's namespace; this app needs
              them in <i>its own</i>. Example: Plex sees <code>/data/media/movies</code>, this container
              mounts the same share at <code>/media/movies</code> → map <code>/data/media</code> →
              <code>/media</code>. If both containers use identical mounts, leave this empty.
            </p>
            @for (mapping of mappings(); track $index) {
              <div class="row">
                <mat-form-field appearance="outline" class="grow">
                  <mat-label>Media server path prefix</mat-label>
                  <input matInput [(ngModel)]="mapping.from" (ngModelChange)="markDirty('mappings')" placeholder="/data/media" />
                </mat-form-field>
                <mat-icon class="arrow">arrow_forward</mat-icon>
                <mat-form-field appearance="outline" class="grow">
                  <mat-label>This container's path prefix</mat-label>
                  <input matInput [(ngModel)]="mapping.to" (ngModelChange)="markDirty('mappings')" placeholder="/media" />
                </mat-form-field>
                <button matIconButton (click)="removeMapping($index)"><mat-icon>delete</mat-icon></button>
              </div>
            }
            <div class="row">
              <button matButton (click)="addMapping()"><mat-icon>add</mat-icon> Add mapping</button>
              <span class="spacer"></span>
              @if (isDirty('mappings')) {
                <span class="unsaved-hint"><mat-icon>edit</mat-icon> Unsaved changes</span>
              }
              <button matButton="filled" [class.attention]="isDirty('mappings')" (click)="saveMappings()">
                {{ isDirty('mappings') ? 'Save changes' : 'Save mappings' }}
              </button>
            </div>
          </div>
        </mat-tab>

        <!-- ─────────── Integrations ─────────── -->
        <mat-tab label="Integrations">
          <div class="tab-body">
            @for (kind of ['radarr', 'sonarr']; track kind) {
              @if (arrOf(kind); as a) {
                <div class="card">
                  <div class="row">
                    <div class="arr-name">{{ kind === 'radarr' ? 'Radarr' : 'Sonarr' }}</div>
                    <mat-slide-toggle [(ngModel)]="a.enabled" (ngModelChange)="markDirty(kind)">
                      Unmonitor on approve (prevents re-downloads)
                    </mat-slide-toggle>
                    <mat-slide-toggle [(ngModel)]="a.removeOnApproval" [disabled]="!a.enabled" (ngModelChange)="markDirty(kind)"
                      [matTooltip]="'Deletes the ' + (kind === 'radarr' ? 'Radarr' : 'Sonarr') + ' entry itself (never its files). If you restore from the recycle bin you must re-add it manually.'">
                      Remove entry entirely instead
                    </mat-slide-toggle>
                  </div>
                  <div class="row">
                    <mat-form-field appearance="outline" class="grow">
                      <mat-label>URL</mat-label>
                      <input matInput [(ngModel)]="a.baseUrl" (ngModelChange)="markDirty(kind)" [placeholder]="kind === 'radarr' ? 'http://192.168.1.10:7878' : 'http://192.168.1.10:8989'" />
                    </mat-form-field>
                    <mat-form-field appearance="outline" class="grow">
                      <mat-label>API key</mat-label>
                      <input matInput [(ngModel)]="a.apiKey" (ngModelChange)="markDirty(kind)" type="password" />
                    </mat-form-field>
                    @if (isDirty(kind)) {
                      <span class="unsaved-hint"><mat-icon>edit</mat-icon> Unsaved changes</span>
                    }
                    <button matButton (click)="testArr(kind)"><mat-icon>network_check</mat-icon> Test</button>
                    <button matButton="filled" [class.attention]="isDirty(kind)" (click)="saveArr(kind)">
                      {{ isDirty(kind) ? 'Save changes' : 'Save' }}
                    </button>
                  </div>
                  <div class="row">
                    <mat-form-field appearance="outline" class="grow">
                      <mat-label>"Downgrade" quality profile</mat-label>
                      <mat-select [ngModel]="a.downgradeProfileId" (ngModelChange)="setDowngradeProfile(kind, $event)" [disabled]="!a.enabled">
                        <mat-option [value]="null">Disabled — no downgrade action</mat-option>
                        @for (p of profilesOf(kind); track p.id) {
                          <mat-option [value]="p.id">{{ p.name }}</mat-option>
                        }
                      </mat-select>
                      <mat-icon matSuffix matTooltip="Adds a 'Downgrade' button to recommendations: instead of deleting, the {{ kind === 'radarr' ? 'movie' : 'show' }} is switched to this profile and re-searched, so {{ kind === 'radarr' ? 'Radarr' : 'Sonarr' }} replaces the file with a smaller release. Important: the profile must NOT allow the item's current quality, or the existing file is kept.">help</mat-icon>
                    </mat-form-field>
                    <button matButton (click)="loadProfiles(kind)" [disabled]="!a.baseUrl || !a.apiKey">
                      <mat-icon>refresh</mat-icon> Load profiles
                    </button>
                  </div>
                </div>
              }
            }
            @if (ai(); as a) {
              <div class="card">
                <div class="row">
                  <div class="arr-name">Local AI</div>
                  <mat-slide-toggle [(ngModel)]="a.enabled" (ngModelChange)="markDirty('ai')">
                    "You might regret this" notes on recommendations
                  </mat-slide-toggle>
                </div>
                <p class="muted ai-hint">
                  Just for fun: a local model (Ollama, LM Studio — anything OpenAI-compatible)
                  reviews new recommendations and flags cult classics, award winners, and franchise
                  pieces you might miss. Notes are display-only — they never change scores and
                  nothing ever leaves your LAN.
                </p>
                <div class="row">
                  <mat-form-field appearance="outline" class="grow">
                    <mat-label>Server URL</mat-label>
                    <input matInput [(ngModel)]="a.baseUrl" (ngModelChange)="markDirty('ai')" placeholder="http://192.168.1.10:11434" />
                  </mat-form-field>
                  <mat-form-field appearance="outline" class="grow">
                    <mat-label>Model</mat-label>
                    <input matInput [(ngModel)]="a.model" (ngModelChange)="markDirty('ai')" placeholder="llama3.1" />
                  </mat-form-field>
                  @if (isDirty('ai')) {
                    <span class="unsaved-hint"><mat-icon>edit</mat-icon> Unsaved changes</span>
                  }
                  <button matButton (click)="testAiConn()"><mat-icon>network_check</mat-icon> Test</button>
                  <button matButton="filled" [class.attention]="isDirty('ai')" (click)="saveAi()">
                    {{ isDirty('ai') ? 'Save changes' : 'Save' }}
                  </button>
                </div>
              </div>
            }
          </div>
        </mat-tab>

        <!-- ─────────── Maintenance paths ─────────── -->
        <mat-tab label="Appdata paths">
          <div class="tab-body">
            <p class="muted explain">
              To let Maintenance purge image caches from disk, mount each server's appdata into this
              container and enter the path here. Plex: the folder containing <code>Cache/</code>, e.g.
              <code>/plex-appdata/Library/Application Support/Plex Media Server</code>. Jellyfin: its
              config dir — the folder containing <code>cache/</code>, e.g. <code>/jellyfin-appdata</code>.
              API-based maintenance tasks work without this.
            </p>
            @for (source of sources(); track source.id) {
              @if (source.id && maintenanceSettings(); as ms) {
                <div class="row">
                  <div class="appdata-source">{{ source.name }} ({{ source.type }})</div>
                  <mat-form-field appearance="outline" class="grow">
                    <mat-label>Appdata path inside this container</mat-label>
                    <input
                      matInput
                      [ngModel]="ms.appdataPaths[source.id]"
                      (ngModelChange)="ms.appdataPaths[source.id!] = $event; markDirty('appdata')"
                    />
                  </mat-form-field>
                </div>
              }
            }
            <div class="row">
              <span class="spacer"></span>
              @if (isDirty('appdata')) {
                <span class="unsaved-hint"><mat-icon>edit</mat-icon> Unsaved changes</span>
              }
              <button matButton="filled" [class.attention]="isDirty('appdata')" (click)="saveMaintenance()">
                {{ isDirty('appdata') ? 'Save changes' : 'Save appdata paths' }}
              </button>
            </div>
          </div>
        </mat-tab>

        <!-- ─────────── Security & protected ─────────── -->
        <mat-tab label="Security">
          <div class="tab-body">
            @if (security(); as sec) {
              <div class="card">
                <div class="row">
                  <mat-form-field appearance="outline" class="grow">
                    <mat-label>API key (optional)</mat-label>
                    <input matInput [ngModel]="sec.apiKey" (ngModelChange)="sec.apiKey = $event || null; markDirty('security')" type="password" />
                    <mat-icon matSuffix matTooltip="When set, every API request must send this in the X-Api-Key header. Leave empty on a trusted LAN.">key</mat-icon>
                  </mat-form-field>
                  @if (isDirty('security')) {
                    <span class="unsaved-hint"><mat-icon>edit</mat-icon> Unsaved changes</span>
                  }
                  <button matButton="filled" [class.attention]="isDirty('security')" (click)="saveSecurity()">
                    {{ isDirty('security') ? 'Save changes' : 'Save' }}
                  </button>
                </div>
              </div>
            }
            <h3 class="section">Protected items</h3>
            @if (!protectedItems().length) {
              <p class="muted">None yet — use the shield button on a recommendation.</p>
            }
            @for (item of protectedItems(); track item.id) {
              <div class="row protected-row">
                <mat-icon class="shield">shield</mat-icon>
                <span class="grow">{{ item.title }}</span>
                <button matButton (click)="unprotect(item)">Remove protection</button>
              </div>
            }
          </div>
        </mat-tab>
      </mat-tab-group>
    </div>
  `,
  styles: `
    .tab-body { padding: 20px 2px; display: flex; flex-direction: column; gap: 14px; }
    .card { border-radius: 16px; background: var(--mp-surface); border: 1px solid var(--mp-border);
      box-shadow: var(--mp-shadow-sm); padding: 18px 20px; display: flex; flex-direction: column; gap: 14px; }
    .row { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
    .grow { flex: 1; min-width: 220px; }
    .danger { color: var(--mp-danger); }
    .test-result { font-size: 0.86rem; font-weight: 500; }
    .unsaved-hint { display: inline-flex; align-items: center; gap: 5px; font-size: 0.78rem; font-weight: 600;
      padding: 3px 10px; border-radius: 999px; background: var(--mp-warn-soft); border: 1px solid var(--mp-warn-border);
      color: var(--mp-warn); animation: unsaved-in 160ms ease-out;
      mat-icon { font-size: 15px; width: 15px; height: 15px; } }
    button.attention { animation: attention-pulse 1.6s ease-in-out infinite;
      outline: 2px solid var(--mp-accent); outline-offset: 2px; }
    @keyframes attention-pulse {
      0%, 100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--mp-accent) 45%, transparent); }
      50% { box-shadow: 0 0 0 6px color-mix(in srgb, var(--mp-accent) 0%, transparent); }
    }
    @keyframes unsaved-in { from { opacity: 0; transform: translateX(4px); } to { opacity: 1; transform: none; } }
    .test-result.ok { color: var(--mp-good); }
    .test-result.fail { color: var(--mp-danger); }
    .dry-run-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
    .dry-run-row.armed .dry-run-title { color: var(--mp-danger); }
    .dry-run-title { display: flex; align-items: center; gap: 8px; font-family: var(--mp-font-display);
      font-size: 1rem; font-weight: 700; margin-bottom: 4px; color: var(--mp-good); }
    .explain { max-width: 760px; line-height: 1.55; font-size: 0.88rem; }
    .explain code { font-family: var(--mp-font-mono); font-size: 0.8rem; background: var(--mp-surface-raised);
      border: 1px solid var(--mp-border); padding: 1px 6px; border-radius: 6px; }
    .arrow { color: var(--mp-text-faint); }
    .arr-name { font-family: var(--mp-font-display); font-size: 1rem; font-weight: 700; width: 90px; }
    .ai-hint { max-width: 720px; margin: 0; font-size: 0.86rem; line-height: 1.5; }
    .appdata-source { width: 220px; font-weight: 600; font-size: 0.9rem; }
    .section { font-family: var(--mp-font-display); font-size: 1.05rem; font-weight: 700; margin: 16px 0 4px; }
    .protected-row { border-bottom: 1px solid var(--mp-border); padding: 8px 4px; }
    .shield { color: var(--mp-good); }
  `,
})
export class SettingsPage implements OnInit {
  private readonly api = inject(ApiService);
  private readonly apiKey = inject(ApiKeyService);
  private readonly snack = inject(MatSnackBar);
  private readonly dryRunState = inject(DryRunStateService);

  readonly sources = signal<EditableSource[]>([]);
  readonly providerTypes = signal<ProviderType[]>([]);
  readonly general = signal<GeneralSettings | null>(null);
  readonly mappings = signal<PathMapping[]>([]);
  readonly radarr = signal<ArrSettings | null>(null);
  readonly sonarr = signal<ArrSettings | null>(null);
  readonly maintenanceSettings = signal<MaintenanceSettings | null>(null);
  readonly security = signal<SecuritySettings | null>(null);
  readonly ai = signal<AiSettings | null>(null);
  readonly protectedItems = signal<ProtectedItem[]>([]);
  readonly profiles = signal<{ radarr: QualityProfile[]; sonarr: QualityProfile[] }>({
    radarr: [],
    sonarr: [],
  });
  private readonly dirtySections = signal<ReadonlySet<string>>(new Set());
  private readonly pristine = new Map<string, string>();

  ngOnInit(): void {
    this.api.providerTypes().subscribe((types) => this.providerTypes.set(types));
    this.api.general().subscribe((g) => this.general.set(g));
    this.api.protectedItems().subscribe((items) => this.protectedItems.set(items));
    this.reloadSources();
    this.api.pathMappings().subscribe(({ mappings }) => {
      this.mappings.set(mappings);
      this.setPristine('mappings');
    });
    this.api.arr('radarr').subscribe((a) => {
      this.radarr.set(a);
      this.setPristine('radarr');
      this.seedProfiles('radarr', a);
    });
    this.api.arr('sonarr').subscribe((a) => {
      this.sonarr.set(a);
      this.setPristine('sonarr');
      this.seedProfiles('sonarr', a);
    });
    this.api.maintenanceSettings().subscribe((ms) => {
      this.maintenanceSettings.set(ms);
      this.setPristine('appdata');
    });
    this.api.security().subscribe((s) => {
      this.security.set(s);
      this.setPristine('security');
    });
    this.api.aiSettings().subscribe((a) => {
      this.ai.set(a);
      this.setPristine('ai');
    });
  }

  // Dirty tracking — drives the "Unsaved changes" hint, the pulsing save
  // button, and the leave-page warning. A section is dirty when its current
  // state differs from the last loaded/saved snapshot, so reverting an edit
  // by hand also clears the flag.
  private snapshot(section: string): string {
    switch (section) {
      case 'mappings':
        // Blank rows wouldn't be saved, so they don't count as changes.
        return JSON.stringify(this.mappings().filter((m) => m.from || m.to));
      case 'radarr':
        return JSON.stringify(this.radarr());
      case 'sonarr':
        return JSON.stringify(this.sonarr());
      case 'ai':
        return JSON.stringify(this.ai());
      case 'appdata': {
        const paths = this.maintenanceSettings()?.appdataPaths ?? {};
        return JSON.stringify(Object.entries(paths).filter(([, v]) => v).sort());
      }
      case 'security':
        return JSON.stringify(this.security());
      default:
        return '';
    }
  }
  private setPristine(section: string): void {
    this.pristine.set(section, this.snapshot(section));
    this.markDirty(section);
  }
  markDirty(section: string): void {
    const dirty = this.snapshot(section) !== this.pristine.get(section);
    this.dirtySections.update((s) => {
      if (s.has(section) === dirty) return s;
      const next = new Set(s);
      if (dirty) next.add(section);
      else next.delete(section);
      return next;
    });
  }
  isDirty(section: string): boolean {
    return this.dirtySections().has(section);
  }
  private sourceFingerprint(s: EditableSource): string {
    const excluded = [...(s.excludedLibraryIds ?? [])].sort();
    return JSON.stringify([s.name, s.type, s.baseUrl, s.token, s.enabled, excluded]);
  }
  markSourceDirty(source: EditableSource): void {
    const dirty = this.sourceFingerprint(source) !== source.pristine;
    if (source.dirty !== dirty) {
      source.dirty = dirty;
      this.sources.update((list) => [...list]);
    }
  }
  hasUnsavedChanges(): boolean {
    return this.dirtySections().size > 0 || this.sources().some((s) => s.dirty);
  }
  @HostListener('window:beforeunload', ['$event'])
  warnBeforeUnload(event: BeforeUnloadEvent): void {
    if (this.hasUnsavedChanges()) event.preventDefault();
  }

  // Sources
  private reloadSources(): void {
    this.api.sources().subscribe((sources) =>
      this.sources.set(sources.map((s) => ({ ...s, pristine: this.sourceFingerprint(s) }))),
    );
  }

  addSource(): void {
    const blank: EditableSource = { name: '', type: 'plex', baseUrl: '', token: '', enabled: true };
    blank.pristine = this.sourceFingerprint(blank);
    this.sources.update((list) => [...list, blank]);
  }

  saveSource(source: EditableSource): void {
    const payload = {
      name: source.name,
      type: source.type,
      baseUrl: source.baseUrl,
      token: source.token,
      enabled: source.enabled ?? true,
      excludedLibraryIds: source.excludedLibraryIds ?? [],
    };
    const req = source.id ? this.api.updateSource(source.id, payload) : this.api.createSource(payload);
    req.subscribe({
      next: () => {
        this.snack.open('Source saved', 'OK', { duration: 3000 });
        // Reloading replaces the row objects with fresh pristine fingerprints.
        this.reloadSources();
      },
      error: (err) => this.snack.open(this.errMsg(err), 'OK', { duration: 8000 }),
    });
  }

  testSource(source: EditableSource): void {
    this.setTestResult(source, undefined, 'Testing…');
    // Saved sources test by id; unsaved ones send the form values directly.
    const request = source.id
      ? this.api.testSource(source.id)
      : this.api.testSourceConfig({
          name: source.name || 'unsaved',
          type: source.type,
          baseUrl: source.baseUrl,
          token: source.token,
        });
    request.subscribe({
      next: (res) =>
        this.setTestResult(
          source,
          res.ok,
          res.ok ? `✓ ${res.serverName ?? 'Connected'} ${res.version ?? ''}` : `✗ ${res.message}`,
        ),
      error: (err) => this.setTestResult(source, false, `✗ ${this.errMsg(err)}`),
    });
  }

  /**
   * Test state lives on the row object, so re-emit the signal — the app is
   * zoneless and a bare property mutation would never reach the template.
   */
  private setTestResult(source: EditableSource, ok: boolean | undefined, message: string): void {
    source.testOk = ok;
    source.testResult = message;
    this.sources.update((list) => [...list]);
  }

  libraryOptions(source: EditableSource): { id: string; name: string }[] {
    const known = new Map<string, string>();
    for (const lib of source.libraries ?? []) {
      known.set(lib.id, `${lib.name} (${lib.mediaType})`);
    }
    for (const id of source.excludedLibraryIds ?? []) {
      if (!known.has(id)) known.set(id, `Library ${id}`);
    }
    return [...known.entries()].map(([id, name]) => ({ id, name }));
  }

  loadLibraries(source: EditableSource): void {
    if (!source.id) return;
    source.loadingLibraries = true;
    this.sources.update((list) => [...list]);
    this.api.libraries(source.id).subscribe({
      next: (libs) => {
        source.libraries = libs;
        source.loadingLibraries = false;
        this.sources.update((list) => [...list]);
      },
      error: (err) => {
        source.loadingLibraries = false;
        this.sources.update((list) => [...list]);
        this.snack.open(`Could not load libraries: ${this.errMsg(err)}`, 'OK', { duration: 7000 });
      },
    });
  }

  deleteSource(source: EditableSource): void {
    if (!source.id) return;
    if (!confirm(`Remove "${source.name}" and its scan history?`)) return;
    this.api.deleteSource(source.id).subscribe(() => {
      this.sources.update((list) => list.filter((s) => s !== source));
    });
  }

  // General
  saveGeneral(): void {
    const g = this.general();
    if (!g) return;
    // Number inputs can hand back null/strings; never let that block a save.
    g.retentionDays = Math.max(1, Math.round(Number(g.retentionDays)) || 30);
    g.scanRetentionCount = Math.max(2, Math.round(Number(g.scanRetentionCount)) || 20);
    this.api.saveGeneral(g).subscribe({
      next: () => {
        this.general.set({ ...g });
        this.snack.open('General settings saved', 'OK', { duration: 3000 });
        this.dryRunState.refresh();
      },
      error: (err) => {
        this.snack.open(`Save failed: ${this.errMsg(err)}`, 'OK', { duration: 8000 });
        // Resync from the server so the UI never shows unsaved state as saved.
        this.api.general().subscribe((fresh) => this.general.set(fresh));
        this.dryRunState.refresh();
      },
    });
  }

  // Path mappings
  addMapping(): void {
    this.mappings.update((m) => [...m, { from: '', to: '' }]);
    this.markDirty('mappings');
  }
  removeMapping(index: number): void {
    this.mappings.update((m) => m.filter((_, i) => i !== index));
    this.markDirty('mappings');
  }
  saveMappings(): void {
    const clean = this.mappings().filter((m) => m.from && m.to);
    this.api.savePathMappings(clean).subscribe({
      next: () => {
        this.mappings.set(clean);
        this.setPristine('mappings');
        this.snack.open('Path mappings saved', 'OK', { duration: 3000 });
      },
      error: (err) => this.snack.open(`Save failed: ${this.errMsg(err)}`, 'OK', { duration: 8000 }),
    });
  }

  // Integrations
  arrOf(kind: string): ArrSettings | null {
    return kind === 'radarr' ? this.radarr() : this.sonarr();
  }
  profilesOf(kind: string): QualityProfile[] {
    return kind === 'radarr' ? this.profiles().radarr : this.profiles().sonarr;
  }
  /**
   * Make the stored profile selectable before (or without) a live fetch, so
   * the dropdown never shows blank for an already-configured downgrade.
   */
  private seedProfiles(kind: 'radarr' | 'sonarr', a: ArrSettings): void {
    if (a.downgradeProfileId != null) {
      this.profiles.update((p) => ({
        ...p,
        [kind]: [{ id: a.downgradeProfileId!, name: a.downgradeProfileName ?? `Profile ${a.downgradeProfileId}` }],
      }));
    }
    if (a.baseUrl && a.apiKey) this.loadProfiles(kind, true);
  }
  loadProfiles(kind: string, quiet = false): void {
    this.api.arrQualityProfiles(kind as 'radarr' | 'sonarr').subscribe({
      next: (res) => {
        if (!res.ok) {
          if (!quiet) this.snack.open(`✗ ${res.message ?? 'Could not load profiles'}`, 'OK', { duration: 7000 });
          return;
        }
        const a = this.arrOf(kind);
        const list = [...res.profiles];
        if (a?.downgradeProfileId != null && !list.some((p) => p.id === a.downgradeProfileId)) {
          list.unshift({ id: a.downgradeProfileId, name: a.downgradeProfileName ?? `Profile ${a.downgradeProfileId}` });
        }
        this.profiles.update((p) => ({ ...p, [kind]: list }));
      },
      error: (err) => {
        if (!quiet) this.snack.open(`✗ ${this.errMsg(err)}`, 'OK', { duration: 7000 });
      },
    });
  }
  setDowngradeProfile(kind: string, id: number | null): void {
    const a = this.arrOf(kind);
    if (!a) return;
    a.downgradeProfileId = id;
    a.downgradeProfileName =
      id == null ? null : (this.profilesOf(kind).find((p) => p.id === id)?.name ?? null);
    this.markDirty(kind);
  }
  saveArr(kind: string): void {
    const a = this.arrOf(kind);
    if (!a) return;
    this.api.saveArr(kind as 'radarr' | 'sonarr', a).subscribe({
      next: (saved) => {
        if (kind === 'radarr') this.radarr.set(saved);
        else this.sonarr.set(saved);
        this.setPristine(kind);
        this.snack.open(`${kind} settings saved`, 'OK', { duration: 3000 });
      },
      error: (err) => this.snack.open(`Save failed: ${this.errMsg(err)}`, 'OK', { duration: 8000 }),
    });
  }
  testArr(kind: string): void {
    this.api.testArr(kind as 'radarr' | 'sonarr').subscribe((res) => {
      this.snack.open(res.ok ? `✓ ${res.serverName} ${res.version}` : `✗ ${res.message}`, 'OK', { duration: 6000 });
      if (res.ok) this.loadProfiles(kind, true);
    });
  }

  // Maintenance
  saveMaintenance(): void {
    const ms = this.maintenanceSettings();
    if (!ms) return;
    this.api.saveMaintenanceSettings(ms).subscribe({
      next: () => {
        this.setPristine('appdata');
        this.snack.open('Appdata paths saved', 'OK', { duration: 3000 });
      },
      error: (err) => this.snack.open(`Save failed: ${this.errMsg(err)}`, 'OK', { duration: 8000 }),
    });
  }

  // AI advisor
  saveAi(): void {
    const a = this.ai();
    if (!a) return;
    this.api.saveAiSettings(a).subscribe({
      next: () => {
        this.setPristine('ai');
        this.snack.open('AI advisor settings saved', 'OK', { duration: 3000 });
      },
      error: (err) => this.snack.open(`Save failed: ${this.errMsg(err)}`, 'OK', { duration: 8000 }),
    });
  }
  testAiConn(): void {
    this.api.testAi().subscribe((res) =>
      this.snack.open(res.ok ? `✓ ${res.message}` : `✗ ${res.message}`, 'OK', { duration: 7000 }),
    );
  }

  // Security
  saveSecurity(): void {
    const sec = this.security();
    if (!sec) return;
    const entered = sec.apiKey;
    this.api.saveSecurity(sec).subscribe({
      next: (saved) => {
        if (entered !== SECRET_MASK) {
          this.apiKey.setKey(entered || null);
        }
        this.security.set(saved);
        this.setPristine('security');
        this.snack.open('Security settings saved', 'OK', { duration: 3000 });
      },
      error: (err) => this.snack.open(`Save failed: ${this.errMsg(err)}`, 'OK', { duration: 8000 }),
    });
  }

  unprotect(item: ProtectedItem): void {
    this.api.unprotect(item.id).subscribe(() =>
      this.protectedItems.update((list) => list.filter((p) => p.id !== item.id)),
    );
  }

  private errMsg(err: { error?: { message?: string | string[] } }): string {
    const m = err?.error?.message;
    return Array.isArray(m) ? m.join('; ') : (m ?? 'Request failed');
  }
}
