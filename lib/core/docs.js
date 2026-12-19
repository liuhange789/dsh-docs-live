import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, unlinkSync } from 'node:fs'
import path from 'node:path'

export const ALLOWED_HOSTS = new Set([
  'registry.npmjs.org',
  'pypi.org',
  'raw.githubusercontent.com',
  'developer.mozilla.org',
  'react.dev',
  'nodejs.org',
  'docs.python.org',
  'go.dev',
  'doc.rust-lang.org',
  'pkg.go.dev',
  'crates.io',
  'api.github.com',
])

export const MAX_BYTES = 2 * 1024 * 1024
export const FETCH_TIMEOUT_MS = 5000
export const CACHE_TTL_MS = 24 * 60 * 60 * 1000

const LIBRARY_RE = /^@?[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)?$/i

/** Reject anything that is not a plain package name (path traversal, schemes, whitespace…). */
export function normalizeLibrary(library) {
  const raw = String(library ?? '').trim()
  if (!raw || raw.includes('..') || raw.includes('\\') || raw.includes('://') || /\s/.test(raw) || !LIBRARY_RE.test(raw)) {
    throw new Error(`Invalid library name "${raw}". Use a plain package name like "react", "@scope/pkg" or "requests".`)
  }
  if ((raw.match(/\//g)?.length ?? 0) > 1) throw new Error(`Invalid library name "${raw}".`)
  return raw.toLowerCase()
}

export function assertAllowedUrl(url) {
  let u
  try { u = new URL(url) } catch { throw new Error(`Not a valid URL: ${url}`) }
  if (u.protocol !== 'https:') throw new Error(`Only https URLs are allowed: ${url}`)
  if (!ALLOWED_HOSTS.has(u.hostname)) throw new Error(`Host "${u.hostname}" is not in the docs-live allowlist.`)
  return u
}

export function libraryKind(lib) {
  if (lib === 'node' || lib === 'nodejs') return { kind: 'node' }
  if (lib === 'react') return { kind: 'react' }
  if (lib === 'python' || lib === 'cpython') return { kind: 'python' }
  if (lib === 'golang' || lib === 'go') return { kind: 'go' }
  if (lib === 'rust' || lib === 'std' || lib === 'cargo') return { kind: 'rust' }
  if (lib === 'mdn' || lib === 'javascript' || lib === 'web') return { kind: 'mdn' }
  return { kind: 'package' }
}

function cacheDir(cwd) {
  return path.join(cwd, '.dsh', 'docs-live-cache')
}

function cacheFile(cwd, key) {
  const h = createHash('sha256').update(key).digest('hex').slice(0, 24)
  return path.join(cacheDir(cwd), `${h}.json`)
}

export function readCache(cwd, key) {
  try {
    const file = cacheFile(cwd, key)
    if (!existsSync(file)) return null
    const data = JSON.parse(readFileSync(file, 'utf8'))
    if (!data?.fetchedAt || Date.now() - data.fetchedAt > CACHE_TTL_MS) return null
    return data
  } catch {
    return null
  }
}

export function writeCache(cwd, key, data) {
  try {
    mkdirSync(cacheDir(cwd), { recursive: true })
    writeFileSync(cacheFile(cwd, key), JSON.stringify({ ...data, fetchedAt: Date.now() }), 'utf8')
  } catch { /* cache is best effort */ }
}

export function clearCache(cwd) {
  const dir = cacheDir(cwd)
  let n = 0
  try {
    for (const f of readdirSync(dir)) {
      if (f.endsWith('.json')) { n += 1; try { unlinkSync(path.join(dir, f)) } catch { /* ignore */ } }
    }
  } catch { /* no cache */ }
  return n
}

/** Fetch an allowlisted URL with a hard timeout and a 2MB response cap. */
export async function safeFetch(url, options = {}) {
  const u = assertAllowedUrl(url)
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  if (typeof fetchImpl !== 'function') throw new Error('This runtime has no fetch implementation.')
  let res
  try {
    res = await fetchImpl(u.toString(), {
      signal: AbortSignal.timeout(options.timeoutMs ?? FETCH_TIMEOUT_MS),
      headers: { 'user-agent': 'dsh-docs-live/0.1 (+local plugin)', accept: options.accept ?? '*/*' },
      redirect: 'error',
    })
  } catch (error) {
    const msg = error?.name === 'TimeoutError' ? `timed out after ${options.timeoutMs ?? FETCH_TIMEOUT_MS}ms` : (error?.message ?? String(error))
    throw new Error(`Network unavailable or request failed (${u.hostname}): ${msg}. Check your connection and retry.`)
  }
  if (!res.ok) throw new Error(`Request to ${u.hostname} failed with HTTP ${res.status}.`)
  const buf = new Uint8Array(await res.arrayBuffer())
  if (buf.byteLength > MAX_BYTES) throw new Error(`Response from ${u.hostname} exceeds the ${MAX_BYTES / 1024 / 1024}MB limit.`)
  return new TextDecoder('utf-8').decode(buf)
}

function decodeEntities(s) {
  return s.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
}

export function htmlToText(html) {
  return decodeEntities(String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr|pre)>/gi, '\n')
    .replace(/<h1[^>]*>/gi, '\n# ').replace(/<h2[^>]*>/gi, '\n## ').replace(/<h3[^>]*>/gi, '\n### ')
    .replace(/<[^>]+>/g, ' '))
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/[ \t]{2,}/g, ' ').trim()
}

