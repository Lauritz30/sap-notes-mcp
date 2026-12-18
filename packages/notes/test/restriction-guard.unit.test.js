import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanNote } from '../dist/restriction-guard/matcher.js';
import { ProfileStore } from '../dist/restriction-guard/profile.js';
import { WatchStore } from '../dist/restriction-guard/store.js';

const profile = {
  slug: 'test-proj',
  title: 'Test Project',
  release: '2608',
  scopeItems: ['16R', '1ZQ'],
  sapCom: ['SAP_COM_0238', 'SAP_COM_0002'],
  apis: ['API_SALES_ORDER_SRV'],
  interfaces: [
    { id: 'B-11', keywords: ['billing document'] },
    { id: 'B-08', keywords: ['sales order'] },
  ],
  watchlist: ['3758826'],
};

const noteText = [
  '## Solution',
  'Configuration activity: 16R is not supported in this release.',
  'The API_SALES_ORDER_SRV cannot be used with billing plan details.',
  'While configuring SAP_COM_0238, refrain from using the inbound purchase order service.',
  'Billing documents with more than 1000 items should not be output to PRINT.',
  'Sales orders are processed normally with no restriction.',
  'A sales order can only be edited until approved.',
].join('\n');

const parsed = { sections: [{ heading: 'Solution', content: noteText }], plainText: noteText };
const note = { id: '3758826', title: 'Release Restriction Note', version: '9', releaseDate: '04.11.2026', component: 'XX-S4C-OPR-INC', references: undefined };

test('matcher: scope item / API / SAP_COM / keyword candidates', () => {
  const r = scanNote(note, parsed, profile);
  const by = (type) => r.candidates.filter((c) => c.matchedBy === type);

  assert.ok(by('scope_item').some((c) => c.token === '16R'), 'scope item 16R matched');
  assert.ok(by('api').some((c) => c.token === 'API_SALES_ORDER_SRV'), 'API matched');
  assert.ok(by('sap_com').some((c) => c.token === 'SAP_COM_0238'), 'SAP_COM matched');

  const kw = by('keyword').find((c) => c.token === 'billing document');
  assert.ok(kw, 'keyword "billing document" matched');
  assert.deepEqual(kw.interfaces, ['B-11'], 'keyword maps to B-11');
});

test('matcher: vocabulary gated to high-precision tokens only', () => {
  const r = scanNote(note, parsed, profile);
  const vocab = r.candidates.filter((c) => c.matchedBy === 'restriction_vocabulary');
  // "16R ... not supported" / "API_SALES_ORDER_SRV cannot be used" / "SAP_COM_0238 refrain from"
  assert.ok(vocab.length >= 1, 'vocabulary fires next to high-precision token');
  // "restriction" appears only in the broad-keyword line ("Sales orders are
  // processed normally with no restriction.") — that must NOT become a vocab hit.
  assert.ok(!vocab.some((c) => c.token === 'restriction'), 'no vocabulary hit from broad-keyword-only line');
});

test('profile store: round-trip and list', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'guard-test-'));
  const prev = process.env.SAP_GUARD_DATA_DIR;
  process.env.SAP_GUARD_DATA_DIR = dir;
  try {
    const store = new ProfileStore();
    store.upsert(profile);
    assert.deepEqual(store.list(), [{ slug: 'test-proj', title: 'Test Project', updatedAt: store.get('test-proj').updatedAt }]);
    assert.equal(store.get('test-proj').interfaces.length, 2);
    assert.equal(store.delete('test-proj'), true);
    assert.equal(store.delete('test-proj'), false);
  } finally {
    if (prev === undefined) delete process.env.SAP_GUARD_DATA_DIR;
    else process.env.SAP_GUARD_DATA_DIR = prev;
    await rm(dir, { recursive: true, force: true });
  }
});

test('watch store: version bump and line diff', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'guard-test-'));
  const prev = process.env.SAP_GUARD_DATA_DIR;
  process.env.SAP_GUARD_DATA_DIR = dir;
  try {
    const w = new WatchStore();
    w.set('test-proj', '3758826', { version: '8', snapshot: 'old line one\nold line two' });
    const d = w.diff('test-proj', '3758826', '9', 'old line one\nnew line three');
    assert.equal(d.versionChanged, true);
    assert.equal(d.previousVersion, '8');
    assert.deepEqual(d.addedLines, ['new line three']);
    assert.deepEqual(d.removedLines, ['old line two']);
  } finally {
    if (prev === undefined) delete process.env.SAP_GUARD_DATA_DIR;
    else process.env.SAP_GUARD_DATA_DIR = prev;
    await rm(dir, { recursive: true, force: true });
  }
});
