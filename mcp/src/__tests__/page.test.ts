// The Publisher tools: read_page, format_page, add_picture, set_project_style.
//
// That a formatted page opens in the app exactly as asked is held by the app's
// own suite (src/__tests__/blocknote/mcpPage.test.ts), which has the app's reader.
// This is the rest: what is written where, what is refused, what is left alone.

import { test, describe, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createServer, parseMarkdownFile, toolAddPicture, toolFormatPage, toolReadPage, toolUpdateNode, TOOLS } from '../server.js'
import { setProjectStyle } from '../page.js'
import { readReferenceDoc } from '../server.js'

const made: string[] = []
after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })))

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const BODY = '# Plan\n\nFirst words.\n\n[[Harbour]]\n\n---\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n- item\n'

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'filamental-mcp-page-'))
  made.push(dir)
  mkdirSync(join(dir, '.filamental'))
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE entities (
      id TEXT PRIMARY KEY, file_path TEXT NOT NULL, name TEXT NOT NULL,
      entity_type TEXT NOT NULL, status TEXT NOT NULL, version INTEGER NOT NULL,
      modified TEXT NOT NULL, file_mtime_secs INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL
    );
    CREATE TABLE relationships (
      edge_id TEXT PRIMARY KEY, source_id TEXT NOT NULL, target_id TEXT NOT NULL,
      rel_type TEXT NOT NULL, direction TEXT NOT NULL, label TEXT,
      influence TEXT, edge_order INTEGER, properties_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE VIRTUAL TABLE entities_fts USING fts5 (
      entity_id UNINDEXED, name, body, properties_text, tokenize = 'unicode61'
    );
  `)
  const add = (id: string, name: string, body: string, extra = '') => {
    const file = join(dir, `${name}.md`)
    writeFileSync(file, `---\nid: ${id}\nname: ${name}\ntype: idea\nstatus: active\n${extra}---\n\n${body}`, 'utf-8')
    db.prepare(
      `INSERT INTO entities (id, file_path, name, entity_type, status, version, modified, data_json)
       VALUES (?, ?, ?, 'idea', 'active', 1, '2026-01-01', ?)`,
    ).run(id, file, name, JSON.stringify({ id, name, type: 'idea', status: 'active', version: 1, properties: {}, relationships: [] }))
    return file
  }
  const file = add('p1', 'Plan', BODY)
  add('h1', 'Harbour', 'Boats.\n')
  const read = () => toolReadPage(db, dir, { id: 'p1' }) as any
  const format = (args: Record<string, unknown>) => toolFormatPage(db, dir, { id: 'p1', version: read().version, ...args }) as any
  const indexed = (id: string) => JSON.parse((db.prepare('SELECT data_json FROM entities WHERE id = ?').get(id) as { data_json: string }).data_json)
  return { dir, db, file, add, read, format, indexed, layout: join(dir, '.filamental', 'layouts', 'p1.json') }
}

describe('read_page and format_page', () => {
  test('numbers the blocks and says what each is', () => {
    const { read } = project()
    assert.deepEqual(read().blocks.map((b: any) => [b.n, b.kind]), [
      [1, 'heading'], [2, 'paragraph'], [3, 'paragraph'], [4, 'divider'], [5, 'table'], [6, 'bullet'],
    ])
    assert.equal(read().blocks[2].can_be_card, true)
    assert.equal(read().cover, null)
  })

  test('changes only the blocks named, and never the words', () => {
    const { file, format, read } = project()
    const words = readFileSync(file, 'utf-8')
    format({ blocks: [{ n: 2, background: 'blue' }, { n: 3, card: 'wide' }, { n: 5, cells: [{ row: 1, background: 'gray' }] }] })
    format({ blocks: [{ n: 4, divider: 'squiggle' }] })
    const [, second, third, rule, table] = read().blocks
    assert.equal(second.background, 'blue')
    assert.equal(third.card, 'wide')
    assert.equal(rule.divider, 'squiggle')
    assert.equal(table.cells.length, 2)
    assert.equal(readFileSync(file, 'utf-8'), words)
  })

  test('null clears a setting, and start_over clears them all', () => {
    const { format } = project()
    format({ blocks: [{ n: 1, align: 'center' }, { n: 2, background: 'pink', align: 'right' }, { n: 3, card: 'tile' }] })
    const cleared = format({ blocks: [{ n: 2, background: null }, { n: 3, card: null }] }).blocks
    assert.equal(cleared[1].background, undefined)
    assert.equal(cleared[1].align, 'right')
    assert.equal(cleared[2].card, undefined)
    assert.equal(format({ start_over: true }).blocks[0].align, undefined)
  })

  test('a look stays with its words when the words around it change', () => {
    const { db, dir, format, read } = project()
    format({ blocks: [{ n: 2, background: 'green' }] })
    toolUpdateNode(db, dir, { id: 'p1', notes: `A new start.\n\n${BODY}` })
    assert.equal(read().blocks.find((b: any) => b.background === 'green').text, 'First words.')
  })

  test('refuses numbers read before the words changed', () => {
    const { db, dir, read, layout } = project()
    const { version } = read()
    toolUpdateNode(db, dir, { id: 'p1', notes: `New.\n\n${BODY}` })
    assert.throws(() => toolFormatPage(db, dir, { id: 'p1', version, blocks: [{ n: 1, background: 'blue' }] }), /read_page again/)
    assert.equal(existsSync(layout), false)
  })

  test('refuses what a block has not got, and writes nothing', () => {
    const { format, layout } = project()
    assert.throws(() => format({ blocks: [{ n: 4, background: 'blue' }] }), /divider, which has no background/)
    assert.throws(() => format({ blocks: [{ n: 2, card: 'tile' }] }), /can't be a card/)
    assert.throws(() => format({ blocks: [{ n: 2, background: '#ff0000' }] }), /must be one of/)
    assert.throws(() => format({ blocks: [{ n: 99, align: 'left' }] }), /no block 99/)
    assert.throws(() => format({ blocks: [{ n: 5, cells: [{ row: 9, background: 'blue' }] }] }), /no row 9/)
    assert.throws(() => format({ columns: [{ from: 5, columns: [{ blocks: 1 }, { blocks: 4 }] }] }), /past the end/)
    assert.equal(existsSync(layout), false)
  })

  test('leaves a look it cannot read alone', () => {
    const { dir, format, layout } = project()
    mkdirSync(join(dir, '.filamental', 'layouts'))
    writeFileSync(layout, '{"version":2,"blocks":[]}')
    assert.throws(() => format({ blocks: [{ n: 2, background: 'blue' }] }), /older Filamental/)
    assert.equal(readFileSync(layout, 'utf-8'), '{"version":2,"blocks":[]}')
  })
})

describe('add_picture', () => {
  test('copies a picture in and gives the line for it', () => {
    const { dir, db } = project()
    const from = join(dir, 'My photo (1).PNG')
    writeFileSync(from, PNG)
    const one = toolAddPicture(db, dir, { id: 'p1', path: from, alt: 'The [old] pier' }) as any
    const two = toolAddPicture(db, dir, { id: 'p1', path: from }) as any
    assert.equal(one.markdown, '![The old pier](.filamental/assets/p1/My-photo-1.png)')
    assert.notEqual(one.file, two.file)
    assert.deepEqual(readFileSync(join(dir, one.file)), PNG)
  })

  test('refuses what is not a picture on this computer', () => {
    const { dir, db } = project()
    const fake = join(dir, 'notes.png')
    writeFileSync(fake, 'secret words')
    const add = (path: string) => () => toolAddPicture(db, dir, { id: 'p1', path })
    assert.throws(add(fake), /not a picture/)
    assert.throws(add('https://example.com/a.png'), /whole path/)
    assert.throws(add('a.png'), /whole path/)
    // Looking at another computer's folder signs in to it, so these are refused unseen.
    assert.throws(add('\\\\server\\share\\a.png'), /whole path/)
    assert.throws(add('//server/share/a.png'), /whole path/)
    // A film starts as an AVIF does.
    const film = join(dir, 'film.mp4')
    writeFileSync(film, Buffer.concat([Buffer.from([0, 0, 0, 32]), Buffer.from('ftypisom\0\0\x02\0isomiso2avc1mp41')]))
    assert.throws(add(film), /not a picture/)
    assert.throws(add(join(dir, 'none.png')), /no file/)
    assert.equal(existsSync(join(dir, '.filamental', 'assets', 'p1', 'notes.png')), false)
  })

  test('takes an AVIF, whichever way it names itself', () => {
    const { dir, db } = project()
    for (const [name, box] of [['one', 'ftypavif\0\0\0\0avifmif1'], ['two', 'ftypmif1\0\0\0\0mif1avifmiaf']]) {
      const from = join(dir, `${name}.avif`)
      writeFileSync(from, Buffer.concat([Buffer.from([0, 0, 0, 28]), Buffer.from(box)]))
      assert.match((toolAddPicture(db, dir, { id: 'p1', path: from }) as any).file, new RegExp(`${name}\\.avif$`))
    }
  })

  test('a cover is in the note and the index, and the last one is kept', () => {
    const { dir, db, file, indexed, format, read } = project()
    const from = join(dir, 'c.png')
    writeFileSync(from, PNG)
    toolAddPicture(db, dir, { id: 'p1', path: from, as: 'cover', cover_position: 20 })
    toolAddPicture(db, dir, { id: 'p1', path: from, as: 'cover' })
    assert.equal(parseMarkdownFile(file).node.cover_image, '.filamental/assets/p1/cover-alt.png')
    assert.equal(existsSync(join(dir, '.filamental/assets/p1/cover.png')), true)
    assert.equal(format({ cover_position: 80 }).cover.position, 80)
    assert.equal(indexed('p1').cover_image, '.filamental/assets/p1/cover-alt.png')
    assert.equal(indexed('p1').cover_position_y, 80)
    assert.equal(format({ remove_cover: true }).cover, null)
    assert.equal(parseMarkdownFile(file).body.trim(), BODY.trim())
    assert.equal(/cover/.test(readFileSync(file, 'utf-8')), false)
    assert.equal(read().cover, null)
  })

  // The index held no cover after any edit by this server, so the app could lose sight of it.
  test('a cover survives an edit of the words', () => {
    const { dir, db, add, indexed } = project()
    const file = add('c1', 'Covered', 'Words.\n', 'cover_image: .filamental/assets/c1/cover.jpg\ncover_position_y: 30\n')
    toolUpdateNode(db, dir, { id: 'c1', notes: 'Other words.' })
    assert.equal(parseMarkdownFile(file).node.cover_position_y, 30)
    assert.equal(indexed('c1').cover_image, '.filamental/assets/c1/cover.jpg')
  })
})

describe('set_project_style', () => {
  test('changes what it is given and keeps every other setting of the project', () => {
    const { dir, read } = project()
    const world = join(dir, '.filamental', 'world.json')
    writeFileSync(world, JSON.stringify({ vault: { name: 'X' }, doc_style: { font: 'Inter', colors: { body: '#111111', vignette: 40 } } }))
    setProjectStyle(dir, { title_font: 'Cardo', text_size: 'large', links: '#AA0000', backdrop: { from: '#000000', to: '#222222' } })
    const saved = JSON.parse(readFileSync(world, 'utf-8'))
    assert.deepEqual(saved.vault, { name: 'X' })
    assert.deepEqual(saved.doc_style, {
      font: 'Inter', title_font: 'Cardo', font_size: 19,
      colors: { body: '#111111', vignette: 40, link: '#aa0000', canvas: { type: 'gradient', angle: 180, from: '#000000', to: '#222222' } },
    })
    assert.equal(read().project_style.text_size, 'large')
    setProjectStyle(dir, { links: null })
    assert.equal(read().project_style.links, undefined)
  })

  test('refuses what it does not know, and writes nothing', () => {
    const { dir } = project()
    for (const args of [{ font: 'Comic Sans' }, { paper: 'red' }, { paper_opacity: 140 }, { colour: '#000000' }, {}]) {
      assert.throws(() => setProjectStyle(dir, args))
    }
    assert.equal(existsSync(join(dir, '.filamental', 'world.json')), false)
  })
})

test('no tool offers to share or publish, and none says "vault"', () => {
  const pages = TOOLS.filter((t) => ['read_page', 'format_page', 'add_picture', 'set_project_style'].includes(t.name))
  assert.equal(pages.length, 4)
  assert.equal(/vault/i.test(JSON.stringify(pages)), false)
  assert.match(pages[1].description, /always done by the user/)
})

test('a page made start to finish, over the connection an AI app uses', async () => {
  const { dir, db, file } = project()
  writeFileSync(join(dir, 'pier.png'), PNG)
  const [near, far] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'test', version: '1' })
  await Promise.all([createServer(() => db, () => dir, () => null).connect(far), client.connect(near)])
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args }) as any
    assert.ok(!result.isError, result.content[0].text)
    return JSON.parse(result.content[0].text)
  }

  const { markdown } = await call('add_picture', { id: 'p1', path: join(dir, 'pier.png'), alt: 'The pier' })
  await call('add_picture', { id: 'p1', path: join(dir, 'pier.png'), as: 'cover' })
  await call('update_node', { id: 'p1', notes: ['# Harbour plan', markdown, 'Why now.', '[[Harbour]]'].join('\n\n') })
  await call('set_project_style', { title_font: 'Cardo' })
  const { version, blocks } = await call('read_page', { id: 'p1' })
  assert.deepEqual(blocks.map((b: any) => b.kind), ['heading', 'picture', 'paragraph', 'paragraph'])
  const page = await call('format_page', {
    id: 'p1', version,
    blocks: [{ n: 2, width: 420, align: 'center', caption: 'At dawn' }, { n: 3, background: 'yellow' }, { n: 4, card: 'wide' }],
  })
  assert.deepEqual(page.blocks[1], { n: 2, kind: 'picture', file: '.filamental/assets/p1/pier.png', name: 'The pier', align: 'center', width: 420, caption: 'At dawn' })
  assert.equal(page.blocks[3].card, 'wide')
  assert.equal(page.cover.file, '.filamental/assets/p1/cover.png')
  assert.deepEqual(page.project_style, { title_font: 'Cardo' })
  assert.equal(parseMarkdownFile(file).node.cover_image, '.filamental/assets/p1/cover.png')
  await client.close()
})

test('a table keeps its cell colours when update_node rewords a cell', () => {
  const { db, dir, read, format } = project()
  const at = read().blocks.find((b: any) => b.kind === 'table').n
  format({ blocks: [{ n: at, cells: [{ row: 1, background: 'blue' }] }] })
  toolUpdateNode(db, dir, { id: 'p1', notes: BODY.replace('| 1 | 2 |', '| 1 | two |') })
  assert.deepEqual(read().blocks.find((b: any) => b.kind === 'table').cells, [
    { row: 1, column: 1, background: 'blue' }, { row: 1, column: 2, background: 'blue' },
  ])
})

test('a chart, a diagram and an equation are called what they are', () => {
  const { db, dir, read } = project()
  const fence = (language: string, code: string) => '```' + language + '\n' + code + '\n```'
  toolUpdateNode(db, dir, { id: 'p1', notes: [fence('chart', 'type: bar'), fence('mermaid', 'graph TD'), fence('js', 'let a')].join('\n\n') })
  assert.deepEqual(read().blocks.map((b: any) => b.kind), ['chart', 'diagram', 'code'])
})

test('set_project_style says when words will be hard to read, and only then', () => {
  const { dir } = project()
  assert.equal(setProjectStyle(dir, { paper: '#fffdf6', text: '#222222', title: '#222222', backdrop: '#e8e4d8' })['warnings'], undefined)
  const { warnings } = setProjectStyle(dir, { backdrop: '#101418' }) as { warnings: string[] }
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /^A card/)
})

test('the guides are found in whichever folder help keeps them', () => {
  const { dir } = project()
  mkdirSync(join(dir, 'help', '.filamental'), { recursive: true })
  mkdirSync(join(dir, 'help', '6. AI'))
  writeFileSync(join(dir, 'help', '.filamental', 'guide.md'), 'An old copy', 'utf-8')
  writeFileSync(join(dir, 'help', '6. AI', 'guide.md'), '---\nname: x\n---\n\nThe guide', 'utf-8')
  assert.equal((readReferenceDoc('guide.md', 'guide', join(dir, 'help')) as any).content, 'The guide')
  assert.match((readReferenceDoc('gone.md', 'guide', join(dir, 'help')) as any).error, /is not available/)
})
