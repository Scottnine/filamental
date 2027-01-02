// GENERATED FILE — do not edit.
// Source: src/adapter/pageBlocks.ts
// Regenerate with: npm run build:graph-algorithms
//
// Edit the source instead. `npm run check:graph-algorithms` fails if this file
// is out of date, so an edit here would be reverted by the next build.

import { mathToBlockNote } from './mathMarkdown.generated.js'
import { picturesOnTheirOwn } from './pictureMarkdown.generated.js'
import { wikiBracketsToMarkdownLinks } from './wikiLinkMarkdown.generated.js'
import { isLoneEmbedUrl } from './embedUrl.generated.js'

export interface PageText { type: 'text'; text: string; styles: Record<string, never> }
export interface PageLink { type: 'link'; href: string; content: PageText[] }
export type PageRun = PageText | PageLink

export interface PageTable {
  type: 'tableContent'
  rows: { cells: { type: 'tableCell'; props: Record<string, unknown>; content: PageRun[] }[] }[]
}

export interface PageBlock {
  type:      string
  props:     Record<string, unknown>
  content?:  PageRun[] | PageTable
  children?: PageBlock[]
}

interface Picture { type: 'image' | 'video'; url: string; name: string }
type Piece = PageRun | Picture

const text = (s: string): PageText => ({ type: 'text', text: s, styles: {} })
const isPicture = (p: Piece): p is Picture => p.type === 'image' || p.type === 'video'

export function wordsOf(runs: PageRun[] | undefined): string {
  return (runs ?? []).map((r) => (r.type === 'link' ? wordsOf(r.content) : r.text)).join('')
}

const ESCAPABLE = '\\`*_{}[]()#+-.!~|>'
const HTML_BITS = [
  /^<!--[\s\S]*?-->/,
  /^<!\[CDATA\[[\s\S]*?\]\]>/,
  /^<\?[\s\S]*?\?>/,
  /^<![A-Za-z][\s\S]*?>/,
  /^<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s+[a-zA-Z_:][a-zA-Z0-9_.:-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>/,
]
const VIDEO = /\.(mp4|webm|ogg|mov|mkv|flv|avi|wmv|m4v)$/i

function closes(s: string, from: number, open: string, close: string): number {
  let depth = 0
  for (let i = from; i < s.length; i++) {
    if (s[i] === '\\') { i++; continue }
    if (s[i] === open) depth++
    else if (s[i] === close && --depth === 0) return i
  }
  return -1
}

function address(raw: string): string {
  const s = raw.trim()
  if (s.startsWith('<')) return s.slice(1, s.includes('>') ? s.indexOf('>') : undefined)
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\') { i++; continue }
    if (/\s/.test(s[i])) return s.slice(0, i)
  }
  return s
}

function isVideo(url: string): boolean {
  try { return VIDEO.test(new URL(url).pathname) } catch { return false }
}

const isWord = (c: string | undefined) => c !== undefined && /\w/.test(c)

function marked(s: string, at: number, mark: string): { inner: string; end: number } | null {
  const from = at + mark.length
  if (from >= s.length || s[from] === ' ' || s[from] === '\t') return null
  for (let j = from; j < s.length; j++) {
    if (s[j] === '\\') { j++; continue }
    if (!s.startsWith(mark, j) || j === from || s[j - 1] === ' ' || s[j - 1] === '\t') continue
    if (mark.length === 1) {
      const doubledBefore = s[j - 1] === mark && s[j - 2] !== '\\'
      if (doubledBefore || s[j + 1] === mark) continue
    }
    return { inner: s.slice(from, j), end: j + mark.length }
  }
  return null
}

