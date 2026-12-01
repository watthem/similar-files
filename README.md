# @watthem/similar-files

TF-IDF similarity search for codebase files. Index a workspace and find related files using cosine similarity.

Powered by [@watthem/quarrel](https://github.com/watthem/quarrel).

## Installation

```bash
npm install -g @watthem/similar-files
```

## Quick Start

```bash
# Index current directory
similar-index

# Find files similar to a specific file
similar-find README.md

# Find files similar to text
similar-find --text "authentication middleware"
```

## Commands

### `similar-index`

Build a TF-IDF index for workspace files.

```bash
similar-index [options]

Options:
  --root, -r <path>    Workspace root directory (default: current directory)
  --index, -i <path>   Custom index directory (default: <root>/.similar-files)
  --help, -h           Show help
```

Examples:

```bash
similar-index                               # Index current directory
similar-index --root /path/to/project       # Index specific directory
similar-index -r . -i ~/.my-indexes/proj    # Custom index location
```

### `similar-find`

Find related files using the pre-built index.

```bash
similar-find <file-path>        Find files similar to a file
similar-find --text "query"     Find files similar to text

Options:
  --text, -t <text>     Search using text instead of a file
  --top, -n <count>     Number of results (default: 10)
  --threshold <value>   Minimum similarity score (default: 0.1)
  --index, -i <path>    Custom index directory
  --json                Output as JSON
  --help, -h            Show help
```

Examples:

```bash
similar-find README.md
similar-find --text "data validation schema"
similar-find --top 5 --threshold 0.2 docs/architecture.md
similar-find -i ~/.my-indexes/proj src/main.ts
```

## `similar-audit`: check before you write, audit what exists

Read-only, no index step, zero extra dependencies. Vectors come from `@watthem/quarrel`.

```bash
similar-audit --query "append a row to the dispatch queue" --code   # closest existing scripts
similar-audit --audit [--json]                                      # findings, warn-only (exit 0)
similar-audit --pairs 30                                            # top code pairs, for calibrating --sim
```

Findings:

| Type | Meaning |
|---|---|
| `EXACT_COPY` | byte-identical code files, one finding per group |
| `SIMILAR_CODE` | code files whose names, comments, exports and flags match (`--sim`, default 0.75) |
| `STEM_COLLISION` | same name, same folder, different language (`export.sh` and `export.ts`); `index`, `main`, `lib` and similar convention names are exempt |
| `BASH_LONG` | shell scripts over 25 code lines (blank and comment lines not counted) |
| `DOC_PARROTS_CODE` | a doc beside code of the same name whose prose is mostly the code's own wording (`--doc`, default 0.35) |

Notes: dot-folders are scanned (skip list in `audit-lib.mjs`), `archives/` folders are skipped unless `--include-archives`, wikilinks are stripped before vectors are built, `*.config.*` files and minified bundles are ignored. `--semantic` uses `@huggingface/transformers` or `@xenova/transformers` if installed (it downloads a model on first use) and caches embeddings by content hash. Scores measure shared vocabulary and purpose, not copied lines: treat `SIMILAR_CODE` as "look at these two", not "delete one".

## File Types Indexed

- `.md` - Markdown documentation
- `.ts`, `.tsx` - TypeScript
- `.js`, `.jsx` - JavaScript
- `.py` - Python
- `.rs` - Rust
- `.go` - Go

## Excluded Directories

`node_modules`, `venv`, `.venv`, `target`, `.git`, `dist`, `build`, `__pycache__`, `.pnpm-store`, `.netlify`, `archives`, `.next`, `.cache`, `coverage`

## Example Output

```
Similar files to: src/auth/middleware.ts
Workspace: /home/user/myproject

1. src/auth/session.ts (0.72)
   "Session management utilities"
2. docs/authentication.md (0.68)
   "Authentication Guide"
3. tests/auth.test.ts (0.54)
4. src/middleware/index.ts (0.41)
```

## How It Works

1. **Indexing**: Scans workspace for supported file types, builds TF-IDF vectors using feature hashing
2. **Search**: Vectorizes query (file or text), calculates cosine similarity against indexed documents
3. **Results**: Returns files sorted by similarity score above threshold

The index is stored in `.similar-files/index.json` within the workspace root.

## Use Cases

- **Explore unfamiliar code**: Find related implementations across a codebase
- **Find duplicate docs**: Locate overlapping documentation
- **Narrow search scope**: Query similar files before grepping
- **Understand context**: Discover files that discuss similar concepts

## License

MIT
