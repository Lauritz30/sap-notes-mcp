# SAP Release-Restriction Guard

Project-aware SAP-Note scanning, added to `sap-note-search-mcp`. Turns the raw
SAP for Me release-restriction notes into a *triageable candidate list* for a
specific engagement instead of dumping a 100 KB note into the model.

## Tools

| Tool | Purpose |
|---|---|
| `profile_list` / `profile_get` / `profile_upsert` / `profile_delete` | Manage reusable project profiles (one JSON per project). |
| `restrictions_scan(project, noteIds?)` | Fetch note(s) (default: profile watchlist), intersect their content with the project's scope items / `SAP_COM_*` / APIs / interface keywords, and return candidates with section + excerpt. |
| `watchlist_check(project)` | Compare watched notes against stored baselines; report version ("subject to change") bumps; store fresh snapshots. |
| `version_diff(project, noteId)` | Unordered line diff (added/removed) of a watched note against its snapshot. |

The matcher is **deterministic and mechanical** — it surfaces candidates. The
final classification (trifft zu / nur bei offener Entscheidung / nicht
einschlägig) is a judgement call left to the calling agent.

## Project profile

Stored under `~/.sap-restriction-guard/profiles/<slug>.json` (override with
`SAP_GUARD_DATA_DIR`). Shape:

```json
{
  "slug": "andechser",
  "title": "Andechser S/4HANA Public Cloud",
  "release": "2608",
  "scopeItems": ["16R", "1EG", "1ZQ", "1FM"],
  "sapCom": ["SAP_COM_0002", "SAP_COM_0109"],
  "apis": ["API_SALES_ORDER_SRV", "API_OUTBOUND_DELIVERY_SRV"],
  "interfaces": [
    { "id": "B-11", "gegenstelle": "Handelspartner", "fluss": "Rechnung",
      "kanal": "Output Mgmt/EDI", "keywords": ["billing document", "invoice"] }
  ],
  "watchlist": ["3758826", "3758816", "3778283"]
}
```

- `scopeItems`, `sapCom`, `apis` are matched as **language-independent tokens**
  (highest precision).
- Interface `keywords` are matched case-insensitively. **Use keywords in the
  note's master language (EN)** — a German keyword ("Sammelrechnung") will not
  match an English note.

## Watch state

`~/.sap-restriction-guard/watchstate.json` stores per-project, per-note
`{ version, releaseDate, snapshot }` and is updated by `restrictions_scan` and
`watchlist_check`.

## v0 limitations

- `version_diff` is an **unordered** line diff (added/removed), not a semantic diff.
- The matcher keeps one excerpt per interface keyword; it does not rank
  occurrences by proximity to restriction vocabulary yet.
- Notes are fetched one-by-one; no reference recursion (`referencesTo` is
  surfaced in the scan output so the agent can follow linked notes itself).
