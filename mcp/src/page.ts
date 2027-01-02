// Filamental MCP Server — page.ts
// How a note looks as a page in the Publisher: read it, set it, add pictures.
//
// The words of a page are its markdown and only its markdown. These tools write
// the look beside it (.filamental/layouts/{id}.json) and never touch the text.
// Reading the blocks, and finding each one again after the words change, is the
// app's own code, copied here by scripts/build-graph-algorithms.mjs.

import { createHash } from 'crypto'
import { copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readSync, closeSync, statSync, writeFileSync } from 'fs'
import { basename, extname, isAbsolute, join } from 'path'
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js'
import { readPageBlocks, wordsOf, type PageBlock, type PageRun, type PageTable } from './pageBlocks.generated.js'
import { applyDocFormat, extractDocFormat } from './docFormatOverlay.generated.js'
import { lineLink, readCardSettings, writeCardSettings, type CardFormat } from './cardModel.generated.js'
import type { DocFormat } from './docFormat.generated.js'

const bad = (message: string) => new McpError(ErrorCode.InvalidParams, message)

// ── What a page can look like ───────────────────────────────────────────────
// Each list is the app's own; src/__tests__/blocknote/mcpPage.test.ts fails if one drifts.

export const BACKGROUNDS = ['default', 'gray', 'blue', 'green', 'yellow', 'orange', 'red', 'purple', 'pink'] as const
export const ALIGNMENTS  = ['left', 'center', 'right'] as const
export const DIVIDERS    = ['thin', 'thick', 'double', 'squiggle'] as const
export const CARDS       = ['tile', 'wide'] as const
export const FONTS = [
  'IBM Plex Sans', 'Inter', 'Poppins', 'DM Sans', 'Nunito', 'Dosis', 'Gruppo', 'Space Grotesk', 'Syne', 'Cardo',
  'Source Serif 4', 'Shantell Sans',
]
/** In pixels, as the app stores them. */
export const TEXT_SIZES:  Record<string, number> = { small: 15, medium: 17, large: 19 }
export const PAGE_WIDTHS: Record<string, number> = { narrow: 640, standard: 780, wide: 960 }

const WORDS = ['background', 'align']
/** Which settings each kind of block takes. */
export const TAKES: Record<string, string[]> = {
  paragraph:        [...WORDS, 'card'],
  heading:          WORDS,
  bulletListItem:   WORDS,
  numberedListItem: WORDS,
  checkListItem:    WORDS,
  quote:            ['background'],
  table:            ['cells'],
  image:            [...WORDS, 'width', 'caption'],
  video:            [...WORDS, 'width', 'caption'],
  embed:            ['align', 'width'],
  divider:          ['divider'],
  codeBlock:        [],
}
/** The block property each setting is kept in. */
export const PROP: Record<string, string> = {
  background: 'backgroundColor', align: 'textAlignment', divider: 'style', width: 'previewWidth', caption: 'caption', card: 'card',
}

const KIND: Record<string, string> = {
  bulletListItem: 'bullet', numberedListItem: 'numbered item', checkListItem: 'task', codeBlock: 'code', embed: 'video player', image: 'picture',
}

// ── Files ───────────────────────────────────────────────────────────────────

const metaDir    = (project: string) => join(project, '.filamental')
const layoutPath = (project: string, id: string) => join(metaDir(project), 'layouts', `${safeId(id)}.json`)
const assetsDir  = (project: string, id: string) => join(metaDir(project), 'assets', safeId(id))

/** An id becomes a file name, so it may not climb out of the folder. */
function safeId(id: string): string {
  if (!id || /[\\/]|\.\./.test(id)) throw bad('That is not a node id.')
  return id
}

function readJson(path: string): Record<string, unknown> | null {
  if (!existsSync(path)) return null
  const parsed = JSON.parse(readFileSync(path, 'utf-8').replace(/^﻿/, '')) as unknown
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
}

