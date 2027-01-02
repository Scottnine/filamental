// Filamental MCP Server — server.ts
// Tool definitions and implementations. Entry point wires this to a transport.

import { randomUUID } from 'crypto'
import {
  readFileSync, statSync, writeFileSync, mkdirSync, existsSync, unlinkSync, readdirSync,
  openSync, closeSync, ftruncateSync, writeSync, renameSync,
} from 'fs'
import { join, dirname, resolve, sep, basename } from 'path'
import { helpWorldDir } from './paths.js'
import { freeCapReached, NODE_LIMIT_MESSAGE } from './freeCap.js'
import { categoryDir, classificationKey, fileInto, folderName, loadVocabulary, unknownCategory } from './filing.js'
// Compiled from ai-briefing/*.md. Sent in the initialize response so the client
// hands it to the model at connect time and no user has to install a skill file.
import { INSTRUCTIONS } from './briefing.generated.js'
// Copied verbatim from the app by scripts/build-graph-algorithms.mjs, so the
// route the assistant finds is the route the app lights.
import { shortestPath, type Adjacency } from './graphAlgorithms.generated.js'
import { buildStructureSection } from './structureReport.generated.js'
import {
  addPicture, formatPage, readPage, setProjectStyle,
  ALIGNMENTS, BACKGROUNDS, CARDS, DIVIDERS, FONTS, PAGE_WIDTHS, TEXT_SIZES, type PageNote,
} from './page.js'
import Database from 'better-sqlite3'
import * as yaml from 'js-yaml'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ErrorCode,
  McpError,
} from '@modelcontextprotocol/sdk/types.js'

// ── Row type alias ────────────────────────────────────────────────────────────

type Row = Record<string, unknown>

// ── NodeRecord ────────────────────────────────────────────────────────────────

interface RelationshipRecord {
  target: string
  rel_type: string
  direction: string
  label?: string | null
  influence?: string | null
  /** Its place in the Publisher's reading order, set by the user in the app. */
  order?: number | null
  properties?: Record<string, string>
}

interface NodeRecord {
  id: string
  name: string
  entity_type: string
  status: string
  created: string
  modified: string
  modified_by: string
  version: number
  properties: Record<string, string>
  relationships: RelationshipRecord[]
  attachments: string[]
  composition_mode: string | null
  child_view_id: string | null
  has_notes: boolean
  display_name?: string | null
  category?: string | null
  cover_image?: string | null
  cover_position_y?: number | null
}

// ── FTS query builder ─────────────────────────────────────────────────────────

function buildFtsQuery(q: string): string {
  return q
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(word => `"${word.replace(/"/g, '""')}"*`)
    .join(' ')
}

/** The property formats the app's register knows (PropertyFieldType in src/types). */
const PROPERTY_FIELDS = [
  'text', 'number', 'yesno', 'date', 'choice', 'tags', 'link', 'email', 'phone', 'rating3', 'rating5', 'key',
] as const

function str(v: unknown): string {
  return v == null ? '' : String(v)
}

// ── File helpers ──────────────────────────────────────────────────────────────

/** As the app names a file (sanitise_filename in commands.rs): letters in any script are kept, so "café" stays. */
function sanitiseFilename(name: string): string {
  const cleaned = name.replace(/[^\p{Alphabetic}\p{N}\-_]/gu, '_').replace(/^_+|_+$/g, '')
  return cleaned.length === 0 ? 'node' : cleaned
}

function findAvailablePath(basePath: string): string {
  if (!existsSync(basePath)) return basePath
  const withoutExt = basePath.slice(0, -3) // strip .md
  for (let i = 1; i <= 9999; i++) {
    const candidate = `${withoutExt}_${i}.md`
    if (!existsSync(candidate)) return candidate
  }
  return basePath
}

function fileMtimeSecs(filePath: string): number {
  try {
    return Math.floor(statSync(filePath).mtimeMs / 1000)
  } catch {
    return 0
  }
}

// ── Markdown serialisation / parsing ──────────────────────────────────────────

/**
 * Front matter is read and written as YAML's JSON schema: a timestamp or a date stays the text
 * it was. js-yaml's default schema turns an unquoted `created: 2026-03-02T13:36:20+00:00` (how
 * the app writes it) into a Date, which then came back as "Mon Mar 02 2026 ... (GMT)", and
 * would reformat a date someone wrote in Obsidian. The app's own reader keeps them as text too.
 */
const PLAIN_YAML = yaml.JSON_SCHEMA

function frontmatterFor(node: NodeRecord): Record<string, unknown> {
  const frontmatter: Record<string, unknown> = {
    id: node.id,
    name: node.name,
    type: node.entity_type,
    status: node.status,
    created: node.created,
    modified: node.modified,
    modified_by: node.modified_by,
    version: node.version,
    properties: node.properties,
    relationships: node.relationships.map(r => {
      const rel: Record<string, unknown> = {
        target: r.target,
        type: r.rel_type,
        direction: r.direction,
        properties: r.properties ?? {},
      }
      if (r.label != null) rel['label'] = r.label
      if (r.influence != null) rel['influence'] = r.influence
      if (r.order != null) rel['order'] = r.order
      return rel
    }),
    attachments: node.attachments,
    composition_mode: node.composition_mode,
    child_view_id: node.child_view_id,
    has_notes: node.has_notes,
  }

  if (node.display_name != null) frontmatter['display_name'] = node.display_name
  if (node.category != null) frontmatter['category'] = node.category
  if (node.cover_image) frontmatter['cover_image'] = node.cover_image
  if (node.cover_image && node.cover_position_y != null) frontmatter['cover_position_y'] = node.cover_position_y
  return frontmatter
}

function serialiseMarkdown(node: NodeRecord, body: string): string {
  const yamlStr = yaml.dump(frontmatterFor(node), { lineWidth: -1, schema: PLAIN_YAML })
  return `---\n${yamlStr}---\n\n${body.trim()}`
}

/**
 * The front-matter keys frontmatterFor writes. Every other key in a note belongs to someone
 * else (Obsidian's tags and aliases, the user's own fields) and is never
 * ours to drop: people work on the same folder in Obsidian, in the app and through here.
 */
const OWNED_KEYS = new Set([
  'id', 'name', 'display_name', 'type', 'status', 'created', 'modified', 'modified_by', 'version',
  'properties', 'relationships', 'attachments', 'composition_mode', 'child_view_id', 'has_notes', 'category',
  'cover_image', 'cover_position_y',
])

/**
 * A node written over its existing file: the keys this server owns take the node's values in
 * the place the file had them, and every other key is kept where it was. A note the app wrote
 * itself comes out as serialiseMarkdown writes it.
 */
export function serialiseMarkdownOver(node: NodeRecord, body: string, existing: string): string {
  let previous: Record<string, unknown> | null = null
  const match = /^﻿?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(existing)
  try {
    const loaded = match ? yaml.load(match[1], { schema: PLAIN_YAML }) : null
    if (loaded && typeof loaded === 'object' && !Array.isArray(loaded)) previous = loaded as Record<string, unknown>
  } catch { /* unreadable front matter: the node is written fresh */ }
  if (!previous) return serialiseMarkdown(node, body)

  const ours = frontmatterFor(node)
  const merged: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(previous)) {
    if (!OWNED_KEYS.has(key)) merged[key] = value
    else if (key in ours) merged[key] = ours[key]
    // An owned key the node no longer carries (a cleared display name) is dropped.
  }
  for (const [key, value] of Object.entries(ours)) if (!(key in merged)) merged[key] = value
  return `---\n${yaml.dump(merged, { lineWidth: -1, schema: PLAIN_YAML })}---\n\n${body.trim()}`
}

/**
 * Every rewrite of an existing note goes through here, never through serialiseMarkdown.
 * It opens the note without creating it: a note the app has just filed into another folder
 * is followed or the write fails, and a second copy is never left at the path it moved from.
 */
function writeNodeFile(filePath: string, node: NodeRecord, body: string): void {
  const fd = openSync(filePath, 'r+')
  try {
    const text = serialiseMarkdownOver(node, body, readFileSync(fd, 'utf-8'))
    ftruncateSync(fd, 0)
    writeSync(fd, text, 0, 'utf-8')
  } finally {
    closeSync(fd)
  }
}

// Earlier builds of this server wrote null for both, which the app's index then held as the
// text "null". Either reads as the app's default (vault.rs does the same): atomic, and ''.
const compositionMode = (v: unknown) => (v == null || v === '' || v === 'null' ? 'atomic' : str(v))
const childViewId = (v: unknown) => (v == null || v === 'null' ? '' : str(v))

/**
 * Properties passed to an update merge into the node's own: each key passed takes its value,
 * an empty value removes the key, and every other key stays, so a property such as the node's
 * nebula is never dropped by an update that did not mention it.
 */
export function mergeProperties(current: Record<string, string>, given: Record<string, unknown>): Record<string, string> {
  const merged = { ...current }
  for (const [key, value] of Object.entries(given)) {
    if (value == null || String(value).trim() === '') delete merged[key]
    else merged[key] = String(value)
  }
  return merged
}

/** A node as the app's index holds it, with those two fields read as the app reads them. */
function indexedNode(json: string): Record<string, unknown> {
  const data = JSON.parse(json || '{}') as Record<string, unknown>
  return { ...data, composition_mode: compositionMode(data.composition_mode), child_view_id: childViewId(data.child_view_id) }
}

export function parseMarkdownFile(filePath: string): { node: NodeRecord; body: string } {
  const raw = readFileSync(filePath, 'utf-8')

  // As the app reads a note (split_frontmatter in vault.rs): a byte-order mark, Windows line
  // endings and a closing --- at the very end are all allowed.
  const match = /^﻿?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw)
  if (!match) throw new Error('No YAML frontmatter found')
  // The blank line every writer leaves after the closing --- is not part of the notes.
  const body = raw.slice(match[0].length).replace(/^\r?\n/, '')

  const fm = yaml.load(match[1], { schema: PLAIN_YAML }) as Record<string, unknown>
  if (!fm || typeof fm !== 'object' || Array.isArray(fm)) throw new Error('Frontmatter is not a mapping')

  const relationships: RelationshipRecord[] = ((fm['relationships'] as unknown[]) ?? []).map(r => {
    const rel = r as Record<string, unknown>
    const out: RelationshipRecord = {
      target: String(rel['target'] ?? ''),
      rel_type: String(rel['type'] ?? ''),
      direction: String(rel['direction'] ?? 'none'),
      properties: (rel['properties'] as Record<string, string>) ?? {},
    }
    if (rel['label'] != null) out.label = String(rel['label'])
    if (rel['influence'] != null) out.influence = String(rel['influence'])
    if (typeof rel['order'] === 'number') out.order = rel['order']
    return out
  })

  const node: NodeRecord = {
    id: String(fm['id'] ?? ''),
    name: String(fm['name'] ?? ''),
    entity_type: String(fm['type'] ?? 'unclassified'),
    status: String(fm['status'] ?? 'active'),
    created: String(fm['created'] ?? new Date().toISOString()),
    modified: String(fm['modified'] ?? new Date().toISOString()),
    modified_by: String(fm['modified_by'] ?? 'unknown'),
    version: typeof fm['version'] === 'number' ? fm['version'] : 1,
    properties: (fm['properties'] as Record<string, string>) ?? {},
    relationships,
    attachments: (fm['attachments'] as string[]) ?? [],
    composition_mode: compositionMode(fm['composition_mode']),
    child_view_id: childViewId(fm['child_view_id']),
    has_notes: Boolean(fm['has_notes']),
  }

  if (fm['display_name'] != null) node.display_name = String(fm['display_name'])
  if (fm['category'] != null) node.category = String(fm['category'])
  if (fm['cover_image']) node.cover_image = String(fm['cover_image'])
  if (typeof fm['cover_position_y'] === 'number') node.cover_position_y = fm['cover_position_y']

  return { node, body }
}

/**
 * A note read so it can be rewritten. One that will not read is refused, never rebuilt
 * from the index: the index holds no notes, so writing that back would wipe them.
 */
function readNoteForWrite(filePath: string): { node: NodeRecord; body: string } {
  try {
    return parseMarkdownFile(filePath)
  } catch (err) {
    throw new McpError(
      ErrorCode.InvalidRequest,
      `${filePath} could not be read (${err instanceof Error ? err.message : err}), so it was left untouched. ` +
        'Fix its front matter, then try again.',
    )
  }
}

// ── Where a note is now ───────────────────────────────────────────────────────

/** The project a path sits in: the nearest folder above it that holds `.filamental`. */
function projectRootOf(path: string): string | null {
  let dir = dirname(path)
  for (;;) {
    if (existsSync(join(dir, '.filamental'))) return dir
    const up = dirname(dir)
    if (up === dir) return null
    dir = up
  }
}

/** The note in `dir` or below whose front matter carries `id`. A nested project is not searched. */
function findNoteById(dir: string, id: string): string | null {
  let entries
  try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return null }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (existsSync(join(path, '.filamental'))) continue
      const found = findNoteById(path, id)
      if (found) return found
    } else if (entry.name.toLowerCase().endsWith('.md')) {
      try {
        if (readFileSync(path, 'utf-8').includes(id) && parseMarkdownFile(path).node.id === id) return path
      } catch { /* not a note */ }
    }
  }
  return null
}

/**
 * Where a node's note is now. The app files a note into its category's folder (and moves it
 * whenever its category changes) and its index catches up a moment later, so the path the
 * index holds can be one the note has just left. Then the note is found by its id, and the
 * index row follows it. Null when the note is nowhere in the project.
 */
function currentNotePath(db: Database.Database, id: string, indexed: string): string | null {
  if (existsSync(indexed)) return indexed
  const root = projectRootOf(indexed)
  const found = root ? findNoteById(root, id) : null
  if (found) {
    try { db.prepare('UPDATE entities SET file_path = ? WHERE id = ?').run(found, id) } catch { /* the app's watcher will */ }
  }
  return found
}

/** The note a write goes to. Never a path it has left: writing there would leave a second copy. */
function notePathForWrite(db: Database.Database, id: string, indexed: string): string {
  const path = currentNotePath(db, id, indexed)
  if (!path) {
    throw new McpError(
      ErrorCode.InvalidRequest,
      `The note for node ${id} is not in the project folder. If Filamental is moving it, try again in a moment.`,
    )
  }
  return path
}

// ── SQLite upsert / delete ────────────────────────────────────────────────────

