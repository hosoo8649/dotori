import { useEffect, useLayoutEffect, useRef, useState, type DragEvent } from "react"
import { flushSync } from "react-dom"
import {
  ArchiveIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  FileCodeIcon,
  FileIcon,
  FileImageIcon,
  FileMusicIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  FileVideoIcon,
  FolderIcon,
  HardDriveIcon,
  LockIcon,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Checkbox } from "@/components/ui/checkbox"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { formatDate, formatSize, isArchive, savedPercent, type Row, type Sort, type SortKey } from "@/lib/files"
import { cn } from "@/lib/utils"

const ROW = 40
const HEAD = 36
const EXTRA = 8

const KINDS: [RegExp, typeof FileIcon, string][] = [
  [/\.(png|jpe?g|gif|webp|bmp|svg|ico|heic|psd|ai)$/i, FileImageIcon, "text-emerald-600 dark:text-emerald-400"],
  [/\.(mp4|mov|mkv|avi|webm|wmv)$/i, FileVideoIcon, "text-rose-600 dark:text-rose-400"],
  [/\.(mp3|wav|flac|m4a|ogg|aac)$/i, FileMusicIcon, "text-pink-600 dark:text-pink-400"],
  [/\.(xlsx?|csv|tsv|ods)$/i, FileSpreadsheetIcon, "text-green-700 dark:text-green-400"],
  [/\.(pdf)$/i, FileTextIcon, "text-red-600 dark:text-red-400"],
  [/\.(docx?|hwpx?|txt|md|rtf|odt|pptx?)$/i, FileTextIcon, "text-blue-600 dark:text-blue-400"],
  [/\.(js|ts|tsx|jsx|py|java|c|cpp|cs|html|css|json|xml|ya?ml|sh|ps1|sql)$/i, FileCodeIcon, "text-orange-600 dark:text-orange-400"],
]

export function RowIcon({ row, className }: { row: Pick<Row, "name" | "folder">; className?: string }) {
  const base = cn("size-4 shrink-0", className)
  if (row.folder && /^[A-Z]:$/.test(row.name)) return <HardDriveIcon className={cn(base, "text-muted-foreground")} />
  if (row.folder) return <FolderIcon className={cn(base, "fill-amber-400/30 text-amber-500")} />
  if (isArchive(row.name)) return <ArchiveIcon className={cn(base, "text-violet-600 dark:text-violet-400")} />
  const [, Icon, tint] = KINDS.find(([test]) => test.test(row.name)) ?? [null, FileIcon, "text-muted-foreground"]
  return <Icon className={cn(base, tint)} />
}

type Props = {
  rows: Row[]
  // The list goes back to the top when this changes.
  resetKey: string
  inArchive: boolean
  selected: Set<string>
  cursor: string | null
  sort: Sort
  onSort: (key: SortKey) => void
  onPick: (row: Row, mode: "one" | "toggle" | "range") => void
  onPickAll: (all: boolean) => void
  onOpen: (row: Row) => void
  onDragOut?: (row: Row, e: DragEvent) => void
}

