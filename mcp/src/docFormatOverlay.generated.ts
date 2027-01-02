// GENERATED FILE — do not edit.
// Source: src/adapter/docFormatOverlay.ts
// Regenerate with: npm run build:graph-algorithms
//
// Edit the source instead. `npm run check:graph-algorithms` fails if this file
// is out of date, so an edit here would be reverted by the next build.

import type { BlockFormatEntry, ColumnGroupEntry, DocFormat } from './docFormat.generated.js'
import { cardLinkText, lineLink } from './cardModel.generated.js'

const PRESENTATION_PROPS = [
  'backgroundColor',
  'textColor',
  'textAlignment',
  'style',        // divider line treatment
  'previewWidth', // image and embed resize handle
  'showPreview',
  'caption',      // markdown alt text lands in `name`, so caption is ours
  'card',
] as const

const PROP_DEFAULTS: Record<string, unknown> = {
  backgroundColor: 'default',
  textColor:       'default',
  textAlignment:   'left',
  style:           'thin',
  showPreview:     true,
  caption:         '',
  previewWidth:    0,
}

function plainText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map((run: any) => {
      if (run?.type === 'link') return plainText(run.content)
      return typeof run?.text === 'string' ? run.text : ''
    }).join('')
  }
  const rows = (content as any)?.rows
  if (Array.isArray(rows)) {
    return rows.map((r: any) => (r?.cells ?? [])
      .map((c: any) => plainText(c?.type === 'tableCell' ? c.content : c))
      .join('')).join('')
  }
  return ''
}

function hash(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(36)
}

export function blockKey(block: any): string {
  if (block?.type === 'card') {
    const text = cardLinkText(String(block.props?.href ?? ''), String(block.props?.label ?? ''))
    return blockKey({ type: 'paragraph', content: text })
  }
  const type = String(block?.type ?? '')
  const media = (type === 'image' || type === 'video' || type === 'file' || type === 'embed')
    ? String(block?.props?.url ?? '')
    : ''
  const text = plainText(block?.content).replace(/\s+/g, ' ').trim().toLowerCase()
  return `${type}:${hash(media + '|' + text)}`
}

interface WalkedBlock { block: any; index: number; topLevel: number | null }

function walk(blocks: any[]): WalkedBlock[] {
  const out: WalkedBlock[] = []
  let index = 0

  const visit = (list: any[], isTop: boolean) => {
    list.forEach((block, pos) => {
      if (block?.type === 'columnList' || block?.type === 'column') {
        visit(block.children ?? [], false)
        return
      }
      out.push({ block, index: index++, topLevel: isTop ? pos : null })
      if (block?.children?.length) visit(block.children, false)
    })
  }

  visit(blocks ?? [], true)
  return out
}

function presentationProps(block: any): Record<string, unknown> | undefined {
  const props = block?.props ?? {}
  const kept: Record<string, unknown> = {}
  for (const name of PRESENTATION_PROPS) {
    const value = props[name]
    if (value === undefined || value === null) continue
    if (name in PROP_DEFAULTS && value === PROP_DEFAULTS[name]) continue
    kept[name] = value
  }
  return Object.keys(kept).length ? kept : undefined
}

function cellFormats(block: any): BlockFormatEntry['cells'] | undefined {
  if (block?.type !== 'table') return undefined
  const cells: NonNullable<BlockFormatEntry['cells']> = {}
  const rows = block?.content?.rows ?? []
  rows.forEach((row: any, r: number) => {
    (row?.cells ?? []).forEach((cell: any, c: number) => {
      if (cell?.type !== 'tableCell') return
      const bg = cell.props?.backgroundColor
      const fg = cell.props?.textColor
      const entry: { backgroundColor?: string; textColor?: string } = {}
      if (bg && bg !== 'default') entry.backgroundColor = bg
      if (fg && fg !== 'default') entry.textColor = fg
      if (Object.keys(entry).length) cells[`${r},${c}`] = entry
    })
  })
  return Object.keys(cells).length ? cells : undefined
}

export function extractDocFormat(document: any[]): DocFormat | undefined {
  const walked = walk(document ?? [])

  const blocks: BlockFormatEntry[] = []
  for (const { block, index } of walked) {
    const props = presentationProps(block)
    const cells = cellFormats(block)
    if (!props && !cells) continue
    const entry: BlockFormatEntry = { index, key: blockKey(block) }
    if (props) entry.props = props
    if (cells) entry.cells = cells
    blocks.push(entry)
  }

  const columns: ColumnGroupEntry[] = []
  for (const block of document ?? []) {
    if (block?.type !== 'columnList') continue
    const cols = (block.children ?? []).filter((c: any) => c?.type === 'column')
    if (!cols.length) continue
    const spec = cols.map((c: any) => ({
      width: typeof c.props?.width === 'number' ? c.props.width : 1,
      count: walk(c.children ?? []).length,
    }))
    const total = spec.reduce((n: number, c: { count: number }) => n + c.count, 0)
    if (!total) continue
    const first = walk([block])[0]
    if (!first) continue
    columns.push({ index: first.index, key: blockKey(first.block), columns: spec })
  }

  if (!blocks.length && !columns.length) return undefined
  const format: DocFormat = { version: 3 }
  if (blocks.length)  format.blocks  = blocks
  if (columns.length) format.columns = columns
  return format
}