function upsertEntity(db: Database.Database, node: NodeRecord, filePath: string, body: string): void {
  const now = node.modified
  const mtime = fileMtimeSecs(filePath)

  // Rust NodeData uses #[serde(rename = "type")] for entity_type, so data_json
  // must use "type" as the key — not "entity_type" — or get_all_entities silently
  // drops the node during deserialization. RelationshipInstance has the same
  // #[serde(rename = "type")] on its rel_type field — miss that rename here too
  // and the whole node (not just its relationships) fails to parse.
  const { entity_type, ...nodeRest } = node
  const dataJson = JSON.stringify({
    ...nodeRest,
    type: entity_type,
    relationships: node.relationships.map(({ rel_type, ...relRest }) => ({
      ...relRest,
      type: rel_type,
    })),
    has_notes: body.trim().length > 0,
  })

  const propertiesText = Object.values(node.properties).join(' ')

  db.prepare(
    `INSERT INTO entities
       (id, file_path, name, entity_type, status, version, modified, file_mtime_secs, data_json)
     VALUES
       (@id, @file_path, @name, @entity_type, @status, @version, @modified, @file_mtime_secs, @data_json)
     ON CONFLICT(id) DO UPDATE SET
       file_path       = excluded.file_path,
       name            = excluded.name,
       entity_type     = excluded.entity_type,
       status          = excluded.status,
       version         = excluded.version,
       modified        = excluded.modified,
       file_mtime_secs = excluded.file_mtime_secs,
       data_json       = excluded.data_json`,
  ).run({
    id: node.id,
    file_path: filePath,
    name: node.name,
    entity_type: node.entity_type,
    status: node.status,
    version: node.version,
    modified: now,
    file_mtime_secs: mtime,
    data_json: dataJson,
  })

  db.prepare('DELETE FROM entities_fts WHERE entity_id = ?').run(node.id)
  db.prepare(
    `INSERT INTO entities_fts(entity_id, name, body, properties_text) VALUES(?, ?, ?, ?)`,
  ).run(node.id, node.name, body.trim(), propertiesText)

  db.prepare('DELETE FROM relationships WHERE source_id = ?').run(node.id)

  for (const rel of node.relationships) {
    const edgeId = `${node.id}__${rel.target}__${rel.rel_type}`
    db.prepare(
      `INSERT OR IGNORE INTO relationships
         (edge_id, source_id, target_id, rel_type, direction, label, influence, edge_order, properties_json)
       VALUES
         (@edge_id, @source_id, @target_id, @rel_type, @direction, @label, @influence, @edge_order, @properties_json)`,
    ).run({
      edge_id: edgeId,
      source_id: node.id,
      target_id: rel.target,
      rel_type: rel.rel_type,
      direction: rel.direction,
      label: rel.label ?? null,
      influence: rel.influence ?? null,
      edge_order: rel.order ?? null,
      properties_json: JSON.stringify(rel.properties ?? {}),
    })
  }
}

function deleteEntity(db: Database.Database, id: string): void {
  db.prepare('DELETE FROM entities WHERE id = ?').run(id)
  db.prepare('DELETE FROM entities_fts WHERE entity_id = ?').run(id)
  db.prepare('DELETE FROM relationships WHERE source_id = ? OR target_id = ?').run(id, id)
}

// ── Input validation ──────────────────────────────────────────────────────────

function validateName(name: unknown): string {
  if (typeof name !== 'string' || name.trim().length === 0) {
    throw new McpError(ErrorCode.InvalidParams, 'name must be a non-empty string')
  }
  if (name.length > 200) {
    throw new McpError(ErrorCode.InvalidParams, 'name must be 200 characters or fewer')
  }
  if (name.includes('\0')) {
    throw new McpError(ErrorCode.InvalidParams, 'name must not contain null bytes')
  }
  if (name.includes('..')) {
    throw new McpError(ErrorCode.InvalidParams, 'name must not contain ".." sequences')
  }
  return name.trim()
}

// ── Tool schemas ──────────────────────────────────────────────────────────────

// MCP tool annotations. Every tool works on the local project only, so none is open-world.
// Replacing a node's notes or properties loses the old values, so update_node counts as
// destructive alongside the deletes; inline_section deletes its target by default.
const READ_ONLY = { readOnlyHint: true, openWorldHint: false }
const WRITES = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
const REPLACES_OR_DELETES = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }

