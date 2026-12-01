#!/usr/bin/env node
/**
 * similar-audit - find the existing implementation before writing a file, and audit a tree.
 *
 *   similar-audit --query "export records to csv"      # agents run this first
 *   similar-audit --audit [--json] [--semantic]        # duplicates, stem collisions, long bash, doc parroting
 *   similar-audit --pairs 30                           # top code pairs by score (threshold calibration)
 *
 * Read-only. Lexical by default (quarrel TF-IDF); --semantic needs
 * @huggingface/transformers or @xenova/transformers and downloads a model on first use.
 */
import { resolve, join } from 'node:path';
import { loadRecords, query, audit, makeSimilarity, semanticVectors, topPairs } from './audit-lib.mjs';

const a = process.argv.slice(2);
const flag = (n) => a.includes(n);
const val = (n, d) => (a.includes(n) ? a[a.indexOf(n) + 1] : d);
if (flag('--help') || flag('-h') || a.length === 0) {
  console.log(`similar-audit --query "<what you are about to write>" | --audit | --pairs N
  --root <dir>        tree to scan (default: cwd)
  --code              query: only scripts and source, no notes
  --top <n>           query results (default 8)
  --sim <0-1>         SIMILAR_CODE threshold (default 0.75)
  --doc <0-1>         DOC_PARROTS_CODE threshold (default 0.35)
  --include-archives  also scan folders named archives
  --semantic          dense embeddings, cached by content hash in <root>/.similar-files/embeddings.json
  --json              machine-readable output
Exit code is always 0 (warn-only).`);
  process.exit(0);
}

const root = resolve(val('--root', process.cwd()));
const records = await loadRecords(root, { includeArchives: flag('--include-archives') });
const json = flag('--json');

if (flag('--query')) {
  const text = val('--query', '');
  const res = query(records, text, Number(val('--top', 8)), { codeOnly: flag('--code') });
  if (json) console.log(JSON.stringify({ query: text, scanned: records.length, results: res }, null, 2));
  else {
    console.log(`Closest existing files for "${text}" (${records.length} scanned):`);
    if (!res.length) console.log('  none above 0.05, likely new');
    for (const r of res) console.log(`  ${(r.score * 100).toFixed(0).padStart(3)}%  ${r.isCode ? 'code' : 'doc '}  ${r.path}`);
  }
  process.exit(0);
}

let dense;
if (flag('--semantic')) {
  const s = await semanticVectors(records.map((r) => r.essence), join(root, '.similar-files', 'embeddings.json'));
  if (!s) console.error('--semantic: no transformers package installed; using lexical.');
  else { dense = s.vectors; console.error(`embeddings: ${s.hits} cached, ${s.fresh} computed`); }
}
const { sim, kind } = makeSimilarity(records, { dense });

if (flag('--pairs')) {
  console.log(JSON.stringify(topPairs(records, sim, Number(val('--pairs', 30))), null, 1));
  process.exit(0);
}

const issues = audit(records, { sim, simThreshold: Number(val('--sim', 0.75)), docThreshold: Number(val('--doc', 0.35)) });
if (json) console.log(JSON.stringify({ root, scanned: records.length, mode: kind, issues }, null, 2));
else {
  console.log(`similar-audit (${kind}) scanned ${records.length} files, ${issues.length} findings`);
  for (const i of issues) console.log(`[${i.type}] ${i.a}${i.b ? ' <-> ' + i.b : ''}${i.score ? ` (${i.score})` : ''}${i.detail ? ' ' + i.detail : ''}`);
}
