// GENERATED FILE — do not edit.
// Source: src/components/publisher/cardModel.ts
// Regenerate with: npm run build:graph-algorithms
//
// Edit the source instead. `npm run check:graph-algorithms` fails if this file
// is out of date, so an edit here would be reverted by the next build.

import { parseWikiLinkHref } from './wikiLinkMarkdown.generated.js'

export const CARD_FORMATS = ['tile', 'wide'] as const
export type CardFormat = (typeof CARD_FORMATS)[number]

export const CARD_FORMAT_LABELS: Record<CardFormat, string> = {
  tile: 'Tile',
  wide: 'Horizontal',
}

export interface CardSettings {
  format: CardFormat
}

export const DEFAULT_CARD_FORMAT: CardFormat = 'tile'

export type CardAlignment = 'left' | 'center' | 'right'

export const CARD_JUSTIFY: Record<CardAlignment, string> = {
  left:   'flex-start',
  center: 'center',
  right:  'flex-end',
}

export function cardAlignment(value: unknown): CardAlignment {
  return value === 'center' || value === 'right' ? value : 'left'
}

export function readCardSettings(raw: unknown): CardSettings {
  let parsed: any = {}
  if (typeof raw === 'string' && raw !== '') {
    try { parsed = JSON.parse(raw) } catch { parsed = {} }
  }
  const format = CARD_FORMATS.includes(parsed?.format) ? parsed.format as CardFormat : DEFAULT_CARD_FORMAT
  return { format }
}

export function writeCardSettings(settings: CardSettings): string {
  return JSON.stringify(settings)
}

export function isWebHref(href: string): boolean {
  return /^https?:\/\//i.test(href) && parseWikiLinkHref(href) === null
}

export function cardLinkText(href: string, label: string): string {
  return label || parseWikiLinkHref(href) || href
}

export function cardFromLink(href: string, text: string): { href: string; label: string } {
  const name = parseWikiLinkHref(href)
  return { href, label: name !== null && text === name ? '' : text }
}

function plainText(content: any): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((run: any) => run?.type === 'link' ? plainText(run.content) : (run?.text ?? '')).join('')
}

export function lineLink(content: unknown): { href: string; text: string } | null {
  if (!Array.isArray(content)) return null
  let link: { href: string; text: string } | null = null
  for (const run of content as any[]) {
    if (run?.type === 'link') {
      const href = String(run.href ?? '')
      if (link || (parseWikiLinkHref(href) === null && !isWebHref(href))) return null
      link = { href, text: plainText(run.content) }
    } else if (typeof run?.text !== 'string' || run.text.trim() !== '') {
      return null
    }
  }
  return link && link.text.trim() ? link : null
}

export interface CardFace {
  title:    string
  subtitle: string
  cover:    string | null
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function hostOf(href: string): string {
  try { return new URL(href).hostname.replace(/^www\./i, '') } catch { return href }
}

export function linkOnlyFace(href: string, label: string): CardFace {
  return {
    title:    label || parseWikiLinkHref(href) || hostOf(href),
    subtitle: isWebHref(href) ? hostOf(href) : '',
    cover:    null,
  }
}

export function cardHtml(
  href:      string,
  label:     string,
  settings:  CardSettings,
  alignment: CardAlignment,
  face:      CardFace,
  asLink:    boolean,
): string {
  const web    = isWebHref(href)
  const page   = parseWikiLinkHref(href)
  const tag    = asLink ? 'a' : 'div'
  const link   = asLink ? ` href="${escapeHtml(href)}"${web ? ' target="_blank" rel="noopener noreferrer"' : ''}` : ''
  const attrs  = ` data-card-href="${escapeHtml(href)}"` +
    (page !== null ? ` data-card-target="${escapeHtml(page)}"` : '') +
    (label ? ' data-card-labelled=""' : '')
  const sheet  = face.cover
    ? `<span class="doc-card__sheet doc-card__sheet--cover" style="background-image:url(&quot;${escapeHtml(face.cover)}&quot;)"></span>`
    : '<span class="doc-card__sheet"></span>'
  return `<div class="doc-cards" style="justify-content:${CARD_JUSTIFY[alignment]}">` +
    `<${tag} class="doc-card doc-card--${settings.format}"${link}${attrs}>` +
    '<span class="doc-card__text">' +
    `<span class="doc-card__title">${escapeHtml(face.title)}</span>` +
    `<span class="doc-card__sub">${escapeHtml(face.subtitle)}</span>` +
    '</span>' +
    sheet +
    `</${tag}></div>`
}

export function cardBlocksFromParsed(blocks: any[]): any[] {
  const convert = (block: any): any => {
    const converted = Array.isArray(block?.children) && block.children.length
      ? { ...block, children: block.children.map(convert) }
      : block

    if (converted?.type !== 'paragraph' || typeof converted.props?.card !== 'string') return converted

    const { card, ...paragraphProps } = converted.props
    const link = lineLink(converted.content)
    if (!link) return { ...converted, props: paragraphProps }

    const { content: _dropped, ...rest } = converted
    const { href, label } = cardFromLink(link.href, link.text)
    return {
      ...rest,
      type:  'card',
      props: {
        href,
        label,
        card:          writeCardSettings(readCardSettings(card)),
        textAlignment: cardAlignment(paragraphProps.textAlignment),
      },
    }
  }
  return (blocks ?? []).map(convert)
}