export const TOOLS = [
  {
    name: 'search_nodes',
    annotations: { title: 'Search nodes', ...READ_ONLY },
    description:
      'Full-text search across entity names, note bodies and property values. ' +
      'Returns matching nodes with a contextual snippet. ' +
      'An optional `filter` narrows results by field value, and may be used on ' +
      'its own to list nodes structurally without any search terms.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        query: { type: 'string', description: 'Search terms. Optional when `filter` is given.' },
        limit: { type: 'number', description: 'Max results (default 20, max 100)' },
        filter: {
          type: 'object',
          description:
            'Field filter, Mongo-shaped. Fields: name, type, category, ' +
            'display_name, created, modified, version, or any entity property by ' +
            'bare name (or "properties.<key>" to disambiguate). ' +
            'Field operators: $eq $ne $gt $gte $lt $lte $in $nin $exists $regex. ' +
            'Top level: $and $or $not. A bare value means $eq. ' +
            'Numeric-looking values compare numerically. ' +
            'Example: {"type":"person","stage":{"$ne":"done"},"role":{"$in":["dev","lead"]}}',
        },
      },
    },
  },
  {
    name: 'get_node',
    annotations: { title: 'Get node', ...READ_ONLY },
    description: 'Retrieve full node data for a given entity UUID, including the markdown note body in the `notes` field.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        id: { type: 'string', description: 'Entity UUID' },
      },
      required: ['id'],
    },
  },
  {
    name: 'get_connections',
    annotations: { title: 'Get connections', ...READ_ONLY },
    description:
      'Get every edge connected to a node. Each result is stated from the point of ' +
      'view of the node you asked about: `node` is that node, `other` is the node at ' +
      'the far end, and `direction` says where the arrowhead is drawn as seen from ' +
      '`node` — "outgoing" points away at `other`, "incoming" points back at `node`, ' +
      '"bidirectional" points both ways, "none" is a plain line with no arrow. ' +
      'This is what the user actually sees on the graph. It is deliberately not the ' +
      'raw stored value, which is relative to whichever end the connector happened to ' +
      'be drawn from and is invisible to the user. `stored_on` names the node whose ' +
      'file holds the relationship, and matters only when editing that file directly.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        id: { type: 'string', description: 'Entity UUID' },
        direction: {
          type: 'string',
          enum: ['all', 'outgoing', 'incoming', 'undirected'],
          description:
            'Filter by what the arrow does, as seen from this node (default "all"). ' +
            '"outgoing" = arrow points away from it, "incoming" = arrow points at it, ' +
            '"undirected" = plain line with no arrow. A bidirectional edge matches both ' +
            '"outgoing" and "incoming", because it genuinely points both ways.',
        },
      },
      required: ['id'],
    },
  },
  {
    name: 'get_subgraph',
    annotations: { title: 'Get subgraph', ...READ_ONLY },
    description:
      'BFS traversal from a root node collecting all reachable nodes and edges ' +
      'up to the given hop depth. Results are deduplicated.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        id: { type: 'string', description: 'Root entity UUID' },
        depth: { type: 'number', description: 'Hop depth (default 1, max 3)' },
      },
      required: ['id'],
    },
  },
  {
    name: 'find_path',
    annotations: { title: 'Find path', ...READ_ONLY },
    description:
      'Find the shortest chain of connectors between two nodes, and say how each hop ' +
      'reads. Use this to answer "how is X connected to Y" instead of walking ' +
      'get_subgraph by hand. Returns the hops in order, or found: false when there is ' +
      'no route within max_hops. Ties between equal-length routes resolve the same way ' +
      'every time.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        from: {
          type: 'string',
          description:
            'Start node: an entity UUID, or an exact name (case-insensitive). If a name ' +
            'matches more than one node the candidates come back and you retry with a UUID.',
        },
        to: { type: 'string', description: 'End node, same forms as "from".' },
        direction: {
          type: 'string',
          enum: ['any', 'follow'],
          description:
            'Default "any" ignores arrowheads and finds any connection, which is what ' +
            '"how are these related" means. "follow" only crosses a connector the way ' +
            'its arrow points: an outgoing arrow is crossed from its tail to its head, ' +
            'and a bidirectional or plain line is crossed either way.',
        },
        max_hops: { type: 'number', description: 'Longest route to look for (default 6, max 12)' },
        format: {
          type: 'string',
          enum: ['json', 'markdown'],
          description:
            'Default "json": structured hops. "markdown": one readable line per hop, ' +
            'ready to quote to the user.',
        },
      },
      required: ['from', 'to'],
    },
  },
  {
    name: 'get_context',
    annotations: { title: 'Get context', ...READ_ONLY },
    description:
      'Assemble one readable markdown document for a node and its neighbourhood: ' +
      'the node\'s notes plus the notes of every node within `depth` hops, inlined ' +
      'with headings that track hop distance and the connector each was reached by. ' +
      'Use this instead of get_subgraph + repeated get_node when you want to READ ' +
      'the surrounding content rather than inspect graph shape. ' +
      'Set dry_run to size the result before pulling it.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        id: { type: 'string', description: 'Root entity UUID' },
        depth: {
          type: 'number',
          description: 'Hop depth (default 1, max 3). 0 returns the root node alone.',
        },
        direction: {
          type: 'string',
          enum: ['any', 'outgoing', 'incoming'],
          description:
            'Which connectors to follow, resolved from the current node\'s end. ' +
            'Default "any" follows every connector and works on undirected graphs. ' +
            'Use "outgoing" to walk a directed hierarchy downward, "incoming" for parent context.',
        },
        dry_run: {
          type: 'boolean',
          description:
            'When true, return node/edge counts and estimated size only, no markdown. ' +
            'Use to check the cost before pulling a large neighbourhood.',
        },
        max_chars: {
          type: 'number',
          description: 'Truncation cap for the assembled markdown (default 50000, max 200000)',
        },
      },
      required: ['id'],
    },
  },
  {
    name: 'get_structure_report',
    annotations: { title: 'Get structure report', ...READ_ONLY },
    description:
      'A short orientation to the whole space as markdown: what classifications and ' +
      'connectors it uses, which nodes are most connected, which are load-bearing (removing ' +
      'one would split the structure), how many separate groups there are, and which nodes ' +
      'are unconnected or have no notes. Call this first on an unfamiliar space, before ' +
      'searching or reading nodes. Takes no parameters.',
    inputSchema: {
      type: 'object' as const,
      properties: {},
    },
  },
  {
    name: 'list_node_types',
    annotations: { title: 'List entity types', ...READ_ONLY },
    description:
      'Return the full entity type configuration for this project ' +
      '(from .filamental/entity_types.json).',
    inputSchema: {
      type: 'object' as const,
      properties: {},
    },
  },
  {
    name: 'list_connector_types',
    annotations: { title: 'List connector types', ...READ_ONLY },
    description:
      'Return the full connector type configuration for this project ' +
      '(from .filamental/connector_types.json).',
    inputSchema: {
      type: 'object' as const,
      properties: {},
    },
  },
  {
    name: 'create_project',
    annotations: { title: 'Create project', ...WRITES },
    description:
      'Make a new, empty project and open it in Filamental, starting Filamental if it is closed. Only when the user ' +
      'wants a new project: agree the name with them first. It goes in their Filamental folder, inside Documents, and ' +
      'they can move it from the Projects window later. The project that was open is left as it is, and every tool works ' +
      'on the new one from then on. It starts with no categories: define them next. Returns { name, path }.',
    inputSchema: {
      type: 'object' as const,
      properties: { name: { type: 'string', description: 'The project\'s name, which its folder takes too' } },
      required: ['name'],
    },
  },
  {
    name: 'define_entity_types',
    annotations: { title: 'Define categories', ...WRITES },
    description:
      'Create categories (entity types), the colour-coded node classes that form the legend, or change ' +
      'the colour or icon of existing ones. A category must exist before a node can use it, and each is ' +
      'also a folder its notes are filed in. Give each a distinct colour. Propose new ones and wait for ' +
      'the user\'s agreement before calling this, every time, on a new project or an existing one. ' +
      'Renaming a category is done in the app, which moves its folder. Returns every category key.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        types: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              key:    { type: 'string', description: 'Stable snake_case key written in node files, e.g. "organisation"' },
              label:  { type: 'string', description: 'Name shown in the app and used for the folder, e.g. "Organisation"' },
              colour: { type: 'string', description: 'Hex colour, e.g. "#3b82f6"' },
              icon:   { type: 'string', description: 'Node icon (default "sphere")' },
              subtypes: {
                type: 'array',
                description: 'Sub-categories to add, each a sub-folder; a node uses one as "base/sub", e.g. "business/supplier". Existing ones are kept',
                items: {
                  type: 'object',
                  properties: {
                    key:    { type: 'string', description: 'snake_case key, e.g. "supplier"' },
                    label:  { type: 'string', description: 'Name shown and used for the sub-folder, e.g. "Suppliers"' },
                    colour: { type: 'string', description: 'Hex colour; the category\'s own when absent' },
                  },
                  required: ['key', 'label'],
                },
              },
            },
            required: ['key', 'label'],
          },
        },
      },
      required: ['types'],
    },
  },
  {
    name: 'define_connector_types',
    annotations: { title: 'Define connector types', ...WRITES },
    description:
      'Create connector types, or update existing ones. Name each after the relationship ("supplies", ' +
      '"reports_to", "funds"), never "related_to". physics_attraction is how close it holds its nodes, ' +
      'from 1 (tightest) to 5 (loosest): give substantive ties 1 or 2 and bookkeeping links 4 or 5. ' +
      'Propose them and wait for the user\'s agreement before calling this. Define them before drawing ' +
      'edges. Returns every connector type key.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        connectors: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              key:    { type: 'string', description: 'Stable snake_case key written in node files, e.g. "reports_to"' },
              label:  { type: 'string', description: 'Name shown in the app, e.g. "Reports to"' },
              colour: { type: 'string', description: 'Hex colour for the line' },
              directionality: {
                type: 'string', enum: ['none', 'unidirectional'],
                description: 'The arrow the app offers by default when someone draws this connector by hand: "unidirectional" an arrow, "none" a plain line (default). Each edge\'s own direction is what is drawn',
              },
              physics_attraction: { type: 'integer', minimum: 1, maximum: 5, description: 'How close it holds its two nodes: 1 tightest, 5 loosest, 3 the default' },
              thickness: { type: 'number', description: 'Visual line thickness only (default 1)' },
              style: { type: 'string', enum: ['solid', 'dashed'], description: 'Line style (default "solid")' },
            },
            required: ['key', 'label'],
          },
        },
      },
      required: ['connectors'],
    },
  },
  {
    name: 'define_properties',
    annotations: { title: 'Define properties', ...WRITES },
    description:
      'Add properties to the project\'s register, or change the label, format or options of ones it ' +
      'has. Any key a node carries joins the register as text by itself, so call this only to give a ' +
      'property another format, such as a rating, yes/no or a date, or a nicer label. Returns every ' +
      'property key.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        properties: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              key:     { type: 'string', description: 'snake_case key written in node files, e.g. "monthly_spend"' },
              label:   { type: 'string', description: 'Name shown in the app, e.g. "Monthly spend"' },
              field:   {
                type: 'string', enum: [...PROPERTY_FIELDS],
                description: 'How the value is read and stored: yesno is yes or no, rating3/rating5 like 4/5, date like 2026-03-01, tags comma-separated, choice one of its options, key a value kept out of search (default text)',
              },
              options: { type: 'array', items: { type: 'string' }, description: 'The values to pick from, for choice and tags only' },
            },
            required: ['key', 'label'],
          },
        },
      },
      required: ['properties'],
    },
  },
  {
    name: 'get_project_info',
    annotations: { title: 'Get project info', ...READ_ONLY },
    description:
      'Return the project folder\'s path, summary counts (nodes, edges), the category and connector type keys, and the ' +
      'project\'s properties: each key with its label, field type and any options. Use those keys ' +
      'and formats when setting properties: yesno is yes or no, rating3/rating5 is like 3/5, tags ' +
      'are comma-separated, choice is one of its options.',
    inputSchema: {
      type: 'object' as const,
      properties: {},
    },
  },
  {
    name: 'create_node',
    annotations: { title: 'Create node', ...WRITES },
    description:
      'Create a new node in the project. Writes a markdown file and updates the SQLite index. ' +
      'Returns { id, file_path }. Call get_node(id) to retrieve the full record.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        name: { type: 'string', description: 'Node name (max 200 chars, required)' },
        display_name: {
          type: 'string',
          description: 'Optional title shown on the graph in place of the name, e.g. to split "Name (qualifier)" over two lines',
        },
        entity_type: {
          type: 'string',
          description: 'Category key from list_node_types (default "unclassified"); a sub-category as base/sub, e.g. "person/employee". The note is filed in that category\'s folder.',
        },
        properties: {
          type: 'object',
          description: 'Key/value string pairs for structured facts (contact details, amounts, yes/no, ratings), using the property keys and formats get_project_info lists. A new key is added to the project\'s properties as text by itself; define_properties gives it another format. A "nebula" property names the nebula (group) the node belongs to.',
          additionalProperties: { type: 'string' },
        },
        relationships: {
          type: 'array',
          description: 'Edges to other nodes',
          items: {
            type: 'object',
            properties: {
              target:    { type: 'string', description: 'Target node UUID' },
              rel_type:  { type: 'string', description: 'Connector type key' },
              direction: { type: 'string', enum: ['none', 'outgoing', 'incoming', 'bidirectional'] },
              label:     { type: 'string' },
              influence: { type: 'string', enum: ['normal', 'weak', 'none'] },
              properties: { type: 'object', additionalProperties: { type: 'string' } },
            },
            required: ['target', 'rel_type', 'direction'],
          },
        },
        notes:  { type: 'string', description: 'Markdown body text' },
      },
      required: ['name'],
    },
  },
  {
    name: 'update_node',
    annotations: { title: 'Update node', ...REPLACES_OR_DELETES },
    description:
      'Update an existing node. Only supplied fields are changed; omitted fields retain their current values. ' +
      'properties merge into the node\'s own: each key you pass is set, an empty value removes ' +
      'that key, and the rest are kept. relationships, if passed, replace the whole list. ' +
      'To rename a nebula use rename_nebula, never this tool on one member. ' +
      'Returns { id, file_path }.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        id:          { type: 'string', description: 'UUID of the node to update' },
        name:        { type: 'string', description: 'New node name (max 200 chars)' },
        entity_type: { type: 'string' },
        properties:  { type: 'object', additionalProperties: { type: 'string' } },
        relationships: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              target:    { type: 'string' },
              rel_type:  { type: 'string' },
              direction: { type: 'string', enum: ['none', 'outgoing', 'incoming', 'bidirectional'] },
              label:     { type: 'string' },
              influence: { type: 'string', enum: ['normal', 'weak', 'none'] },
              properties: { type: 'object', additionalProperties: { type: 'string' } },
            },
            required: ['target', 'rel_type', 'direction'],
          },
        },
        notes:        { type: 'string', description: 'Replaces the full markdown body if provided' },
        display_name: { type: 'string', description: 'Title shown on the graph in place of the name. Pass empty string to clear' },
      },
      required: ['id'],
    },
  },
  {
    name: 'rename_nebula',
    annotations: { title: 'Rename nebula', ...REPLACES_OR_DELETES },
    description:
      'Rename a nebula on every one of its members, so its name never differs between them. ' +
      'A nebula is a group of nodes held in each member\'s "nebula" property. Always rename one ' +
      'with this tool: update_node on a single member would split the nebula in two. ' +
      'Renaming onto a nebula that already exists joins the two. ' +
      'Returns { from, to, members }.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        from: { type: 'string', description: 'The nebula\'s current name' },
        to:   { type: 'string', description: 'The new name (commas are dropped: they separate names)' },
      },
      required: ['from', 'to'],
    },
  },
  {
    name: 'delete_node',
    annotations: { title: 'Delete node', ...REPLACES_OR_DELETES },
    description:
      'Delete a node from the project, permanently: its markdown file is deleted, not moved to a ' +
      'bin, and this cannot be undone from Filamental, so confirm with the user first. Other notes\' ' +
      'connections to it are removed and their [[links]] to it become plain text. ' +
      'Returns { deleted: true, file_path }.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        id: { type: 'string', description: 'UUID of the node to delete' },
      },
      required: ['id'],
    },
  },
  {
    name: 'create_edge',
    annotations: { title: 'Create edge', ...WRITES },
    description:
      'Add a relationship from one node to another. Reads the source node file, appends the ' +
      'relationship, writes it back, and updates the SQLite index. ' +
      'Returns { edge_id, source_id, target_id }.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        source_id:  { type: 'string', description: 'UUID of the source node' },
        target_id:  { type: 'string', description: 'UUID of the target node' },
        rel_type:   { type: 'string', description: 'Connector type key' },
        direction:  {
          type: 'string',
          enum: ['none', 'outgoing', 'incoming', 'bidirectional'],
          description:
            'Where the arrowhead is drawn, stated relative to source_id → target_id. ' +
            '"outgoing" draws it at target_id, "incoming" draws it back at source_id, ' +
            '"bidirectional" draws both, "none" is a plain line with no arrow (default). ' +
            'Note these are the only accepted values — anything else is rejected.',
        },
        label:      { type: 'string', description: 'Optional edge label text' },
        influence:  {
          type: 'string',
          enum: ['normal', 'weak', 'none'],
          description: 'Optional physics influence override',
        },
        properties: {
          type: 'object',
          description: 'Optional key/value string pairs',
          additionalProperties: { type: 'string' },
        },
      },
      required: ['source_id', 'target_id', 'rel_type'],
    },
  },
  {
    name: 'delete_edge',
    annotations: { title: 'Delete edge', ...REPLACES_OR_DELETES },
    description:
      'Remove a relationship from the project. Reads the source node file, strips the matching ' +
      'relationship, writes it back, and updates the SQLite index. ' +
      'Returns { deleted: true, edge_id }.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        source_id: { type: 'string', description: 'UUID of the source node' },
        target_id: { type: 'string', description: 'UUID of the target node' },
        rel_type:  { type: 'string', description: 'Connector type key' },
      },
      required: ['source_id', 'target_id', 'rel_type'],
    },
  },
  {
    name: 'read_skill_guide',
    annotations: { title: 'Read skill guide', ...READ_ONLY },
    description:
      'Read the full Filamental skill guide: how to design a space, choose entity ' +
      'and connector vocabularies, set colours, arrow directions and physics weights, ' +
      'and the conventions that make a structure readable. The server instructions ' +
      'already carry the essentials, so reach for this when you need depth: building ' +
      'a substantial structure from scratch, or a question the essentials do not settle.',
    inputSchema: { type: 'object' as const, properties: {} },
  },
  {
    name: 'read_format_reference',
    annotations: { title: 'Read format reference', ...READ_ONLY },
    description:
      'Read the exact on-disk file format: the YAML frontmatter fields of a node ' +
      'markdown file, how relationships are stored, and what the .filamental folder ' +
      'holds. Needed only when reading or writing project files directly rather than ' +
      'through these tools.',
    inputSchema: { type: 'object' as const, properties: {} },
  },
  {
    name: 'read_page',
    annotations: { title: 'Read page', ...READ_ONLY },
    description:
      'See a note as the page it makes in the Publisher: every block numbered in reading order, with its kind, ' +
      'the start of its text and how it looks now, plus its columns, its cover and the project\'s page style. ' +
      'Call it before format_page, which needs these numbers and this version.',
    inputSchema: {
      type: 'object' as const,
      properties: { id: { type: 'string', description: 'Node UUID' } },
      required: ['id'],
    },
  },
  {
    name: 'format_page',
    annotations: { title: 'Format page', ...REPLACES_OR_DELETES },
    description:
      'Set how a page looks in the Publisher. The words stay as they are: change those with update_node first, then read_page, ' +
      'then format. Only the blocks you name change; null clears a setting. Neighbouring blocks with the same ' +
      'background join into one panel, which is how to make a callout or a section stand out. A light touch reads best: ' +
      'a panel or two, one divider style, columns where things are compared. ' +
      'Sharing or publishing a page is always done by the user, in the app. Returns the page as read_page does.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        id:      { type: 'string', description: 'Node UUID' },
        version: { type: 'string', description: 'The version read_page gave, so the numbers are sure to match the words' },
        blocks: {
          type: 'array',
          description: 'The blocks to change, by number',
          items: {
            type: 'object',
            properties: {
              n:          { type: 'integer', description: 'The block\'s number in read_page' },
              background: { type: ['string', 'null'], enum: [...BACKGROUNDS, null], description: 'A soft panel behind it. Text, headings, list items, quotes and pictures' },
              align:      { type: ['string', 'null'], enum: [...ALIGNMENTS, null], description: 'Text, headings, list items, pictures, players and cards' },
              divider:    { type: ['string', 'null'], enum: [...DIVIDERS, null], description: 'For a divider: how the line is drawn' },
              width:      { type: ['integer', 'null'], description: 'For a picture or a video player: its width in pixels. null is its own size, or the full column for a player' },
              caption:    { type: ['string', 'null'], description: 'For a picture: words under it' },
              card:       { type: ['string', 'null'], enum: [...CARDS, null], description: 'For a line that is only a link (can_be_card): show it as a card. null makes it a plain link again' },
              cells: {
                type: 'array',
                description: 'For a table: cells to colour. Leave out row for a whole column, or column for a whole row. Row 1 is the first row shown',
                items: {
                  type: 'object',
                  properties: {
                    row:        { type: 'integer' },
                    column:     { type: 'integer' },
                    background: { type: ['string', 'null'], enum: [...BACKGROUNDS, null] },
                    text_color: { type: ['string', 'null'], enum: [...BACKGROUNDS, null] },
                  },
                },
              },
            },
            required: ['n'],
          },
        },
        columns: {
          type: 'array',
          description: 'Blocks set side by side, for the whole page: this list replaces the columns there now, and [] removes them. Leave it out to keep them. Only blocks that aren\'t inside a list item count.',
          items: {
            type: 'object',
            properties: {
              from:    { type: 'integer', description: 'The number of the first block' },
              columns: {
                type: 'array',
                description: '2 to 4 columns, left to right, taking the blocks in order from there',
                items: {
                  type: 'object',
                  properties: {
                    blocks: { type: 'integer', description: 'How many blocks it holds (default 1)' },
                    width:  { type: 'number', description: 'Its share of the width: 1 for equal columns, 2 for twice as wide' },
                  },
                },
              },
            },
            required: ['from', 'columns'],
          },
        },
        cover_position: { type: 'number', description: 'Which part of the cover shows: 0 is the top of the picture, 50 the middle, 100 the bottom' },
        remove_cover:   { type: 'boolean', description: 'Take the cover off. The file is kept' },
        start_over:     { type: 'boolean', description: 'Clear the look of every block first, columns included' },
      },
      required: ['id', 'version'],
    },
  },
  {
    name: 'add_picture',
    annotations: { title: 'Add picture', ...WRITES },
    description:
      'Copy a picture from this computer into a page: its cover, or one to place in the text. ' +
      'For the text it returns the markdown line, which you then put in the note with update_node. ' +
      'It takes a file already on this computer (PNG, JPEG, WebP, GIF or AVIF, up to 25 MB) and never downloads one. ' +
      'Only use pictures the user gave you or pointed you to.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        id:   { type: 'string', description: 'Node UUID' },
        path: { type: 'string', description: 'The whole path of the picture' },
        as:   { type: 'string', enum: ['picture', 'cover'], description: 'Where it goes (default picture)' },
        alt:  { type: 'string', description: 'For a picture in the text: what it shows, in a few words' },
        cover_position: { type: 'number', description: 'For a cover: which part shows, 0 (top) to 100 (bottom). Default 50' },
      },
      required: ['id', 'path'],
    },
  },
  {
    name: 'set_project_style',
    annotations: { title: 'Set project style', ...REPLACES_OR_DELETES },
    description:
      'Set the look every page of the project shares: fonts, text size, width and colours. It changes all of them, so agree it with the user first. ' +
      'Only what you pass changes; null puts one back to the default. Colours are hex. Keep text easy to read on the paper. ' +
      'Returns the style as it now is.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        font:          { type: ['string', 'null'], enum: [...FONTS, null], description: 'The text' },
        title_font:    { type: ['string', 'null'], enum: [...FONTS, null], description: 'The page title. null: the same as the text' },
        text_size:     { type: ['string', 'null'], enum: [...Object.keys(TEXT_SIZES), null] },
        page_width:    { type: ['string', 'null'], enum: [...Object.keys(PAGE_WIDTHS), null] },
        title:         { type: ['string', 'null'], description: 'Colour of the page title' },
        headings:      { type: ['string', 'object', 'null'], description: 'Colour of headings, or a gradient { from, to, angle }' },
        text:          { type: ['string', 'null'], description: 'Colour of the text' },
        links:         { type: ['string', 'null'], description: 'Colour of links' },
        paper:         { type: ['string', 'null'], description: 'Colour of the page itself' },
        backdrop:      { type: ['string', 'object', 'null'], description: 'Colour behind the page, or a gradient { from, to, angle }' },
        paper_opacity: { type: ['integer', 'null'], description: '0 to 100: how solid the paper is over the backdrop' },
        paper_corners: { type: ['string', 'null'], enum: ['rounded', 'sharp', null] },
        title_rule:    { type: ['boolean', 'null'], description: 'A thin line under the title' },
      },
    },
  },
  {
    name: 'extract_section',
    annotations: { title: 'Extract section', ...WRITES },
    description:
      'Move a heading\'s section out of a node into a new node of its own. ' +
      'The heading stays behind with a [[wikilink]] where the content was, and a ' +
      'connector is created from the source to the new node. A section runs to the ' +
      'next heading of the same or higher level, so extracting an h2 takes its h3 ' +
      'children with it. Content is MOVED, not copied: exactly one copy survives. ' +
      'Use dry_run first to see what would move.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        id:      { type: 'string', description: 'UUID of the node to extract from' },
        heading: {
          type: 'string',
          description: 'Heading text to extract, with or without leading #s. Case-insensitive.',
        },
        name: {
          type: 'string',
          description: 'Name for the new node (default: the heading text)',
        },
        entity_type: { type: 'string', description: 'Entity type for the new node' },
        folder:      { type: 'string', description: 'Folder for the new file, relative to the project folder' },
        rel_type:    { type: 'string', description: 'Connector type key (default "universal")' },
        direction: {
          type: 'string',
          enum: ['none', 'outgoing', 'incoming', 'bidirectional'],
          description: 'Connector direction from source to new node (default "outgoing")',
        },
        dry_run: {
          type: 'boolean',
          description: 'Preview the move without writing anything',
        },
      },
      required: ['id', 'heading'],
    },
  },
  {
    name: 'inline_section',
    annotations: { title: 'Inline section', ...WRITES, destructiveHint: true },
    description:
      'Fold a node\'s content back into another node: the inverse of extract_section. ' +
      'The content lands where the [[wikilink]] to it already sits, or is appended ' +
      'if there is no such link, and the connector between the two is removed. ' +
      'The target node is DELETED by default, because keeping it would leave the same ' +
      'text in two files. Deletion is refused if the target is connected to anything ' +
      'other than the source. Pass delete_target: false to keep the node as an empty ' +
      'stub instead. Use dry_run first.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        source_id: { type: 'string', description: 'UUID of the node to inline INTO' },
        target_id: { type: 'string', description: 'UUID of the node whose content moves' },
        level: {
          type: 'number',
          description: 'Heading level for the inlined section, 1-6 (default 2)',
        },
        delete_target: {
          type: 'boolean',
          description:
            'Delete the target node once its content has moved (default true). ' +
            'False leaves it in place with an empty body.',
        },
        dry_run: {
          type: 'boolean',
          description: 'Preview the merge without writing anything',
        },
      },
      required: ['source_id', 'target_id'],
    },
  },
]