/** The look on disk. An older kind, or one that won't read, is left to the app to bring up to date. */
function readLook(project: string, id: string): DocFormat | undefined {
  let raw: Record<string, unknown> | null
  try { raw = readJson(layoutPath(project, id)) } catch { throw bad('This page\'s look could not be read, so it was left untouched.') }
  if (!raw) return undefined
  if (raw['version'] !== 3) {
    throw bad('This page\'s look was saved by an older Filamental. Open the page in the Publisher and change anything on it once, then try again.')
  }
  return raw as unknown as DocFormat
}

/** Names the text a set of block numbers belongs to. */
const versionOf = (body: string) => createHash('sha256').update(body.replace(/\r\n/g, '\n').trim()).digest('hex').slice(0, 10)

// ── Blocks, numbered ────────────────────────────────────────────────────────

interface Numbered { n: number; block: PageBlock; depth: number }

/** Every block in reading order, numbered from 1. Columns are how blocks sit, not blocks. */
function numbered(blocks: PageBlock[]): Numbered[] {
  const out: Numbered[] = []
  const visit = (list: PageBlock[], depth: number) => {
    for (const block of list) {
      if (block.type === 'columnList' || block.type === 'column') { visit(block.children ?? [], depth); continue }
      out.push({ n: out.length + 1, block, depth })
      visit(block.children ?? [], depth + 1)
    }
  }
  visit(blocks, 0)
  return out
}

/** The code blocks that show as something else. */
const DRAWN: Record<string, string> = { chart: 'chart', mermaid: 'diagram', math: 'equation' }

const short = (s: string) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > 90 ? `${t.slice(0, 88)}…` : t }

function describe({ n, block, depth }: Numbered): Record<string, unknown> {
  const p = block.props
  const out: Record<string, unknown> = { n, kind: DRAWN[String(p['language'])] ?? KIND[block.type] ?? block.type }
  if (block.type === 'heading') out['level'] = p['level']
  if (depth) out['inside_a_list_item'] = true

  if (block.type === 'table') {
    const { rows } = block.content as PageTable
    out['rows'] = rows.length
    out['columns'] = rows[0]?.cells.length ?? 0
    out['first_row'] = short((rows[0]?.cells ?? []).map((c) => wordsOf(c.content)).join(' | '))
    const cells = rows.flatMap((row, r) => row.cells.flatMap((c, i) => {
      const bg = c.props['backgroundColor'], fg = c.props['textColor']
      return bg || fg ? [{ row: r + 1, column: i + 1, ...(bg ? { background: bg } : {}), ...(fg ? { text_color: fg } : {}) }] : []
    }))
    if (cells.length) out['cells'] = cells
  } else if (Array.isArray(block.content)) {
    const words = short(wordsOf(block.content as PageRun[]))
    if (words) out['text'] = words
    if (block.type === 'paragraph' && lineLink(block.content)) out['can_be_card'] = true
  } else if (p['url']) {
    out['file'] = p['url']
    if (p['name']) out['name'] = p['name']
  }

  for (const [setting, prop] of Object.entries(PROP)) {
    const value = p[prop]
    if (value === undefined || value === '' || value === 'default' || (setting === 'width' && !value)) continue
    out[setting] = setting === 'card' ? readCardSettings(value).format : value
  }
  return out
}

/** The columns on a page, by the numbers of the blocks in them. */
function columnsOf(blocks: PageBlock[]): { from: number; columns: { blocks: number; width: number }[] }[] {
  const at = new Map(numbered(blocks).map(({ n, block }) => [block, n]))
  return blocks.filter((b) => b.type === 'columnList').map((group) => {
    const cols = (group.children ?? []).map((c) => ({ blocks: c.children?.length ?? 0, width: Number(c.props['width'] ?? 1) }))
    return { from: at.get(numbered([group])[0].block)!, columns: cols }
  })
}

// ── read_page ───────────────────────────────────────────────────────────────

export interface PageNote { id: string; name: string; body: string; cover_image?: string | null; cover_position_y?: number | null }

