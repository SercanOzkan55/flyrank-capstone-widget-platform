import fs from 'fs';
import path from 'path';
import {
  AlertRecord,
  JobRecord,
  SpamEvent,
  Submission,
  Tenant,
  Widget,
} from '../types/models';

export interface DatabaseState {
  schemaVersion: number;
  tenants: Tenant[];
  widgets: Widget[];
  submissions: Submission[];
  spamEvents: SpamEvent[];
  jobs: JobRecord[];
  alerts: AlertRecord[];
}

const DATA_DIR = path.resolve(__dirname, '../../data');
const DB_FILE = path.join(DATA_DIR, 'widget_platform_db.json');

const emptyState = (): DatabaseState => ({
  schemaVersion: 0,
  tenants: [],
  widgets: [],
  submissions: [],
  spamEvents: [],
  jobs: [],
  alerts: [],
});

/**
 * Forward-only schema migrations. Each entry moves the file from version n-1 to
 * n and is replayed on boot, so an old data file upgrades itself instead of
 * failing at read time.
 */
const MIGRATIONS: { version: number; describe: string; up: (s: DatabaseState) => void }[] = [
  {
    version: 1,
    describe: 'create tenants, widgets, submissions',
    up: (s) => {
      s.tenants = s.tenants ?? [];
      s.widgets = s.widgets ?? [];
      s.submissions = s.submissions ?? [];
    },
  },
  {
    version: 2,
    describe: 'add spam_events, background job ledger, alerts',
    up: (s) => {
      s.spamEvents = s.spamEvents ?? [];
      s.jobs = s.jobs ?? [];
      s.alerts = s.alerts ?? [];
    },
  },
  {
    version: 3,
    describe: 'backfill widget.configVersion and submission.sideEffect',
    up: (s) => {
      for (const w of s.widgets) {
        if (typeof w.configVersion !== 'number') w.configVersion = 1;
      }
      for (const sub of s.submissions) {
        sub.sideEffect = sub.sideEffect ?? { status: 'pending', attempts: 0, lastError: null };
      }
    },
  },
  {
    version: 4,
    describe: 'record which ip the enrichment chain looked up',
    up: (s) => {
      for (const sub of s.submissions) {
        sub.enrichedFromIp = sub.enrichedFromIp ?? sub.ip;
      }
    },
  },
];

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;

/**
 * File-backed store with explicit migrations and hash indexes.
 *
 * It plays the role a Postgres instance would: the repository layer above it is
 * the only thing that touches it, so swapping this class for a real driver never
 * reaches into services or routes. Indexes exist because the submission list is
 * the hot read path for both the dashboard and the tenant-isolation checks.
 */
class DatabaseStore {
  private state: DatabaseState = emptyState();
  private submissionsByWidget = new Map<string, Submission[]>();
  private submissionsByIdempotencyKey = new Map<string, Submission>();
  private widgetsByTenant = new Map<string, Widget[]>();
  private appliedMigrations: string[] = [];

  constructor() {
    this.load();
  }

  private load(): void {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

    if (fs.existsSync(DB_FILE)) {
      try {
        this.state = { ...emptyState(), ...JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) };
      } catch {
        console.warn('[store] data file unreadable, starting from an empty schema');
        this.state = emptyState();
      }
    }