// ── Property filter evaluation ────────────────────────────────────────────────

/**
 * Resolve a filter field name against a node record.
 *
 * Bare names that are not one of the known top-level columns resolve to entries
 * in `properties`, so `{ role: 'lead' }` reads the way a user expects without
 * requiring the `properties.` prefix. The explicit prefix is still honoured so a
 * property that shares a name with a column (a `status` property, say) stays
 * reachable.
 */
function resolveField(node: Record<string, unknown>, field: string): unknown {
  if (field.startsWith('properties.')) {
    const props = (node['properties'] ?? {}) as Record<string, unknown>
    return props[field.slice('properties.'.length)]
  }

  switch (field) {
    case 'name':
    case 'status':
    case 'category':
    case 'display_name':
    case 'created':
    case 'modified':
    case 'version':
      return node[field]
    case 'type':
    case 'entity_type':
      // data_json stores this as "type" — the Rust NodeData renames it via
      // #[serde(rename = "type")] (see upsertEntity). Accept the TS-side spelling
      // too so a record built from NodeRecord rather than the DB also filters.
      return node['type'] ?? node['entity_type']
    default: {
      const props = (node['properties'] ?? {}) as Record<string, unknown>
      return props[field]
    }
  }
}

/**
 * Order two values.
 *
 * Properties are stored as strings, so a numeric comparison on them would
 * otherwise be lexicographic — '10' < '9' — which is wrong for every numeric
 * property a vault is likely to hold. Compare numerically whenever both sides
 * parse as finite numbers, and fall back to string order otherwise. ISO dates
 * sort correctly as strings, so they need no special case.
 */
function compareValues(a: unknown, b: unknown): number {
  const na = typeof a === 'number' ? a : Number(str(a))
  const nb = typeof b === 'number' ? b : Number(str(b))
  if (Number.isFinite(na) && Number.isFinite(nb) && str(a) !== '' && str(b) !== '') {
    return na === nb ? 0 : na < nb ? -1 : 1
  }
  const sa = str(a)
  const sb = str(b)
  return sa === sb ? 0 : sa < sb ? -1 : 1
}

function looseEquals(actual: unknown, expected: unknown): boolean {
  if (actual == null) return expected == null
  return compareValues(actual, expected) === 0
}

/** Apply one operator object, e.g. `{ $gte: 3, $lt: 10 }`, to a single field. */
function evaluateOperators(actual: unknown, ops: Record<string, unknown>): boolean {
  for (const [op, expected] of Object.entries(ops)) {
    switch (op) {
      case '$eq':  if (!looseEquals(actual, expected)) return false; break
      case '$ne':  if (looseEquals(actual, expected)) return false; break
      case '$gt':  if (actual == null || compareValues(actual, expected) <= 0) return false; break
      case '$gte': if (actual == null || compareValues(actual, expected) <  0) return false; break
      case '$lt':  if (actual == null || compareValues(actual, expected) >= 0) return false; break
      case '$lte': if (actual == null || compareValues(actual, expected) >  0) return false; break

      case '$in':
      case '$nin': {
        if (!Array.isArray(expected)) {
          throw new McpError(ErrorCode.InvalidParams, `${op} expects an array`)
        }
        const hit = expected.some(e => looseEquals(actual, e))
        if (op === '$in' ? !hit : hit) return false
        break
      }

      case '$exists': {
        const present = actual != null && str(actual) !== ''
        if (present !== Boolean(expected)) return false
        break
      }

      case '$regex': {
        let re: RegExp
        try {
          re = new RegExp(str(expected), 'i')
        } catch {
          throw new McpError(ErrorCode.InvalidParams, `Invalid $regex: ${str(expected)}`)
        }
        if (actual == null || !re.test(str(actual))) return false
        break
      }

      default:
        throw new McpError(ErrorCode.InvalidParams, `Unknown filter operator: ${op}`)
    }
  }
  return true
}

function isOperatorObject(v: unknown): v is Record<string, unknown> {
  return (
    typeof v === 'object' &&
    v !== null &&
    !Array.isArray(v) &&
    Object.keys(v).some(k => k.startsWith('$'))
  )
}

/**
 * Evaluate a Mongo-shaped filter against a node record.
 *
 * Supported at field level: $eq $ne $gt $gte $lt $lte $in $nin $exists $regex.
 * Supported at top level: $and $or $not. A bare value is shorthand for $eq.
 */
export function evaluateFilter(node: Record<string, unknown>, filter: unknown): boolean {
  if (filter == null) return true
  if (typeof filter !== 'object' || Array.isArray(filter)) {
    throw new McpError(ErrorCode.InvalidParams, 'filter must be an object')
  }

  for (const [key, condition] of Object.entries(filter as Record<string, unknown>)) {
    if (key === '$and' || key === '$or') {
      if (!Array.isArray(condition)) {
        throw new McpError(ErrorCode.InvalidParams, `${key} expects an array of filters`)
      }
      const results = condition.map(c => evaluateFilter(node, c))
      if (key === '$and' ? !results.every(Boolean) : !results.some(Boolean)) return false
      continue
    }

    if (key === '$not') {
      if (evaluateFilter(node, condition)) return false
      continue
    }

    if (key.startsWith('$')) {
      throw new McpError(ErrorCode.InvalidParams, `Unknown top-level filter operator: ${key}`)
    }

    const actual = resolveField(node, key)
    const ok = isOperatorObject(condition)
      ? evaluateOperators(actual, condition)
      : looseEquals(actual, condition)
    if (!ok) return false
  }

  return true
}

// ── Read tool implementations ─────────────────────────────────────────────────

export function toolSearchNodes(
  db: Database.Database,
  args: Record<string, unknown>,
): unknown {
  const query = String(args.query ?? '').trim()
  const limit = typeof args.limit === 'number' ? Math.min(Math.max(1, args.limit), 100) : 20
  const filter = args.filter ?? null

  // Unchanged from before `filter` existed: no query and no filter is not a
  // request to return the whole vault.
  if (!query && filter == null) return []

  // With a filter the LIMIT can no longer be pushed into SQL — rows are dropped
  // after the query runs, so limiting first would silently under-return. Pull a
  // wider candidate set, filter, then trim.
  const candidateLimit = filter == null ? limit : Math.min(Math.max(limit * 20, 200), 2000)

  let rows: Row[]

  if (query) {
    const ftsQuery = buildFtsQuery(query)
    rows = db
      .prepare(
        `SELECT
           f.entity_id AS id,
           e.name,
           e.entity_type AS type,
           e.status,
           e.data_json,
           CASE
             WHEN instr(lower(e.name),            lower(@query)) > 0 THEN 'name'
             WHEN instr(lower(f.properties_text), lower(@query)) > 0 THEN 'property'
             ELSE 'body'
           END AS match_field,
           snippet(entities_fts, 2, '[', ']', '...', 15) AS snippet,
           rank
         FROM entities_fts f
         JOIN entities e ON e.id = f.entity_id
         WHERE entities_fts MATCH @fts_query
         ORDER BY rank
         LIMIT @limit`,
      )
      .all({ query, fts_query: ftsQuery, limit: candidateLimit }) as Row[]
  } else {
    // Filter-only search: no text to rank by, so order by name for a stable result.
    rows = db
      .prepare(
        `SELECT id, name, entity_type AS type, status, data_json,
                'filter' AS match_field, '' AS snippet
         FROM entities
         ORDER BY name
         LIMIT @limit`,
      )
      .all({ limit: candidateLimit }) as Row[]
  }

  const matched =
    filter == null
      ? rows
      : rows.filter(r => {
          const data = JSON.parse(str(r['data_json']) || '{}') as Record<string, unknown>
          return evaluateFilter(data, filter)
        })

  return matched.slice(0, limit).map(r => ({
    id:          str(r['id']),
    name:        str(r['name']),
    type:        str(r['type']),
    status:      str(r['status']),
    match_field: str(r['match_field']),
    snippet:     str(r['snippet']),
  }))
}

export function toolGetNode(
  db: Database.Database,
  args: Record<string, unknown>,
): unknown {
  const id = String(args.id ?? '')
  const row = db
    .prepare('SELECT file_path, data_json FROM entities WHERE id = ?')
    .get(id) as Row | undefined

  if (!row) {
    throw new McpError(ErrorCode.InvalidParams, `Node not found: ${id}`)
  }

  const data = indexedNode(str(row['data_json']))

  let notes = ''
  try {
    notes = parseMarkdownFile(currentNotePath(db, id, str(row['file_path'])) ?? str(row['file_path'])).body
  } catch {
    // file unreadable — return metadata without notes
  }

  return { ...data, notes }
}

/** The only direction values the app understands. Anything else is not an arrow. */
const DIRECTIONS = ['none', 'outgoing', 'incoming', 'bidirectional'] as const

/**
 * Reject a direction the app cannot render rather than writing it through.
 * `direction` is an untyped String in the Rust layer, so a bad value would be
 * stored happily and then draw as a plain line — the caller would believe it had
 * set an arrow that does not exist.
 */
function parseDirection(raw: unknown): string {
  if (raw == null) return 'none'
  const value = String(raw)
  if (!(DIRECTIONS as readonly string[]).includes(value)) {
    throw new McpError(
      ErrorCode.InvalidParams,
      `Invalid direction "${value}". Expected one of: ${DIRECTIONS.join(', ')}.`,
    )
  }
  return value
}

/** The relationships array create_node and update_node take, held to the same directions as create_edge. */
function parseRelationships(raw: unknown[]): RelationshipRecord[] {
  return raw.map(r => {
    const rel = r as Record<string, unknown>
    const out: RelationshipRecord = {
      target: String(rel['target'] ?? ''),
      rel_type: String(rel['rel_type'] ?? ''),
      direction: parseDirection(rel['direction']),
      properties: (rel['properties'] as Record<string, string>) ?? {},
    }
    if (rel['label'] != null) out.label = String(rel['label'])
    if (rel['influence'] != null) out.influence = String(rel['influence'])
    return out
  })
}

/**
 * How an edge's arrow reads from `nodeId`'s end.
 *
 * The stored value is relative to the edge's own source → target, which is set
 * by whichever end happened to be drawn first and is invisible to the user. The
 * same arrow therefore reads as 'outgoing' from one end and 'incoming' from the
 * other, so it has to be flipped when the queried node is the target. Mirrors
 * src/utils/edgeDirection.ts on the app side.
 */
function effectiveDirection(stored: string, sourceId: string, nodeId: string): string {
  const dir = (DIRECTIONS as readonly string[]).includes(stored) ? stored : 'none'
  if (sourceId === nodeId) return dir
  if (dir === 'outgoing') return 'incoming'
  if (dir === 'incoming') return 'outgoing'
  return dir
}

/** Filter on what the arrow does, not on which end is stored first. */
function matchesDirectionFilter(effective: string, filter: string): boolean {
  switch (filter) {
    // A bidirectional arrow genuinely points both ways, so it matches both.
    case 'outgoing':   return effective === 'outgoing' || effective === 'bidirectional'
    case 'incoming':   return effective === 'incoming' || effective === 'bidirectional'
    case 'undirected': return effective === 'none'
    default:           return true
  }
}

export function toolGetConnections(
  db: Database.Database,
  args: Record<string, unknown>,
): unknown {
  const id = String(args.id ?? '')
  const filter = String(args.direction ?? 'all')

  const exists = db.prepare('SELECT 1 FROM entities WHERE id = ?').get(id)
  if (!exists) throw new McpError(ErrorCode.InvalidParams, `Node not found: ${id}`)

  // Always fetch both ends. Which end is stored as source is an artefact of how
  // the connector was drawn, so it must not decide what the caller sees.
  const rows = db.prepare(`
    SELECT r.edge_id, r.source_id, r.target_id, r.rel_type, r.direction,
           r.label, r.influence, r.properties_json,
           se.name AS source_name, se.entity_type AS source_type,
           te.name AS target_name, te.entity_type AS target_type
    FROM relationships r
    JOIN entities se ON se.id = r.source_id
    JOIN entities te ON te.id = r.target_id
    WHERE r.source_id = ? OR r.target_id = ?`).all(id, id) as Row[]

  return rows
    .map(r => {
      const sourceId = str(r['source_id'])
      const isSource = sourceId === id
      const self  = isSource
        ? { id: sourceId,             name: str(r['source_name']), type: str(r['source_type']) }
        : { id: str(r['target_id']),  name: str(r['target_name']), type: str(r['target_type']) }
      const other = isSource
        ? { id: str(r['target_id']),  name: str(r['target_name']), type: str(r['target_type']) }
        : { id: sourceId,             name: str(r['source_name']), type: str(r['source_type']) }

      return {
        edge_id:    str(r['edge_id']),
        rel_type:   str(r['rel_type']),
        node:       self,
        other:      other,
        direction:  effectiveDirection(str(r['direction']), sourceId, id),
        label:      r['label'] != null ? str(r['label']) : null,
        influence:  r['influence'] != null ? str(r['influence']) : 'normal',
        properties: JSON.parse(str(r['properties_json']) || '{}') as Record<string, string>,
        // Which node's .md file physically holds this relationship. Needed only
        // when editing the file directly; it says nothing about the arrow.
        stored_on:  sourceId,
      }
    })
    .filter(c => matchesDirectionFilter(c.direction, filter))
}