export function readPage(project: string, note: PageNote, resolves: (name: string) => boolean): Record<string, unknown> {
  const blocks = applyDocFormat(readPageBlocks(note.body, resolves), readLook(project, note.id)) as PageBlock[]
  const columns = columnsOf(blocks)
  return {
    id: note.id,
    name: note.name,
    version: versionOf(note.body),
    blocks: numbered(blocks).map(describe),
    ...(columns.length ? { columns } : {}),
    cover: note.cover_image ? { file: note.cover_image, position: note.cover_position_y ?? 50 } : null,
    project_style: readStyle(project),
  }
}

// ── format_page ─────────────────────────────────────────────────────────────

const oneOf = (list: readonly string[], value: unknown, what: string): string => {
  if (typeof value !== 'string' || !list.includes(value)) throw bad(`${what} must be one of: ${list.join(', ')}.`)
  return value
}

/** Checks one block's settings and returns the properties they become. Undefined clears one. */
function propsFor(at: Numbered, wants: Record<string, unknown>): Record<string, unknown> {
  const { n, block } = at
  const kind = KIND[block.type] ?? block.type
  const takes = TAKES[block.type] ?? []
  const out: Record<string, unknown> = {}
  for (const [setting, value] of Object.entries(wants)) {
    if (setting === 'n' || setting === 'cells') continue
    if (!(setting in PROP)) throw bad(`Block ${n}: there is no setting called "${setting}".`)
    if (!takes.includes(setting)) {
      throw bad(`Block ${n} is a ${kind}, which has no ${setting}.${takes.length ? ` It takes: ${takes.join(', ')}.` : ''}`)
    }
    if (value === null) { out[PROP[setting]] = undefined; continue }
    switch (setting) {
      case 'background': out[PROP[setting]] = oneOf(BACKGROUNDS, value, `Block ${n}: background`); break
      case 'align':      out[PROP[setting]] = oneOf(ALIGNMENTS, value, `Block ${n}: align`); break
      case 'divider':    out[PROP[setting]] = oneOf(DIVIDERS, value, `Block ${n}: divider`); break
      case 'caption':    out[PROP[setting]] = String(value).slice(0, 300); break
      case 'width': {
        const width = Number(value)
        if (!Number.isFinite(width) || width < 60 || width > 1600) throw bad(`Block ${n}: width is in pixels, from 60 to 1600. The page is usually 780 wide.`)
        out[PROP[setting]] = Math.round(width)
        break
      }
      case 'card':
        if (!lineLink(block.content)) throw bad(`Block ${n} can't be a card: a card is made from a line holding nothing but one link, to a page ([[Name]]) or a website.`)
        out[PROP[setting]] = writeCardSettings({ format: oneOf(CARDS, value, `Block ${n}: card`) as CardFormat })
    }
  }
  return out
}

function setCells(at: Numbered, cells: unknown): void {
  if (at.block.type !== 'table') throw bad(`Block ${at.n} is not a table, so it has no cells.`)
  if (!Array.isArray(cells)) throw bad(`Block ${at.n}: cells must be a list.`)
  const { rows } = at.block.content as PageTable
  for (const c of cells as Record<string, unknown>[]) {
    // No row, or no column, means the whole of the other.
    const rowsAt = c['row'] == null ? rows.map((_, i) => i) : [Number(c['row']) - 1]
    for (const r of rowsAt) {
      const row = rows[r]
      if (!row) throw bad(`Block ${at.n}: the table has ${rows.length} rows; there is no row ${String(c['row'])}.`)
      const colsAt = c['column'] == null ? row.cells.map((_, i) => i) : [Number(c['column']) - 1]
      for (const i of colsAt) {
        const cell = row.cells[i]
        if (!cell) throw bad(`Block ${at.n}: the table has ${row.cells.length} columns; there is no column ${String(c['column'])}.`)
        if (c['background'] !== undefined) cell.props['backgroundColor'] = oneOf(BACKGROUNDS, c['background'] ?? 'default', `Block ${at.n}: cell background`)
        if (c['text_color'] !== undefined) cell.props['textColor'] = oneOf(BACKGROUNDS, c['text_color'] ?? 'default', `Block ${at.n}: cell text_color`)
      }
    }
  }
}

