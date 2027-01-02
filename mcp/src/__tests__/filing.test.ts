// Categories are folders: this server files its own notes, renames files and links as the
// app does, and cleans up after a delete, so the app never has to second-guess a write.

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'

import {
  parseMarkdownFile, toolCreateEdge, toolCreateNode, toolDefineConnectorTypes, toolDefineEntityTypes, toolDefineProperties,
  toolDeleteNode, toolGetConnections, toolGetNode, toolGetVaultInfo, toolUpdateNode,
} from '../server.js'
import { categoryDir, classificationKey, folderName } from '../filing.js'

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'filamental-mcp-filing-'))
  mkdirSync(join(dir, '.filamental'))
  writeFileSync(join(dir, '.filamental', 'entity_types.json'), JSON.stringify({
    person: { label: 'People', subtypes: { employee: { label: 'Staff' } } },
    project: { label: 'Projects' },
  }))
  writeFileSync(join(dir, '.filamental', 'connector_types.json'), JSON.stringify({ works_on: { label: 'Works on' } }))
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
  const create = (args: Record<string, unknown>) => toolCreateNode(db, dir, args) as { id: string; file_path: string }
  return { dir, db, create, done: () => rmSync(dir, { recursive: true, force: true }) }
}

describe('folder names and keys, as the app makes them', () => {
  test('folderName', () => {
    assert.equal(folderName('R&D / Lab'), 'R&D Lab')
    assert.equal(folderName('  Notes.  '), 'Notes')
    assert.equal(folderName('con'), 'con_')
  })
  test('classificationKey', () => {
    assert.equal(classificationKey('Field Report'), 'field_report')
    assert.equal(classificationKey('R&D / Lab'), 'r_d_lab')
    assert.equal(classificationKey('!!!'), '')
  })
  test('categoryDir uses labels, and an existing folder in any case', () => {
    const p = project()
    try {
      const vocab = { person: { label: 'People', subtypes: { employee: { label: 'Staff' } } } }
      assert.equal(categoryDir(p.dir, vocab, 'person/employee'), join(p.dir, 'People', 'Staff'))
      assert.equal(categoryDir(p.dir, vocab, 'unclassified'), p.dir)
      mkdirSync(join(p.dir, 'people'))
      assert.equal(categoryDir(p.dir, vocab, 'person'), join(p.dir, 'people'))
    } finally { p.done() }
  })
})

describe('create_node files the note in its category folder', () => {
  test('category, sub-category and none', () => {
    const p = project()
    try {
      assert.equal(p.create({ name: 'Ada', entity_type: 'person' }).file_path, join(p.dir, 'People', 'Ada.md'))
      assert.equal(p.create({ name: 'Bo', entity_type: 'person/employee' }).file_path, join(p.dir, 'People', 'Staff', 'Bo.md'))
      assert.equal(p.create({ name: 'Loose' }).file_path, join(p.dir, 'Loose.md'))
    } finally { p.done() }
  })

  test('an unknown category is refused, naming the ones there are', () => {
    const p = project()
    try {
      assert.throws(() => p.create({ name: 'X', entity_type: 'planet' }), /Unknown category "planet".*person, project/)
    } finally { p.done() }
  })
})

describe('update_node moves and renames as the app does', () => {
  test('a new category moves the file and leaves no empty folder', () => {
    const p = project()
    try {
      const { id } = p.create({ name: 'Ada', entity_type: 'person' })
      const moved = toolUpdateNode(p.db, p.dir, { id, entity_type: 'project' }) as { file_path: string }
      assert.equal(moved.file_path, join(p.dir, 'Projects', 'Ada.md'))
      assert.equal(existsSync(join(p.dir, 'People')), false)
      assert.equal(parseMarkdownFile(moved.file_path).node.entity_type, 'project')
    } finally { p.done() }
  })

  test('a rename renames the file and every [[link]] to it', () => {
    const p = project()
    try {
      const { id } = p.create({ name: 'Ada', entity_type: 'person' })
      const other = p.create({ name: 'Plan', entity_type: 'project', notes: 'Led by [[Ada]].' })
      const renamed = toolUpdateNode(p.db, p.dir, { id, name: 'Ada Lovelace' }) as { file_path: string }
      assert.equal(renamed.file_path, join(p.dir, 'People', 'Ada_Lovelace.md'))
      assert.match(readFileSync(other.file_path, 'utf-8'), /Led by \[\[Ada Lovelace\]\]\./)
    } finally { p.done() }
  })

  test('properties merge: the nebula stays unless named, and an empty value removes a key', () => {
    const p = project()
    try {
      const { id, file_path } = p.create({ name: 'Ada', entity_type: 'person', properties: { nebula: 'Team', role: 'lead' } })
      toolUpdateNode(p.db, p.dir, { id, properties: { email: 'ada@example.com', role: '' } })
      assert.deepEqual(parseMarkdownFile(file_path).node.properties, { nebula: 'Team', email: 'ada@example.com' })
    } finally { p.done() }
  })

  test('an unknown category is refused and the note stays put', () => {
    const p = project()
    try {
      const { id, file_path } = p.create({ name: 'Ada', entity_type: 'person' })
      assert.throws(() => toolUpdateNode(p.db, p.dir, { id, entity_type: 'planet' }), /Unknown category/)
      assert.equal(parseMarkdownFile(file_path).node.entity_type, 'person')
    } finally { p.done() }
  })
})