function toolGetSubgraph(
  db: Database.Database,
  args: Record<string, unknown>,
): unknown {
  const rootId = String(args.id ?? '')

  const exists = db.prepare('SELECT 1 FROM entities WHERE id = ?').get(rootId)
  if (!exists) throw new McpError(ErrorCode.InvalidParams, `Node not found: ${rootId}`)

  const depth = Math.min(
    typeof args.depth === 'number' ? Math.max(1, Math.floor(args.depth)) : 1,
    3,
  )

  const visitedNodes = new Set<string>([rootId])
  const visitedEdges = new Set<string>()
  const collectedEdges: Row[] = []

  const relStmt = db.prepare(
    `SELECT edge_id, source_id, target_id, rel_type, direction, label, properties_json
     FROM relationships
     WHERE source_id = ? OR target_id = ?`,
  )
  const nodeStmt = db.prepare('SELECT data_json FROM entities WHERE id = ?')

  let frontier = [rootId]

  for (let d = 0; d < depth; d++) {
    if (frontier.length === 0) break
    const nextFrontier: string[] = []

    for (const nodeId of frontier) {
      const rows = relStmt.all(nodeId, nodeId) as Row[]

      for (const row of rows) {
        const edgeId = str(row['edge_id'])
        if (visitedEdges.has(edgeId)) continue
        visitedEdges.add(edgeId)
        collectedEdges.push(row)

        const srcId = str(row['source_id'])
        const otherId = srcId === nodeId ? str(row['target_id']) : srcId
        if (!visitedNodes.has(otherId)) {
          visitedNodes.add(otherId)
          nextFrontier.push(otherId)
        }
      }
    }

    frontier = nextFrontier
  }

  const nodes = [...visitedNodes].flatMap(nodeId => {
    const row = nodeStmt.get(nodeId) as Row | undefined
    return row ? [indexedNode(str(row['data_json']))] : []
  })

  const edges = collectedEdges.map(r => ({
    edge_id:    str(r['edge_id']),
    source_id:  str(r['source_id']),
    target_id:  str(r['target_id']),
    rel_type:   str(r['rel_type']),
    direction:  str(r['direction']),
    label:      r['label'] != null ? str(r['label']) : null,
    properties: JSON.parse(str(r['properties_json']) || '{}') as Record<string, string>,
  }))

  return { nodes, edges }
}

const ARROW_GLYPH: Record<string, string> = {
  outgoing: '→', incoming: '←', bidirectional: '↔', none: '—',
}

/**
 * The shortest chain of connectors between two nodes.
 *
 * Nodes are found by UUID or by exact name; a name that matches several nodes
 * hands the candidates back rather than guessing. Each hop is stated from the end
 * the route arrives at, so `direction` reads the way the arrow looks on screen.
 */
export function toolFindPath(
  db: Database.Database,
  args: Record<string, unknown>,
): unknown {
  const directionArg = String(args.direction ?? 'any')
  if (directionArg !== 'any' && directionArg !== 'follow') {
    throw new McpError(
      ErrorCode.InvalidParams,
      `Invalid direction "${directionArg}". Expected one of: any, follow.`,
    )
  }
  const format = String(args.format ?? 'json')
  if (format !== 'json' && format !== 'markdown') {
    throw new McpError(
      ErrorCode.InvalidParams,
      `Invalid format "${format}". Expected one of: json, markdown.`,
    )
  }
  const maxHops = Math.min(
    typeof args.max_hops === 'number' ? Math.max(1, Math.floor(args.max_hops)) : 6,
    12,
  )

  const entities = (db
    .prepare('SELECT id, name, entity_type FROM entities')
    .all() as Row[]).map(r => ({
      id: str(r['id']), name: str(r['name']), type: str(r['entity_type']),
    }))
  const byId = new Map(entities.map(e => [e.id, e]))

  /** A UUID wins over a name. More than one match means the name is ambiguous. */
  function resolve(which: 'from' | 'to') {
    const ref = String(args[which] ?? '')
    const byUuid = byId.get(ref)
    if (byUuid) return [byUuid]
    const wanted = ref.trim().toLowerCase()
    const matches = wanted ? entities.filter(e => e.name.trim().toLowerCase() === wanted) : []
    if (matches.length === 0) {
      throw new McpError(ErrorCode.InvalidParams, `Node not found: ${ref}`)
    }
    return matches
  }

  const starts = resolve('from')
  const ends = resolve('to')
  for (const [which, matches] of [['from', starts], ['to', ends]] as const) {
    if (matches.length > 1) {
      return {
        found: false,
        ambiguous: which,
        candidates: matches,
        message:
          `"${String(args[which])}" matches ${matches.length} nodes. ` +
          `Call find_path again with the UUID of the one you mean.`,
      }
    }
  }
  const [a] = starts
  const [b] = ends

  const rows = db.prepare(
    `SELECT r.edge_id, r.source_id, r.target_id, r.rel_type, r.direction, r.label
     FROM relationships r
     JOIN entities se ON se.id = r.source_id
     JOIN entities te ON te.id = r.target_id
     ORDER BY r.edge_id`,
  ).all() as Row[]

  const edgeById = new Map<string, Row>()
  const adj: Adjacency = new Map()
  const add = (from: string, to: string, edgeId: string) => {
    const list = adj.get(from)
    if (list) list.push({ to, edgeId })
    else adj.set(from, [{ to, edgeId }])
  }
  for (const row of rows) {
    const edgeId = str(row['edge_id'])
    const src = str(row['source_id'])
    const tgt = str(row['target_id'])
    edgeById.set(edgeId, row)
    // Crossing from one end, an arrow that points back at that end is a one-way
    // street the wrong way; every other arrow can be crossed.
    const canCross = (from: string) =>
      directionArg === 'any' || effectiveDirection(str(row['direction']), src, from) !== 'incoming'
    if (canCross(src)) add(src, tgt, edgeId)
    if (canCross(tgt)) add(tgt, src, edgeId)
  }

  const route = shortestPath(adj, a.id, b.id, maxHops)
  if (!route) {
    return {
      found: false,
      from: { id: a.id, name: a.name },
      to:   { id: b.id, name: b.name },
      message:
        `No route from ${a.name} to ${b.name} within ${maxHops} hops` +
        (directionArg === 'follow' ? ' following the arrows. Try direction "any".' : '.'),
    }
  }

  const hops = route.edgeIds.map((edgeId, i) => {
    const row = edgeById.get(edgeId)!
    const fromId = route.nodeIds[i]
    const toId = route.nodeIds[i + 1]
    return {
      from:           { id: fromId, name: byId.get(fromId)!.name },
      connector_type: str(row['rel_type']),
      label:          row['label'] != null ? str(row['label']) : null,
      direction:      effectiveDirection(str(row['direction']), str(row['source_id']), fromId),
      to:             { id: toId, name: byId.get(toId)!.name },
    }
  })

  if (format === 'markdown') {
    const lines = hops.map((h, i) =>
      `${i + 1}. ${h.from.name} ${ARROW_GLYPH[h.direction] ?? '—'} ${h.to.name}` +
      ` (${h.connector_type}${h.label ? `: ${h.label}` : ''})`)
    const heading = hops.length === 0
      ? `${a.name} is ${b.name}.`
      : `${hops.length} hop${hops.length === 1 ? '' : 's'} from ${a.name} to ${b.name}:`
    return { found: true, hops: hops.length, markdown: [heading, ...lines].join('\n') }
  }

  return {
    found: true,
    hops: hops.length,
    from: { id: a.id, name: a.name },
    to:   { id: b.id, name: b.name },
    path: hops,
  }
}

/** One node as it appears in an assembled context document. */
interface ContextEntry {
  id: string
  name: string
  type: string
  hop: number
  /** How this node was reached. Null for the root. */
  via: { from: string; rel_type: string; label: string | null; direction: string } | null
  body: string
}

/**
 * Assemble a readable markdown document for a node and everything around it.
 *
 * `get_subgraph` answers "what is the shape here" and returns nodes and edges;
 * answering "what does this say" from that costs one `get_node` call per node.
 * This walks the same BFS but inlines the note bodies, so a caller gets the
 * whole readable neighbourhood in one round trip.
 */
export function toolGetContext(
  db: Database.Database,
  args: Record<string, unknown>,
): unknown {
  const rootId = String(args.id ?? '')

  const rootRow = db
    .prepare('SELECT data_json FROM entities WHERE id = ?')
    .get(rootId) as Row | undefined
  if (!rootRow) throw new McpError(ErrorCode.InvalidParams, `Node not found: ${rootId}`)

  const depth = Math.min(
    typeof args.depth === 'number' ? Math.max(0, Math.floor(args.depth)) : 1,
    3,
  )
  const dryRun = args.dry_run === true
  const maxChars = Math.min(
    typeof args.max_chars === 'number' ? Math.max(1000, Math.floor(args.max_chars)) : 50000,
    200000,
  )

  const directionArg = String(args.direction ?? 'any')
  if (!['any', 'outgoing', 'incoming'].includes(directionArg)) {
    throw new McpError(
      ErrorCode.InvalidParams,
      `Invalid direction "${directionArg}". Expected one of: any, outgoing, incoming.`,
    )
  }
  // `matchesDirectionFilter` treats anything it does not recognise as "match
  // everything", which is exactly what 'any' should do.
  const dirFilter = directionArg === 'any' ? 'all' : directionArg

  const relStmt = db.prepare(
    `SELECT edge_id, source_id, target_id, rel_type, direction, label
     FROM relationships
     WHERE source_id = ? OR target_id = ?`,
  )
  const nodeStmt = db.prepare('SELECT file_path, data_json FROM entities WHERE id = ?')

  /** Read a node's metadata and note body. Missing files degrade to empty text. */
  function loadEntry(
    id: string,
    hop: number,
    via: ContextEntry['via'],
  ): ContextEntry | null {
    const row = nodeStmt.get(id) as Row | undefined
    if (!row) return null
    const data = JSON.parse(str(row['data_json']) || '{}') as Record<string, unknown>
    let body = ''
    try {
      body = parseMarkdownFile(currentNotePath(db, id, str(row['file_path'])) ?? str(row['file_path'])).body.trim()
    } catch {
      // Unreadable or unparseable file — keep the node, drop the text.
    }
    return {
      id,
      name: str(data['name']),
      // "type" is the key in data_json; see the serde note in upsertEntity.
      type: str(data['type'] ?? data['entity_type']),
      hop,
      via,
      body,
    }
  }

  const rootEntry = loadEntry(rootId, 0, null)
  if (!rootEntry) throw new McpError(ErrorCode.InvalidParams, `Node not found: ${rootId}`)

  const entries: ContextEntry[] = [rootEntry]
  const visitedNodes = new Set<string>([rootId])
  const visitedEdges = new Set<string>()
  let edgeCount = 0

  let frontier: Array<{ id: string; name: string }> = [{ id: rootId, name: rootEntry.name }]

  for (let d = 0; d < depth; d++) {
    if (frontier.length === 0) break
    const nextFrontier: Array<{ id: string; name: string }> = []

    for (const current of frontier) {
      const rows = relStmt.all(current.id, current.id) as Row[]

      for (const row of rows) {
        const edgeId = str(row['edge_id'])
        const srcId = str(row['source_id'])

        // Resolve the arrow from this node's end before filtering. Which end is
        // stored as source is an artefact of drawing order, so filtering on
        // source_id here would drop half the graph.
        const effective = effectiveDirection(str(row['direction']), srcId, current.id)
        if (!matchesDirectionFilter(effective, dirFilter)) continue

        if (!visitedEdges.has(edgeId)) {
          visitedEdges.add(edgeId)
          edgeCount++
        }

        const otherId = srcId === current.id ? str(row['target_id']) : srcId
        if (visitedNodes.has(otherId)) continue
        visitedNodes.add(otherId)

        const entry = loadEntry(otherId, d + 1, {
          from: current.name,
          rel_type: str(row['rel_type']),
          label: row['label'] != null ? str(row['label']) : null,
          direction: effective,
        })
        if (!entry) continue

        entries.push(entry)
        nextFrontier.push({ id: otherId, name: entry.name })
      }
    }

    frontier = nextFrontier
  }

  // Render. Heading level tracks hop distance so the hierarchy is visible.
  const sections = entries.map(e => {
    const hashes = '#'.repeat(Math.min(e.hop + 1, 6))
    const relation = e.via
      ? ` — ${e.via.rel_type}${e.via.label ? ` (${e.via.label})` : ''} from ${e.via.from}`
      : ''
    const header = `${hashes} ${e.name} [${e.type}]${relation}`
    return e.body ? `${header}\n\n${e.body}` : `${header}\n\n_(no notes)_`
  })

  const full = sections.join('\n\n')
  const truncated = full.length > maxChars

  if (dryRun) {
    return {
      root: { id: rootEntry.id, name: rootEntry.name, type: rootEntry.type },
      node_count: entries.length,
      edge_count: edgeCount,
      estimated_chars: full.length,
      would_truncate: truncated,
      max_chars: maxChars,
    }
  }

  return {
    root: { id: rootEntry.id, name: rootEntry.name, type: rootEntry.type },
    node_count: entries.length,
    edge_count: edgeCount,
    char_count: Math.min(full.length, maxChars),
    truncated,
    markdown: truncated ? `${full.slice(0, maxChars)}\n\n_[truncated at max_chars]_` : full,
  }
}

/**
 * Drop a leading YAML frontmatter block.
 *
 * The reference documents are themselves nodes in the help vault, so they carry
 * the usual frontmatter: ids, timestamps, relationships. That is vault
 * bookkeeping, and sending it to a model is pure noise ahead of the prose.
 * A document with no frontmatter, or an unterminated block, is returned intact.
 */
export function stripFrontmatter(raw: string): string {
  if (!raw.startsWith('---\n')) return raw.trim()
  const close = raw.indexOf('\n---\n', 4)
  if (close === -1) return raw.trim()
  return raw.slice(close + 5).trim()
}

/**
 * Serve one of the reference documents the desktop app installs.
 *
 * These are the same files the app offers as downloads and the same ones the
 * in-app assistant reads, so an MCP client gets identical depth without the user
 * having to install anything. The directory belongs to the app rather than this
 * package, so absence is an expected state, not a failure.
 */
