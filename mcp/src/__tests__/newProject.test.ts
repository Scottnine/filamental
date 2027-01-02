// create_project: the server asks, the app makes it. The app's half is tested in
// src-tauri/src/cmd/vault.rs and src/__tests__/utils/startPortal.test.ts.

import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { requestProject } from '../newProject.js'
import { createServer } from '../server.js'

const made: string[] = []
after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })))

function config(app: string | null = 'C:/Apps/filamental.exe') {
  const dir = mkdtempSync(join(tmpdir(), 'filamental-new-project-'))
  made.push(dir)
  if (app) writeFileSync(join(dir, 'app-path'), app)
  writeFileSync(join(dir, 'active-vault'), 'C:/old')
  return { dir, request: join(dir, 'new-project.json') }
}

test('leaves the name for the app, opens it and returns the project it made', async () => {
  const { dir, request } = config()
  let asked: any
  const open = (app: string) => {
    assert.equal(app, 'C:/Apps/filamental.exe')
    asked = JSON.parse(readFileSync(request, 'utf-8'))
    rmSync(request)
    setTimeout(() => writeFileSync(join(dir, 'active-vault'), 'C:/Docs/Filamental/Stoics Space'), 300)
  }
  assert.equal(await requestProject(' Stoics Space ', { configDir: dir, open, waitMs: 5000 }), 'C:/Docs/Filamental/Stoics Space')
  assert.equal(asked.name, 'Stoics Space')
  assert.ok(Math.abs(asked.at - Date.now() / 1000) < 5)
})

test('a project the user opens while the request still waits is not mistaken for the new one', async () => {
  const { dir, request } = config()
  const open = () => writeFileSync(join(dir, 'active-vault'), 'C:/another')
  await assert.rejects(requestProject('Stoics', { configDir: dir, open, waitMs: 700 }), /did not answer/)
  assert.ok(!existsSync(request), 'a request nobody took is cleared away')
})

test('an app too old to answer is said at once, and nothing is asked of it', async () => {
  const { dir, request } = config(null)
  let opened = false
  await assert.rejects(requestProject('Stoics', { configDir: dir, open: () => { opened = true } }), /needs Filamental 0\.5\.28/)
  assert.ok(!opened && !existsSync(request))
  await assert.rejects(requestProject('  ', { configDir: dir }), /1 to 80/)
})

test('the tool works with no project open', async () => {
  const [near, far] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'test', version: '1' })
  const none = () => { throw new Error('No project is open') }
  await Promise.all([createServer(none, none, () => null, async (name) => ({ name, path: 'C:/x' })).connect(far), client.connect(near)])
  const result = await client.callTool({ name: 'create_project', arguments: { name: 'Stoics' } }) as any
  assert.deepEqual(JSON.parse(result.content[0].text), { name: 'Stoics', path: 'C:/x' })
  await client.close()
})
