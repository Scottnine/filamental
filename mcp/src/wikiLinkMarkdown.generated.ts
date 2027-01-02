// GENERATED FILE — do not edit.
// Source: src/adapter/wikiLinkMarkdown.ts
// Regenerate with: npm run build:graph-algorithms
//
// Edit the source instead. `npm run check:graph-algorithms` fails if this file
// is out of date, so an edit here would be reverted by the next build.

const WIKILINK_HOST = 'wikilink.internal'
const WIKILINK_BASE = `https://${WIKILINK_HOST}/`

const EXTRA_ENCODE = /[()!*']/g

function encodeName(name: string): string {
  return encodeURIComponent(name).replace(
    EXTRA_ENCODE,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  )
}

export function isWikiLinkHref(href: string): boolean {
  return href.startsWith(WIKILINK_BASE)
}

export function wikiLinkHref(name: string): string {
  return `${WIKILINK_BASE}${encodeName(name)}`
}

export function parseWikiLinkHref(href: string): string | null {
  if (!isWikiLinkHref(href)) return null
  try {
    return decodeURIComponent(href.slice(WIKILINK_BASE.length))
  } catch {
    return null
  }
}

const WIKI_BRACKET_PATTERN = /\[\[([^\]|\n]+?)(?:\|([^\]]*?))?\]\]/g

export function nodeNameResolver(nodes: ReadonlyArray<{ name: string }>): (name: string) => boolean {
  const index = new Set(nodes.map((n) => n.name.toLowerCase()))
  return (name: string) => index.has(name.toLowerCase())
}

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/

export function mapOutsideCode(md: string, fn: (prose: string) => string): string {
  const out: string[] = []
  let prose: string[] = []
  let fence: string | null = null
  const flush = () => {
    if (prose.length) out.push(mapOutsideInlineCode(prose.join('\n'), fn))
    prose = []
  }
  for (const line of md.split('\n')) {
    if (fence !== null) {
      out.push(line)
      if (new RegExp(`^ {0,3}${fence[0] === '`' ? '`' : '~'}{${fence.length},}\\s*$`).test(line)) fence = null
      continue
    }
    const open = FENCE_OPEN.exec(line)
    if (open && !(open[1][0] === '`' && line.slice(open[0].length).includes('`'))) {
      flush()
      out.push(line)
      fence = open[1]
      continue
    }
    prose.push(line)
  }
  flush()
  return out.join('\n')
}

function mapOutsideInlineCode(text: string, fn: (prose: string) => string): string {
  return text.split(/(\n[ \t]*\n)/).map((para, i) => {
    if (i % 2 === 1) return para // a blank-line separator
    let result = ''
    let proseStart = 0
    const run = /`+/g
    let m: RegExpExecArray | null
    while ((m = run.exec(para)) !== null) {
      const close = new RegExp(`(?<!\`)${m[0]}(?!\`)`, 'g')
      close.lastIndex = m.index + m[0].length
      const c = close.exec(para)
      if (!c) continue // an unmatched run is literal backticks
      const end = c.index + m[0].length
      result += fn(para.slice(proseStart, m.index)) + para.slice(m.index, end)
      proseStart = end
      run.lastIndex = end
    }
    return result + fn(para.slice(proseStart))
  }).join('')
}

export function wikiBracketsToMarkdownLinks(
  md: string,
  resolves?: (name: string) => boolean,
): string {
  return mapOutsideCode(md, (prose) => prose.replace(WIKI_BRACKET_PATTERN, (_match, name: string, alias: string | undefined) => {
    const target  = name.trim()
    const display = (alias ?? '').trim() || target
    if (!resolves) return `[${display}](${wikiLinkHref(target)})`
    if (resolves(target)) return `[${display}](${wikiLinkHref(target)})`
    if (display !== target && resolves(display)) return `[${display}](${wikiLinkHref(display)})`
    return display
  }))
}

const WIKI_MARKDOWN_LINK_PATTERN = /\[([^\]]*)\]\(https:\/\/wikilink\.internal\/([^)\s]+)\)/g

export function markdownLinksToWikiBrackets(md: string): string {
  return md.replace(WIKI_MARKDOWN_LINK_PATTERN, (fullMatch, display: string, encodedName: string) => {
    let name: string
    try {
      name = decodeURIComponent(encodedName.replace(/\\/g, ''))
    } catch {
      return fullMatch // malformed encoding — leave untouched rather than guess
    }
    return display === name ? `[[${name}]]` : `[[${name}|${display}]]`
  })
}
