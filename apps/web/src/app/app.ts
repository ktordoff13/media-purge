import { Component, OnDestroy, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { toSignal } from '@angular/core/rxjs-interop';
import { BreakpointObserver } from '@angular/cdk/layout';
import { map } from 'rxjs';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatListModule } from '@angular/material/list';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSidenavModule } from '@angular/material/sidenav';
import { MatTooltipModule } from '@angular/material/tooltip';
import { ApiKeyService } from './core/api-key.service';
import { ApiService } from './core/api.service';
import { DryRunStateService } from './core/dry-run-state.service';
import { PurgeQueueService } from './core/purge-queue.service';
import { ThemeService } from './core/theme.service';

@Component({
  selector: 'app-root',
  imports: [
    FormsModule,
    RouterOutlet,
    RouterLink,
    RouterLinkActive,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatListModule,
    MatProgressBarModule,
    MatSidenavModule,
    MatTooltipModule,
  ],
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App implements OnInit, OnDestroy {
  readonly dryRunState = inject(DryRunStateService);
  readonly theme = inject(ThemeService);
  readonly purge = inject(PurgeQueueService);
  readonly apiKey = inject(ApiKeyService);
  private readonly api = inject(ApiService);

  /** e.g. "main · dc193c0" from a CI image, "dev" when running locally. */
  readonly version = signal('');
  readonly unlockError = signal<string | null>(null);
  readonly unlocking = signal(false);
  apiKeyDraft = '';
  private dryRunTimer: ReturnType<typeof setInterval> | null = null;

  readonly themeIcons = { auto: 'brightness_auto', light: 'light_mode', dark: 'dark_mode' } as const;
  readonly themeLabels = { auto: 'System theme', light: 'Light theme', dark: 'Dark theme' } as const;

  // Below this the sidenav becomes an overlay drawer behind a hamburger bar.
  readonly isMobile = toSignal(
    inject(BreakpointObserver)
      .observe('(max-width: 899px)')
      .pipe(map((r) => r.matches)),
    { initialValue: false },
  );
  readonly navOpen = signal(false);

  closeNavOnMobile(): void {
    if (this.isMobile()) this.navOpen.set(false);
  }

  ngOnInit(): void {
    this.api.health().subscribe((h) => {
      this.version.set(h.build ? `${h.version} · ${h.build}` : h.version);
    });
    this.dryRunState.refresh();
    // Keep the banner honest even if settings change in another tab.
    this.dryRunTimer = setInterval(() => this.dryRunState.refresh(), 60_000);
  }

  ngOnDestroy(): void {
    if (this.dryRunTimer) clearInterval(this.dryRunTimer);
  }

  unlock(): void {
    const candidate = this.apiKeyDraft.trim();
    if (!candidate) return;
    this.unlocking.set(true);
    this.unlockError.set(null);
    this.apiKey.setKey(candidate);
    this.api.general().subscribe({
      next: () => {
        this.unlocking.set(false);
        this.apiKey.clearAuthRequired();
        window.location.reload();
      },
      error: () => {
        this.unlocking.set(false);
        this.apiKey.setKey(null);
        this.unlockError.set('Invalid API key — check Settings → Security on the server.');
      },
    });
  }

  readonly nav = [
    { path: '/dashboard', icon: 'space_dashboard', label: 'Dashboard' },
    { path: '/recommendations', icon: 'recommend', label: 'Recommendations' },
    { path: '/rules', icon: 'rule', label: 'Rules' },
    { path: '/recycle-bin', icon: 'delete_outline', label: 'Recycle Bin' },
    { path: '/activity', icon: 'history', label: 'Activity' },
    { path: '/maintenance', icon: 'cleaning_services', label: 'Maintenance' },
    { path: '/settings', icon: 'settings', label: 'Settings' },
  ];
}