/** Blocks laid side by side. The whole set of columns on the page, replacing any before. */
function withColumns(flat: PageBlock[], groups: unknown): PageBlock[] {
  if (!Array.isArray(groups)) throw bad('columns must be a list.')
  const top = new Map<number, number>()
  const at = numbered(flat)
  flat.forEach((b, i) => top.set(at.find((x) => x.block === b)!.n, i))

  const runs = (groups as Record<string, unknown>[]).map((g) => {
    const from = Number(g['from'])
    const start = top.get(from)
    if (start === undefined) throw bad(`Columns can't start at block ${String(g['from'])}: use the number of a block that isn't inside a list item.`)
    const cols = (Array.isArray(g['columns']) ? g['columns'] : []) as Record<string, unknown>[]
    if (cols.length < 2 || cols.length > 4) throw bad(`The columns from block ${from}: give 2 to 4.`)
    const spec = cols.map((c) => {
      const count = Number(c['blocks'] ?? 1), width = Number(c['width'] ?? 1)
      if (!Number.isInteger(count) || count < 1) throw bad(`The columns from block ${from}: each column holds 1 block or more.`)
      if (!Number.isFinite(width) || width < 0.2 || width > 4) throw bad(`The columns from block ${from}: width is a share, from 0.2 to 4, with 1 for equal columns.`)
      return { count, width }
    })
    return { from, start, end: start + spec.reduce((n, c) => n + c.count, 0), spec }
  }).sort((a, b) => a.start - b.start)

  runs.forEach((run, i) => {
    if (run.end > flat.length) throw bad(`The columns from block ${run.from} run past the end of the page.`)
    if (i && run.start < runs[i - 1].end) throw bad(`The columns from block ${run.from} overlap the ones before.`)
  })

  const out: PageBlock[] = []
  let next = 0
  for (const run of runs) {
    out.push(...flat.slice(next, run.start))
    let from = run.start
    out.push({
      type: 'columnList', props: {},
      children: run.spec.map(({ count, width }) => ({
        type: 'column', props: { width }, children: flat.slice(from, (from += count)),
      })),
    })
    next = run.end
  }
  return [...out, ...flat.slice(next)]
}

export function formatPage(
  project: string, note: PageNote, resolves: (name: string) => boolean, args: Record<string, unknown>,
): Record<string, unknown> {
  if (args['version'] !== versionOf(note.body)) {
    throw bad('The page\'s words have changed since you read it, so its block numbers may have too. Call read_page again and use its version.')
  }
  const plain = readPageBlocks(note.body, resolves)
  let blocks = (args['start_over'] === true ? plain : applyDocFormat(plain, readLook(project, note.id))) as PageBlock[]
  const at = numbered(blocks)

  for (const wants of (Array.isArray(args['blocks']) ? args['blocks'] : []) as Record<string, unknown>[]) {
    const target = at[Number(wants['n']) - 1]
    if (!target) throw bad(`There is no block ${String(wants['n'])}: this page has ${at.length}.`)
    Object.assign(target.block.props, propsFor(target, wants))
    if (wants['cells'] !== undefined) setCells(target, wants['cells'])
  }

  if (args['columns'] !== undefined) {
    const flat = blocks.flatMap((b) => (b.type === 'columnList' ? (b.children ?? []).flatMap((c) => c.children ?? []) : [b]))
    blocks = withColumns(flat, args['columns'])
  }

  mkdirSync(join(metaDir(project), 'layouts'), { recursive: true })
  writeFileSync(layoutPath(project, note.id), JSON.stringify(extractDocFormat(blocks) ?? { version: 3 }, null, 2), 'utf-8')
  return readPage(project, note, resolves)
}

// ── add_picture ─────────────────────────────────────────────────────────────

/** Pictures the app shows, by how their files begin. A name alone proves nothing. */
const PICTURES: Record<string, (head: Buffer) => boolean> = {
  png:  (h) => h.subarray(0, 4).toString('latin1') === '\x89PNG',
  jpg:  (h) => h[0] === 0xff && h[1] === 0xd8,
  gif:  (h) => h.subarray(0, 4).toString('latin1') === 'GIF8',
  webp: (h) => h.subarray(0, 4).toString('latin1') === 'RIFF' && h.subarray(8, 12).toString('latin1') === 'WEBP',
  // The same box opens every MP4 film, so it has to name AVIF too.
  avif: (h) => h.subarray(4, 8).toString('latin1') === 'ftyp' && /avi[fs]/.test(h.subarray(8).toString('latin1')),
}
const HEAD_BYTES = 64
const MAX_PICTURE = 25 * 1024 * 1024

