# dsh-docs-live

**Look up live library documentation without leaving your agent — from an allowlist, cached, capped and timeout-guarded.**

Docs Live is the one plugin in the pack that talks to the network, and it does so under strict rules: only allowlisted hosts, only `https`, redirects refused, 5-second timeout, 2MB response cap, and a 24-hour local cache.

- **No config, no API key.** Public registries only (npm, PyPI, crates.io) plus official docs sites.
- **Safe input.** `library` must be a plain package name — `evil.com/../../etc/passwd` is rejected before any URL is built.
- **Offline-friendly.** Repeated lookups hit `.dsh/docs-live-cache/`; real network failures produce a clear error instead of a crash.

## Install

```bash
dsh plugin --profile web add dsh-docs-live
```

## Allowlisted hosts

`registry.npmjs.org` · `pypi.org` · `raw.githubusercontent.com` · `developer.mozilla.org` · `react.dev` · `nodejs.org` · `docs.python.org` · `go.dev` · `doc.rust-lang.org` · `pkg.go.dev` · `crates.io` · `api.github.com`

## Tools

| Tool | Input | Output |
| --- | --- | --- |
| `docs_search` | `library`, `query`, `version?`, `max_sources?` | BM25-ranked top 3 sections with source URLs |
| `docs_get` | `library`, `topic`, `version?` | Best matching section text (up to 6000 chars) and its URL |
| `docs_version` | `project_path?` | Dependency versions from `package.json`, `requirements.txt`, `go.mod`, `Cargo.toml` |

Library aliases: `node`, `react`, `python`, `go`, `rust`, `mdn`. Anything else is treated as an npm package, falling back to PyPI, then crates.io.

## Commands

```
/docs react useEffect cleanup
/docs get demo-lib retry with backoff
/docs version
```

## Safety

- Only `https://` and allowlisted hosts; redirects disabled (`redirect: "error"`).
- Library names validated against `^@?[a-z0-9][a-z0-9._-]*(/[a-z0-9][a-z0-9._-]*)?$`; `..`, spaces, schemes and extra slashes rejected.
- 5s timeout via `AbortSignal.timeout`, 2MB response limit, 24h cache in `.dsh/docs-live-cache/`.
- Zero dependencies, no telemetry, no credentials.

If Docs Live saved you a tab switch, ⭐ [github.com/liuhange789/dsh-docs-live](https://github.com/liuhange789/dsh-docs-live)

MIT © liuhange