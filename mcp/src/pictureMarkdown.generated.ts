// GENERATED FILE — do not edit.
// Source: src/adapter/pictureMarkdown.ts
// Regenerate with: npm run build:graph-algorithms
//
// Edit the source instead. `npm run check:graph-algorithms` fails if this file
// is out of date, so an edit here would be reverted by the next build.

const PICTURE = /!\[(?:[^\]\\]|\\.)*\]\((?:[^()\\]|\\.|\([^()]*\))*\)/
const PICTURES = new RegExp(
  `(?:\\[\\s*${PICTURE.source}\\s*\\]\\([^()\\s]*\\)|${PICTURE.source})(?:\\s*(?:\\[\\s*${PICTURE.source}\\s*\\]\\([^()\\s]*\\)|${PICTURE.source}))*`, 'g',
)
const FENCE = /^ {0,3}(`{3,}|~{3,})/
const LEAD  = /^(?:\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\] )?|#{1,6}\s+|\s*)/
const ITEM  = /^\s*(?:[-*+]|\d+[.)])\s/

const withoutCode = (line: string) =>
  line.replace(/(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/g, (m) => ' '.repeat(m.length))

function pieces(body: string): { picture: boolean; text: string }[] {
  const out: { picture: boolean; text: string }[] = []
  let from = 0
  for (const m of withoutCode(body).matchAll(PICTURES)) {
    if (body.slice(from, m.index).trim()) out.push({ picture: false, text: body.slice(from, m.index).trim() })
    out.push({ picture: true, text: body.slice(m.index, m.index + m[0].length) })
    from = m.index + m[0].length
  }
  if (body.slice(from).trim()) out.push({ picture: false, text: body.slice(from).trim() })
  return out
}

export function picturesOnTheirOwn(md: string): string {
  if (!md.includes('![')) return md
  const out: string[] = []
  let fence: string | null = null
  let last: 'blank' | 'words' | 'picture' = 'blank'
  const write = (line: string, kind: 'words' | 'picture') => {
    if (last !== 'blank' && last !== kind) out.push('')
    out.push(line)
    last = line.trim() ? kind : 'blank'
  }

  for (const line of md.split('\n')) {
    if (fence !== null) {
      write(line, 'words')
      if (new RegExp(`^ {0,3}${fence[0]}{${fence.length},}\\s*$`).test(line)) fence = null
      continue
    }
    const open = FENCE.exec(line)
    const seen = withoutCode(line)
    if (open || /^\s*[>|<]/.test(line) || !PICTURE.test(seen) || seen.replace(PICTURES, '').includes('|')) {
      if (line.trim()) write(line, 'words')
      else { out.push(line); last = 'blank' }
      if (open) fence = open[1]
      continue
    }

    const lead  = LEAD.exec(line)![0]
    const parts = pieces(line.slice(lead.length))
    const under = ITEM.test(line) ? ' '.repeat(lead.length) : lead.startsWith('#') ? '' : lead
    if (lead.trim() && parts[0].picture) write(lead, 'words')
    parts.forEach((part, i) =>
      write((i === 0 && !part.picture ? lead : under) + part.text, part.picture ? 'picture' : 'words'))
  }
  return out.join('\n')
}