/** Checks the file is a picture and returns the ending it should have. */
function pictureType(path: string): string {
  // Even asking whether \\server\photo.png exists makes Windows sign in to that server, so it's refused before
  // anything looks. Words in a document could have put the address there.
  if (!isAbsolute(path) || /^[\\/]{2}/.test(path)) throw bad('path must be the whole path of a picture on this computer.')
  if (!existsSync(path) || !statSync(path).isFile()) throw bad(`There is no file at ${path}.`)
  const size = statSync(path).size
  if (size > MAX_PICTURE) throw bad(`That picture is ${Math.round(size / 1048576)} MB. The most is 25.`)
  const head = Buffer.alloc(HEAD_BYTES)
  const fd = openSync(path, 'r')
  try { readSync(fd, head, 0, HEAD_BYTES, 0) } finally { closeSync(fd) }
  const type = Object.keys(PICTURES).find((t) => PICTURES[t](head))
  if (!type) throw bad('That file is not a picture Filamental shows. Use a PNG, JPEG, WebP, GIF or AVIF.')
  return type
}

/** Copies the picture into the page's own folder and returns its place in the project. */
export function addPicture(project: string, note: PageNote, args: Record<string, unknown>): { file: string; cover: boolean } {
  const path = String(args['path'] ?? '')
  const type = pictureType(path)
  const dir  = assetsDir(project, note.id)
  mkdirSync(dir, { recursive: true })

  const cover = args['as'] === 'cover'
  let name: string
  if (cover) {
    // Two cover files take turns, as they do in the app, so the one in use is never written over.
    const inUse = basename(note.cover_image ?? '')
    name = `${inUse.startsWith('cover.') ? 'cover-alt' : 'cover'}.${type}`
  } else {
    const stem = basename(path, extname(path)).normalize('NFKD').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'picture'
    name = `${stem}.${type}`
    for (let i = 2; existsSync(join(dir, name)) || /^cover(-alt)?\./.test(name); i++) name = `${stem}-${i}.${type}`
  }
  copyFileSync(path, join(dir, name))
  return { file: `.filamental/assets/${note.id}/${name}`, cover }
}

// ── set_project_style ───────────────────────────────────────────────────────

const HEX = /^#[0-9a-f]{6}$/i
const hex = (value: unknown, what: string): string => {
  if (typeof value !== 'string' || !HEX.test(value)) throw bad(`${what} must be a colour such as #1a1a1a.`)
  return value.toLowerCase()
}
const between = (value: unknown, min: number, max: number, what: string): number => {
  const n = Number(value)
  if (!Number.isFinite(n) || n < min || n > max) throw bad(`${what} must be from ${min} to ${max}.`)
  return Math.round(n)
}
/** One colour, or two and an angle for a gradient. */
const fill = (value: unknown, what: string): Record<string, unknown> => {
  if (value && typeof value === 'object') {
    const g = value as Record<string, unknown>
    return { type: 'gradient', angle: between(g['angle'] ?? 180, 0, 360, `${what}: angle`), from: hex(g['from'], `${what}: from`), to: hex(g['to'], `${what}: to`) }
  }
  return { type: 'solid', color: hex(value, what) }
}

