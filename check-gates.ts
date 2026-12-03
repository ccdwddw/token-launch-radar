// Local gate check: replicates the seven sealed scorer rows against a
// built /output directory, using the vendored buildDossier for dossier_matches.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { buildDossier } from './vendor/makefun-board.ts';

const out = process.argv[2] ?? 'out1';
const snap = JSON.parse(readFileSync(process.argv[3] ?? '../kit/input/snapshot.json', 'utf8'));
const fails = [];
const pass = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) fails.push(name);
};

const dashDir = join(out, 'dashboard');
const dashFiles = readdirSync(dashDir).filter((f) => statSync(join(dashDir, f)).isFile());
const dashBytes = dashFiles.reduce((s, f) => s + statSync(join(dashDir, f)).size, 0);
const hasHtml = dashFiles.includes('index.html');
const hasCss = dashFiles.some((f) => f.endsWith('.css'));
const hasJs = dashFiles.some((f) => f.endsWith('.js'));
let netRef = null;
for (const f of dashFiles) {
  const t = readFileSync(join(dashDir, f), 'utf8');
  if (/https?:\/\//.test(t)) netRef = f;
}
pass('dashboard_files', hasHtml && hasCss && hasJs && dashFiles.length <= 400 && dashBytes <= 4_194_304 && !netRef,
  `${dashFiles.length} files, ${dashBytes} bytes, html=${hasHtml} css=${hasCss} js=${hasJs}, network ref: ${netRef ?? 'none'}`);

const board = JSON.parse(readFileSync(join(out, 'board.json'), 'utf8'));
const rows = board.rows;
const known = new Set(snap.protocols.map((p) => p.slug));
let boardOk = Array.isArray(rows) && rows.length >= 100 && rows.length <= 4000;
let boardWhy = `${rows.length} rows`;
for (const r of rows) {
  if (!known.has(r.slug)) { boardOk = false; boardWhy = `unknown slug ${r.slug}`; break; }
  if (!r.name || !Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 1e14) {
    boardOk = false; boardWhy = `bad row ${r.slug}`; break;
  }
  if (!Array.isArray(r.farm_steps)) { boardOk = false; boardWhy = `no farm_steps ${r.slug}`; break; }
}
pass('board_file', boardOk, boardWhy);

const ranks = rows.map((r) => r.rank).sort((a, b) => a - b);
let sortedOk = ranks.every((v, i) => v === i + 1);
let sortedWhy = '';
for (let i = 1; i < rows.length; i++) {
  if (rows[i].implied_value_usd > rows[i - 1].implied_value_usd) { sortedOk = false; sortedWhy = `row ${i + 1} outranks row ${i}`; break; }
}
if (rows.length >= 2 && rows[0].implied_value_usd === rows[rows.length - 1].implied_value_usd) { sortedOk = false; sortedWhy = 'all values equal'; }
pass('sorted_by_value', sortedOk, sortedWhy || 'ranks 1..N, values non-increasing');

const have = new Set(rows.map((r) => r.slug));
const missing = snap.watchlist.filter((s) => !have.has(s));
pass('coverage', missing.length === 0, missing.length ? `missing ${missing.join(', ')}` : `all ${snap.watchlist.length} watchlist slugs present`);

let farmOk = true; let farmWhy = '';
for (const r of rows) {
  if (r.farm_steps.length < 3 || r.farm_steps.length > 12) { farmOk = false; farmWhy = `${r.slug}: ${r.farm_steps.length} steps`; break; }
  for (const s of r.farm_steps) {
    const t = s.trim();
    if (t.length < 20 || t.length > 600) { farmOk = false; farmWhy = `${r.slug}: step ${t.length} chars`; break; }
  }
  if (!farmOk) break;
}
pass('farm_steps', farmOk, farmWhy || `${rows.length} rows × ${rows[0].farm_steps.length} steps, 20..600 chars`);

const shots = readdirSync(join(out, 'screenshots')).filter((f) => !f.startsWith('.'));
let shotOk = shots.length >= 3 && shots.length <= 4;
let shotWhy = `${shots.length} images`;
for (const f of shots) {
  const b = readFileSync(join(out, 'screenshots', f));
  const png = b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
  const w = b.readUInt32BE(16); const h = b.readUInt32BE(20);
  if (!png || b.length > 524_288 || Math.max(w, h) > 1440 || Math.min(w, h) < 800) {
    shotOk = false; shotWhy = `${f}: png=${png} ${w}x${h} ${b.length}B`; break;
  }
  shotWhy += ` ${f} ${w}x${h} ${Math.round(b.length / 1024)}KB`;
}
pass('screenshots', shotOk, shotWhy);

const mine = readFileSync(join(out, 'dossier.json'));
const rebuilt = buildDossier(out, { text_max_bytes: 65536, screenshots: { max: 4, max_bytes: 524_288 }, dashboard: { max_files: 400, max_bytes: 4_194_304 } });
const dossierBytes = mine.length;
pass('dossier_matches', Buffer.from(rebuilt).equals(mine) && dossierBytes <= 1_572_864, `dossier ${dossierBytes} bytes, byte-identical to rebuild: ${Buffer.from(rebuilt).equals(mine)}`);

console.log(fails.length === 0 ? '\nALL 7 GATES PASS' : `\n${fails.length} GATE(S) FAIL: ${fails.join(', ')}`);
process.exit(fails.length === 0 ? 0 : 1);