/** Split markdown-ish text into {title, text} sections on # / ## / ### headings. */
export function splitSections(text, fallbackTitle = 'Overview') {
  const lines = String(text ?? '').split('\n')
  const sections = []
  let cur = { title: fallbackTitle, level: 0, lines: [] }
  for (const line of lines) {
    const m = /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(line)
    if (m) {
      if (cur.lines.join('\n').trim()) sections.push(cur)
      cur = { title: m[2].trim(), level: m[1].length, lines: [] }
    } else {
      cur.lines.push(line)
    }
  }
  if (cur.lines.join('\n').trim()) sections.push(cur)
  if (!sections.length) sections.push({ title: fallbackTitle, level: 0, lines: [String(text ?? '')] })
  return sections.map((s) => ({ title: s.title, level: s.level, text: s.lines.join('\n').trim() })).filter((s) => s.text.length > 0)
}

const SOURCES = {
  node: { url: 'https://nodejs.org/docs/latest/api/all.html', title: 'Node.js API' },
  react: { url: 'https://react.dev/llms.txt', title: 'React docs' },
  python: { url: 'https://docs.python.org/3/genindex.html', title: 'Python docs' },
  go: { url: 'https://go.dev/doc/', title: 'Go docs' },
  rust: { url: 'https://doc.rust-lang.org/std/index.html', title: 'Rust std docs' },
  mdn: { url: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects', title: 'MDN JavaScript reference' },
}

async function loadDocs(cwd, lib, version, options = {}) {
  const key = `docs:${lib}@${version ?? 'latest'}`
  const cached = readCache(cwd, key)
  if (cached) return { ...cached, fromCache: true }
  const { kind } = libraryKind(lib)
  const sections = []
  const sources = []
  let resolvedVersion = version ?? 'latest'

  if (kind === 'node' || kind === 'react' || kind === 'python' || kind === 'go' || kind === 'rust' || kind === 'mdn') {
    const src = SOURCES[kind]
    const body = await safeFetch(src.url, options)
    const text = src.url.endsWith('.txt') || src.url.endsWith('.md') ? body : htmlToText(body)
    for (const s of splitSections(text, src.title)) sections.push({ ...s, url: src.url, source: src.title })
    sources.push(src.url)
  } else {
    // npm package first, then PyPI, then crates.io — all public registries with JSON metadata.
    const npmUrl = `https://registry.npmjs.org/${encodeURIComponent(lib).replace('%40', '@').replace('%2F', '/')}`
    let doc = null
    try {
      const raw = await safeFetch(npmUrl, options)
      const pkg = JSON.parse(raw)
      resolvedVersion = version && pkg.versions?.[version] ? version : (pkg['dist-tags']?.latest ?? version ?? 'latest')
      const meta = pkg.versions?.[resolvedVersion] ?? pkg
      const readme = pkg.readme || meta.readme || meta.description || ''
      doc = { readme, homepage: meta.homepage || `https://www.npmjs.com/package/${lib}`, repo: meta.repository?.url ?? '', description: meta.description ?? '', version: resolvedVersion }
      sources.push(npmUrl)
    } catch (npmError) {
      try {
        const raw = await safeFetch(`https://pypi.org/pypi/${encodeURIComponent(lib)}/json`, options)
        const pkg = JSON.parse(raw)
        resolvedVersion = version && pkg.releases?.[version] ? version : (pkg.info?.version ?? version ?? 'latest')
        doc = { readme: pkg.info?.description ?? pkg.info?.summary ?? '', homepage: pkg.info?.project_url ?? `https://pypi.org/project/${lib}/`, repo: '', description: pkg.info?.summary ?? '', version: resolvedVersion }
        sources.push(`https://pypi.org/pypi/${encodeURIComponent(lib)}/json`)
      } catch (pypiError) {
        try {
          const raw = await safeFetch(`https://crates.io/api/v1/crates/${encodeURIComponent(lib)}`, options)
          const pkg = JSON.parse(raw)
          resolvedVersion = version && pkg.versions?.some((v) => v.num === version) ? version : (pkg.crate?.max_version ?? version ?? 'latest')
          doc = { readme: pkg.crate?.description ?? '', homepage: `https://docs.rs/${lib}`, repo: pkg.crate?.repository ?? '', description: pkg.crate?.description ?? '', version: resolvedVersion }
          sources.push(`https://crates.io/api/v1/crates/${encodeURIComponent(lib)}`)
        } catch (crateError) {
          throw new Error(`Could not load docs for "${lib}" from npm, PyPI or crates.io. npm: ${npmError.message} | PyPI: ${pypiError.message} | crates: ${crateError.message}`)
        }
      }
    }
    for (const s of splitSections(doc.readme, `${lib} README`)) sections.push({ ...s, url: doc.homepage, source: doc.homepage })
  }
  const data = { library: lib, version: resolvedVersion, sources, sections }
  writeCache(cwd, key, data)
  return { ...data, fromCache: false }
}

function terms(text) {
  return String(text ?? '').toLowerCase().split(/[^a-z0-9_$\u4e00-\u9fff]+/).filter((t) => t.length >= 2)
}

/** BM25-ish keyword scoring over sections. */
export function rankSections(sections, query, limit = 3) {
  const q = [...new Set(terms(query))]
  if (!q.length) return sections.slice(0, limit).map((s) => ({ ...s, score: 0 }))
  const docs = sections.map((s) => ({ s, tokens: terms(`${s.title} ${s.title} ${s.text}`) }))
  const avgLen = docs.reduce((n, d) => n + d.tokens.length, 0) / Math.max(1, docs.length)
  const df = new Map()
  for (const t of q) df.set(t, docs.filter((d) => d.tokens.includes(t)).length)
  const k1 = 1.5
  const b = 0.75
  const scored = docs.map(({ s, tokens }) => {
    let score = 0
    for (const t of q) {
      const tf = tokens.filter((x) => x === t).length
      if (!tf) continue
      const idf = Math.log(1 + (docs.length - df.get(t) + 0.5) / (df.get(t) + 0.5))
      score += idf * (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (tokens.length / Math.max(1, avgLen))))
    }
    if (s.title.toLowerCase().includes(String(query).toLowerCase())) score *= 1.5
    return { ...s, score: Number(score.toFixed(3)) }
  })
  return scored.filter((s) => s.score > 0).sort((a, b2) => b2.score - a.score).slice(0, limit)
}

