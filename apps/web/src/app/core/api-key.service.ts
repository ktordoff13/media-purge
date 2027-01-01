import { Injectable, signal } from '@angular/core';

const STORAGE_KEY = 'mp.apiKey';

/**
 * Holds the optional X-Api-Key in localStorage so the browser can talk to an
 * API-key-protected backend without locking the user out of the UI.
 */
@Injectable({ providedIn: 'root' })
export class ApiKeyService {
  readonly key = signal<string | null>(this.readStored());
  readonly authRequired = signal(false);

  setKey(key: string | null): void {
    const trimmed = key?.trim() || null;
    this.key.set(trimmed);
    try {
      if (trimmed) localStorage.setItem(STORAGE_KEY, trimmed);
      else localStorage.removeItem(STORAGE_KEY);
    } catch {
      // storage unavailable (private browsing / tests)
    }
  }

  requireAuth(): void {
    this.authRequired.set(true);
  }

  clearAuthRequired(): void {
    this.authRequired.set(false);
  }

  private readStored(): string | null {
    try {
      return localStorage.getItem(STORAGE_KEY) || null;
    } catch {
      return null;
    }
  }
}