type Setter = { at: string; colour: boolean; read: (value: unknown, what: string) => unknown }
const STYLE: Record<string, Setter> = {
  font:          { at: 'font',         colour: false, read: (v, w) => oneOf(FONTS, v, w) },
  title_font:    { at: 'title_font',   colour: false, read: (v, w) => oneOf(FONTS, v, w) },
  text_size:     { at: 'font_size',    colour: false, read: (v, w) => TEXT_SIZES[oneOf(Object.keys(TEXT_SIZES), v, w)] },
  page_width:    { at: 'page_width',   colour: false, read: (v, w) => PAGE_WIDTHS[oneOf(Object.keys(PAGE_WIDTHS), v, w)] },
  title:         { at: 'title',        colour: true,  read: hex },
  headings:      { at: 'heading',      colour: true,  read: fill },
  text:          { at: 'body',         colour: true,  read: hex },
  links:         { at: 'link',         colour: true,  read: hex },
  paper:         { at: 'page',         colour: true,  read: hex },
  backdrop:      { at: 'canvas',       colour: true,  read: fill },
  paper_opacity: { at: 'paperOpacity', colour: true,  read: (v, w) => between(v, 0, 100, w) },
  paper_corners: { at: 'paperCorners', colour: true,  read: (v, w) => oneOf(['rounded', 'sharp'], v, w) },
  title_rule:    { at: 'titleRule',    colour: true,  read: (v) => v === true },
}

/** WCAG contrast between two #rrggbb colours. */
function contrast(a: string, b: string): number {
  const light = (hexed: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const v = parseInt(hexed.slice(i, i + 2), 16) / 255
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl
  }
  const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/** Words that would be hard to read where they sit. Only plain colours that were set are compared. */
function hardToRead(style: Record<string, unknown>): string[] {
  const plain = (v: unknown) => {
    const colour = v && typeof v === 'object' ? (v as Record<string, unknown>)['color'] : v
    return typeof colour === 'string' && HEX.test(colour) ? colour : null
  }
  return ([
    ['text', 'paper', 'The text'], ['title', 'paper', 'The title'], ['headings', 'paper', 'The headings'], ['links', 'paper', 'The links'],
    ['title', 'backdrop', 'A card (its words take the title colour, on the backdrop)'],
  ] as const).flatMap(([on, under, what]) => {
    const a = plain(style[on]), b = plain(style[under])
    return a && b && contrast(a, b) < 3 ? [`${what} will be hard to read: ${on} ${a} is too close to ${under} ${b}.`] : []
  })
}

const worldPath = (project: string) => join(metaDir(project), 'world.json')

function readStyle(project: string): Record<string, unknown> {
  let style: Record<string, unknown> = {}
  try { style = (readJson(worldPath(project))?.['doc_style'] as Record<string, unknown> | undefined) ?? {} } catch { /* shown as unset */ }
  const colours = (style['colors'] ?? {}) as Record<string, unknown>
  return Object.fromEntries(Object.entries(STYLE).flatMap(([name, { at, colour }]) => {
    const value = (colour ? colours : style)[at]
    const named = name === 'text_size' ? TEXT_SIZES : name === 'page_width' ? PAGE_WIDTHS : {}
    return value === undefined || value === null ? [] : [[name, Object.keys(named).find((k) => named[k] === value) ?? value]]
  }))
}

export function setProjectStyle(project: string, args: Record<string, unknown>): Record<string, unknown> {
  let world: Record<string, unknown>
  try { world = readJson(worldPath(project)) ?? {} } catch { throw bad('The project\'s settings could not be read, so they were left untouched.') }
  const style   = { ...(world['doc_style'] as Record<string, unknown> | undefined) }
  const colours = { ...(style['colors'] as Record<string, unknown> | undefined) }
  const names = Object.keys(args)
  if (!names.length) throw bad(`Give at least one of: ${Object.keys(STYLE).join(', ')}.`)
  for (const name of names) {
    const setter = STYLE[name]
    if (!setter) throw bad(`There is no page style called "${name}". There are: ${Object.keys(STYLE).join(', ')}.`)
    const into = setter.colour ? colours : style
    if (args[name] === null) delete into[setter.at]
    else into[setter.at] = setter.read(args[name], name)
  }
  if (Object.keys(colours).length) style['colors'] = colours
  else delete style['colors']
  writeFileSync(worldPath(project), JSON.stringify({ ...world, doc_style: style }, null, 2), 'utf-8')
  const now = readStyle(project)
  const warnings = hardToRead(now)
  return { project_style: now, ...(warnings.length ? { warnings } : {}) }
}
