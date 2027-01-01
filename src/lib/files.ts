import type { Archive, DiskItem } from "./api"

export type Row = {
  path: string
  name: string
  folder: boolean
  size: number | null
  packed: number | null
  modified: string | null
  created: string | null
  attributes: string | null
  encrypted: boolean
  crc: string | null
  method: string | null
  comment: string | null
  files: number | null
  // Folder of a search result found further down.
  where?: string
}

export type Place = { kind: "disk"; dir: string } | { kind: "archive"; file: string; inner: string }
export type SortKey = "name" | "size" | "packed" | "modified" | "method"
export type Sort = { key: SortKey; desc: boolean }

const ARCHIVE = /\.(zip|zipx|7z|rar|tar|gz|tgz|bz2|tbz2?|xz|txz|zst|tzst|br|lz4|lz5|liz|lz|cab|wim|esd|arj|lzh|lha|z|cpio|rpm|deb|iso|img|vhdx?|vmdk|alz|egg|001)$/i
export const isArchive = (name: string) => ARCHIVE.test(name)
export const isZip = (name: string) => /\.zipx?$/i.test(name)
const PREVIEW = /\.(png|jpe?g|gif|webp|bmp|svg|ico|avif|txt|md|csv|tsv|log|ini|cfg|conf|json|xml|ya?ml|toml|html?|css|js|jsx|ts|tsx|py|java|c|h|cpp|cs|go|rs|sh|sql|srt|smi)$/i
export const canPreview = (row: Row) => !row.folder && PREVIEW.test(row.name)
// Macs store Hangul as separate letters.
const joined = (name: string) => name.normalize("NFC")

export const baseName = (p: string) => p.replace(/\\+$/, "").split("\\").at(-1) || p
// The top of a path: C: or, in a network folder, \\server\share, which has nothing above it that could be opened.
const TOP = /^(\\\\[^\\]+\\[^\\]+|[^\\]+)/
export const stepsOf = (p: string) => {
  const top = p.match(TOP)?.[0] ?? ""
  return [top, ...p.slice(top.length).split("\\")].filter(Boolean)
}
export const parentDir = (p: string) => {
  const trimmed = p.replace(/\\+$/, "")
  if (trimmed.startsWith("\\\\") && stepsOf(trimmed).length < 2) return ""
  const at = trimmed.lastIndexOf("\\")
  if (at < 0) return ""
  const parent = trimmed.slice(0, at)
  return /^[A-Za-z]:$/.test(parent) ? `${parent}\\` : parent
}
export const joinPath = (dir: string, name: string) => (dir.endsWith("\\") ? dir + name : `${dir}\\${name}`)
export const stem = (name: string) => name.replace(/(\.tar)?\.[^.\\]+$/i, "") || name
// With the dot, or nothing.
export const endingOf = (name: string) => name.slice(stem(name).length)

export function diskRows(items: DiskItem[]): Row[] {
  return items.map((i) => ({ ...i, packed: null, attributes: null, encrypted: false, crc: null, method: null, comment: null, files: null }))
}

// Rows for one folder of an archive. Folders get the totals of what is inside them,
// and folders that the archive never lists on their own are still shown.
export function archiveRows(archive: Archive, inner: string): Row[] {
  const prefix = inner ? `${inner}\\` : ""
  const rows = new Map<string, Row>()
  for (const e of archive.entries) {
    if (!e.path.startsWith(prefix) || e.path.length === prefix.length) continue
    const rest = e.path.slice(prefix.length)
    const cut = rest.indexOf("\\")
    const name = cut < 0 ? rest : rest.slice(0, cut)
    const isSelf = cut < 0
    let row = rows.get(name)
    if (!row) {
      row = { ...e, path: prefix + name, name: joined(name), folder: !isSelf || e.folder, files: null }
      if (row.folder) Object.assign(row, { size: 0, packed: 0, files: 0, crc: null, method: null, encrypted: false })
      if (!isSelf) Object.assign(row, { modified: null, created: null, attributes: null, comment: null })
      rows.set(name, row)
    } else if (isSelf && e.folder) {
      Object.assign(row, { modified: e.modified, created: e.created, attributes: e.attributes, comment: e.comment })
    }
    if (row.folder && !e.folder) {
      row.size = (row.size ?? 0) + (e.size ?? 0)
      row.packed = (row.packed ?? 0) + (e.packed ?? 0)
      row.files = (row.files ?? 0) + 1
      row.encrypted ||= e.encrypted
    }
  }
  return [...rows.values()]
}

// Matches in the folders below the one being viewed.
export function searchBelow(archive: Archive, inner: string, text: string): Row[] {
  const prefix = inner ? `${inner}\\` : ""
  const found: Row[] = []
  for (const e of archive.entries) {
    const cut = e.path.lastIndexOf("\\")
    if (cut < prefix.length || !e.path.startsWith(prefix)) continue
    const name = joined(e.path.slice(cut + 1))
    if (!name.toLowerCase().includes(text)) continue
    found.push({ ...e, name, where: joined(e.path.slice(prefix.length, cut)), files: null, ...(e.folder && { size: null, packed: null, method: null, crc: null }) })
  }
  return found
}

// Same order as Explorer: numbers, Latin letters, then Hangul.
const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" })

export function sortRows(rows: Row[], { key, desc }: Sort): Row[] {
  const sign = desc ? -1 : 1
  return [...rows].sort((a, b) => {
    if (a.folder !== b.folder) return a.folder ? -1 : 1
    const x = a[key]
    const y = b[key]
    const order = typeof x === "number" || typeof y === "number" ? Number(x ?? -1) - Number(y ?? -1) : collator.compare(x ?? "", y ?? "")
    return order * sign || collator.compare(a.name, b.name)
  })
}

export function formatSize(bytes: number | null): string {
  if (bytes === null) return ""
  if (bytes < 1024) return `${bytes} B`
  const units = ["KB", "MB", "GB", "TB"]
  let value = bytes
  let unit = -1
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value.toLocaleString("ko", { maximumFractionDigits: value < 100 ? 1 : 0 })} ${units[unit]}`
}

export function formatDate(iso: string | null): string {
  if (!iso) return ""
  const [date, time = ""] = iso.split("T")
  return `${date.replaceAll("-", ". ")}. ${time.slice(0, 5)}`
}

export const savedPercent = (size: number | null, packed: number | null) =>
  size && packed !== null && packed < size ? Math.round((1 - packed / size) * 100) : 0
