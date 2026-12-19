import path from 'node:path'
import { createLogger, registerCommand, registerTool, workspacePath } from './kit/host.js'
import { docsGet, docsSearch, docsVersion } from './core/docs.js'

export const name = 'dsh-docs-live'
export const inject = ['tools', 'commands']

const cwdOf = (exec) => exec?.agent?.workspace?.path ?? exec?.agent?.cwd ?? exec?.cwd ?? process.cwd()

function formatVersions(list) {
  if (!list.length) return 'No dependency manifests found (package.json, requirements.txt, go.mod, Cargo.toml) in this project.'
  const lines = ['## docs_version — project dependencies', '', '| library | version | from |', '| --- | --- | --- |']
  for (const d of list.slice(0, 200)) lines.push(`| ${d.library} | ${d.version} | ${d.from} |`)
  return lines.join('\n')
}

export function apply(ctx) {
  const log = createLogger(ctx, name)
  const disposers = []

  disposers.push(
    registerTool(ctx, {
      name: 'docs_search',
      description:
        'Search live library documentation from an allowlisted set of hosts (npm, PyPI, crates.io, nodejs.org, react.dev, docs.python.org, go.dev, doc.rust-lang.org, pkg.go.dev, MDN, api.github.com). Keyword/BM25 ranking returns the top 3 sections, cached for 24h in .dsh/docs-live-cache/. 5s timeout, 2MB response cap.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['library', 'query'],
        properties: {
          library: { type: 'string', description: 'Package name (react, requests, @scope/pkg) or one of: node, react, python, go, rust, mdn' },
          query: { type: 'string', description: 'What you are looking for, e.g. "useEffect cleanup"' },
          version: { type: 'string', description: 'Optional version' },
          max_sources: { type: 'number', description: 'Number of sections to return, 1-5 (default 3)' },
        },
      },
      async execute(args, exec) {
        const cwd = cwdOf(exec)
        const res = await docsSearch(cwd, args)
        log.info(`docs_search: ${res.library}@${res.version} → ${res.hits.length} hit(s)`)
        return res.markdown
      },
    }),
  )

  disposers.push(
    registerTool(ctx, {
      name: 'docs_get',
      description:
        'Read the best matching documentation section for a library topic (from the same allowlisted sources, 24h cache). Returns the section text with its source URL.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['library', 'topic'],
        properties: {
          library: { type: 'string', description: 'Package name or alias: node, react, python, go, rust, mdn' },
          topic: { type: 'string', description: 'Section or topic name, e.g. "useEffect"' },
          version: { type: 'string', description: 'Optional version' },
        },
      },
      async execute(args, exec) {
        return docsGet(cwdOf(exec), args)
      },
    }),
  )

  disposers.push(
    registerTool(ctx, {
      name: 'docs_version',
      description: 'List dependency versions declared by the project (package.json, requirements.txt, go.mod, Cargo.toml). Read-only, offline.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          project_path: { type: 'string', description: 'Project directory (default: current workspace)' },
        },
      },
      async execute(args, exec) {
        const cwd = cwdOf(exec)
        return formatVersions(docsVersion(args.project_path ? path.resolve(cwd, args.project_path) : cwd))
      },
    }),
  )

  disposers.push(
    registerCommand(ctx, {
      name: 'docs',
      description: 'Look up live docs. /docs <library> <query…> | /docs get <library> <topic…> | /docs version',
      input: '<library> <query…> | get <library> <topic…> | version',
      handler: async (raw, invocation) => {
        const cwd = workspacePath(invocation)
        const parts = String(raw ?? '').trim().split(/\s+/).filter(Boolean)
        if (!parts.length) throw new Error('Usage: /docs <library> <query>  |  /docs get <library> <topic>  |  /docs version')
        if (parts[0] === 'version') return formatVersions(docsVersion(cwd))
        if (parts[0] === 'get') {
          if (parts.length < 3) throw new Error('Usage: /docs get <library> <topic>')
          return docsGet(cwd, { library: parts[1], topic: parts.slice(2).join(' ') })
        }
        if (parts.length < 2) throw new Error('Usage: /docs <library> <query>')
        const res = await docsSearch(cwd, { library: parts[0], query: parts.slice(1).join(' ') })
        return res.markdown
      },
    }),
  )

  return () => {
    for (const dispose of disposers) {
      try { dispose?.() } catch { /* best effort */ }
    }
  }
}