export function readReferenceDoc(filename: string, label: string, dir = helpWorldDir()): unknown {
  try {
    // Help is sorted into folders, and a page can move between them, so it's found by name.
    // What the app keeps of its own there (.filamental) is not help.
    const found = readdirSync(dir, { recursive: true, encoding: 'utf-8' }).find((p) => !p.startsWith('.') && basename(p) === filename)
    return { filename, content: stripFrontmatter(readFileSync(join(dir, found ?? filename), 'utf-8')) }
  } catch {
    return {
      filename,
      content: null,
      error:
        `The ${label} is not available. It ships with the Filamental desktop app ` +
        `and is expected in ${dir}. Continue using the tool descriptions and the ` +
        `server instructions, which cover the essentials.`,
    }
  }
}

function toolListNodeTypes(vaultPath: string): unknown {
  try {
    const raw = readFileSync(join(vaultPath, '.filamental', 'entity_types.json'), 'utf-8')
    return JSON.parse(raw) as object
  } catch {
    return {}
  }
}

function toolListConnectorTypes(vaultPath: string): unknown {
  try {
    const raw = readFileSync(join(vaultPath, '.filamental', 'connector_types.json'), 'utf-8')
    return JSON.parse(raw) as object
  } catch {
    return {}
  }
}

// ── Defining the vocabulary ───────────────────────────────────────────────────
// As the in-app AI does it (`mergeEntityTypes` / `mergeConnectorTypes` in
// src/ai/typeDefinitions.ts): a key already there keeps every setting the call does not
// pass. The app's watcher sees the file change and every window reloads it.

/** The app's palette for a category given no colour (TYPE_COLOURS in backup.rs). */
const TYPE_COLOURS = ['#3b82f6', '#22c55e', '#f97316', '#a855f7', '#06b6d4', '#ef4444', '#eab308', '#ec4899', '#14b8a6', '#8b5cf6']

type Def = Record<string, unknown>

