import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { existsSync, readdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply, name, inject } from '../src/index.js'
import { ALLOWED_HOSTS, assertAllowedUrl, docsGet, docsSearch, docsVersion, normalizeLibrary, safeFetch } from '../src/core/docs.js'

function mockCtx() {
  const tools = new Map()
  const commands = new Map()
  return {
    tools, commands,
    ctx: {
      log() {},
      tools: { register: (d) => { tools.set(d.name, d); return () => tools.delete(d.name) } },
      commands: { register: (d) => { commands.set(d.name, d); return () => commands.delete(d.name) } },
    },
  }
}

test('plugin contract: 3 tools + 1 command', () => {
  const { ctx, tools, commands } = mockCtx()
  const dispose = apply(ctx)
  assert.equal(name, 'dsh-docs-live')
  assert.deepEqual([...inject].sort(), ['commands', 'tools'])
  assert.deepEqual([...tools.keys()].sort(), ['docs_get', 'docs_search', 'docs_version'])
  assert.deepEqual([...commands.keys()], ['docs'])
  dispose()
  assert.equal(tools.size, 0)
})

test('library name validation rejects traversal and URLs', () => {
  assert.equal(normalizeLibrary('React'), 'react')
  assert.equal(normalizeLibrary('@scope/pkg'), '@scope/pkg')
  for (const bad of ['evil.com/../../etc/passwd', '../etc/passwd', 'https://evil.com/x', 'a/b/c', 'react hooks', '']) {
    assert.throws(() => normalizeLibrary(bad), /Invalid library name/)
  }
})

test('allowlist: only https and listed hosts; nothing else', () => {
  assert.ok(ALLOWED_HOSTS.has('registry.npmjs.org') && ALLOWED_HOSTS.has('developer.mozilla.org') && ALLOWED_HOSTS.size === 12)
  assert.equal(assertAllowedUrl('https://registry.npmjs.org/react').hostname, 'registry.npmjs.org')
  assert.throws(() => assertAllowedUrl('http://registry.npmjs.org/react'), /Only https/)
  assert.throws(() => assertAllowedUrl('https://evil.com/react'), /allowlist/)
  assert.throws(() => assertAllowedUrl('https://registry.npmjs.org.evil.com/x'), /allowlist/)
})

const PACKUMENT = JSON.stringify({
  name: 'demo-lib',
  'dist-tags': { latest: '2.1.0' },
  readme: [
    '# demo-lib',
    '## Installation',
    'Run npm install demo-lib.',
    '## useEffect cleanup',
    'Return a cleanup function from useEffect to avoid leaks.',
    '## Retry with backoff',
    'Use retryWithBackoff(fn, { attempts: 3 }) for transient failures.',
  ].join('\n'),
  versions: { '2.1.0': { homepage: 'https://example.invalid/demo-lib' } },
})

function mockFetch(calls) {
  return async (url) => {
    calls.push(url)
    if (url === 'https://registry.npmjs.org/demo-lib') {
      return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(PACKUMENT).buffer }
    }
    return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) }
  }
}

test('docs_search: ranks sections, writes 24h cache, second call hits cache; docs_get returns a section', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-docs-live-'))
  try {
    const calls = []
    const fetchImpl = mockFetch(calls)
    const res = await docsSearch(dir, { library: 'demo-lib', query: 'useEffect cleanup', max_sources: 3 }, { fetchImpl })
    assert.equal(res.version, '2.1.0')
    assert.ok(res.hits.length >= 1)
    assert.equal(res.hits[0].title, 'useEffect cleanup')
    assert.ok(res.hits.length <= 3)
    assert.match(res.markdown, /cleanup function/)
    assert.deepEqual(calls, ['https://registry.npmjs.org/demo-lib'])
    assert.ok(existsSync(path.join(dir, '.dsh', 'docs-live-cache')))
    assert.equal(readdirSync(path.join(dir, '.dsh', 'docs-live-cache')).length, 1)

    const again = await docsSearch(dir, { library: 'demo-lib', query: 'useEffect cleanup' }, { fetchImpl })
    assert.equal(calls.length, 1, 'second search must be served from cache')
    assert.match(again.markdown, /cache/)

    const get = await docsGet(dir, { library: 'demo-lib', topic: 'retry with backoff' }, { fetchImpl })
    assert.match(get, /Retry with backoff/)
    assert.match(get, /retryWithBackoff/)
    const offline = await docsGet(dir, { library: 'demo-lib', topic: 'x' }, { fetchImpl: async () => { throw new Error('boom') } })
    assert.equal(typeof offline, 'string') // served from cache even without network
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('offline: clear error, no crash, and >2MB responses are rejected', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-docs-live-'))
  try {
    const offlineFetch = async () => { throw new TypeError('network down') }
    await assert.rejects(() => docsSearch(dir, { library: 'demo-lib', query: 'x' }, { fetchImpl: offlineFetch }), /Network unavailable or request failed/)
    const hugeFetch = async () => ({ ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode('x'.repeat(2 * 1024 * 1024 + 10)).buffer })
    await assert.rejects(() => safeFetch('https://registry.npmjs.org/demo-lib', { fetchImpl: hugeFetch }), /exceeds the 2MB limit/)
    await assert.rejects(() => safeFetch('https://evil.com/x'), /allowlist/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('docs_version reads package.json and requirements.txt', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-docs-live-'))
  try {
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'p', dependencies: { react: '^18.2.0' }, devDependencies: { vitest: '~1.6.0' } }))
    await writeFile(path.join(dir, 'requirements.txt'), 'requests==2.31.0\nflask>=3\n')
    const list = docsVersion(dir)
    assert.deepEqual(list.find((d) => d.library === 'react'), { library: 'react', version: '18.2.0', from: 'package.json' })
    assert.equal(list.find((d) => d.library === 'vitest').version, '1.6.0')
    assert.equal(list.find((d) => d.library === 'requests').version, '2.31.0')
    assert.ok(!list.some((d) => d.library === 'flask'), 'unpinned specs are skipped')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})