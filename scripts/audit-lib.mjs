/**
 * Repo audit + pre-write query for similar-files.
 * Vectors come from @watthem/quarrel (hashed TF-IDF); this file adds
 * a sparse top-k pairing step, per-language "essence" extraction, and the
 * audit rules. Zero extra dependencies; embeddings are opt-in (--semantic).
 */
import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
import { join, relative, extname, basename, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { buildHashedTfidfVectors } from '@watthem/quarrel';

export const CODE_EXTS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.py', '.sh', '.rs']);
export const DOC_EXTS = new Set(['.md', '.mdx']);
const LANG = { '.ts': 'js', '.tsx': 'js', '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.py': 'py', '.sh': 'sh', '.rs': 'rs' };

// Dot-directories are walked (the vault keeps real scripts in .ops and .agents);
// only these are skipped.
export const SKIP_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', 'target', '__pycache__', '.venv', 'venv',
  '.next', '.turbo', 'coverage', '.cache', '.similar-files', '.obsidian', '.codex-tmp',
  '.pnpm-store', 'worktrees', '.vite', '.turbo', '.svelte-kit', '.wrangler'
]);
// Stems that are conventions, not identities: same stem in one folder is not a duplicate.
export const GENERIC_STEMS = new Set([
  'index', 'main', 'mod', 'lib', 'cli', 'app', 'utils', 'util', 'types', 'config', 'setup',
  'shared', 'common', 'constants', 'readme', 'test', 'build', 'deploy', 'run', 'init', '__init__', 'build'
]);

export async function walk(root, { includeArchives = false } = {}) {
  const out = [];
  async function rec(dir) {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        if (e.name === 'archives' && !includeArchives) continue;
        await rec(full);
      } else if (e.isFile()) {
        const ext = extname(e.name).toLowerCase();
        if (e.name.endsWith('.d.ts')) continue;
        if (CODE_EXTS.has(ext) || DOC_EXTS.has(ext)) out.push(full);
      }
    }
  }
  await rec(root);
  return out;
}

/** camelCase / snake / kebab -> separate words, so identifiers match prose. */
export function splitIdentifiers(text) {
  return text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_\-./]/g, ' ');
}

/** Remove wikilinks (their targets are path noise that flips similarity results), frontmatter kept as data. */
export function stripWikilinks(text) {
  return text.replace(/!?\[\[[^\]]*\]\]/g, ' ');
}

export function parseFrontmatter(raw) {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { fm: '', body: raw };
  // keep only values of title/description/tags-ish lines; keys and ids add noise
  const keep = m[1].split('\n')
    .filter((l) => /^(title|description|summary|type|tags?|topic|aliases):/.test(l) || /^\s+-\s/.test(l))
    .map((l) => l.replace(/^[a-z]+:\s*/i, '').replace(/^\s+-\s*/, ''))
    .join(' ');
  return { fm: keep, body: m[2] };
}

const re = (rx, s) => [...s.matchAll(rx)];