export function FileTable({ rows, resetKey, inArchive, selected, cursor, sort, onSort, onPick, onPickAll, onOpen, onDragOut }: Props) {
  const table = useRef<HTMLTableElement>(null)
  const [range, setRange] = useState({ from: 0, count: 40 })
  const [pitch, setPitch] = useState(ROW)

  // Only the rows around the visible part are drawn, so a folder with 20,000 files is as quick as a small one.
  useLayoutEffect(() => {
    const box = table.current!.parentElement!
    const update = () => {
      const from = Math.max(0, Math.floor(box.scrollTop / pitch) - EXTRA)
      const count = Math.ceil(box.clientHeight / pitch) + EXTRA * 2
      setRange((r) => (r.from === from && r.count === count ? r : { from, count }))
    }
    // Drawn at once, or a fast scroll would show an empty gap for a moment.
    const onScroll = () => flushSync(update)
    update()
    box.addEventListener("scroll", onScroll, { passive: true })
    const watcher = new ResizeObserver(update)
    watcher.observe(box)
    return () => {
      box.removeEventListener("scroll", onScroll)
      watcher.disconnect()
    }
  }, [pitch])
  // Display scaling can make a row slightly taller than 40 pixels.
  useLayoutEffect(() => {
    const drawn = table.current!.querySelectorAll("[data-row]")
    if (drawn.length < 2) return
    const real = (drawn[drawn.length - 1].getBoundingClientRect().top - drawn[0].getBoundingClientRect().top) / (drawn.length - 1)
    if (Math.abs(real - pitch) > 0.05) setPitch(real)
  }, [rows, range, pitch])
  useLayoutEffect(() => void (table.current!.parentElement!.scrollTop = 0), [resetKey])
  useEffect(() => {
    const at = cursor ? rows.findIndex((r) => r.path === cursor) : -1
    if (at < 0) return
    const box = table.current!.parentElement!
    const top = at * pitch
    if (top < box.scrollTop) box.scrollTop = top
    else if (top + pitch + HEAD > box.scrollTop + box.clientHeight) box.scrollTop = top + pitch + HEAD - box.clientHeight
    // Only when the cursor moves, so a refresh does not make the list jump.
  }, [cursor])

  const head = (key: SortKey, label: string, className?: string) => (
    <TableHead
      className={cn("sticky top-0 z-10 h-9 bg-background p-0", className)}
      aria-sort={sort.key === key ? (sort.desc ? "descending" : "ascending") : "none"}
    >
      <button
        type="button"
        onClick={() => onSort(key)}
        className={cn(
          "flex h-full w-full items-center gap-1 px-3 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground focus-visible:underline",
          className?.includes("text-right") && "justify-end"
        )}
      >
        {label}
        {sort.key === key && (sort.desc ? <ArrowDownIcon className="size-3" /> : <ArrowUpIcon className="size-3" />)}
      </button>
    </TableHead>
  )

  const from = Math.min(range.from, Math.max(0, rows.length - range.count))
  const drawn = rows.slice(from, from + range.count)
  const gap = (count: number) => count > 0 && <tr aria-hidden style={{ height: count * pitch }} />

  return (
    <Table ref={table} aria-rowcount={rows.length + 1} className="table-fixed [&_td]:py-0">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead className="sticky top-0 z-10 h-9 w-11 bg-background pl-4">
            <Checkbox
              aria-label="모두 선택"
              checked={selected.size > 0 && (selected.size === rows.length || "indeterminate")}
              onCheckedChange={(v) => onPickAll(v === true)}
            />
          </TableHead>
          {head("name", "이름")}
          {head("size", "크기", "w-26 text-right")}
          {inArchive && head("packed", "압축된 크기", "w-36 text-right max-md:hidden")}
          {head("modified", "수정한 날짜", "w-46 pl-3")}
          {inArchive && head("method", "압축 방식", "w-32 max-lg:hidden")}
        </TableRow>
      </TableHeader>
      <TableBody>
        {gap(from)}
        {drawn.map((row, i) => {
          const isSelected = selected.has(row.path)
          const saved = savedPercent(row.size, row.packed)
          return (
            <TableRow
              key={row.path}
              data-row={row.path}
              aria-rowindex={from + i + 2}
              data-state={isSelected ? "selected" : undefined}
              data-cursor={cursor === row.path}
              aria-selected={isSelected}
              className="h-10 border-border/60 data-[cursor=true]:outline-1 data-[cursor=true]:-outline-offset-1 data-[cursor=true]:outline-ring/60"
              onClick={(e) => onPick(row, e.shiftKey ? "range" : e.ctrlKey ? "toggle" : "one")}
              onContextMenu={() => !isSelected && onPick(row, "one")}
              onDoubleClick={() => onOpen(row)}
              draggable={Boolean(onDragOut)}
              onDragStart={(e) => onDragOut?.(row, e)}
            >
              <TableCell className="pl-4" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
                <Checkbox aria-label={`${row.name} 선택`} checked={isSelected} onCheckedChange={() => onPick(row, "toggle")} />
              </TableCell>
              <TableCell className="px-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <RowIcon row={row} />
                  <span className="truncate" title={row.name}>
                    {row.name}
                  </span>
                  {row.where && (
                    <span className="min-w-12 shrink-[3] truncate text-xs text-muted-foreground" title={row.where}>
                      {row.where}
                    </span>
                  )}
                  {row.encrypted && <LockIcon aria-label="암호화됨" className="size-3 shrink-0 text-muted-foreground" />}
                </div>
              </TableCell>
              <TableCell className="px-3 text-right text-muted-foreground">{formatSize(row.size)}</TableCell>
              {inArchive && (
                <TableCell className="px-3 text-right text-muted-foreground max-md:hidden">
                  {formatSize(row.packed)}
                  {saved > 0 && <span className="ml-1.5 text-xs text-emerald-700 dark:text-emerald-400">-{saved}%</span>}
                </TableCell>
              )}
              <TableCell className="px-3 text-muted-foreground">{formatDate(row.modified)}</TableCell>
              {inArchive && (
                <TableCell className="px-3 max-lg:hidden">
                  {row.method && (
                    <Badge variant="secondary" className="max-w-full font-normal">
                      <span className="truncate">{row.method}</span>
                    </Badge>
                  )}
                </TableCell>
              )}
            </TableRow>
          )
        })}
        {gap(rows.length - from - drawn.length)}
      </TableBody>
    </Table>
  )
}