function inline(s: string, html = false): Piece[] {
  const out: Piece[] = []
  const say = (t: string) => {
    const last = out[out.length - 1]
    if (last?.type === 'text') last.text += t
    else if (t) out.push(text(t))
  }
  let i = 0
  while (i < s.length) {
    const c = s[i]
    if (html && c !== '<') { say(c); i++; continue }

    if (c === '\\' && i + 1 < s.length && (s[i + 1] === '\n' || ESCAPABLE.includes(s[i + 1]))) {
      say(s[i + 1]); i += 2; continue
    }
    if (c === '\n') { say('\n'); i++; continue }

    if (c === '`') {
      const mark = /^`+/.exec(s.slice(i))![0]
      const rest = s.slice(i + mark.length)
      const close = new RegExp(`(?<!\`)${mark}(?!\`)`).exec(rest)
      if (close) {
        say(rest.slice(0, close.index).replace(/\n/g, ' '))
        i += mark.length + close.index + mark.length
        continue
      }
    }

    if (c === '[' || (c === '!' && s[i + 1] === '[')) {
      const from  = c === '!' ? i + 1 : i
      const mid   = closes(s, from, '[', ']')
      const close = mid > 0 && s[mid + 1] === '(' ? closes(s, mid + 1, '(', ')') : -1
      if (close > 0) {
        const label = s.slice(from + 1, mid)
        const url   = address(s.slice(mid + 2, close))
        if (c === '!') {
          out.push({ type: isVideo(url) ? 'video' : 'image', url, name: label })
        } else {
          const inside = inline(label)
          const words  = wordsOf(inside.filter((p): p is PageRun => !isPicture(p)))
          if (words) out.push({ type: 'link', href: url, content: [text(words)] })
          out.push(...inside.filter(isPicture))
        }
        i = close + 1
        continue
      }
    }

    const mark = s.startsWith('~~', i) ? '~~'
      : c === '*' || c === '_'
        ? [3, 2, 1].map((n) => c.repeat(n)).find((m) =>
            s.startsWith(m, i) && (c === '*' || !(isWord(s[i - 1]) && isWord(s[i + m.length]))))
        : undefined
    if (mark) {
      let found: { inner: string; end: number } | null = null
      for (let m = mark; m && !found; m = c === '~' ? '' : m.slice(1)) {
        if (m === mark || c === '*' || !(isWord(s[i - 1]) && isWord(s[i + m.length]))) found = marked(s, i, m)
      }
      if (found) {
        for (const piece of inline(found.inner)) { if (piece.type === 'text') say(piece.text); else out.push(piece) }
        i = found.end
        continue
      }
    }

    if (c === '<') {
      const tag = HTML_BITS.map((re) => re.exec(s.slice(i))?.[0]).find(Boolean)
      if (tag) {
        if (/^<br\b/i.test(tag)) say('\n')
        if (/^<(img|image)\b/i.test(tag)) {
          const src = /\ssrc\s*=\s*["']?([^"'\s>]+)/i.exec(tag)
          out.push({ type: 'image', url: src?.[1] ?? '', name: /\balt\s*=\s*"([^"]*)"/i.exec(tag)?.[1] ?? '' })
        }
        i += tag.length
        continue
      }
    }

    say(c)
    i++
  }
  return out
}

const FENCE    = /^ {0,3}(`{3,}|~{3,})(.*)$/
const HEADING  = /^(#{1,6})\s+(.+?)(?:\s+#+\s*|\s*)$/
const RULE     = /^\s{0,3}([-*_])\s*(?:\1\s*){2,}$/
const QUOTE    = /^\s{0,3}>/
const ITEM     = /^(\s*)([-*+]|\d+[.)])(\s+)(\[[ xX]\] )?(.*)$/
const STARTS_ITEM = /^\s*([-*+]|\d+[.)])\s+/
const TABLE_ROW   = /^\s*\|(.+\|)+\s*$/
const TABLE_RULE  = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/
const HTML_BLOCK  = /^ {0,3}<(?:!--|\?|![A-Za-z]|!\[CDATA\[|\/?(?:address|article|aside|audio|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|section|source|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:\s|\/?>|$))/i

const isBlank = (line: string) => line.trim() === ''

const startsAnother = (line: string) =>
  /^#{1,6}\s/.test(line) || /^(`{3,}|~{3,})/.test(line) || QUOTE.test(line) || RULE.test(line)
  || STARTS_ITEM.test(line) || TABLE_ROW.test(line)

function cells(line: string): string[] {
  const row = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  const out = ['']
  for (let i = 0; i < row.length; i++) {
    if (row[i] === '\\' && row[i + 1] === '|') { out[out.length - 1] += '|'; i++ }
    else if (row[i] === '|') out.push('')
    else out[out.length - 1] += row[i]
  }
  return out.map((c) => c.trim())
}

const pictureBlock = (p: Picture): PageBlock => ({ type: p.type, props: { url: p.url, name: p.name } })

function paragraph(s: string): PageBlock[] {
  const pieces = inline(s)
  if (!pieces.length) return []   // nothing but tags
  const runs = pieces.filter((p): p is PageRun => !isPicture(p))
  if (wordsOf(runs).trim() || !pieces.some(isPicture)) return [{ type: 'paragraph', props: {}, content: runs }]
  const out: PageBlock[] = []
  pieces.forEach((p, i) => {
    if (isPicture(p)) out.push(pictureBlock(p))
    else if (p.type === 'text' && p.text.includes('\n') && i > 0 && i < pieces.length - 1) {
      out.push({ type: 'paragraph', props: {}, content: [text('\n')] })
    }
  })
  return out
}

const HTML_TABLE = /(<table\b[\s\S]*?(?:<\/table>|$))/i
const HTML_PART  = /(<\/?(?:blockquote|h[1-6]|hr|li|ol|p|ul)\b[^>]*>)/i

const ENTITIES = new Map(Object.entries({
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', shy: '\u00ad', ndash: '\u2013', mdash: '\u2014', hellip: '\u2026',
  lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d', bull: '\u2022', middot: '\u00b7', copy: '\u00a9', reg: '\u00ae',
  trade: '\u2122', deg: '\u00b0', times: '\u00d7', pound: '\u00a3', euro: '\u20ac',
}))
const signs = (s: string) => s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));/gi, (all, dec, hex, name) => {
  const code = dec ? Number(dec) : hex ? parseInt(hex, 16) : 0
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ENTITIES.get(name) ?? all
})