function matchEntries<E extends { index: number; key: string }>(
  walked: WalkedBlock[],
  entries: E[],
  fits?: (entry: E, block: any) => boolean,
): Map<number, number> {
  const keys   = walked.map(w => blockKey(w.block))
  const claimed = new Set<number>()
  const result = new Map<number, number>()   // entry position → walked position

  const ordered = entries
    .map((e, i) => ({ e, i }))
    .sort((a, b) => a.e.index - b.e.index)

  const deferred: { e: E; i: number }[] = []
  for (const { e, i } of ordered) {
    let found = -1
    let bestDistance = Infinity
    for (let j = 0; j < walked.length; j++) {
      if (claimed.has(j) || keys[j] !== e.key) continue
      const distance = Math.abs(j - e.index)
      if (distance < bestDistance) { bestDistance = distance; found = j }
    }
    if (found === -1) { deferred.push({ e, i }); continue }
    claimed.add(found)
    result.set(i, found)
  }

  for (const { e, i } of deferred) {
    const earlier = ordered.filter(o => o.e.index < e.index && result.has(o.i))
    const later   = ordered.filter(o => o.e.index > e.index && result.has(o.i))
    const lo = earlier.length ? result.get(earlier[earlier.length - 1].i)! : -1
    const hi = later.length   ? result.get(later[0].i)!                    : walked.length

    const candidates: number[] = []
    for (let j = lo + 1; j < hi; j++) {
      if (claimed.has(j)) continue
      candidates.push(j)
    }
    let pick = candidates.length === 1 ? candidates[0] : undefined
    if (pick === undefined && fits) {
      const fitting = candidates.filter(j => fits(e, walked[j].block))
      if (fitting.length === 1) pick = fitting[0]
    }
    if (pick === undefined) continue
    claimed.add(pick)
    result.set(i, pick)
  }

  return result
}

function hasCells(block: any, cells: NonNullable<BlockFormatEntry['cells']>): boolean {
  return Object.keys(cells).every((addr) => {
    const [r, c] = addr.split(',').map(Number)
    return !!block?.content?.rows?.[r]?.cells?.[c]
  })
}

function applyCells(block: any, cells: NonNullable<BlockFormatEntry['cells']>): void {
  const rows = block?.content?.rows
  if (!Array.isArray(rows)) return
  for (const [addr, fmt] of Object.entries(cells)) {
    const [r, c] = addr.split(',').map(Number)
    const cell = rows[r]?.cells?.[c]
    if (!cell) continue
    if (cell.type !== 'tableCell') {
      rows[r].cells[c] = { type: 'tableCell', props: { ...fmt }, content: cell }
    } else {
      cell.props = { ...(cell.props ?? {}), ...fmt }
    }
  }
}

export function applyDocFormat(parsed: any[], format: DocFormat | undefined): any[] {
  const blocks = structuredClone(parsed ?? [])
  if (!format || format.version !== 3) return blocks

  const walked = walk(blocks)

  const entries = format.blocks ?? []
  if (entries.length) {
    const matched = matchEntries(walked, entries, (entry, block) =>
      entry.cells
        ? hasCells(block, entry.cells)
        : typeof entry.props?.card === 'string' && block?.type === 'paragraph' && lineLink(block.content) !== null)
    matched.forEach((blockPos, entryPos) => {
      const entry = entries[entryPos]
      const target = walked[blockPos]?.block
      if (!target) return
      if (entry.props) target.props = { ...(target.props ?? {}), ...entry.props }
      if (entry.cells) applyCells(target, entry.cells)
    })
  }

  const groups = format.columns ?? []
  if (!groups.length) return blocks

  const groupMatches = matchEntries(walked, groups)
  const runs: { start: number; spec: { width: number; count: number }[] }[] = []
  groupMatches.forEach((blockPos, groupPos) => {
    const start = walked[blockPos]?.topLevel
    if (start == null) return
    runs.push({ start, spec: groups[groupPos].columns })
  })
  runs.sort((a, b) => b.start - a.start)

  const claimedSlots = new Set<number>()
  for (const run of runs) {
    let next = run.start
    const sizes = run.spec.map((col) => {
      const from = next
      for (let held = 0; held < col.count && next < blocks.length; next++) held += walk([blocks[next]]).length
      return next - from
    })
    const total = next - run.start
    const asked = run.spec.reduce((n, c) => n + c.count, 0)
    if (walk(blocks.slice(run.start, next)).length < asked) continue
    let overlaps = false
    for (let k = run.start; k < run.start + total; k++) if (claimedSlots.has(k)) overlaps = true
    if (overlaps) continue
    for (let k = run.start; k < run.start + total; k++) claimedSlots.add(k)

    const taken = blocks.slice(run.start, run.start + total)
    let offset = 0
    const columnBlocks = run.spec.map((col, i) => {
      const children = taken.slice(offset, offset + sizes[i])
      offset += sizes[i]
      return { type: 'column', props: { width: col.width }, children }
    }).filter(c => c.children.length > 0)
    if (columnBlocks.length < 2) continue

    blocks.splice(run.start, total, {
      type: 'columnList', props: {}, children: columnBlocks,
    } as any)
  }

  return blocks
}

export function migrateV2ToDocFormat(v2blocks: unknown[] | undefined): DocFormat | undefined {
  if (!Array.isArray(v2blocks) || !v2blocks.length) return undefined
  return extractDocFormat(v2blocks as any[])
}

export function asDocFormat(raw: unknown): DocFormat | undefined {
  return (raw as DocFormat)?.version === 3 ? raw as DocFormat : undefined
}