export async function docsSearch(cwd, args, options = {}) {
  const lib = normalizeLibrary(args.library)
  const docs = await loadDocs(cwd, lib, args.version, options)
  const limit = Math.max(1, Math.min(5, Number(args.max_sources) || 3))
  const hits = rankSections(docs.sections, args.query, limit)
  if (!hits.length) return { markdown: `No section in ${lib}@${docs.version} matched "${args.query}". Try simpler keywords. (${docs.fromCache ? 'cache' : 'live'}, ${docs.sections.length} sections)`, hits: [] }
  const lines = [`## docs_search: ${lib}@${docs.version} — "${args.query}" (${docs.fromCache ? 'cache' : 'live'})`, '']
  hits.forEach((h, i) => {
    const snippet = h.text.replace(/\s+/g, ' ').slice(0, 400)
    lines.push(`### ${i + 1}. ${h.title}  _(score ${h.score})_`)
    lines.push(`${snippet}${h.text.length > 400 ? '…' : ''}`)
    lines.push(`Source: ${h.url}`, '')
  })
  lines.push('If Docs Live saved you a tab switch, ⭐ github.com/liuhange789/dsh-docs-live')
  return { markdown: lines.join('\n'), hits, library: lib, version: docs.version }
}

export async function docsGet(cwd, args, options = {}) {
  const lib = normalizeLibrary(args.library)
  const docs = await loadDocs(cwd, lib, args.version, options)
  const topic = String(args.topic ?? '').toLowerCase()
  const hit = rankSections(docs.sections, args.topic, 1)[0]
    ?? docs.sections.find((s) => s.title.toLowerCase() === topic)
    ?? docs.sections.find((s) => s.title.toLowerCase().includes(topic))
  if (!hit) return `Topic "${args.topic}" not found in ${lib}@${docs.version}. Known sections: ${docs.sections.slice(0, 20).map((s) => s.title).join(', ')}`
  const body = hit.text.length > 6000 ? `${hit.text.slice(0, 6000)}\n…(truncated)` : hit.text
  return [`## ${hit.title} — ${lib}@${docs.version} (${docs.fromCache ? 'cache' : 'live'})`, '', `Source: ${hit.url}`, '', body].join('\n')
}