const htmlWords = (s: string) =>
  signs(wordsOf(inline(s.replace(/[ \t]*\n[ \t\n]*/g, ' '), true).filter((p): p is PageRun => !isPicture(p))).replace(/^[ \t]+|[ \t]+$/g, ''))

function htmlTable(s: string): PageBlock {
  const wordsIn = (cell: string) => cell.split(/\n\s*\n/).map((bit) =>
    HTML_BLOCK.test(bit) || bit === cell ? htmlWords(bit.replace(/<\/p>\s*(?=<p\b)/gi, '')) : wordsOf(inline(bit).filter((p): p is PageRun => !isPicture(p))).trim()).join('')
  const rows = s.split(/<tr\b[^>]*>/i).slice(1).map((row) =>
    row.split(/<t[dh]\b[^>]*>/i).slice(1).map(wordsIn))
  return {
    type: 'table', props: {},
    content: {
      type: 'tableContent',
      rows: rows.map((row) => ({ cells: row.map((c) => ({ type: 'tableCell' as const, props: {}, content: c ? [text(c)] : [] })) })),
    },
  }
}

function htmlBlocks(s: string): PageBlock[] {
  return s.replace(/<figcaption\b[\s\S]*?<\/figcaption>/gi, '').split(HTML_TABLE).flatMap((part) => {
    if (/^<table\b/i.test(part)) return [htmlTable(part)]
    const out: PageBlock[] = []
    let kind: Pick<PageBlock, 'type' | 'props'> = { type: 'paragraph', props: {} }
    let list = 'bulletListItem'
    for (const bit of part.split(HTML_PART)) {
      const [, end, name] = /^<(\/?)([a-z][a-z0-9]*)/i.exec(HTML_PART.test(bit) ? bit : '') ?? []
      if (name === undefined) {
        const words = htmlWords(bit)
        if (words) out.push({ ...kind, content: [text(words)] })
        out.push(...inline(bit, true).filter(isPicture).map(pictureBlock))
        continue
      }
      const tag = name.toLowerCase()
      if (tag === 'hr') out.push({ type: 'divider', props: {} })
      if (tag === 'ul' || tag === 'ol') list = tag === 'ol' ? 'numberedListItem' : 'bulletListItem'
      if (tag === 'p' && kind.type !== 'paragraph') continue
      kind = end ? { type: 'paragraph', props: {} }
        : /^h[1-6]$/.test(tag) ? { type: 'heading', props: { level: Number(tag[1]) } }
        : tag === 'li' ? { type: list, props: {} }
        : tag === 'blockquote' ? { type: 'quote', props: {} }
        : { type: 'paragraph', props: {} }
    }
    return out
  })
}

