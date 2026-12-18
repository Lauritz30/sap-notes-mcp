/**
 * Deterministic restriction matcher: extracts project-relevant tokens from a
 * note's parsed content and intersects them with the project profile.
 *
 * This is intentionally mechanical — it surfaces *candidates* with context.
 * The final classification (trifft zu / nur bei offener Entscheidung /
 * nicht einschlägig) is a judgement call left to the calling agent.
 */
import type { ProjectProfile } from './profile.js';
import type { ParsedNoteContent } from '../html-utils.js';
import type { SapNoteDetail } from '../sap-notes-api.js';

export interface ScanCandidate {
  matchedBy: 'scope_item' | 'sap_com' | 'api' | 'keyword' | 'restriction_vocabulary';
  token: string;
  /** Which section heading the hit was found under (if parseable). */
  section: string;
  /** ~±180 chars around the hit, whitespace-normalised. */
  excerpt: string;
  /** Interface IDs from the profile whose keywords matched. */
  interfaces: string[];
}

export interface NoteScanResult {
  noteId: string;
  title: string;
  version?: string;
  releaseDate: string;
  component?: string;
  referencesTo?: Array<{ noteNumber: string; title: string }>;
  candidates: ScanCandidate[];
}

const RESTRICTION_VOCABULARY = [
  'not supported',
  'is not supported',
  'are not supported',
  'not available',
  'is not available',
  'cannot be used',
  'cannot be',
  'can not be',
  'do not use',
  'refrain from',
  'not possible',
  'not yet',
  'currently not',
  'not released',
  'no longer supported',
  'not allowed',
  'not considered',
  'does not',
  'fails',
  'unavailable',
  'restriction',
  'restrictions',
  'limitation',
  'limitations',
  'not work',
];

const SCOPE_ITEM_RE = /\b[0-9][A-Z0-9]{2,3}\b/g;
const SAP_COM_RE = /\bSAP_COM[_\s]?\d{4}\b/gi;
const API_RE = /\b(?:API_|CE_|C_|I_)[A-Z0-9][A-Z0-9_]{2,}\b/g;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function contextOf(text: string, idx: number, radius = 180): string {
  const start = Math.max(0, idx - radius);
  const end = Math.min(text.length, idx + radius);
  return text.slice(start, end).replace(/\s+/g, ' ').trim();
}

function unique<T>(arr: T[]): T[] {
  return [...new Set(arr)];
}

/** Find all section names a profile token (keyword) appears in. */
function sectionsFor(text: string, sections: ParsedNoteContent['sections']): string {
  for (const s of sections) {
    if (s.content.includes(text)) return s.heading;
  }
  return sections.length === 1 ? sections[0].heading : '(note)';
}