function readVocabularyFile(vaultPath: string, file: string): Record<string, Def> {
  try {
    const parsed = JSON.parse(readFileSync(join(vaultPath, '.filamental', file), 'utf-8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function writeVocabularyFile(vaultPath: string, file: string, data: Record<string, Def>): void {
  mkdirSync(join(vaultPath, '.filamental'), { recursive: true })
  writeFileSync(join(vaultPath, '.filamental', file), JSON.stringify(data, null, 2), 'utf-8')
}

/** The definitions passed, each with a usable key, or a refusal naming what is wrong. */
function definitions(raw: unknown, what: string): Def[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new McpError(ErrorCode.InvalidParams, `${what} must be a non-empty array`)
  return raw.map((d) => {
    const def = (d ?? {}) as Def
    const key = classificationKey(str(def.key) || str(def.label))
    if (!key) throw new McpError(ErrorCode.InvalidParams, `Each of ${what} needs a key made of letters or digits`)
    if (!str(def.label).trim()) throw new McpError(ErrorCode.InvalidParams, `"${key}" needs a label`)
    return { ...def, key, label: str(def.label).trim() }
  })
}

export function toolDefineEntityTypes(vaultPath: string, args: Record<string, unknown>): unknown {
  const defs = definitions(args.types, 'types')
  const current = readVocabularyFile(vaultPath, 'entity_types.json')
  // A new label would leave the category's folder behind, and the app would read that
  // folder as a second category, so renaming stays in the app, which moves the folder.
  const folderOf = (label: string) => folderName(label).toLowerCase()
  const renames: string[] = []
  const subsOf = new Map<string, Def[]>()
  for (const d of defs) {
    const was = current[d.key as string]
    if (was && folderOf(str(was.label || d.key)) !== folderOf(d.label as string)) renames.push(`"${str(was.label || d.key)}" to "${d.label}"`)
    if (d.subtypes == null || (Array.isArray(d.subtypes) && d.subtypes.length === 0)) continue
    const subs = definitions(d.subtypes, `subtypes of "${d.key}"`)
    subsOf.set(d.key as string, subs)
    const known = (was?.subtypes ?? {}) as Record<string, Def>
    for (const s of subs) {
      const old = known[s.key as string]
      if (old && folderOf(str(old.label || s.key)) !== folderOf(s.label as string)) renames.push(`"${str(old.label || s.key)}" to "${s.label}"`)
    }
  }
  if (renames.length > 0) {
    throw new McpError(
      ErrorCode.InvalidParams,
      `Renaming a category is done in Filamental, which moves its folder too: ${renames.join(', ')}. Nothing was changed.`,
    )
  }
  let fresh = 0
  for (const d of defs) {
    const key = d.key as string
    const existing = current[key] ?? {}
    const subtypes = { ...((existing.subtypes ?? {}) as Record<string, Def>) }
    for (const s of subsOf.get(key) ?? []) {
      const colour = str(s.colour) || str(subtypes[s.key as string]?.colour)
      subtypes[s.key as string] = { ...subtypes[s.key as string], label: s.label, ...(colour ? { colour } : {}) }
    }
    current[key] = {
      colour: str(d.colour) || str(existing.colour) ||
        TYPE_COLOURS[(Object.keys(current).length + fresh++) % TYPE_COLOURS.length],
      default_properties: existing.default_properties ?? {},
      icon:     str(d.icon) || str(existing.icon) || 'sphere',
      label:    d.label,
      subtypes,
      ...(existing.description != null ? { description: existing.description } : {}),
    }
  }
  writeVocabularyFile(vaultPath, 'entity_types.json', current)
  return { entity_types: Object.keys(current) }
}

export function toolDefineConnectorTypes(vaultPath: string, args: Record<string, unknown>): unknown {
  const defs = definitions(args.connectors, 'connectors')
  const current = readVocabularyFile(vaultPath, 'connector_types.json')
  const num = (v: unknown, fallback: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)
  for (const d of defs) {
    const key = d.key as string
    const existing = current[key] ?? {}
    current[key] = {
      ...existing,
      colour:             str(d.colour) || existing.colour || '#22c55e',
      directionality:     d.directionality === 'unidirectional' || d.directionality === 'none'
        ? d.directionality : existing.directionality ?? 'none',
      label:              d.label,
      line_weight_override: existing.line_weight_override ?? null,
      // 1 holds its nodes tightest, 5 loosest (attractionToEdgeConfig in the app).
      physics_attraction: Math.min(5, Math.max(1, Math.round(num(d.physics_attraction, existing.physics_attraction ?? 3) as number))),
      rest_length:        existing.rest_length ?? 150,
      style:              d.style === 'dashed' || d.style === 'solid' ? d.style : existing.style ?? 'solid',
      subtypes:           existing.subtypes ?? {},
      thickness:          num(d.thickness, existing.thickness ?? 1),
      trigger:            existing.trigger ?? null,
    }
  }
  writeVocabularyFile(vaultPath, 'connector_types.json', current)
  return { connector_types: Object.keys(current) }
}

/**
 * Merges into the property register (`.filamental/properties.json`) as the app's register
 * does: a known key keeps its place and takes the new label, format and options; a new one
 * goes on the end. The app adopts every key notes carry as text, so this is for formats.
 */
export function toolDefineProperties(vaultPath: string, args: Record<string, unknown>): unknown {
  const raw = args.properties
  if (!Array.isArray(raw) || raw.length === 0) throw new McpError(ErrorCode.InvalidParams, 'properties must be a non-empty array')
  const file = join(vaultPath, '.filamental', 'properties.json')
  let register: Def[] = []
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf-8'))
    if (Array.isArray(parsed?.properties)) register = parsed.properties
  } catch { /* no register yet */ }
  for (const d of raw.map(d => (d ?? {}) as Def)) {
    const label = str(d.label).trim()
    const key = str(d.key).trim() || classificationKey(label)
    if (!key || !label) throw new McpError(ErrorCode.InvalidParams, 'Each property needs a key and a label')
    if (key === 'nebula' || key.startsWith('_')) {
      throw new McpError(ErrorCode.InvalidParams, `"${key}" is kept by Filamental and is not a property of the register`)
    }
    const field = (PROPERTY_FIELDS as readonly string[]).includes(str(d.field)) ? str(d.field) : 'text'
    const options = Array.isArray(d.options) ? d.options.map(str).filter(Boolean) : []
    const def: Def = { key, label, field, ...(options.length > 0 && (field === 'choice' || field === 'tags') ? { options } : {}) }
    const at = register.findIndex(p => p.key === key)
    if (at >= 0) register[at] = def
    else register.push(def)
  }
  mkdirSync(join(vaultPath, '.filamental'), { recursive: true })
  writeFileSync(file, JSON.stringify({ version: 1, properties: register }, null, 2), 'utf-8')
  return { properties: register.map(p => p.key) }
}

/** A category key this project has, or none: an unknown one would become a folder, and so a category. */
function assertCategory(vaultPath: string, entityType: string): void {
  const known = unknownCategory(vaultPath, entityType)
  if (!known) return
  throw new McpError(
    ErrorCode.InvalidParams,
    `Unknown category "${entityType}". This project's categories are: ${known.join(', ') || 'none'}. ` +
    'Use one of these, or define it first with define_entity_types.',
  )
}

/**
 * Refuses a connector type the project does not define. The app draws such an edge
 * in its fallback grey with no row in the Connectors panel, so the user has nothing to
 * recolour or edit: define it first with define_connector_types. A sub-type is a path
 * under a defined parent ("owns/majority"), so only the first segment is checked. `kept`
 * are types already on the note: rewriting an edge it has is never refused.
 */
function assertConnectorTypes(vaultPath: string, relTypes: string[], kept: string[] = []): void {
  const defined = Object.keys(toolListConnectorTypes(vaultPath) as Record<string, unknown>)
  const base = (t: string) => t.split('/')[0]
  const missing = [...new Set(relTypes.filter(t => !defined.includes(base(t)) && !kept.includes(t)))]
  if (missing.length === 0) return
  throw new McpError(
    ErrorCode.InvalidParams,
    `Unknown connector type ${missing.map(t => `"${t}"`).join(', ')}. This project's connector types ` +
    `are: ${defined.join(', ') || 'none'}. Use one of these, or define ` +
    `it first with define_connector_types.`,
  )
}

/**
 * The Structure section of an Export for AI file, over the index. The same
 * function the app runs (structureReport.generated.ts), so the two cannot
 * disagree about what "load-bearing" means. Note bodies come from the search
 * index, which holds them, rather than from reading every file.
 */
export function toolGetStructureReport(db: Database.Database, vaultPath: string): unknown {
  const nodes = (db.prepare(
    `SELECT e.id, e.name, e.entity_type, e.data_json, f.body
     FROM entities e LEFT JOIN entities_fts f ON f.entity_id = e.id
     ORDER BY e.id`,
  ).all() as Row[]).map(r => {
    const data = JSON.parse(str(r['data_json']) || '{}') as { properties?: Record<string, string> }
    return {
      id:         str(r['id']),
      name:       str(r['name']),
      type:       str(r['entity_type']),
      body:       r['body'] != null ? str(r['body']) : '',
      properties: data.properties ?? {},
    }
  })
  const edges = (db.prepare(
    'SELECT source_id, target_id, rel_type FROM relationships ORDER BY edge_id',
  ).all() as Row[]).map(r => ({
    source_id: str(r['source_id']), target_id: str(r['target_id']), rel_type: str(r['rel_type']),
  }))

  const markdown = buildStructureSection({
    nodes,
    edges,
    entity_types:    toolListNodeTypes(vaultPath),
    connector_types: toolListConnectorTypes(vaultPath),
  })
  return {
    node_count: nodes.length,
    edge_count: edges.length,
    markdown:   markdown || 'This space has no nodes yet.',
  }
}

export function toolGetVaultInfo(db: Database.Database, vaultPath: string): unknown {
  const nodeRow = db
    .prepare('SELECT COUNT(*) AS node_count FROM entities')
    .get() as Row
  const edgeRow = db
    .prepare('SELECT COUNT(*) AS edge_count FROM relationships')
    .get() as Row

  const nodeCount = Number(nodeRow['node_count'] ?? 0)
  const edgeCount = Number(edgeRow['edge_count'] ?? 0)

  let entityTypes: string[] = []
  let connectorTypes: string[] = []

  try {
    const raw = readFileSync(join(vaultPath, '.filamental', 'entity_types.json'), 'utf-8')
    entityTypes = Object.keys(JSON.parse(raw) as Record<string, unknown>)
  } catch { /* non-fatal */ }

  try {
    const raw = readFileSync(join(vaultPath, '.filamental', 'connector_types.json'), 'utf-8')
    connectorTypes = Object.keys(JSON.parse(raw) as Record<string, unknown>)
  } catch { /* non-fatal */ }

  // The property register (`.filamental/properties.json`): the keys notes already use,
  // each with its field type, so a value is written the way the app reads it.
  let properties: unknown[] = []
  try {
    const raw = JSON.parse(readFileSync(join(vaultPath, '.filamental', 'properties.json'), 'utf-8'))
    if (Array.isArray(raw?.properties)) properties = raw.properties
  } catch { /* non-fatal */ }

  return {
    path:            resolve(vaultPath),
    node_count:      nodeCount,
    edge_count:      edgeCount,
    entity_types:    entityTypes,
    connector_types: connectorTypes,
    properties,
  }
}

// ── Write tool implementations ────────────────────────────────────────────────

export function toolCreateNode(
  db: Database.Database,
  vaultPath: string,
  args: Record<string, unknown>,
): unknown {
  const name = validateName(args.name)
  // The free plan's node cap, as the app applies it (see freeCap.ts).
  if (freeCapReached(db, vaultPath)) throw new McpError(ErrorCode.InvalidRequest, NODE_LIMIT_MESSAGE)
  const entityType = typeof args.entity_type === 'string' ? args.entity_type : 'unclassified'
  const properties = (args.properties as Record<string, string>) ?? {}
  const notes = typeof args.notes === 'string' ? args.notes : ''

  assertCategory(vaultPath, entityType)
  const relationships = parseRelationships((args.relationships as unknown[]) ?? [])
  assertConnectorTypes(vaultPath, relationships.map(r => r.rel_type))

  const id = randomUUID()
  const now = new Date().toISOString()

  const node: NodeRecord = {
    id,
    name,
    entity_type: entityType,
    status: 'active',
    created: now,
    modified: now,
    modified_by: 'filamental-mcp',
    version: 1,
    properties,
    relationships,
    attachments: [],
    composition_mode: 'atomic',
    child_view_id: '',
    has_notes: notes.trim().length > 0,
  }
  if (typeof args.display_name === 'string' && args.display_name !== '') node.display_name = args.display_name

  // A category is a folder: the note is written straight into its category's (filing.ts).
  const folderPath = categoryDir(resolve(vaultPath), loadVocabulary(vaultPath), entityType)
  mkdirSync(folderPath, { recursive: true })
  const filePath = findAvailablePath(join(folderPath, `${sanitiseFilename(name)}.md`))

  const markdown = serialiseMarkdown(node, notes)
  writeFileSync(filePath, markdown, 'utf-8')

  upsertEntity(db, node, filePath, notes)

  return { id, file_path: filePath }
}

export function toolUpdateNode(
  db: Database.Database,
  vaultPath: string,
  args: Record<string, unknown>,
): unknown {
  const id = String(args.id ?? '').trim()
  if (!id) throw new McpError(ErrorCode.InvalidParams, 'id is required')

  const entityRow = db
    .prepare('SELECT file_path, data_json FROM entities WHERE id = ?')
    .get(id) as Row | undefined

  if (!entityRow) throw new McpError(ErrorCode.InvalidParams, `Node not found: ${id}`)

  const filePath = notePathForWrite(db, id, str(entityRow['file_path']))
  const { node: existingNode, body } = readNoteForWrite(filePath)
  let existingBody = body

  // Snapshot before applying changes so we can skip the write if nothing changed
  const beforeSnapshot = JSON.stringify({
    name: existingNode.name,
    entity_type: existingNode.entity_type,
    status: existingNode.status,
    properties: existingNode.properties,
    relationships: existingNode.relationships,
    display_name: existingNode.display_name ?? null,
  })
  const beforeBody = existingBody

  // Apply updates — only mutate supplied fields
  const oldName = existingNode.name
  const oldType = existingNode.entity_type
  if (typeof args.name === 'string') {
    existingNode.name = validateName(args.name)
  }
  if (typeof args.entity_type === 'string' && args.entity_type !== oldType) {
    assertCategory(vaultPath, args.entity_type)
    existingNode.entity_type = args.entity_type
  }
  if (args.properties != null) {
    existingNode.properties = mergeProperties(existingNode.properties, args.properties as Record<string, unknown>)
  }
  if (Array.isArray(args.relationships)) {
    const next = parseRelationships(args.relationships as unknown[])
    assertConnectorTypes(vaultPath, next.map(r => r.rel_type), existingNode.relationships.map(r => r.rel_type))
    // The list replaces the links, and the tool has no word for reading order, so a link that stays keeps its place.
    for (const rel of next) {
      rel.order = existingNode.relationships.find(r => r.target === rel.target && r.rel_type === rel.rel_type)?.order
    }
    existingNode.relationships = next
  }
  if (typeof args.notes === 'string') {
    existingBody = args.notes
  }
  if (typeof args.display_name === 'string') {
    existingNode.display_name = args.display_name === '' ? null : args.display_name
  }

  const afterSnapshot = JSON.stringify({
    name: existingNode.name,
    entity_type: existingNode.entity_type,
    status: existingNode.status,
    properties: existingNode.properties,
    relationships: existingNode.relationships,
    display_name: existingNode.display_name ?? null,
  })

  const changed = afterSnapshot !== beforeSnapshot || existingBody !== beforeBody

  if (changed) {
    existingNode.modified = new Date().toISOString()
    existingNode.modified_by = 'filamental-mcp'
    existingNode.version += 1
  }

  existingNode.has_notes = existingBody.trim().length > 0

  writeNodeFile(filePath, existingNode, existingBody)

  // As the app does it: a renamed note's file takes the new name, a note whose category
  // changed moves to that category's folder, and every [[link]] to the old name follows.
  let finalPath = filePath
  if (existingNode.name !== oldName) {
    const stem = sanitiseFilename(existingNode.name)
    if (stem !== basename(finalPath, '.md')) {
      const renamed = findAvailablePath(join(dirname(finalPath), `${stem}.md`))
      renameSync(finalPath, renamed)
      finalPath = renamed
    }
  }
  if (existingNode.entity_type !== oldType && existingNode.category !== 'bridge') {
    finalPath = fileInto(resolve(vaultPath), finalPath, existingNode.entity_type, findAvailablePath)
  }

  upsertEntity(db, existingNode, finalPath, existingBody)
  if (existingNode.name !== oldName) renameLinks(db, id, oldName, existingNode.name)

  return { id, file_path: finalPath }
}

/** `rename_entity_references` in the app: every other note's `[[old]]` becomes `[[new]]`. */
function renameLinks(db: Database.Database, id: string, oldName: string, newName: string): void {
  const from = `[[${oldName}]]`
  const to   = `[[${newName}]]`
  const rows = db.prepare('SELECT id, file_path FROM entities WHERE id != ?').all(id) as Row[]
  for (const row of rows) {
    const path = currentNotePath(db, str(row['id']), str(row['file_path']))
    if (!path || !path.toLowerCase().endsWith('.md')) continue
    let text: string
    try { text = readFileSync(path, 'utf-8') } catch { continue }
    if (!text.includes(from)) continue
    writeFileSync(path, text.split(from).join(to), 'utf-8')
    try {
      const { node, body } = parseMarkdownFile(path)
      upsertEntity(db, node, path, body)
    } catch { /* the app re-reads it */ }
  }
}

/**
 * The property that holds a node's nebula names, comma-separated. Mirrors
 * NEBULA_KEY and the list rules in the app's src/utils/nodeNebula.ts.
 */
const NEBULA_KEY = 'nebula'

function nebulaNames(raw: string | undefined): string[] {
  const out: string[] = []
  for (const part of (raw ?? '').split(',')) {
    const name = part.trim()
    if (name && !out.includes(name)) out.push(name)
  }
  return out
}

const cleanNebulaName = (v: unknown) => str(v).replace(/,/g, ' ').replace(/\s+/g, ' ').trim()

export function toolRenameNebula(
  db: Database.Database,
  vaultPath: string,
  args: Record<string, unknown>,
): unknown {
  const from = cleanNebulaName(args.from)
  const to   = cleanNebulaName(args.to)
  if (!from || !to) throw new McpError(ErrorCode.InvalidParams, 'from and to are both required')

  const rows = db.prepare('SELECT id, file_path, data_json FROM entities').all() as Row[]
  const members: string[] = []
  for (const row of rows) {
    // The file is the truth; the index only finds the candidates.
    let properties: Record<string, string>
    try {
      properties = parseMarkdownFile(currentNotePath(db, str(row['id']), str(row['file_path'])) ?? str(row['file_path'])).node.properties ?? {}
    } catch {
      try { properties = (JSON.parse(str(row['data_json'])).properties ?? {}) as Record<string, string> }
      catch { continue }
    }
    const names = nebulaNames(properties[NEBULA_KEY])
    if (!names.includes(from)) continue
    members.push(str(row['id']))
    if (from === to) continue
    const next = [...new Set(names.map((n) => (n === from ? to : n)))]
    toolUpdateNode(db, vaultPath, { id: str(row['id']), properties: { ...properties, [NEBULA_KEY]: next.join(', ') } })
  }
  if (members.length === 0) {
    throw new McpError(ErrorCode.InvalidParams, `No node is in a nebula called "${from}"`)
  }
  return { from, to, members }
}

export function toolDeleteNode(
  db: Database.Database,
  args: Record<string, unknown>,
): unknown {
  const id = String(args.id ?? '').trim()
  if (!id) throw new McpError(ErrorCode.InvalidParams, 'id is required')

  const entityRow = db
    .prepare('SELECT file_path FROM entities WHERE id = ?')
    .get(id) as Row | undefined

  if (!entityRow) throw new McpError(ErrorCode.InvalidParams, `Node not found: ${id}`)

  const filePath = currentNotePath(db, id, str(entityRow['file_path'])) ?? str(entityRow['file_path'])
  const name = str((db.prepare('SELECT name FROM entities WHERE id = ?').get(id) as Row | undefined)?.['name'])

  try {
    if (existsSync(filePath)) {
      unlinkSync(filePath)
    }
  } catch (err) {
    throw new McpError(ErrorCode.InternalError, `Failed to delete file: ${err}`)
  }

  deleteEntity(db, id)
  forgetNode(db, id, name)

  return { deleted: true, file_path: filePath }
}

/**
 * As the app deletes (`delete_and_hold`): every other note loses its connections to the
 * deleted node, and its `[[links]]` to it become plain words, so nothing points at a
 * node that is gone.
 */
function forgetNode(db: Database.Database, id: string, name: string): void {
  const link = `[[${name}]]`
  const rows = db.prepare('SELECT id, file_path FROM entities').all() as Row[]
  for (const row of rows) {
    const path = currentNotePath(db, str(row['id']), str(row['file_path']))
    if (!path || !path.toLowerCase().endsWith('.md')) continue
    let note: { node: NodeRecord; body: string }
    try { note = parseMarkdownFile(path) } catch { continue }
    const kept = note.node.relationships.filter(r => r.target !== id)
    const body = name && note.body.includes(link) ? note.body.split(link).join(name) : note.body
    if (kept.length === note.node.relationships.length && body === note.body) continue
    note.node.relationships = kept
    note.node.modified = new Date().toISOString()
    note.node.modified_by = 'filamental-mcp'
    note.node.version += 1
    writeNodeFile(path, note.node, body)
    upsertEntity(db, note.node, path, body)
  }
}

// ── Edge tool implementations ─────────────────────────────────────────────────

export function toolCreateEdge(
  db: Database.Database,
  vaultPath: string,
  args: Record<string, unknown>,
): unknown {
  const sourceId = String(args.source_id ?? '').trim()
  const targetId = String(args.target_id ?? '').trim()
  const relType  = String(args.rel_type  ?? '').trim()

  if (!sourceId) throw new McpError(ErrorCode.InvalidParams, 'source_id is required')
  if (!targetId) throw new McpError(ErrorCode.InvalidParams, 'target_id is required')
  if (!relType)  throw new McpError(ErrorCode.InvalidParams, 'rel_type is required')
  assertConnectorTypes(vaultPath, [relType])

  // Verify both nodes exist
  const srcRow = db.prepare('SELECT file_path, data_json FROM entities WHERE id = ?').get(sourceId) as Row | undefined
  if (!srcRow) throw new McpError(ErrorCode.InvalidParams, `Source node not found: ${sourceId}`)
  const tgtExists = db.prepare('SELECT 1 FROM entities WHERE id = ?').get(targetId)
  if (!tgtExists) throw new McpError(ErrorCode.InvalidParams, `Target node not found: ${targetId}`)

  // Check for duplicate
  const edgeId = `${sourceId}__${targetId}__${relType}`
  const existing = db.prepare('SELECT 1 FROM relationships WHERE edge_id = ?').get(edgeId)
  if (existing) throw new McpError(ErrorCode.InvalidParams, `Edge already exists: ${edgeId}`)

  const filePath = notePathForWrite(db, sourceId, str(srcRow['file_path']))
  const { node, body } = readNoteForWrite(filePath)

  const newRel: RelationshipRecord = {
    target:    targetId,
    rel_type:  relType,
    direction: parseDirection(args.direction),
    properties: (args.properties as Record<string, string>) ?? {},
  }
  if (args.label    != null) newRel.label    = String(args.label)
  if (args.influence != null) newRel.influence = String(args.influence)

  node.relationships.push(newRel)
  node.modified    = new Date().toISOString()
  node.modified_by = 'filamental-mcp'
  node.version    += 1

  writeNodeFile(filePath, node, body)
  upsertEntity(db, node, filePath, body)

  return { edge_id: edgeId, source_id: sourceId, target_id: targetId }
}

function toolDeleteEdge(
  db: Database.Database,
  args: Record<string, unknown>,
): unknown {
  const sourceId = String(args.source_id ?? '').trim()
  const targetId = String(args.target_id ?? '').trim()
  const relType  = String(args.rel_type  ?? '').trim()

  if (!sourceId) throw new McpError(ErrorCode.InvalidParams, 'source_id is required')
  if (!targetId) throw new McpError(ErrorCode.InvalidParams, 'target_id is required')
  if (!relType)  throw new McpError(ErrorCode.InvalidParams, 'rel_type is required')

  const edgeId = `${sourceId}__${targetId}__${relType}`
  const edgeRow = db.prepare('SELECT 1 FROM relationships WHERE edge_id = ?').get(edgeId)
  if (!edgeRow) throw new McpError(ErrorCode.InvalidParams, `Edge not found: ${edgeId}`)

  const srcRow = db.prepare('SELECT file_path, data_json FROM entities WHERE id = ?').get(sourceId) as Row | undefined
  if (!srcRow) throw new McpError(ErrorCode.InvalidParams, `Source node not found: ${sourceId}`)

  const filePath = notePathForWrite(db, sourceId, str(srcRow['file_path']))
  const { node, body } = readNoteForWrite(filePath)

  const before = node.relationships.length
  node.relationships = node.relationships.filter(
    r => !(r.target === targetId && r.rel_type === relType),
  )

  if (node.relationships.length === before) {
    // Edge was in SQLite but not in file — remove from DB only (repair path)
    db.prepare('DELETE FROM relationships WHERE edge_id = ?').run(edgeId)
    return { deleted: true, edge_id: edgeId }
  }

  node.modified    = new Date().toISOString()
  node.modified_by = 'filamental-mcp'
  node.version    += 1

  writeNodeFile(filePath, node, body)
  upsertEntity(db, node, filePath, body)

  return { deleted: true, edge_id: edgeId }
}

// ── Markdown section surgery ──────────────────────────────────────────────────

/**
 * Which lines of a body are inside a fenced code block.
 *
 * Headings are found by line prefix, and a '# comment' inside a shell or Python
 * fence looks exactly like an h1. Without this, extracting a section from a note
 * containing code would cut the document at the wrong place.
 */
function fencedLines(lines: string[]): boolean[] {
  const inFence: boolean[] = new Array(lines.length).fill(false)
  let fence: string | null = null

  lines.forEach((line, i) => {
    const m = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
    if (fence == null && m) {
      fence = m[1]![0]!
      inFence[i] = true
      return
    }
    if (fence != null) {
      inFence[i] = true
      // A closing fence is the same character, at least as long, nothing after it.
      if (m && m[1]![0] === fence && /^\s{0,3}(`{3,}|~{3,})\s*$/.test(line)) fence = null
    }
  })

  return inFence
}

interface FoundSection {
  level: number
  title: string
  /** Line index of the heading itself. */
  start: number
  /** Exclusive line index where the section ends. */
  end: number
  /** Section text with the heading line removed. */
  content: string
}

/** Normalise a heading for matching: strip #s, trim, casefold. */
function normaliseHeading(raw: string): string {
  return raw.replace(/^\s*#+\s*/, '').trim().toLowerCase()
}

/**
 * Locate a heading and the extent of its section.
 *
 * A section runs from its heading to the next heading of the same or higher
 * level, so extracting an h2 takes its h3 children with it.
 */
function findSection(body: string, heading: string): FoundSection | null {
  const lines = body.split('\n')
  const fenced = fencedLines(lines)
  const wanted = normaliseHeading(heading)

  let start = -1
  let level = 0

  for (let i = 0; i < lines.length; i++) {
    if (fenced[i]) continue
    const m = /^(#{1,6})\s+(.*)$/.exec(lines[i]!)
    if (!m) continue
    if (normaliseHeading(m[2]!) === wanted) {
      start = i
      level = m[1]!.length
      break
    }
  }

  if (start === -1) return null

  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (fenced[i]) continue
    const m = /^(#{1,6})\s+/.exec(lines[i]!)
    if (m && m[1]!.length <= level) {
      end = i
      break
    }
  }

  return {
    level,
    title: /^#{1,6}\s+(.*)$/.exec(lines[start]!)![1]!.trim(),
    start,
    end,
    content: lines.slice(start + 1, end).join('\n').trim(),
  }
}

/** Splice a replacement block in place of lines [start, end). */
function replaceLines(body: string, start: number, end: number, replacement: string[]): string {
  const lines = body.split('\n')
  lines.splice(start, end - start, ...replacement)
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** Persist a node's frontmatter and body, and refresh its index row. */
function writeNode(
  db: Database.Database,
  filePath: string,
  node: NodeRecord,
  body: string,
): void {
  node.modified = new Date().toISOString()
  node.modified_by = 'filamental-mcp'
  node.version += 1
  node.has_notes = body.trim().length > 0
  writeNodeFile(filePath, node, body)
  upsertEntity(db, node, filePath, body)
}

/** Load a node from its file for a rewrite. */
function loadNodeForEdit(
  db: Database.Database,
  id: string,
  what: string,
): { node: NodeRecord; body: string; filePath: string } {
  const row = db
    .prepare('SELECT file_path, data_json FROM entities WHERE id = ?')
    .get(id) as Row | undefined
  if (!row) throw new McpError(ErrorCode.InvalidParams, `${what} not found: ${id}`)

  const filePath = notePathForWrite(db, id, str(row['file_path']))
  return { ...readNoteForWrite(filePath), filePath }
}

/**
 * Move a heading's section out of a node into a new node of its own, leaving a
 * wikilink behind and creating a connector between the two.
 *
 * Content is moved, never copied: the section is removed from the source in the
 * same operation that writes it to the new node, so there is still exactly one
 * copy of it in the vault.
 */
export function toolExtractSection(
  db: Database.Database,
  vaultPath: string,
  args: Record<string, unknown>,
): unknown {
  const id = String(args.id ?? '').trim()
  const heading = String(args.heading ?? '').trim()
  if (!id) throw new McpError(ErrorCode.InvalidParams, 'id is required')
  if (!heading) throw new McpError(ErrorCode.InvalidParams, 'heading is required')

  const { node, body, filePath } = loadNodeForEdit(db, id, 'Node')

  const section = findSection(body, heading)
  if (!section) {
    throw new McpError(
      ErrorCode.InvalidParams,
      `Heading not found in node ${id}: "${heading}"`,
    )
  }
  if (!section.content) {
    throw new McpError(
      ErrorCode.InvalidParams,
      `Section "${section.title}" is empty; nothing to extract.`,
    )
  }

  const newName = typeof args.name === 'string' && args.name.trim()
    ? args.name.trim()
    : section.title
  // Universal by default: every project has it, and it is the one a new node is joined by.
  const relType = String(args.rel_type ?? 'universal').trim() || 'universal'
  assertConnectorTypes(vaultPath, [relType])
  const direction = parseDirection(args.direction ?? 'outgoing')

  if (args.dry_run === true) {
    return {
      would_create: { name: newName, entity_type: args.entity_type ?? 'unclassified' },
      section: { title: section.title, level: section.level, chars: section.content.length },
      source: { id, name: node.name, file_path: filePath },
      rel_type: relType,
      direction,
      preview: section.content.slice(0, 500),
    }
  }

  const created = toolCreateNode(db, vaultPath, {
    name: newName,
    entity_type: args.entity_type,
    notes: section.content,
    folder: args.folder,
  }) as { id: string; file_path: string }

  // Leave the heading in place so the document still reads, with a wikilink
  // where the content used to be.
  const newBody = replaceLines(body, section.start, section.end, [
    '#'.repeat(section.level) + ' ' + section.title,
    '',
    `[[${newName}]]`,
    '',
  ])

  node.relationships.push({
    target: created.id,
    rel_type: relType,
    direction,
    properties: {},
  })

  writeNode(db, filePath, node, newBody)

  return {
    extracted_node: { id: created.id, name: newName, file_path: created.file_path },
    source: { id, name: node.name, file_path: filePath },
    edge: { source_id: id, target_id: created.id, rel_type: relType, direction },
    chars_moved: section.content.length,
  }
}

/**
 * Fold a node's content back into another node: the inverse of extract_section.
 *
 * The target is deleted by default, because leaving it would put the same text
 * in two files and the vault's rule is that a `.md` file is the one copy of its
 * content. Deletion is refused when the target is connected to anything besides
 * the source, since that would silently break relationships this operation was
 * never asked to touch.
 */
export function toolInlineSection(
  db: Database.Database,
  args: Record<string, unknown>,
): unknown {
  const sourceId = String(args.source_id ?? '').trim()
  const targetId = String(args.target_id ?? '').trim()
  if (!sourceId) throw new McpError(ErrorCode.InvalidParams, 'source_id is required')
  if (!targetId) throw new McpError(ErrorCode.InvalidParams, 'target_id is required')
  if (sourceId === targetId) {
    throw new McpError(ErrorCode.InvalidParams, 'source_id and target_id must differ')
  }

  const src = loadNodeForEdit(db, sourceId, 'Source node')
  const tgt = loadNodeForEdit(db, targetId, 'Target node')

  const deleteTarget = args.delete_target !== false

  // Connections the target has to anything other than the source.
  const foreignEdges = (
    db.prepare(
      `SELECT edge_id, source_id, target_id FROM relationships
       WHERE (source_id = @t OR target_id = @t)
         AND NOT (source_id = @s AND target_id = @t)
         AND NOT (source_id = @t AND target_id = @s)`,
    ).all({ t: targetId, s: sourceId }) as Row[]
  ).map(r => str(r['edge_id']))

  if (deleteTarget && foreignEdges.length > 0) {
    throw new McpError(
      ErrorCode.InvalidParams,
      `Refusing to delete "${tgt.node.name}": it is still connected to ` +
        `${foreignEdges.length} other node(s). Inline it with delete_target: false ` +
        `to keep the node, or remove those connectors first.`,
    )
  }

  const level = typeof args.level === 'number' ? Math.min(Math.max(1, args.level), 6) : 2
  const sectionLines = [
    '#'.repeat(level) + ' ' + tgt.node.name,
    '',
    tgt.body.trim(),
    '',
  ]

  // Prefer to land the content where the wikilink already points, so the
  // document keeps its shape. Fall back to appending.
  const lines = src.body.split('\n')
  const linkIdx = lines.findIndex(
    l => l.trim() === `[[${tgt.node.name}]]`,
  )

  const newBody =
    linkIdx === -1
      ? `${src.body.trim()}\n\n${sectionLines.join('\n')}`.replace(/\n{3,}/g, '\n\n').trim()
      : replaceLines(src.body, linkIdx, linkIdx + 1, sectionLines)

  if (args.dry_run === true) {
    return {
      would_inline: { id: targetId, name: tgt.node.name, chars: tgt.body.trim().length },
      into: { id: sourceId, name: src.node.name },
      placement: linkIdx === -1 ? 'appended' : 'replaced wikilink in place',
      delete_target: deleteTarget,
      foreign_edges: foreignEdges.length,
      preview: newBody.slice(0, 500),
    }
  }

  // Drop connectors between the two that live on the source's file.
  src.node.relationships = src.node.relationships.filter(r => r.target !== targetId)

  writeNode(db, src.filePath, src.node, newBody)

  let deleted = false
  if (deleteTarget) {
    toolDeleteNode(db, { id: targetId })
    deleted = true
  } else {
    // Content moved out, so the target must not keep a second copy of it.
    writeNode(db, tgt.filePath, tgt.node, '')
  }

  return {
    inlined: { id: targetId, name: tgt.node.name },
    into: { id: sourceId, name: src.node.name, file_path: src.filePath },
    placement: linkIdx === -1 ? 'appended' : 'replaced wikilink in place',
    target_deleted: deleted,
    chars_moved: tgt.body.trim().length,
  }
}

// ── Pages (page.ts) ───────────────────────────────────────────────────────────

/** A node's note as a page: where it is, what it says, and which names are pages. */
function openPage(db: Database.Database, args: Record<string, unknown>) {
  const id = String(args.id ?? '').trim()
  const row = db.prepare('SELECT file_path FROM entities WHERE id = ?').get(id) as Row | undefined
  if (!row) throw new McpError(ErrorCode.InvalidParams, `Node not found: ${id}`)
  const filePath = notePathForWrite(db, id, str(row['file_path']))
  if (!filePath.toLowerCase().endsWith('.md')) {
    throw new McpError(ErrorCode.InvalidParams, 'That node is a file (a picture, a PDF), so it has no page of its own.')
  }
  const { node, body } = readNoteForWrite(filePath)
  const names = new Set((db.prepare('SELECT name FROM entities').all() as Row[]).map(r => str(r['name']).toLowerCase()))
  const note: PageNote = { id, name: node.name, body, cover_image: node.cover_image, cover_position_y: node.cover_position_y }
  return { filePath, node, body, note, resolves: (name: string) => names.has(name.toLowerCase()) }
}

function saveCover(db: Database.Database, page: ReturnType<typeof openPage>, file: string | null, position: unknown): void {
  const at = Number(position ?? page.node.cover_position_y ?? 50)
  if (!Number.isFinite(at) || at < 0 || at > 100) {
    throw new McpError(ErrorCode.InvalidParams, 'cover_position must be from 0 (top of the picture) to 100 (bottom).')
  }
  page.note.cover_image      = page.node.cover_image      = file
  page.note.cover_position_y = page.node.cover_position_y = file ? at : null
  writeNode(db, page.filePath, page.node, page.body)
}

export function toolReadPage(db: Database.Database, vaultPath: string, args: Record<string, unknown>): unknown {
  const { note, resolves } = openPage(db, args)
  return readPage(vaultPath, note, resolves)
}

export function toolFormatPage(db: Database.Database, vaultPath: string, args: Record<string, unknown>): unknown {
  const page = openPage(db, args)
  if (args.cover_position != null && !page.node.cover_image) {
    throw new McpError(ErrorCode.InvalidParams, 'This page has no cover. Give it one with add_picture first.')
  }
  const result = formatPage(vaultPath, page.note, page.resolves, args)
  if (args.remove_cover === true) saveCover(db, page, null, null)
  else if (args.cover_position != null) saveCover(db, page, page.node.cover_image!, args.cover_position)
  else return result
  return readPage(vaultPath, page.note, page.resolves)
}

export function toolAddPicture(db: Database.Database, vaultPath: string, args: Record<string, unknown>): unknown {
  const page = openPage(db, args)
  const { file, cover } = addPicture(vaultPath, page.note, args)
  if (cover) {
    saveCover(db, page, file, args.cover_position ?? 50)
    return { file, cover: true }
  }
  const alt = String(args.alt ?? '').replace(/[[\]\s]+/g, ' ').trim()
  return { file, markdown: `![${alt}](${file})`, next: 'Put this line in the note with update_node, on a line of its own with a blank line either side.' }
}

// ── Connection briefing ───────────────────────────────────────────────────────

// ── Server factory ────────────────────────────────────────────────────────────

export function createServer(
  getDb: () => Database.Database,
  getVaultPath: () => string,
  getSchemaHint: () => string | null,
  createProject?: (name: string) => Promise<unknown>,
): Server {
  const server = new Server(
    { name: 'filamental', version: '0.2.22' },
    // `instructions` is delivered in the initialize response and surfaced to the
    // model by the client, so the user does not have to install anything for the
    // assistant to know how a Filamental space works.
    { capabilities: { tools: {} }, instructions: INSTRUCTIONS },
  )

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }))

  server.setRequestHandler(CallToolRequestSchema, async request => {
    const { name, arguments: args = {} } = request.params
    const a = args as Record<string, unknown>

    // Before the open project is looked for: there may not be one yet.
    if (name === 'create_project' && createProject) {
      return { content: [{ type: 'text' as const, text: JSON.stringify(await createProject(str(a.name)), null, 2) }] }
    }

    // Resolve db and vaultPath fresh on every call so vault switches are transparent
    const db        = getDb()
    const vaultPath = getVaultPath()

    try {
      let result: unknown
      switch (name) {
        case 'search_nodes':         result = toolSearchNodes(db, a);                    break
        case 'get_node':             result = toolGetNode(db, a);                        break
        case 'get_connections':      result = toolGetConnections(db, a);                 break
        case 'get_subgraph':         result = toolGetSubgraph(db, a);                    break
        case 'find_path':            result = toolFindPath(db, a);                       break
        case 'get_structure_report': result = toolGetStructureReport(db, vaultPath);     break
        case 'get_context':          result = toolGetContext(db, a);                     break
        case 'list_node_types':      result = toolListNodeTypes(vaultPath);              break
        case 'list_connector_types': result = toolListConnectorTypes(vaultPath);         break
        case 'define_entity_types':    result = toolDefineEntityTypes(vaultPath, a);    break
        case 'define_connector_types': result = toolDefineConnectorTypes(vaultPath, a); break
        case 'define_properties':      result = toolDefineProperties(vaultPath, a);     break
        case 'get_project_info':
        case 'get_vault_info':       result = toolGetVaultInfo(db, vaultPath);           break // its name before 0.2.16
        case 'create_node':          result = toolCreateNode(db, vaultPath, a);          break
        case 'update_node':          result = toolUpdateNode(db, vaultPath, a);          break
        case 'rename_nebula':        result = toolRenameNebula(db, vaultPath, a);        break
        case 'delete_node':          result = toolDeleteNode(db, a);                     break
        case 'create_edge':          result = toolCreateEdge(db, vaultPath, a);          break
        case 'delete_edge':          result = toolDeleteEdge(db, a);                     break
        case 'read_skill_guide':
          result = readReferenceDoc('filamental_SKILL.md', 'skill guide')
          break
        case 'read_format_reference':
          result = readReferenceDoc('filamental_format_reference.md', 'format reference')
          break
        case 'read_page':            result = toolReadPage(db, vaultPath, a);            break
        case 'format_page':          result = toolFormatPage(db, vaultPath, a);          break
        case 'add_picture':          result = toolAddPicture(db, vaultPath, a);          break
        case 'set_project_style':    result = setProjectStyle(vaultPath, a);             break
        case 'extract_section':      result = toolExtractSection(db, vaultPath, a);      break
        case 'inline_section':       result = toolInlineSection(db, a);                  break
        default:
          throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${name}`)
      }

      return {
        content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
      }
    } catch (err) {
      if (err instanceof McpError) throw err
      // Append version hint only if there is one — keeps the message clean when versions match
      const hint = getSchemaHint()
      const base = String(err)
      throw new McpError(
        ErrorCode.InternalError,
        hint ? `${base}\n\n${hint}` : base,
      )
    }
  })

  return server
}