function quoteText(s: string): PageRun[] {
  const parts: string[] = []
  const lines: string[] = []
  let linesAt = -1
  const visit = (blocks: PageBlock[]) => {
    for (const b of blocks) {
      if (b.type === 'heading' || b.type === 'codeBlock') parts.push(wordsOf(b.content as PageRun[]))
      else if (b.type === 'table') parts.push((b.content as PageTable).rows.flatMap((r) => r.cells.map((c) => wordsOf(c.content))).join(''))
      else if (Array.isArray(b.content)) {
        if (linesAt < 0) linesAt = parts.push('') - 1
        lines.push(wordsOf(b.content))
      }
      visit(b.children ?? [])
    }
  }
  visit(blocksIn(s))
  if (linesAt >= 0) parts[linesAt] = lines.join('\n')
  const out = parts.join('')
  return out ? [text(out)] : []
}

interface Part { list: boolean; blocks: PageBlock[] }

function listLine(item: PageBlock, kind: string, under: Part[]): PageBlock[] {
  const out = [item]
  let line = item
  let holdsMore = false
  let pastList = false
  const hold = (blocks: PageBlock[]) => { line.children = [...(line.children ?? []), ...blocks] }
  for (const { list, blocks } of under) {
    if (list) {
      if (holdsMore) out.push(...blocks)
      else hold(blocks)
      pastList = true
      continue
    }
    if (pastList) {
      line = { type: kind, props: {}, content: [] }
      out.push(line)
      holdsMore = false
    }
    const empty = !line.children && !(line.content as PageRun[]).length
    if (empty && blocks.length === 1 && Array.isArray(blocks[0].content)) line.content = blocks[0].content
    else { hold(blocks); holdsMore = true }
  }
  return out
}

const blocksIn = (markdown: string): PageBlock[] => partsIn(markdown).flatMap((part) => part.blocks)

