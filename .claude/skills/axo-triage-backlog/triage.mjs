#!/usr/bin/env node
// Backlog triage dossier for axo-eval.
//
// Deterministic retrieval only: reads IMPROVEMENTS.md / DEFECTS.md, joins each
// pending row with its detail file, and finds repo work that landed after the
// backlog was last touched. It deliberately does NOT rank or recommend —
// that is the agent's job, using the rubric in SKILL.md.
//
// Usage:  node .claude/skills/axo-triage-backlog/triage.mjs [--json] [--all]
//   --json  emit the dossier as JSON instead of markdown
//   --all   include closed (shipped/fixed/wontfix) rows too

import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const SKILL_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(SKILL_DIR, '..', '..', '..');

const GOALS_REF = 'origin/archive/pre-generation-docs';
const GOALS_PATH = 'Pre-Generation-Documents/AXO-Thin-Slice-Overview.md';

const BACKLOGS = [
  { kind: 'improvement', index: 'IMPROVEMENTS.md', dir: 'improvements' },
  { kind: 'defect', index: 'DEFECTS.md', dir: 'defects' },
];

// Statuses that mean "there is still work here". Everything else is closed.
const ACTIONABLE = /^(open|investigating|descoped|worked around)/i;
const PENDING_RELEASE = /pending release/i;

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const includeClosed = args.includes('--all');