export function extractEssence(path, raw) {
  const ext = extname(path).toLowerCase();
  const stem = basename(path, ext);
  const parts = [stem];
  const lines = raw.split('\n');
  if (DOC_EXTS.has(ext)) {
    const { fm, body } = parseFrontmatter(raw);
    const prose = stripWikilinks(body).replace(/```[\s\S]*?```/g, ' ');
    parts.push(fm, prose);
  } else if (LANG[ext] === 'js') {
    for (const m of re(/\/\*\*[\s\S]*?\*\//g, raw)) parts.push(m[0].replace(/[/*]/g, ' '));
    for (const m of re(/^\s*\/\/\s?(.+)$/gm, raw)) parts.push(m[1]);
    for (const m of re(/^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|class|interface|type|const|let)\s+([A-Za-z0-9_$]+)/gm, raw)) parts.push(m[1]);
    for (const m of re(/process\.argv|'--([a-z][a-z0-9-]+)'/g, raw)) if (m[1]) parts.push(m[1]);
  } else if (LANG[ext] === 'py') {
    for (const m of re(/"""[\s\S]*?"""|'''[\s\S]*?'''/g, raw)) parts.push(m[0].replace(/['"]/g, ' '));
    for (const m of re(/^\s*#\s?(.+)$/gm, raw)) if (!m[1].startsWith('!')) parts.push(m[1]);
    for (const m of re(/^\s*(?:async\s+)?(?:def|class)\s+([A-Za-z0-9_]+)/gm, raw)) parts.push(m[1]);
    for (const m of re(/add_argument\(\s*['"]--?([a-z][a-z0-9-]+)/g, raw)) parts.push(m[1]);
  } else if (LANG[ext] === 'sh') {
    for (const l of lines) if (/^\s*#(?!!)/.test(l)) parts.push(l.replace(/^\s*#+\s*/, ''));
    for (const m of re(/^\s*(?:function\s+)?([a-z_][a-z0-9_]*)\s*\(\)/gim, raw)) parts.push(m[1]);
    for (const m of re(/--([a-z][a-z0-9-]+)/g, raw)) parts.push(m[1]);
  } else if (LANG[ext] === 'rs') {
    for (const l of lines) { const d = l.match(/^\s*\/\/[/!]\s?(.*)/); if (d) parts.push(d[1]); }
    for (const m of re(/^\s*pub\s+(?:async\s+)?(?:fn|struct|enum|trait)\s+([A-Za-z0-9_]+)/gm, raw)) parts.push(m[1]);
  }
  return splitIdentifiers(parts.join(' ')).replace(/\s+/g, ' ').trim().slice(0, 6000);
}

const lines0 = (raw) => raw.split('\n').some((l) => l.length > 1000);

export async function loadRecords(root, opts = {}) {
  const files = await walk(root, opts);
  const records = [];
  for (const f of files) {
    let raw;
    try { raw = await readFile(f, 'utf8'); } catch { continue; }
    if (raw.length > 400_000 || /\.min\./.test(f) || (CODE_EXTS.has(extname(f).toLowerCase()) && lines0(raw))) continue; // generated / minified bundles
    const ext = extname(f).toLowerCase();
    const rel = relative(root, f);
    const lines = raw.split('\n');
    const codeLines = lines.filter((l) => l.trim() && !/^\s*#/.test(l)).length;
    records.push({
      path: rel, ext, dir: dirname(rel), isCode: CODE_EXTS.has(ext), isDoc: DOC_EXTS.has(ext),
      stem: basename(f, ext).replace(/\.(test|spec)$/, ''), isTest: /\.(test|spec)\./.test(f) || /(^|\/)(tests?|__tests__)\//.test(rel),
      raw, essence: extractEssence(f, raw), lines: lines.length, codeLines
    });
  }
  return records;
}

// ---- vectors: quarrel hashed TF-IDF -> sparse -------------------------------
const toSparse = (v) => { const idx = [], val = []; for (let i = 0; i < v.length; i++) if (v[i]) { idx.push(i); val.push(v[i]); } return { idx, val }; };

export function lexicalVectors(texts, hashDim = 4096) {
  const { vectors } = buildHashedTfidfVectors(texts, { hashDim, minTokenLength: 3 });
  return vectors.map(toSparse);
}

export function sparseCos(a, b) {
  let i = 0, j = 0, dot = 0;
  while (i < a.idx.length && j < b.idx.length) {
    if (a.idx[i] === b.idx[j]) dot += a.val[i++] * b.val[j++];
    else if (a.idx[i] < b.idx[j]) i++; else j++;
  }
  return dot; // vectors are L2-normalised by quarrel
}

// ---- optional semantic mode, cached by content hash -------------------------
async function contentHash(text) {
  try { const s = await import('@watthem/stela'); if (s.contentHash) return s.contentHash(text); } catch { /* fall through */ }
  return createHash('sha256').update(text).digest('hex'); // identical to stela's contentHash
}

export async function semanticVectors(texts, cacheFile, model = 'Xenova/all-MiniLM-L6-v2') {
  let pipeline;
  try { ({ pipeline } = await import('@huggingface/transformers')); }
  catch { try { ({ pipeline } = await import('@xenova/transformers')); } catch { return null; } }
  let cache = {};
  try { cache = JSON.parse(await readFile(cacheFile, 'utf8')); } catch { /* cold */ }
  let extractor, hits = 0, fresh = 0;
  const out = [];
  for (const t of texts) {
    const key = `${model}:${await contentHash(t)}`;
    if (!cache[key]) {
      extractor ??= await pipeline('feature-extraction', model);
      cache[key] = Array.from((await extractor(t.slice(0, 1000), { pooling: 'mean', normalize: true })).data);
      fresh++;
    } else hits++;
    out.push(cache[key]);
  }
  await mkdir(dirname(cacheFile), { recursive: true });
  await writeFile(cacheFile, JSON.stringify(cache));
  return { vectors: out, hits, fresh };
}
const dense = (a, b) => { let d = 0; for (let i = 0; i < a.length; i++) d += a[i] * b[i]; return d; };

export function makeSimilarity(records, { dense: dv } = {}) {
  if (dv) return { sim: (i, j) => dense(dv[i], dv[j]), kind: 'semantic' };
  const sv = lexicalVectors(records.map((r) => r.essence));
  return { sim: (i, j) => sparseCos(sv[i], sv[j]), kind: 'lexical', sv };
}

// ---- query ------------------------------------------------------------------
export function query(records, text, top = 8, { codeOnly = false } = {}) {
  const texts = [...records.map((r) => r.essence), splitIdentifiers(text)];
  const sv = lexicalVectors(texts);
  const q = sv[sv.length - 1];
  return records
    .map((r, i) => ({ path: r.path, score: sparseCos(q, sv[i]), isCode: r.isCode }))
    .filter((r) => r.score > 0.05 && (!codeOnly || r.isCode))
    .sort((a, b) => b.score - a.score)
    .slice(0, top);
}

// ---- audit ------------------------------------------------------------------
const shingles = (tokens, n = 3) => { const s = new Set(); for (let i = 0; i + n <= tokens.length; i++) s.add(tokens.slice(i, i + n).join(' ')); return s; };
const words = (t) => splitIdentifiers(t).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);

/** Share of the doc's prose 3-grams that also occur in the code file (containment, not symmetric Jaccard: a short doc over long code is still parroting). */
export function docParrotScore(codeRaw, docRaw) {
  const prose = stripWikilinks(parseFrontmatter(docRaw).body).replace(/```[\s\S]*?```/g, ' ');
  const d = shingles(words(prose));
  if (d.size < 20) return 0;
  const c = shingles(words(codeRaw));
  let hit = 0; for (const s of d) if (c.has(s)) hit++;
  return hit / d.size;
}

export function audit(records, { simThreshold = 0.75, docThreshold = 0.35, bashMax = 25, sim, minSimLines = 8 } = {}) {
  const issues = [];
  for (const r of records) {
    if (r.ext === '.sh' && r.codeLines > bashMax) issues.push({ type: 'BASH_LONG', a: r.path, detail: `${r.codeLines} code lines (${r.lines} total), limit ${bashMax}` });
  }
  // tool configs (vitest.config.ts, tsup.config.ts ...) repeat across packages on purpose
  const code = records.map((r, i) => ({ r, i })).filter(({ r }) => r.isCode && !r.isTest && !/\.config$/.test(r.stem));
  // same-stem cross-language collisions, only inside one folder and never for convention names
  const byKey = new Map();
  for (const { r } of code) {
    if (GENERIC_STEMS.has(r.stem.toLowerCase())) continue;
    const k = `${r.dir}\0${r.stem.toLowerCase()}`;
    (byKey.get(k) ?? byKey.set(k, []).get(k)).push(r);
  }
  const stemPairs = new Set();
  for (const g of byKey.values()) {
    const langs = new Set(g.map((r) => LANG[r.ext]));
    if (langs.size > 1) { issues.push({ type: 'STEM_COLLISION', a: g[0].path, b: g.slice(1).map((x) => x.path).join(', '), detail: 'same folder, same name, different language' }); }
  }
  // byte-identical copies: one finding per group, and only one member goes on to pairwise
  const byHash = new Map();
  for (const { r, i } of code) {
    if (r.codeLines < minSimLines) continue;
    const h = createHash('sha256').update(r.raw).digest('hex');
    (byHash.get(h) ?? byHash.set(h, []).get(h)).push({ r, i });
  }
  const reps = new Set();
  for (const g of byHash.values()) {
    reps.add(g[0].i);
    if (g.length > 1) issues.push({ type: 'EXACT_COPY', a: g[0].r.path, b: g.slice(1).map((x) => x.r.path).join(', '), detail: `${g.length} identical files` });
  }
  const uniq = code.filter(({ r, i }) => r.codeLines < minSimLines || reps.has(i));
  // near-duplicate code (sparse pairwise; code files only)
  for (let x = 0; x < uniq.length; x++) for (let y = x + 1; y < uniq.length; y++) {
    const A = uniq[x].r, B = uniq[y].r;
    if (A.codeLines < minSimLines || B.codeLines < minSimLines) continue;
    const s = sim(uniq[x].i, uniq[y].i);
    if (s >= simThreshold) issues.push({ type: 'SIMILAR_CODE', a: A.path, b: B.path, score: +s.toFixed(3) });
  }
  // docs that parrot the code next to them (same folder, same stem)
  const codeByKey = new Map();
  for (const { r } of code) (codeByKey.get(`${r.dir}\0${r.stem.toLowerCase()}`) ?? codeByKey.set(`${r.dir}\0${r.stem.toLowerCase()}`, []).get(`${r.dir}\0${r.stem.toLowerCase()}`)).push(r);
  for (const d of records.filter((r) => r.isDoc)) {
    for (const c of codeByKey.get(`${d.dir}\0${d.stem.toLowerCase()}`) ?? []) {
      const s = docParrotScore(c.raw, d.raw);
      if (s >= docThreshold) issues.push({ type: 'DOC_PARROTS_CODE', a: d.path, b: c.path, score: +s.toFixed(3) });
    }
  }
  return issues;
}

/** Score distribution helper for calibration: top-N code pairs. */
export function topPairs(records, sim, n = 40, minSimLines = 8) {
  const seen = new Set();
  const code = records.map((r, i) => ({ r, i })).filter(({ r }) => r.isCode && !r.isTest && r.codeLines >= minSimLines)
    .filter(({ r }) => { const h = createHash('sha256').update(r.raw).digest('hex'); return seen.has(h) ? false : (seen.add(h), true); });
  const pairs = [];
  for (let x = 0; x < code.length; x++) for (let y = x + 1; y < code.length; y++)
    pairs.push({ a: code[x].r.path, b: code[y].r.path, score: +sim(code[x].i, code[y].i).toFixed(3) });
  return pairs.sort((p, q) => q.score - p.score).slice(0, n);
}