function partsIn(markdown: string): Part[] {
  const lines = markdown.split('\n')
  const out: Part[] = []
  const add = (...blocks: PageBlock[]) => { if (blocks.length) out.push({ list: false, blocks }) }
  const words = (s: string) => inline(s).filter((p): p is PageRun => !isPicture(p))
  let afterBlank = true
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    if (isBlank(line)) { afterBlank = true; i++; continue }
    const wasBlank = afterBlank
    afterBlank = false

    const fence = FENCE.exec(line)
    if (fence) {
      const close = new RegExp(`^ {0,3}${fence[1][0]}{${fence[1].length},}\\s*$`)
      let end = i + 1
      while (end < lines.length && !close.test(lines[end])) end++
      add({ type: 'codeBlock', props: { language: fence[2].trim() }, content: [text(lines.slice(i + 1, end).join('\n'))] })
      i = end + 1
      continue
    }

    const heading = HEADING.exec(line)
    if (heading) {
      add({ type: 'heading', props: { level: heading[1].length }, content: words(heading[2]) })
      i++
      continue
    }

    if (RULE.test(line)) {
      const last = out[out.length - 1]?.blocks.slice(-1)[0]
      if (!wasBlank && /^-+$/.test(line.trim()) && last?.type === 'paragraph') {
        out[out.length - 1].blocks.splice(-1, 1, { type: 'heading', props: { level: 2 }, content: last.content })
      } else {
        add({ type: 'divider', props: {} })
      }
      i++
      continue
    }

    const next = lines[i + 1]
    if (next !== undefined && /^=+\s*$/.test(next)) {
      add({ type: 'heading', props: { level: 1 }, content: words(line.trim()) })
      i += 2
      continue
    }

    if (next !== undefined && next.includes('|') && TABLE_RULE.test(next) && line.includes('|')) {
      const head = cells(line)
      const rows = head.every((c) => c === '') ? [] : [head]
      for (i += 2; i < lines.length && lines[i].includes('|'); i++) rows.push(cells(lines[i]))
      add({
        type: 'table',
        props: {},
        content: {
          type: 'tableContent',
          rows: rows.map((row) => ({
            cells: head.map((_, c) => ({ type: 'tableCell' as const, props: {}, content: words(row[c] ?? '') })),
          })),
        },
      })
      continue
    }

    if (QUOTE.test(line)) {
      const inside: string[] = []
      while (i < lines.length && QUOTE.test(lines[i])) inside.push(lines[i++].replace(/^\s{0,3}>\s?/, ''))
      while (i < lines.length && !isBlank(lines[i]) && !startsAnother(lines[i])) inside.push(lines[i++])
      add({ type: 'quote', props: {}, content: quoteText(inside.join('\n')) })
      continue
    }

    const item = ITEM.exec(line)
    if (item) {
      const [, space, marker, gap, box, rest] = item
      const textAt = space.length + marker.length + gap.length + (box?.length ?? 0)
      const indentOf = (l: string) => /^\s*/.exec(l)![0].length
      const belongs = (l: string) => indentOf(l) >= textAt || (indentOf(l) > space.length && STARTS_ITEM.test(l))
      const inside: string[] = []
      for (i++; i < lines.length; i++) {
        if (isBlank(lines[i])) {
          let ahead = i + 1
          while (ahead < lines.length && isBlank(lines[ahead])) ahead++
          if (ahead >= lines.length || !belongs(lines[ahead])) break
          inside.push('')
          continue
        }
        if (!belongs(lines[i])) break
        inside.push(lines[i].slice(indentOf(lines[i]) >= textAt ? textAt : space.length + 1))
      }
      const kind = !box && /^\d/.test(marker) ? 'numberedListItem' : 'bulletListItem'
      out.push({
        list: true,
        blocks: listLine({
          type:    box ? 'checkListItem' : kind,
          props:   box ? { checked: box.trim() !== '[ ]' } : {},
          content: words(rest.trim()),
        }, kind, partsIn(inside.join('\n').replace(/^\n+|\n+$/g, ''))),
      })
      continue
    }

    if (HTML_BLOCK.test(line)) {
      const start = i
      while (i < lines.length && !isBlank(lines[i])) i++
      const left = (l: string) => (l.match(/<table\b/gi)?.length ?? 0) - (l.match(/<\/table>/gi)?.length ?? 0)
      if (left(lines.slice(start, i).join('\n')) > 0) {
        const close = lines.findIndex((l, n) => n >= i && /<\/table>/i.test(l))
        if (close > 0) for (i = close; i < lines.length && !isBlank(lines[i]);) i++
      }
      add(...htmlBlocks(lines.slice(start, i).join('\n')))
      continue
    }

    const para = [line]
    for (i++; i < lines.length; i++) {
      const l = lines[i]
      if (isBlank(l) || startsAnother(l) || HTML_BLOCK.test(l)) break
      if (lines[i + 1] !== undefined && /^[=-]+\s*$/.test(lines[i + 1])) break
      para.push(l)
    }
    add(...paragraph(para.map((l) => l.replace(/^ {1,3}/, '')).join('\n').replace(/[ \t]+$/, '')))
  }
  return out
}

function withPlayers(blocks: PageBlock[]): PageBlock[] {
  return blocks.map((b) => {
    if (b.children) b = { ...b, children: withPlayers(b.children) }
    if (b.type !== 'paragraph') return b
    const line = wordsOf(b.content as PageRun[])
    return isLoneEmbedUrl(line) ? { type: 'embed', props: { url: line.trim() }, ...(b.children ? { children: b.children } : {}) } : b
  })
}

export function readPageBlocks(body: string, resolves?: (name: string) => boolean): PageBlock[] {
  return withPlayers(blocksIn(wikiBracketsToMarkdownLinks(picturesOnTheirOwn(mathToBlockNote(body)), resolves)))
}
