// Prints the recurring findings of a lint.json in short lines, largest count first.
//   node scripts/ui-review-summary.mjs [lint.json]
import { readFileSync } from 'node:fs'
const file = process.argv[2] || 'tmp/ui-review/review/lint.json'
const { lint } = JSON.parse(readFileSync(file, 'utf8'))
const groups = new Map()
const add = (kind, key, state) => { const entry = groups.get(kind + key) || { kind, key, states: [] }; entry.states.push(state); groups.set(kind + key, entry) }
for (const [name, reading] of Object.entries(lint)) {
  for (const overlap of reading.overlaps) add('overlap', [overlap.a, overlap.b].sort().join(' | '), name)
  for (const clip of reading.clipped) add('clipped', `${clip.text} by ${clip.by.join('x')}`, name)
  for (const small of reading.small) add('small', `${small.label} ${small.w}x${small.h}`, name)
  for (const layer of reading.fixedLayers) for (const control of layer.covers) add('covered', `${layer.layer} covers ${control}`, name)
  if (reading.documentWidth > reading.viewport[0]) add('overflow', `page is ${reading.documentWidth} wide in ${reading.viewport[0]}`, name)
}
const byKind = {}
for (const entry of groups.values()) (byKind[entry.kind] ||= []).push(entry)
for (const [kind, entries] of Object.entries(byKind)) {
  console.log(kind.toUpperCase(), entries.length)
  entries.sort((a, b) => b.states.length - a.states.length)
  for (const entry of entries) console.log(String(entry.states.length).padStart(3), [...new Set(entry.states.map((state) => state.replace(/^[a-z-]+?-(\d+)$/, '$1')))].join(' ').slice(0, 40).padEnd(41), entry.key.slice(0, 150))
}