export function scanNote(
  note: Pick<SapNoteDetail, 'id' | 'title' | 'version' | 'releaseDate' | 'component' | 'references'>,
  parsed: ParsedNoteContent,
  profile: ProjectProfile
): NoteScanResult {
  const candidates: ScanCandidate[] = [];
  const fullText = parsed.sections.map((s) => `## ${s.heading}\n${s.content}`).join('\n\n');
  const lower = fullText.toLowerCase();

  const push = (c: ScanCandidate) => candidates.push(c);

  // 1. Scope items mentioned in the note that the project uses.
  const noteScopeItems = new Set<string>();
  for (const m of fullText.matchAll(SCOPE_ITEM_RE)) noteScopeItems.add(m[0]);
  for (const item of profile.scopeItems) {
    if (!noteScopeItems.has(item)) continue;
    const idx = fullText.indexOf(item);
    push({
      matchedBy: 'scope_item',
      token: item,
      section: sectionsFor(item, parsed.sections),
      excerpt: contextOf(fullText, idx),
      interfaces: [],
    });
  }

  // 2. Communication scenarios (SAP_COM_xxxx).
  const noteSapCom = new Set<string>();
  for (const m of fullText.matchAll(SAP_COM_RE)) noteSapCom.add(m[0].replace(/[\s_]/g, '_').toUpperCase());
  for (const com of profile.sapCom) {
    const key = com.replace(/[\s_]/g, '_').toUpperCase();
    if (!noteSapCom.has(key)) continue;
    const idx = fullText.toUpperCase().indexOf(key);
    push({
      matchedBy: 'sap_com',
      token: com,
      section: sectionsFor(com, parsed.sections),
      excerpt: contextOf(fullText, Math.max(0, idx)),
      interfaces: [],
    });
  }

  // 3. Released API technical names.
  const noteApis = new Set<string>();
  for (const m of fullText.matchAll(API_RE)) noteApis.add(m[0]);
  for (const api of profile.apis) {
    if (!noteApis.has(api)) continue;
    const idx = fullText.indexOf(api);
    push({
      matchedBy: 'api',
      token: api,
      section: sectionsFor(api, parsed.sections),
      excerpt: contextOf(fullText, idx),
      interfaces: [],
    });
  }

  // 4. Interface keywords (per-interface free-text terms).
  for (const entry of profile.interfaces) {
    for (const kw of entry.keywords) {
      const re = new RegExp(escapeRe(kw), 'gi');
      let m: RegExpExecArray | null;
      let added = false;
      while ((m = re.exec(fullText)) !== null) {
        push({
          matchedBy: 'keyword',
          token: kw,
          section: sectionsFor(kw, parsed.sections),
          excerpt: contextOf(fullText, m.index),
          interfaces: [entry.id],
        });
        added = true;
        if (added) break; // one hit per keyword is enough for triage
      }
    }
  }

  // 5. Restriction vocabulary — only where it co-occurs with a HIGH-PRECISION
  //    project token (scope item / SAP_COM / API name). Broad interface
  //    keywords already produce their own candidates and would flood this.
  const projectTokens = [
    ...profile.scopeItems,
    ...profile.sapCom,
    ...profile.apis,
  ];
  if (projectTokens.length > 0) {
    const tokenRe = new RegExp(projectTokens.map(escapeRe).join('|'), 'gi');
    for (const phrase of RESTRICTION_VOCABULARY) {
      const re = new RegExp(escapeRe(phrase), 'gi');
      let m: RegExpExecArray | null;
      while ((m = re.exec(lower)) !== null) {
        const lineStart = lower.lastIndexOf('\n', m.index) + 1;
        const lineEnd = lower.indexOf('\n', m.index);
        const line = lower.slice(lineStart, lineEnd === -1 ? undefined : lineEnd);
        if (tokenRe.test(line)) {
          tokenRe.lastIndex = 0;
          push({
            matchedBy: 'restriction_vocabulary',
            token: phrase,
            section: sectionsFor(phrase, parsed.sections),
            excerpt: contextOf(fullText, m.index),
            interfaces: [],
          });
        }
      }
    }
  }

  return {
    noteId: note.id,
    title: note.title,
    version: note.version,
    releaseDate: note.releaseDate,
    component: note.component,
    referencesTo: note.references?.referencesTo?.map((r) => ({ noteNumber: r.noteNumber, title: r.title })),
    candidates: unique(candidates),
  };
}

/** Render a scan result as a readable Markdown report. */
export function renderScanReport(profile: ProjectProfile, results: NoteScanResult[]): string {
  const lines: string[] = [];
  lines.push(`# Release-Restriktionsprüfung — ${profile.title}${profile.release ? ` (Release ${profile.release})` : ''}`);
  lines.push('');
  for (const r of results) {
    lines.push(`## SAP Note ${r.noteId} — ${r.title}`);
    lines.push(
      `Version ${r.version ?? '?'} · Released ${r.releaseDate} · ${r.component ?? 'n/a'} · ${r.candidates.length} Treffer`
    );
    if (r.referencesTo?.length) {
      lines.push(`\nVerweist auf: ${r.referencesTo.map((x) => `Note ${x.noteNumber}`).join(', ')}`);
    }
    if (r.candidates.length === 0) {
      lines.push('\n_Keine projektrelevanten Treffer._');
      continue;
    }
    for (const c of r.candidates) {
      const iface = c.interfaces.length ? ` → ${c.interfaces.join(', ')}` : '';
      lines.push(`\n- **[${c.matchedBy}]** \`${c.token}\` (${c.section})${iface}`);
      lines.push(`  > ${c.excerpt}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}
