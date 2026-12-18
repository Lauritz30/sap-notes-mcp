/**
 * Project profile: the reusable, per-engagement context the restriction
 * guard matches SAP Notes against. Stored as one JSON file per project.
 */
import { z } from 'zod';
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync } from 'fs';
import { join } from 'path';
import { homedir } from 'os';

export const InterfaceEntrySchema = z.object({
  /** Interface ID as used in the project register, e.g. "B-11". */
  id: z.string().min(1),
  /** Counterparty / system, e.g. "Handelspartner, Zentralregulierer". */
  gegenstelle: z.string().optional(),
  /** Data flow name, e.g. "Rechnung und Gutschrift". */
  fluss: z.string().optional(),
  /** Channel/protocol, e.g. "Output Mgmt/EDI". */
  kanal: z.string().optional(),
  /** Free-text terms that identify this interface inside a note. */
  keywords: z.array(z.string()).default([]),
});
export type InterfaceEntry = z.infer<typeof InterfaceEntrySchema>;

export const ProjectProfileSchema = z.object({
  /** Lowercase, filesystem-safe slug, e.g. "andechser". */
  slug: z.string().regex(/^[a-z0-9][a-z0-9._-]*$/, 'lowercase slug, e.g. "andechser"'),
  /** Human-readable project title. */
  title: z.string().min(1),
  /** Target release, e.g. "2608". */
  release: z.string().optional(),
  /** Best-Practice / solution scope items, e.g. "16R", "1EG", "1ZQ". */
  scopeItems: z.array(z.string()).default([]),
  /** Communication scenarios, e.g. "SAP_COM_0002". */
  sapCom: z.array(z.string()).default([]),
  /** Released API technical names, e.g. "API_SALES_ORDER_SRV". */
  apis: z.array(z.string()).default([]),
  /** Interface register entries. */
  interfaces: z.array(InterfaceEntrySchema).default([]),
  /** SAP Note numbers to watch for version changes. */
  watchlist: z.array(z.string()).default([]),
  /** Free-form notes / clarifications. */
  notes: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type ProjectProfile = z.infer<typeof ProjectProfileSchema>;

const DEFAULT_DATA_DIR = join(homedir(), '.sap-restriction-guard');

function dataDir(): string {
  return process.env.SAP_GUARD_DATA_DIR
    ? join(process.env.SAP_GUARD_DATA_DIR, 'profiles')
    : join(DEFAULT_DATA_DIR, 'profiles');
}

function profilePath(slug: string): string {
  return join(dataDir(), `${slug}.json`);
}

/** Filesystem-backed store for project profiles. */
export class ProfileStore {
  list(): Array<{ slug: string; title: string; updatedAt?: string }> {
    const dir = dataDir();
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => f.slice(0, -'.json'.length))
      .map((slug) => {
        try {
          const p = this.get(slug);
          return { slug, title: p.title, updatedAt: p.updatedAt };
        } catch {
          return { slug, title: slug, updatedAt: undefined };
        }
      });
  }

  get(slug: string): ProjectProfile {
    const raw = readFileSync(profilePath(slug), 'utf-8');
    return ProjectProfileSchema.parse(JSON.parse(raw));
  }

  upsert(profile: ProjectProfile): ProjectProfile {
    const dir = dataDir();
    mkdirSync(dir, { recursive: true });
    const stamped: ProjectProfile = { ...profile, updatedAt: new Date().toISOString() };
    const validated = ProjectProfileSchema.parse(stamped);
    writeFileSync(profilePath(validated.slug), JSON.stringify(validated, null, 2), 'utf-8');
    return validated;
  }

  delete(slug: string): boolean {
    const p = profilePath(slug);
    if (!existsSync(p)) return false;
    rmSync(p);
    return true;
  }
}