    this.migrate();
    this.rebuildIndexes();
    this.persist();
  }

  private migrate(): void {
    this.appliedMigrations = [];
    for (const migration of MIGRATIONS) {
      if (this.state.schemaVersion >= migration.version) continue;
      migration.up(this.state);
      this.state.schemaVersion = migration.version;
      this.appliedMigrations.push(migration.version + '_' + migration.describe);
    }
  }

  private rebuildIndexes(): void {
    this.submissionsByWidget.clear();
    this.submissionsByIdempotencyKey.clear();
    this.widgetsByTenant.clear();

    for (const submission of this.state.submissions) this.indexSubmission(submission);
    for (const widget of this.state.widgets) this.indexWidget(widget);
  }

  private indexSubmission(submission: Submission): void {
    const bucket = this.submissionsByWidget.get(submission.widgetId) ?? [];
    bucket.push(submission);
    this.submissionsByWidget.set(submission.widgetId, bucket);
    this.submissionsByIdempotencyKey.set(submission.idempotencyKey, submission);
  }

  private indexWidget(widget: Widget): void {
    const bucket = this.widgetsByTenant.get(widget.tenantId) ?? [];
    bucket.push(widget);
    this.widgetsByTenant.set(widget.tenantId, bucket);
  }

  private persist(): void {
    try {
      fs.writeFileSync(DB_FILE, JSON.stringify(this.state, null, 2), 'utf8');
    } catch (err) {
      console.error('[store] persist failed:', (err as Error).message);
    }
  }

  migrationsApplied(): string[] {
    return [...this.appliedMigrations];
  }

  schemaVersion(): number {
    return this.state.schemaVersion;
  }

  /** Test helper: wipe everything and replay migrations from scratch. */
  reset(): void {
    this.state = emptyState();
    this.migrate();
    this.rebuildIndexes();
    this.persist();
  }

  // --- tenants -------------------------------------------------------------
  insertTenant(tenant: Tenant): void {
    this.state.tenants.push(tenant);
    this.persist();
  }

  findTenantByApiKeyHash(hash: string): Tenant | undefined {
    return this.state.tenants.find((t) => t.apiKeyHash === hash);
  }

  listTenants(): Tenant[] {
    return [...this.state.tenants];
  }

  // --- widgets -------------------------------------------------------------
  insertWidget(widget: Widget): void {
    this.state.widgets.push(widget);
    this.indexWidget(widget);
    this.persist();
  }

  updateWidget(widget: Widget): void {
    const idx = this.state.widgets.findIndex((w) => w.id === widget.id);
    if (idx < 0) return;
    this.state.widgets[idx] = widget;
    this.rebuildIndexes();
    this.persist();
  }

  deleteWidget(id: string): void {
    this.state.widgets = this.state.widgets.filter((w) => w.id !== id);
    this.rebuildIndexes();
    this.persist();
  }

  findWidgetById(id: string): Widget | undefined {
    return this.state.widgets.find((w) => w.id === id);
  }

  listWidgetsByTenant(tenantId: string): Widget[] {
    return [...(this.widgetsByTenant.get(tenantId) ?? [])];
  }

  // --- submissions ---------------------------------------------------------
  insertSubmission(submission: Submission): void {
    this.state.submissions.push(submission);
    this.indexSubmission(submission);
    this.persist();
  }

  updateSubmission(submission: Submission): void {
    const idx = this.state.submissions.findIndex((s) => s.id === submission.id);
    if (idx < 0) return;
    this.state.submissions[idx] = submission;
    this.rebuildIndexes();
    this.persist();
  }

  findSubmissionById(id: string): Submission | undefined {
    return this.state.submissions.find((s) => s.id === id);
  }

  findSubmissionByIdempotencyKey(key: string): Submission | undefined {
    return this.submissionsByIdempotencyKey.get(key);
  }

  listSubmissionsByWidget(widgetId: string): Submission[] {
    return [...(this.submissionsByWidget.get(widgetId) ?? [])];
  }

  listSubmissionsByTenant(tenantId: string): Submission[] {
    return this.state.submissions.filter((s) => s.tenantId === tenantId);
  }

  // --- spam events, jobs, alerts -------------------------------------------
  insertSpamEvent(event: SpamEvent): void {
    this.state.spamEvents.push(event);
    this.persist();
  }

  listSpamEventsByTenant(tenantId: string): SpamEvent[] {
    const widgetIds = new Set(this.listWidgetsByTenant(tenantId).map((w) => w.id));
    return this.state.spamEvents.filter((e) => widgetIds.has(e.widgetId));
  }

  upsertJob(job: JobRecord): void {
    const idx = this.state.jobs.findIndex((j) => j.id === job.id);
    if (idx >= 0) this.state.jobs[idx] = job;
    else this.state.jobs.push(job);
    this.persist();
  }

  listJobs(): JobRecord[] {
    return [...this.state.jobs];
  }

  insertAlert(alert: AlertRecord): void {
    this.state.alerts.push(alert);
    this.persist();
  }

  listAlerts(): AlertRecord[] {
    return [...this.state.alerts];
  }
}

export const db = new DatabaseStore();
