/**
 * Watchlist state: last-seen version + a plain-text snapshot per watched note,
 * used to detect "subject to change" bumps and diff note versions.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { homedir } from 'os';

interface WatchEntry {
  version?: string;
  releaseDate?: string;
  snapshot?: string;
  checkedAt?: string;
}

type WatchState = Record<string, Record<string, WatchEntry>>;

const DEFAULT_DIR = join(homedir(), '.sap-restriction-guard');

function stateFile(): string {
  return join(
    process.env.SAP_GUARD_DATA_DIR ?? DEFAULT_DIR,
    'watchstate.json'
  );
}

export class WatchStore {
  private read(): WatchState {
    const f = stateFile();
    if (!existsSync(f)) return {};
    try {
      return JSON.parse(readFileSync(f, 'utf-8')) as WatchState;
    } catch {
      return {};
    }
  }

  private write(state: WatchState): void {
    mkdirSync(join(stateFile(), '..'), { recursive: true });
    writeFileSync(stateFile(), JSON.stringify(state, null, 2), 'utf-8');
  }

  get(slug: string, noteId: string): WatchEntry | undefined {
    return this.read()[slug]?.[noteId];
  }

  set(slug: string, noteId: string, entry: WatchEntry): void {
    const state = this.read();
    state[slug] = state[slug] ?? {};
    state[slug][noteId] = { ...state[slug][noteId], ...entry, checkedAt: new Date().toISOString() };
    this.write(state);
  }

  /**
   * Compare current note version against the stored snapshot. Returns the
   * version bump and an unordered line diff (added / removed lines).
   */
  diff(slug: string, noteId: string, currentVersion: string | undefined, currentSnapshot: string): {
    previousVersion?: string;
    versionChanged: boolean;
    addedLines: string[];
    removedLines: string[];
  } {
    const prev = this.get(slug, noteId);
    const versionChanged = !!(prev?.version && currentVersion && prev.version !== currentVersion);
    const oldLines = new Set((prev?.snapshot ?? '').split('\n'));
    const newLines = new Set(currentSnapshot.split('\n'));
    const addedLines = [...newLines].filter((l) => l && !oldLines.has(l));
    const removedLines = [...oldLines].filter((l) => l && !newLines.has(l));
    return {
      previousVersion: prev?.version,
      versionChanged,
      addedLines: addedLines.slice(0, 200),
      removedLines: removedLines.slice(0, 200),
    };
  }
}
