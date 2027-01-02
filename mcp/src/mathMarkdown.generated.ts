// GENERATED FILE — do not edit.
// Source: src/adapter/mathMarkdown.ts
// Regenerate with: npm run build:graph-algorithms
//
// Edit the source instead. `npm run check:graph-algorithms` fails if this file
// is out of date, so an edit here would be reverted by the next build.

import { mapOutsideCode } from './wikiLinkMarkdown.generated.js'

export const MATH_LANGUAGE = 'math'

export interface MathSpan {
  start:   number
  end:     number
  tex:     string
  display: boolean
}

const SPACE = /\s/
const DIGIT = /[0-9]/

function closingDollar(text: string, from: number, display: boolean): number {
  if (!display && (from >= text.length || SPACE.test(text[from]))) return -1
  for (let k = from; k < text.length; k++) {
    const c = text[k]
    if (c === '\\') { k++; continue }
    if (c === '\n') return -1
    if (c !== '$') continue
    if (display) {
      if (text[k + 1] !== '$') return -1
      return text.slice(from, k).trim() ? k : -1
    }
    if (k === from || SPACE.test(text[k - 1]) || DIGIT.test(text[k + 1] ?? '')) return -1
    return k
  }
  return -1
}

export function findInlineMath(text: string): MathSpan[] {
  const spans: MathSpan[] = []
  let i = 0
  while (i < text.length) {
    const c = text[i]
    if (c === '\\') { i += 2; continue }
    if (c !== '$') { i++; continue }
    const display = text[i + 1] === '$'
    const width   = display ? 2 : 1
    const close   = closingDollar(text, i + width, display)
    if (close < 0) { i += width; continue }
    spans.push({ start: i, end: close + width, tex: text.slice(i + width, close), display })
    i = close + width
  }
  return spans
}

const DROPPED_ESCAPES = new Set('!#()*+-.>[\\]_`{|}~')

const escapeTex = (tex: string) =>
  Array.from(tex, (c) => (DROPPED_ESCAPES.has(c) ? `\\${c}` : c)).join('')

function escapeInlineMath(prose: string): string {
  let out = ''
  let last = 0
  for (const span of findInlineMath(prose)) {
    const fence = span.display ? '$$' : '$'
    out += prose.slice(last, span.start) + fence + escapeTex(span.tex) + fence
    last = span.end
  }
  return out + prose.slice(last)
}

const FENCE = /^([ \t]*)(`{3,}|~{3,})(.*)$/

function mapFences(
  md: string,
  onText: (text: string) => string,
  onFence: (lines: string[], indent: string, info: string, closed: boolean) => string[],
): string {
  const lines = md.split('\n')
  const out: string[] = []
  let text: string[] = []
  const flush = () => {
    if (text.length) out.push(onText(text.join('\n')))
    text = []
  }
  for (let i = 0; i < lines.length; i++) {
    const open = FENCE.exec(lines[i])
    if (!open || (open[2][0] === '`' && open[3].includes('`'))) { text.push(lines[i]); continue }
    const [, indent, marks, info] = open
    const close = new RegExp(`^[ \\t]*${marks[0] === '`' ? '`' : '~'}{${marks.length},}[ \\t]*$`)
    let end = i + 1
    while (end < lines.length && !close.test(lines[end])) end++
    flush()
    out.push(...onFence(lines.slice(i, end + 1), indent, info.trim(), end < lines.length))
    i = end
  }
  flush()
  return out.join('\n')
}

const DISPLAY_BLOCK = /(^|\n)([ \t]*)\$\$((?:(?!\$\$|\n[ \t]*\n)[\s\S])*?)\$\$[ \t]*(?=\n|$)/g

function displayToFence(text: string): string {
  return text.replace(DISPLAY_BLOCK, (match, lead: string, indent: string, body: string) => {
    if (!body.trim()) return match
    const lines = body.split('\n')
    if (!lines[0].trim()) lines.shift()
    if (lines.length && !lines[lines.length - 1].trim()) lines.pop()
    const fence = `${indent}\`\`\``
    return `${lead}${fence}${MATH_LANGUAGE}\n${lines.join('\n')}\n${fence}`
  })
}

export function mathToBlockNote(body: string): string {
  const md = body.replace(/\r\n/g, '\n')
  if (!md.includes('$')) return md
  const fenced = mapFences(md, displayToFence, (lines) => lines)
  return mapOutsideCode(fenced, escapeInlineMath)
}

export function mathFromBlockNote(md: string): string {
  if (!md.includes(MATH_LANGUAGE)) return md
  return mapFences(md, (text) => text, (lines, indent, info, closed) =>
    info === MATH_LANGUAGE && closed
      ? [`${indent}$$`, ...lines.slice(1, -1), `${indent}$$`]
      : lines)
}
