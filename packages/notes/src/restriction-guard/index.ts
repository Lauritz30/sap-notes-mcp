/**
 * SAP Release-Restriction Guard — project-aware note scanning.
 *
 * Registers MCP tools that (1) manage reusable project profiles, (2) scan a
 * set of SAP Notes (default: the profile watchlist) for restrictions that hit
 * the project's scope items / communication scenarios / APIs / interfaces, and
 * (3) watch note versions for "subject to change" bumps.
 */
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { SapNotesApiClient } from '../sap-notes-api.js';
import { parseNoteContent } from '../html-utils.js';
import { logger } from '../logger.js';
import { safeErrorMessage } from '../request-error.js';
import { ProfileStore, ProjectProfileSchema } from './profile.js';
import { scanNote, renderScanReport, type NoteScanResult } from './matcher.js';
import { WatchStore } from './store.js';

const JSON_SCHEMA_2020_12 = 'https://json-schema.org/draft/2020-12/schema';

const ProfileGetInput = z.object({ slug: z.string().describe('Profile slug, e.g. "andechser".') }).meta({ $schema: JSON_SCHEMA_2020_12 });
const ProfileDeleteInput = z.object({ slug: z.string().describe('Profile slug to delete.') }).meta({ $schema: JSON_SCHEMA_2020_12 });
const ProfileListInput = z.object({}).meta({ $schema: JSON_SCHEMA_2020_12 });
const ProfileUpsertInput = ProjectProfileSchema.meta({ $schema: JSON_SCHEMA_2020_12 });

const RestrictionsScanInput = z
  .object({
    project: z.string().describe('Profile slug, e.g. "andechser".'),
    noteIds: z.array(z.string()).optional().describe('Note IDs to scan. Defaults to the profile watchlist.'),
  })
  .meta({ $schema: JSON_SCHEMA_2020_12 });

const WatchlistCheckInput = z.object({ project: z.string().describe('Profile slug.') }).meta({ $schema: JSON_SCHEMA_2020_12 });

const VersionDiffInput = z
  .object({
    project: z.string().describe('Profile slug.'),
    noteId: z.string().describe('Note ID whose stored snapshot should be diffed against the current version.'),
  })
  .meta({ $schema: JSON_SCHEMA_2020_12 });

const GUARD_DESCRIPTIONS = {
  profile_list:
    'List all stored project profiles (slug + title). Use before scanning when it is unclear which project is meant.',
  profile_get:
    'Load a stored project profile by slug. Returns scope items, communication scenarios, APIs, interface entries and the watchlist.',
  profile_upsert:
    'Create or replace a project profile. Pass the complete profile object (slug, title, and optionally release, scopeItems, sapCom, apis, interfaces, watchlist, notes). Use to seed a new engagement and to update the profile as new project facts arrive.',
  profile_delete: 'Delete a project profile by slug.',
  restrictions_scan:
    'Scan SAP Notes (default: the profile watchlist) and surface every restriction that mentions a project token — scope items, SAP_COM scenarios, API names, or interface keywords. Returns candidates with section + excerpt; classification (relevant / only-if-decision / not-applicable) is left to the caller.',
  watchlist_check:
    'Fetch every note on the profile watchlist, compare its version/release date against the stored baseline, and report which notes changed ("subject to change" bumps). Stores a fresh snapshot for each note.',
  version_diff:
    'Diff the current version of a watched note against the stored snapshot (unordered line diff of added/removed lines). Run after watchlist_check reports a version bump.',
};

type WithAuthRetry = <T>(fn: (token: string) => Promise<T>) => Promise<T>;

