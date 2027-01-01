/** Mirrors the API's DTOs. Keep in sync with apps/api (see /api/docs). */

export interface ProviderType {
  type: string;
  displayName: string;
  capabilities: Record<string, boolean>;
}

export interface MediaSource {
  id: number;
  name: string;
  type: string;
  baseUrl: string;
  token: string;
  enabled: boolean;
  excludedLibraryIds: string[];
}

export interface RemoteLibrary {
  id: string;
  name: string;
  mediaType: 'movie' | 'show';
}

export interface ConnectionTestResult {
  ok: boolean;
  message: string;
  serverName?: string;
  version?: string;
}

export interface Scan {
  id: number;
  status: 'running' | 'completed' | 'failed';
  error: string | null;
  itemCount: number;
  totalSizeBytes: number;
  recommendationCount: number;
  reclaimableBytes: number;
  startedAt: string;
  finishedAt: string | null;
}

export interface MergedSourceSummary {
  sourceId: number;
  sourceName: string;
  sourceType: string;
  providerItemId: string;
  playCount: number;
  lastPlayedAt: string | null;
}

export interface MediaItem {
  id: number;
  sourceId: number;
  providerItemId: string;
  libraryName: string;
  type: 'movie' | 'show';
  title: string;
  year: number | null;
  addedAt: string | null;
  lastPlayedAt: string | null;
  playCount: number;
  ratingCritic: number | null;
  ratingAudience: number | null;
  filePaths: string[];
  sizeBytes: number;
  resolution: string | null;
  versionCount: number;
  episodeCount: number | null;
  watchedEpisodeCount: number | null;
  thumbPath: string | null;
  providerData?: { mergedSources?: MergedSourceSummary[] } | null;
}

export interface RecommendationReason {
  ruleKey: string;
  ruleName: string;
  points: number;
  reason: string;
}

export type RecommendationStatus =
  | 'open'
  | 'approved'
  | 'dismissed'
  | 'restored'
  | 'purged'
  | 'downgrading'
  | 'downgraded';

export interface SourceRef {
  id: number;
  name: string;
  type: string;
}

export interface Recommendation {
  id: number;
  scanId: number;
  status: RecommendationStatus;
  totalScore: number;
  reasons: RecommendationReason[];
  sizeBytes: number;
  aiNote: string | null;
  mediaItem: MediaItem;
  sources?: SourceRef[];
}

export interface Rule {
  key: string;
  name: string;
  description: string;
  defaultParams: Record<string, number>;
  requires: string[];
  enabled: boolean;
  params: Record<string, number>;
}

export interface RecycleBinEntry {
  id: number;
  recommendationId: number;
  title: string;
  files: { originalPath: string; binPath: string }[];
  sizeBytes: number;
  status: 'binned' | 'restored' | 'purged';
  origin?: 'delete' | 'downgrade';
  previousQualityProfileId?: number | null;
  movedAt: string;
  purgeAfter: string;
}

export interface ActivityEntry {
  id: number;
  type: string;
  message: string;
  details: Record<string, unknown> | null;
  bytesFreed: number;
  dryRun: boolean;
  createdAt: string;
}

export interface ProtectedItem {
  id: number;
  sourceId: number;
  providerItemId: string;
  title: string;
}

export interface GeneralSettings {
  dryRun: boolean;
  recycleBinDir: string;
  retentionDays: number;
  scanCron: string | null;
  /** Scans kept in the database; older ones are pruned after each scan. */
  scanRetentionCount: number;
}

export interface PathMapping {
  from: string;
  to: string;
}

export interface PurgeQueueState {
  active: boolean;
  total: number;
  done: number;
  completedSeq?: number;
  failed: number;
  dryRun: number;
  approved?: number;
  downgraded?: number;
  canceling?: boolean;
  canceled?: number;
  current:
    | {
        recommendationId: number;
        title: string;
        action: 'approve' | 'downgrade';
        fileProgress: { done: number; total: number } | null;
      }
    | null;
  pendingIds: number[];
  lastError: string | null;
}

export interface HealthInfo {
  status: string;
  uptime: number;
  /** Image tag baked in by CI ('main', '1.2.3'), or 'dev' outside Docker. */
  version: string;
  /** Short git SHA of the build, or null outside Docker. */
  build: string | null;
}

export interface ArrSettings {
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  removeOnApproval: boolean;
  /** Quality profile switched to on "Downgrade"; null hides the action. */
  downgradeProfileId: number | null;
  downgradeProfileName: string | null;
}

export interface QualityProfile {
  id: number;
  name: string;
}

export interface QualityProfilesResponse {
  ok: boolean;
  profiles: QualityProfile[];
  message?: string;
}

export interface MaintenanceSettings {
  appdataPaths: Record<string, string>;
}

export interface SecuritySettings {
  apiKey: string | null;
}

export interface AiSettings {
  enabled: boolean;
  baseUrl: string;
  model: string;
}

export interface MaintenanceOperation {
  key: string;
  name: string;
  description: string;
  filesystem: boolean;
  available: boolean;
  unavailableReason?: string;
}

export interface LibraryStat {
  libraryName: string;
  itemCount: number;
  sizeBytes: number;
  reclaimableBytes: number;
  openRecommendations: number;
  sources?: SourceRef[];
}

export interface SetupStatus {
  sources: number;
  completedScans: number;
  pathMappings: number;
  radarrConfigured: boolean;
  sonarrConfigured: boolean;
  radarrEnabled: boolean;
  sonarrEnabled: boolean;
  dryRun: boolean;
  scanCron: string | null;
  aiEnabled: boolean;
  radarrDowngradeProfileName?: string | null;
  sonarrDowngradeProfileName?: string | null;
}

export interface Dashboard {
  lastScan: Scan | null;
  openRecommendations: number;
  reclaimableBytes: number;
  spaceSavedBytes: number;
  spaceSavedMediaBytes: number;
  spaceSavedMaintenanceBytes: number;
  spaceSavedSince: string | null;
  binPendingBytes: number;
  libraries: LibraryStat[];
}

// ── Custom rules (structured condition builder) ──────────────────────────────

export interface CustomRuleCondition {
  field: string;
  operator: string;
  value: number | string;
}

export interface CustomRule {
  id?: number;
  name: string;
  description?: string;
  appliesTo: 'movie' | 'show' | 'both';
  match: 'all' | 'any';
  conditions: CustomRuleCondition[];
  points: number;
  enabled: boolean;
}

export interface CustomRuleField {
  key: string;
  label: string;
  type: 'number' | 'string' | 'enum' | 'labels';
  appliesTo: 'movie' | 'show' | 'both';
  requires?: string;
  enumValues?: string[];
  description: string;
}

export interface CustomRuleFieldsResponse {
  fields: CustomRuleField[];
  operators: Record<string, { key: string; label: string }[]>;
}

export interface CustomRulePreview {
  matchCount: number;
  totalSizeBytes: number;
  itemCount: number;
  sample: { title: string; year: number | null; libraryName: string; sizeBytes: number; reason: string }[];
}