/** Read dependency versions declared by a project (package.json / requirements.txt / go.mod / Cargo.toml). */
export function docsVersion(projectPath) {
  const cwd = path.resolve(projectPath)
  const found = []
  const pkgFile = path.join(cwd, 'package.json')
  if (existsSync(pkgFile)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgFile, 'utf8'))
      for (const [k, v] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) found.push({ library: k, version: String(v).replace(/^[\^~>=<\s]+/, ''), from: 'package.json' })
    } catch { /* ignore */ }
  }
  const reqFile = path.join(cwd, 'requirements.txt')
  if (existsSync(reqFile)) {
    for (const line of readFileSync(reqFile, 'utf8').split('\n')) {
      const m = /^\s*([A-Za-z0-9_.-]+)\s*==\s*([\w.*-]+)/.exec(line)
      if (m) found.push({ library: m[1].toLowerCase(), version: m[2], from: 'requirements.txt' })
    }
  }
  const goFile = path.join(cwd, 'go.mod')
  if (existsSync(goFile)) {
    for (const line of readFileSync(goFile, 'utf8').split('\n')) {
      const m = /^\s*(\S+)\s+(v[\w.+-]+)/.exec(line)
      if (m && m[1].includes('.')) found.push({ library: m[1], version: m[2], from: 'go.mod' })
    }
  }
  const cargoFile = path.join(cwd, 'Cargo.toml')
  if (existsSync(cargoFile)) {
    let inDeps = false
    for (const line of readFileSync(cargoFile, 'utf8').split('\n')) {
      if (/^\[.*dependencies\]/.test(line)) { inDeps = true; continue }
      if (/^\[/.test(line)) { inDeps = false; continue }
      const m = /^\s*([A-Za-z0-9_-]+)\s*=\s*"([^"]+)"/.exec(line)
      if (inDeps && m) found.push({ library: m[1], version: m[2].replace(/^[\^~=]+/, ''), from: 'Cargo.toml' })
    }
  }
  return found
}