function git(...a) {
  try {
    return execFileSync('git', a, { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

function stripLinks(s) {
  return s.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').trim();
}

/** Parse the single markdown table in a backlog index file. */
function parseIndex(file) {
  const text = readFileSync(join(ROOT, file), 'utf8');
  const rows = [];
  let header = null;
  for (const line of text.split('\n')) {
    if (!line.trim().startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (/^-+$/.test(cells[0]?.replace(/[-: ]/g, '-'))) continue; // separator
    if (!header) {
      header = cells.map((c) => c.toLowerCase());
      continue;
    }
    const row = {};
    header.forEach((h, i) => (row[h] = cells[i] ?? ''));
    const link = /\[([^\]]+)\]\(([^)]+)\)/.exec(row.id ?? '');
    if (!link) continue;
    rows.push({
      id: link[1],
      detail: link[2],
      description: stripLinks(row.description ?? ''),
      // IMPROVEMENTS.md: Analysis / Resolution. DEFECTS.md: Root cause / Fix.
      analysis: stripLinks(row.analysis ?? row['root cause'] ?? ''),
      resolution: stripLinks(row.resolution ?? row.fix ?? ''),
      rowStatus: stripLinks(row.status ?? ''),
      shippedIn: stripLinks(row['shipped in'] ?? row['fixed in'] ?? ''),
    });
  }
  return rows;
}

/** Pull the `- **Field:** value` block off the top of a detail file. */
function parseDetail(relPath) {
  const abs = join(ROOT, relPath);
  if (!existsSync(abs)) return { missing: true };
  const text = readFileSync(abs, 'utf8');
  const fields = {};
  for (const m of text.matchAll(/^- \*\*([^:*]+):\*\*\s*(.*)$/gm)) {
    fields[m[1].trim().toLowerCase()] = stripLinks(m[2]);
  }
  // NB: no `m` flag — with it, `$` anchors to a line end and the section
  // capture stops after one line.
  const section = (name) => {
    const re = new RegExp(`(?:^|\\n)## ${name}\\s*\\n([\\s\\S]*?)(?=\\n## |$)`, 'i');
    const m = re.exec(text);
    if (!m) return '';
    const body = m[1].trim().replace(/\s*\n\s*/g, ' ');
    return body.length > 400 ? `${body.slice(0, 400)}…` : body;
  };
  return {
    missing: false,
    status: fields.status ?? '',
    // improvements/ use "Priority", defects/ use "Severity".
    priority: fields.priority ?? fields.severity ?? '',
    area: fields.area ?? '',
    reported: fields.reported ?? '',
    nextStep: section('Proposed next step') || section('Fix') || section('Analysis'),
    whyNotBuilt: section("Why this wasn't built this pass"),
    related: section('Related'),
    words: text.split(/\s+/).length,
  };
}

function collect() {
  const items = [];
  const problems = [];
  for (const b of BACKLOGS) {
    for (const row of parseIndex(b.index)) {
      const detail = parseDetail(row.detail);
      if (detail.missing) {
        problems.push(`${row.id}: detail file ${row.detail} is missing`);
      } else {
        // Both sides carry free-text qualifiers ("open — needs a live run");
        // compare only the leading status word(s).
        // Split on em/en dash or a spaced hyphen only — a bare `-` would
        // truncate a hyphenated status like "worked-around".
        const norm = (s) => s.toLowerCase().split(/\s*[(,—–]|\s+-\s+|\s*,/)[0].trim();
        const rowKey = norm(row.rowStatus);
        const detKey = norm(detail.status);
        if (rowKey && detKey && rowKey !== detKey) {
          problems.push(
            `${row.id}: index says "${row.rowStatus}", ${row.detail} says "${detail.status}"`,
          );
        }
      }
      const closed = !ACTIONABLE.test(row.rowStatus);
      if (closed && !row.shippedIn && !/wontfix/i.test(row.rowStatus)) {
        problems.push(`${row.id}: status "${row.rowStatus}" but no release recorded`);
      }
      items.push({ ...row, kind: b.kind, ...detail, closed, pendingRelease: PENDING_RELEASE.test(row.rowStatus) });
    }
  }
  return { items, problems };
}

/** Commits that landed after the backlog files were last edited. */
function drift() {
  const paths = BACKLOGS.flatMap((b) => [b.index, b.dir]);
  const last = git('log', '-1', '--format=%H %ad', '--date=short', '--', ...paths);
  if (!last) return { available: false, commits: [], since: '', sinceDate: '' };
  const [sha, date] = [last.slice(0, 40), last.slice(41)];
  const log = git('log', `${sha}..HEAD`, '--oneline', '--no-merges');
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
  return {
    available: true,
    since: sha.slice(0, 7),
    sinceDate: date,
    branch,
    commits: log ? log.split('\n') : [],
  };
}

function goalsDoc() {
  // `cat-file -e` prints nothing on success, so success/failure are
  // indistinguishable through git(); rev-parse prints the blob sha instead.
  const ok = git('rev-parse', '--verify', '--quiet', `${GOALS_REF}:${GOALS_PATH}`) !== '';
  return {
    available: ok,
    ref: `${GOALS_REF}:${GOALS_PATH}`,
    fetch: `git fetch origin archive/pre-generation-docs`,
  };
}

const { items, problems } = collect();
const d = drift();
const goals = goalsDoc();
const shown = includeClosed ? items : items.filter((i) => !i.closed || i.pendingRelease);

if (asJson) {
  console.log(JSON.stringify({ items: shown, problems, drift: d, goals }, null, 2));
  process.exit(0);
}

const out = [];
out.push('# axo-eval backlog triage dossier');
out.push('');
out.push(
  includeClosed
    ? `${shown.length} item(s), closed ones included (\`--all\`)`
    : `${shown.length} candidate item(s) · ${items.length - shown.length} closed and hidden (\`--all\` to show)`,
);
out.push('');

out.push('## Candidates');
out.push('');
for (const i of shown) {
  out.push(`### ${i.id} — ${i.description}`);
  out.push(
    `- **status** ${i.rowStatus}${i.pendingRelease ? ' ⚠︎ release task' : ''} · **priority** ${i.priority || '—'} · **kind** ${i.kind}`,
  );
  out.push(`- **area** ${i.area || '—'}`);
  out.push(`- **reported** ${i.reported || '—'}`);
  out.push(`- **index analysis** ${i.analysis || '—'}`);
  out.push(`- **index resolution** ${i.resolution || '—'}`);
  if (i.nextStep) out.push(`- **next step (from ${i.detail})** ${i.nextStep.replace(/\n/g, ' ')}`);
  if (i.whyNotBuilt) out.push(`- **why deferred** ${i.whyNotBuilt.replace(/\n/g, ' ')}`);
  if (i.related) out.push(`- **related** ${i.related.replace(/\n/g, ' ')}`);
  out.push(`- **detail file** ${i.detail} (${i.words} words)`);
  out.push('');
}

out.push('## Drift — repo work not yet reflected in the backlog');
out.push('');
if (!d.available) {
  out.push('_git history unavailable._');
} else if (d.commits.length === 0) {
  out.push(`_Backlog last touched at ${d.since} (${d.sinceDate}); no commits since._`);
} else {
  out.push(
    `Backlog files last edited in ${d.since} (${d.sinceDate}). ${d.commits.length} commit(s) on \`${d.branch}\` since then — **reconcile these against the candidates above before ranking.** Commit messages cite IDs inconsistently, so match them by reading, not by grep.`,
  );
  out.push('');
  for (const c of d.commits) out.push(`- ${c}`);
}
out.push('');

out.push('## Consistency problems');
out.push('');
if (problems.length === 0) out.push('_None._');
else for (const p of problems) out.push(`- ${p}`);
out.push('');

out.push('## Direction & goals source');
out.push('');
if (goals.available) {
  out.push(`Available. Read §4 (out-of-scope, a hard filter) and §7 (timeline) with:`);
  out.push('');
  out.push('```bash');
  out.push(`git show ${goals.ref}`);
  out.push('```');
} else {
  out.push(`**Not available locally.** The goals doc lives off \`main\`. Fetch it first:`);
  out.push('');
  out.push('```bash');
  out.push(`${goals.fetch} && git show ${goals.ref}`);
  out.push('```');
}
out.push('');
console.log(out.join('\n'));