describe('the reading order set in the Publisher survives', () => {
  /** A page whose two links the user has put in order, the second one first. */
  function ordered() {
    const p = project()
    const one = p.create({ name: 'One', entity_type: 'project' }).id
    const two = p.create({ name: 'Two', entity_type: 'project' }).id
    const { id, file_path } = p.create({
      name: 'Hub', entity_type: 'person', notes: 'Text.',
      relationships: [{ target: one, rel_type: 'works_on' }, { target: two, rel_type: 'works_on' }],
    })
    const text = readFileSync(file_path, 'utf-8')
    let n = 2
    writeFileSync(file_path, text.replace(/^( +)type: works_on$/gm, (line, pad) => `${line}\n${pad}order: ${n--}`), 'utf-8')
    const orders = () => ({
      note: Object.fromEntries(parseMarkdownFile(file_path).node.relationships.map(r => [r.target, r.order ?? null])),
      index: Object.fromEntries((p.db.prepare('SELECT target_id, edge_order FROM relationships WHERE source_id = ?').all(id) as
        { target_id: string; edge_order: number | null }[]).map(r => [r.target_id, r.edge_order])),
    })
    return { ...p, id, one, two, file_path, orders }
  }

  test('through an edit to the notes, in the note and in the index', () => {
    const p = ordered()
    try {
      toolUpdateNode(p.db, p.dir, { id: p.id, notes: 'New text.' })
      const want = { [p.one]: 2, [p.two]: 1 }
      assert.deepEqual(p.orders(), { note: want, index: want })
      assert.match(readFileSync(p.file_path, 'utf-8'), /^ +order: 1$/m)
    } finally { p.done() }
  })

  test('through a new connection, which has no place of its own yet', () => {
    const p = ordered()
    try {
      const three = p.create({ name: 'Three', entity_type: 'project' }).id
      toolCreateEdge(p.db, p.dir, { source_id: p.id, target_id: three, rel_type: 'works_on' })
      const want = { [p.one]: 2, [p.two]: 1, [three]: null }
      assert.deepEqual(p.orders(), { note: want, index: want })
    } finally { p.done() }
  })

  test('for the links that stay when an update gives the whole list', () => {
    const p = ordered()
    try {
      const three = p.create({ name: 'Three', entity_type: 'project' }).id
      toolUpdateNode(p.db, p.dir, {
        id: p.id, relationships: [{ target: three, rel_type: 'works_on' }, { target: p.one, rel_type: 'works_on', label: 'leads' }],
      })
      const want = { [three]: null, [p.one]: 2 }
      assert.deepEqual(p.orders(), { note: want, index: want })
    } finally { p.done() }
  })
})

describe('delete_node leaves nothing pointing at the node', () => {
  test('connections to it go, and links to it become plain words', () => {
    const p = project()
    try {
      const ada = p.create({ name: 'Ada', entity_type: 'person' })
      const bo = p.create({ name: 'Bo', entity_type: 'person' })
      const plan = p.create({
        name: 'Plan', entity_type: 'project', notes: 'Led by [[Ada]] and [[Bo]].',
        relationships: [
          { target: ada.id, rel_type: 'works_on', direction: 'outgoing' },
          { target: bo.id, rel_type: 'works_on', direction: 'outgoing' },
        ],
      })
      toolDeleteNode(p.db, { id: ada.id })
      const { node, body } = parseMarkdownFile(plan.file_path)
      assert.deepEqual(node.relationships.map(r => r.target), [bo.id])
      assert.match(body, /Led by Ada and \[\[Bo\]\]\./)
      const edges = p.db.prepare('SELECT COUNT(*) AS n FROM relationships WHERE target_id = ?').get(ada.id) as { n: number }
      assert.equal(edges.n, 0)
    } finally { p.done() }
  })
})

