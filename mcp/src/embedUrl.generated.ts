// GENERATED FILE — do not edit.
// Source: src/components/publisher/embedUrl.ts
// Regenerate with: npm run build:graph-algorithms
//
// Edit the source instead. `npm run check:graph-algorithms` fails if this file
// is out of date, so an edit here would be reverted by the next build.

export const EMBED_PROVIDERS = ['youtube', 'vimeo', 'loom'] as const
export type EmbedProvider = (typeof EMBED_PROVIDERS)[number]

export const EMBED_PROVIDER_LABELS: Record<EmbedProvider, string> = {
  youtube: 'YouTube',
  vimeo:   'Vimeo',
  loom:    'Loom',
}

export interface ParsedEmbed {
  provider: EmbedProvider
  id:       string
  embedUrl: string
  start:    number
}

const YOUTUBE_ID = /^[A-Za-z0-9_-]{8,16}$/
const VIMEO_ID   = /^\d{6,12}$/
const LOOM_ID    = /^[A-Za-z0-9]{16,64}$/

function parseStart(value: string | null): number {
  if (!value) return 0
  if (/^\d+$/.test(value)) return Number(value)
  const m = value.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i)
  if (!m || (!m[1] && !m[2] && !m[3])) return 0
  return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)
}

export function parseEmbedUrl(raw: string): ParsedEmbed | null {
  const trimmed = raw.trim()
  if (!/^https?:\/\//i.test(trimmed)) return null

  let u: URL
  try {
    u = new URL(trimmed)
  } catch {
    return null
  }

  const host  = u.hostname.replace(/^www\./i, '').toLowerCase()
  const parts = u.pathname.split('/').filter(Boolean)
  const start = parseStart(
    u.searchParams.get('t') ?? u.searchParams.get('start') ?? u.hash.match(/t=([^&]+)/)?.[1] ?? null,
  )

  const youtube = (id: string): ParsedEmbed | null => {
    if (!YOUTUBE_ID.test(id)) return null
    const qs = start > 0 ? `?start=${start}` : ''
    return { provider: 'youtube', id, embedUrl: `https://www.youtube-nocookie.com/embed/${id}${qs}`, start }
  }

  if (host === 'youtu.be') {
    return parts[0] ? youtube(parts[0]) : null
  }
  if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com' || host === 'youtube-nocookie.com') {
    if (parts[0] === 'watch') {
      const v = u.searchParams.get('v')
      return v ? youtube(v) : null
    }
    if (parts.length >= 2 && ['embed', 'shorts', 'live', 'v'].includes(parts[0])) {
      return youtube(parts[1])
    }
    return null
  }

  if (host === 'vimeo.com' || host === 'player.vimeo.com') {
    const id = parts[0] === 'video' ? parts[1] : parts[parts.length - 1]
    if (!id || !VIMEO_ID.test(id)) return null
    const qs = start > 0 ? `#t=${start}s` : ''
    return { provider: 'vimeo', id, embedUrl: `https://player.vimeo.com/video/${id}${qs}`, start }
  }

  if (host === 'loom.com') {
    if (parts.length < 2 || !['share', 'embed'].includes(parts[0])) return null
    const id = parts[1]
    if (!LOOM_ID.test(id)) return null
    const qs = start > 0 ? `?t=${start}` : ''
    return { provider: 'loom', id, embedUrl: `https://www.loom.com/embed/${id}${qs}`, start }
  }

  return null
}

export function isLoneEmbedUrl(text: string): boolean {
  const t = text.trim()
  return t.length > 0 && !/\s/.test(t) && parseEmbedUrl(t) !== null
}
