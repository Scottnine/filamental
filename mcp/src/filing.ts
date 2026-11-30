// Filamental MCP Server — filing.ts
// Categories are folders: a note lives in its category's folder, a sub-category's in a
// sub-folder (`People/Employees/ada.md`), and an unclassified note in the project root.
//
// This mirrors the app's `src-tauri/src/filing.rs` and must keep its rules. The server
// files its own notes rather than leaving it to the app, because it writes to the app's
// index as well as the file: the app's watcher then sees no category change, lets the
// folder decide, and a note created in the root with a category came back Unclassified.
// Filed here, the folder and the category already agree when the app looks.

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, statSync } from 'fs'
import { basename, dirname, join, resolve, sep } from 'path'

type Vocabulary = Record<string, { label?: string; subtypes?: Record<string, { label?: string }> }>

export function loadVocabulary(root: string): Vocabulary {
  try {
    const parsed = JSON.parse(readFileSync(join(root, '.filamental', 'entity_types.json'), 'utf-8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Vocabulary : {}
  } catch {
    return {}
  }
}

export function isUnclassified(entityType: string): boolean {
  const t = entityType.trim()
  return t === '' || t === 'unclassified'
}

/** `folder_name` in filing.rs: a label as a folder name Windows accepts. */
export function folderName(label: string): string {
  const cleaned = [...label].map(c => /[<>:"/\\|?*]/.test(c) || /\p{Cc}/u.test(c) ? ' ' : c).join('')
  const collapsed = cleaned.split(/\s+/).filter(Boolean).join(' ')
  let name = [...collapsed.replace(/^\.+/, '').trim()].slice(0, 60).join('')
  name = name.replace(/[. ]+$/, '')
  const stem = (name.split('.')[0] ?? '').toUpperCase()
  if (/^(CON|PRN|AUX|NUL)$/.test(stem) || /^(COM|LPT)\d$/.test(stem)) name += '_'
  return name
}

/** `classification_key` in backup.rs: words joined by underscores, lower case. */
export function classificationKey(name: string): string {
  return name.trim().split(/[^\p{L}\p{N}]+/u).filter(Boolean).join('_').toLowerCase()
}

function isSkippedDir(dir: string): boolean {
  return basename(dir).startsWith('.') || existsSync(join(dir, '.filamental'))
}

/** The child of `parent` already standing for this level: named after the label, or giving the key. */
function existingChild(parent: string, name: string, key: string): string | null {
  let byKey: string | null = null
  let entries: string[]
  try { entries = readdirSync(parent) } catch { return null }
  for (const entry of entries) {
    const path = join(parent, entry)
    try { if (!statSync(path).isDirectory() || isSkippedDir(path)) continue } catch { continue }
    if (entry.toLowerCase() === name.toLowerCase()) return path
    if (byKey === null && classificationKey(entry) === key) byKey = path
  }
  return byKey
}

/** `category_dir` in filing.rs: the folder a category's notes live in, the root for none. */
export function categoryDir(root: string, vocab: Vocabulary, entityType: string): string {
  let dir = root
  if (isUnclassified(entityType)) return dir
  const segments = entityType.split('/').filter(s => s.trim() !== '')
  for (const [i, seg] of segments.entries()) {
    const label = i === 0 ? vocab[seg]?.label ?? seg
      : i === 1 ? vocab[segments[0]]?.subtypes?.[seg]?.label ?? seg
      : seg
    const name = folderName(label) || folderName(seg)
    if (!name) break
    dir = existingChild(dir, name, seg) ?? join(dir, name)
  }
  return dir
}

/** Removes `dir` and each parent below the root for as long as they are empty. */
function pruneEmpty(dir: string, root: string): void {
  let current = dir
  while (current !== root && current.startsWith(root + sep)) {
    try { rmdirSync(current) } catch { return }
    current = dirname(current)
  }
}

/**
 * Moves a note into its category's folder and returns where it is now (the same path
 * when it is already there). `available` gives a free name when the folder has one taken.
 */
export function fileInto(root: string, file: string, entityType: string, available: (path: string) => string): string {
  const dir = categoryDir(root, loadVocabulary(root), entityType)
  if (resolve(dirname(file)) === resolve(dir)) return file
  mkdirSync(dir, { recursive: true })
  const target = available(join(dir, basename(file)))
  renameSync(file, target)
  pruneEmpty(dirname(file), root)
  return target
}

/** The categories a node may take: one the project has (any sub-category of it), or none. */
export function unknownCategory(root: string, entityType: string): string[] | null {
  if (isUnclassified(entityType)) return null
  const vocab = loadVocabulary(root)
  return entityType.split('/')[0] in vocab ? null : Object.keys(vocab)
}