describe('define_entity_types and define_connector_types', () => {
  const read = (dir: string, file: string) => JSON.parse(readFileSync(join(dir, '.filamental', file), 'utf-8'))

  test('a new category can be used at once, and is filed in its own folder', () => {
    const p = project()
    try {
      const out = toolDefineEntityTypes(p.dir, { types: [{ key: 'supplier', label: 'Suppliers' }] }) as { entity_types: string[] }
      assert.deepEqual(out.entity_types, ['person', 'project', 'supplier'])
      assert.match(read(p.dir, 'entity_types.json').supplier.colour, /^#[0-9a-f]{6}$/)
      assert.equal(p.create({ name: 'Halden', entity_type: 'supplier' }).file_path, join(p.dir, 'Suppliers', 'Halden.md'))
    } finally { p.done() }
  })

  test('a recolour keeps the rest; a label in another case is not a rename', () => {
    const p = project()
    try {
      toolDefineEntityTypes(p.dir, { types: [{ key: 'person', label: 'people', colour: '#ff0000' }] })
      const person = read(p.dir, 'entity_types.json').person
      assert.equal(person.colour, '#ff0000')
      assert.deepEqual(person.subtypes, { employee: { label: 'Staff' } })
    } finally { p.done() }
  })

  test('a rename is refused, since only the app moves the folder', () => {
    const p = project()
    try {
      assert.throws(
        () => toolDefineEntityTypes(p.dir, { types: [{ key: 'person', label: 'Contacts' }, { key: 'place', label: 'Places' }] }),
        /Renaming a category is done in Filamental.*"People" to "Contacts"/,
      )
      assert.equal('place' in read(p.dir, 'entity_types.json'), false)
    } finally { p.done() }
  })

  test('a connector type merges into what is there, and can be drawn at once', () => {
    const p = project()
    try {
      toolDefineConnectorTypes(p.dir, { connectors: [
        { key: 'works_on', label: 'Works on', physics_attraction: 3 },
        { key: 'Reports to', label: 'Reports to', directionality: 'unidirectional' },
      ] })
      const types = read(p.dir, 'connector_types.json')
      assert.equal(types.works_on.physics_attraction, 3)
      assert.equal(types.reports_to.directionality, 'unidirectional')
      const a = p.create({ name: 'A', entity_type: 'person' })
      p.create({ name: 'B', entity_type: 'person', relationships: [{ target: a.id, rel_type: 'reports_to', direction: 'outgoing' }] })
    } finally { p.done() }
  })

  test('an unknown key points at the tool that defines it', () => {
    const p = project()
    try {
      assert.throws(() => p.create({ name: 'X', entity_type: 'planet' }), /define it first with define_entity_types/)
    } finally { p.done() }
  })

  test('sub-categories are added beside the ones there are, each a sub-folder', () => {
    const p = project()
    try {
      toolDefineEntityTypes(p.dir, { types: [{ key: 'person', label: 'People', subtypes: [{ key: 'contractor', label: 'Contractors' }] }] })
      assert.deepEqual(read(p.dir, 'entity_types.json').person.subtypes,
        { employee: { label: 'Staff' }, contractor: { label: 'Contractors' } })
      assert.equal(p.create({ name: 'Sam', entity_type: 'person/contractor' }).file_path, join(p.dir, 'People', 'Contractors', 'Sam.md'))
      assert.throws(
        () => toolDefineEntityTypes(p.dir, { types: [{ key: 'person', label: 'People', subtypes: [{ key: 'employee', label: 'Team' }] }] }),
        /"Staff" to "Team"/,
      )
    } finally { p.done() }
  })

  test('pull runs from 1, tightest, to 5, loosest, and defaults to 3', () => {
    const p = project()
    try {
      toolDefineConnectorTypes(p.dir, { connectors: [
        { key: 'supplies', label: 'Supplies' },
        { key: 'funds', label: 'Funds', physics_attraction: 0.8 },
        { key: 'mentions', label: 'Mentions', physics_attraction: 9 },
      ] })
      const types = read(p.dir, 'connector_types.json')
      assert.deepEqual([types.supplies.physics_attraction, types.funds.physics_attraction, types.mentions.physics_attraction], [3, 1, 5])
    } finally { p.done() }
  })
})

describe('define_properties', () => {
  const register = (dir: string) => JSON.parse(readFileSync(join(dir, '.filamental', 'properties.json'), 'utf-8')).properties

  test('adds new properties and reformats a known one in its place', () => {
    const p = project()
    try {
      writeFileSync(join(p.dir, '.filamental', 'properties.json'), JSON.stringify({ version: 1, properties: [
        { key: 'rating', label: 'rating', field: 'text' }, { key: 'email', label: 'Email', field: 'email' },
      ] }))
      const out = toolDefineProperties(p.dir, { properties: [
        { key: 'rating', label: 'Rating', field: 'rating5' },
        { label: 'Contract signed', field: 'yesno' },
        { key: 'stage', label: 'Stage', field: 'choice', options: ['Quote', 'Booked'] },
      ] }) as { properties: string[] }
      assert.deepEqual(out.properties, ['rating', 'email', 'contract_signed', 'stage'])
      assert.deepEqual(register(p.dir)[0], { key: 'rating', label: 'Rating', field: 'rating5' })
      assert.deepEqual(register(p.dir)[3].options, ['Quote', 'Booked'])
    } finally { p.done() }
  })

  test('an unknown format is text, and nebula is refused', () => {
    const p = project()
    try {
      toolDefineProperties(p.dir, { properties: [{ key: 'size', label: 'Size', field: 'bigness' }] })
      assert.equal(register(p.dir)[0].field, 'text')
      assert.throws(() => toolDefineProperties(p.dir, { properties: [{ key: 'nebula', label: 'Nebula' }] }), /kept by Filamental/)
    } finally { p.done() }
  })
})

describe('what is written and read back', () => {
  test('a new note is atomic, and its notes come back without a blank first line', () => {
    const p = project()
    try {
      const { file_path } = p.create({ name: 'Ada', entity_type: 'person', notes: 'First line.' })
      const { node, body } = parseMarkdownFile(file_path)
      assert.equal(node.composition_mode, 'atomic')
      assert.equal(node.child_view_id, '')
      assert.equal(body, 'First line.')
      assert.doesNotMatch(readFileSync(file_path, 'utf-8'), /null/)
    } finally { p.done() }
  })

  test('a note an earlier build wrote with nulls reads as the app reads it', () => {
    const p = project()
    try {
      const file = join(p.dir, 'Old.md')
      writeFileSync(file, '---\nid: x\nname: Old\ntype: person\ncomposition_mode: null\nchild_view_id: null\n---\n\nBody.')
      const { node } = parseMarkdownFile(file)
      assert.equal(node.composition_mode, 'atomic')
      assert.equal(node.child_view_id, '')
    } finally { p.done() }
  })

  test('a node the app indexed with "null" for those fields comes back with the defaults', () => {
    const p = project()
    try {
      const { id } = p.create({ name: 'Old', entity_type: 'person' })
      p.db.prepare('UPDATE entities SET data_json = ? WHERE id = ?')
        .run(JSON.stringify({ id, name: 'Old', composition_mode: 'null', child_view_id: 'null' }), id)
      const node = toolGetNode(p.db, { id }) as { composition_mode: string; child_view_id: string }
      assert.equal(node.composition_mode, 'atomic')
      assert.equal(node.child_view_id, '')
    } finally { p.done() }
  })

  test('accented letters stay in the file name, as the app keeps them', () => {
    const p = project()
    try {
      assert.equal(p.create({ name: 'Canal Road café', entity_type: 'project' }).file_path, join(p.dir, 'Projects', 'Canal_Road_café.md'))
    } finally { p.done() }
  })

  test('get_connections reports influence; get_project_info the folder', () => {
    const p = project()
    try {
      const a = p.create({ name: 'A', entity_type: 'person' })
      const b = p.create({ name: 'B', entity_type: 'person', relationships: [
        { target: a.id, rel_type: 'works_on', direction: 'outgoing', influence: 'weak' },
      ] })
      const conns = toolGetConnections(p.db, { id: b.id }) as Array<{ influence: string }>
      assert.equal(conns[0].influence, 'weak')
      assert.equal((toolGetVaultInfo(p.db, p.dir) as { path: string }).path, p.dir)
    } finally { p.done() }
  })
})
