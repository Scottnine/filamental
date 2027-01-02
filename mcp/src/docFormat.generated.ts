// GENERATED FILE — do not edit.
// Source: src/types/index.ts
// Regenerate with: npm run build:graph-algorithms
//
// Edit the source instead. `npm run check:graph-algorithms` fails if this file
// is out of date, so an edit here would be reverted by the next build.

export interface BlockFormatEntry {
  index:  number
  key:    string
  props?: Record<string, unknown>
  cells?: Record<string, { backgroundColor?: string; textColor?: string }>
}

export interface ColumnGroupEntry {
  index:   number
  key:     string
  columns: { width: number; count: number }[]
}

export interface DocFormat {
  version: 3
  blocks?: BlockFormatEntry[]
  columns?: ColumnGroupEntry[]
}