export function registerRestrictionGuardTools(
  mcp: McpServer,
  client: SapNotesApiClient,
  withAuthRetry: WithAuthRetry
): void {
  const profiles = new ProfileStore();
  const watch = new WatchStore();

  const loadProfile = (slug: string) => {
    try {
      return profiles.get(slug);
    } catch {
      throw new Error(`Profile "${slug}" not found. Use profile_list to see available profiles, or profile_upsert to create it.`);
    }
  };

  const fetchParsed = async (noteId: string) => {
    const detail = await withAuthRetry((token) => client.getNote(noteId, token));
    if (!detail) throw new Error(`SAP Note ${noteId} not found or not accessible.`);
    return { detail, parsed: parseNoteContent(detail.content) };
  };

  mcp.registerTool(
    'profile_list',
    { title: 'List project profiles', description: GUARD_DESCRIPTIONS.profile_list, inputSchema: ProfileListInput },
    async () => {
      const list = profiles.list();
      const text = list.length
        ? list.map((p) => `- ${p.slug} — ${p.title}${p.updatedAt ? ` (updated ${p.updatedAt})` : ''}`).join('\n')
        : 'No project profiles stored yet. Use profile_upsert to create one.';
      return { content: [{ type: 'text' as const, text }], structuredContent: { profiles: list } };
    }
  );

  mcp.registerTool(
    'profile_get',
    { title: 'Get project profile', description: GUARD_DESCRIPTIONS.profile_get, inputSchema: ProfileGetInput },
    async ({ slug }) => {
      const p = loadProfile(slug);
      return { content: [{ type: 'text' as const, text: JSON.stringify(p, null, 2) }], structuredContent: p };
    }
  );

  mcp.registerTool(
    'profile_upsert',
    { title: 'Create/update project profile', description: GUARD_DESCRIPTIONS.profile_upsert, inputSchema: ProfileUpsertInput },
    async (input) => {
      const saved = profiles.upsert(input as never);
      return {
        content: [{ type: 'text' as const, text: `Profile "${saved.slug}" saved (${saved.title}).` }],
        structuredContent: saved,
      };
    }
  );

  mcp.registerTool(
    'profile_delete',
    { title: 'Delete project profile', description: GUARD_DESCRIPTIONS.profile_delete, inputSchema: ProfileDeleteInput },
    async ({ slug }) => {
      const ok = profiles.delete(slug);
      const text = ok ? `Profile "${slug}" deleted.` : `Profile "${slug}" did not exist.`;
      return { content: [{ type: 'text' as const, text }], structuredContent: { deleted: ok } };
    }
  );

  mcp.registerTool(
    'restrictions_scan',
    { title: 'Scan notes for project restrictions', description: GUARD_DESCRIPTIONS.restrictions_scan, inputSchema: RestrictionsScanInput },
    async ({ project, noteIds }) => {
      try {
        const profile = loadProfile(project);
        const ids = noteIds?.length ? noteIds : profile.watchlist;
        if (!ids.length) throw new Error('No notes to scan. Pass noteIds or add a watchlist to the profile.');

        const results: NoteScanResult[] = [];
        for (const id of ids) {
          const { detail, parsed } = await fetchParsed(id);
          results.push(scanNote(detail, parsed, profile));
          watch.set(project, id, { version: detail.version, releaseDate: detail.releaseDate, snapshot: parsed.plainText });
        }

        const markdown = renderScanReport(profile, results);
        return {
          content: [{ type: 'text' as const, text: markdown }],
          structuredContent: JSON.parse(JSON.stringify({ project, results })),
        };
      } catch (error) {
        const message = safeErrorMessage(error);
        logger.error(`❌ [restrictions_scan] failed for ${project}: ${message}`);
        return { content: [{ type: 'text' as const, text: `restrictions_scan failed: ${message}` }], isError: true };
      }
    }
  );

  mcp.registerTool(
    'watchlist_check',
    { title: 'Check watchlist for version changes', description: GUARD_DESCRIPTIONS.watchlist_check, inputSchema: WatchlistCheckInput },
    async ({ project }) => {
      try {
        const profile = loadProfile(project);
        if (!profile.watchlist.length) throw new Error(`Profile "${project}" has an empty watchlist.`);

        const changes: Array<{ noteId: string; previousVersion?: string; version?: string; releaseDate?: string }> = [];
        const unchanged: string[] = [];
        for (const id of profile.watchlist) {
          const { detail, parsed } = await fetchParsed(id);
          const prev = watch.get(project, id);
          const entry = { noteId: id, previousVersion: prev?.version, version: detail.version, releaseDate: detail.releaseDate };
          if (prev?.version && detail.version && prev.version !== detail.version) changes.push(entry);
          else unchanged.push(id);
          watch.set(project, id, { version: detail.version, releaseDate: detail.releaseDate, snapshot: parsed.plainText });
        }

        const lines = [`Watchlist check — ${profile.title}`, ''];
        if (changes.length) {
          lines.push('**Changed (re-check these):**');
          for (const c of changes) lines.push(`- Note ${c.noteId}: v${c.previousVersion} → v${c.version} (released ${c.releaseDate})`);
        } else {
          lines.push('No version changes detected.');
        }
        lines.push('', `Unchanged: ${unchanged.map((n) => `Note ${n}`).join(', ') || '—'}`);
        return {
          content: [{ type: 'text' as const, text: lines.join('\n') }],
          structuredContent: { project, changes, unchanged },
        };
      } catch (error) {
        const message = safeErrorMessage(error);
        logger.error(`❌ [watchlist_check] failed for ${project}: ${message}`);
        return { content: [{ type: 'text' as const, text: `watchlist_check failed: ${message}` }], isError: true };
      }
    }
  );

  mcp.registerTool(
    'version_diff',
    { title: 'Diff a watched note against its snapshot', description: GUARD_DESCRIPTIONS.version_diff, inputSchema: VersionDiffInput },
    async ({ project, noteId }) => {
      try {
        loadProfile(project);
        const { detail, parsed } = await fetchParsed(noteId);
        const d = watch.diff(project, noteId, detail.version, parsed.plainText);
        const lines = [
          `Version diff — Note ${noteId}`,
          `Current: v${detail.version} · Previous: v${d.previousVersion ?? '(no snapshot stored yet)'}`,
          '',
          `**Added lines (${d.addedLines.length}):**`,
          ...d.addedLines.map((l) => `+ ${l}`),
          '',
          `**Removed lines (${d.removedLines.length}):**`,
          ...d.removedLines.map((l) => `- ${l}`),
        ];
        return {
          content: [{ type: 'text' as const, text: lines.join('\n') }],
          structuredContent: JSON.parse(JSON.stringify(d)),
        };
      } catch (error) {
        const message = safeErrorMessage(error);
        logger.error(`❌ [version_diff] failed for ${noteId}: ${message}`);
        return { content: [{ type: 'text' as const, text: `version_diff failed: ${message}` }], isError: true };
      }
    }
  );
}
