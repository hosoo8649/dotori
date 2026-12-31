import { Fragment, useState } from "react"
import { ArrowLeftIcon, ArrowRightIcon, ArrowUpIcon, MonitorIcon, SearchIcon } from "lucide-react"
import { RowIcon } from "@/components/file-table"
import {
  Breadcrumb,
  BreadcrumbEllipsis,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { baseName, type Place } from "@/lib/files"

type Crumb = { label: string; place: Place; archive?: boolean }

function crumbs(place: Place): Crumb[] {
  const full = place.kind === "disk" ? place.dir : place.file
  const parts = full.split("\\").filter(Boolean)
  const list: Crumb[] = [{ label: "내 PC", place: { kind: "disk", dir: "" } }]
  parts.forEach((label, i) => {
    const path = i === 0 ? `${label}\\` : parts.slice(0, i + 1).join("\\")
    const last = place.kind === "archive" && i === parts.length - 1
    list.push({ label, archive: last, place: last ? { kind: "archive", file: full, inner: "" } : { kind: "disk", dir: path } })
  })
  if (place.kind === "archive" && place.inner) {
    const inner = place.inner.split("\\")
    inner.forEach((label, i) => list.push({ label: label.normalize("NFC"), place: { ...place, inner: inner.slice(0, i + 1).join("\\") } }))
  }
  return list
}

type Props = {
  place: Place
  canBack: boolean
  canForward: boolean
  canUp: boolean
  filter: string
  onFilter: (text: string) => void
  onBack: () => void
  onForward: () => void
  onUp: () => void
  onGo: (place: Place) => void
  onType: (path: string) => void
}

export function PathBar({ place, canBack, canForward, canUp, filter, onFilter, onBack, onForward, onUp, onGo, onType }: Props) {
  const [typing, setTyping] = useState(false)
  const all = crumbs(place)
  // Long paths keep the start and the last three steps.
  const shown = all.length > 5 ? [all[0], null, ...all.slice(-3)] : all
  const full = place.kind === "disk" ? place.dir : place.inner ? `${place.file}\\${place.inner}` : place.file

  const nav = (label: string, Icon: typeof ArrowLeftIcon, enabled: boolean, run: () => void) => (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={label} disabled={!enabled} onClick={run}>
          <Icon />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )

  const searchLabel = place.kind === "archive" ? "하위 폴더까지 찾기" : "이 폴더에서 찾기"

  return (
    <div className="flex items-center gap-2 px-3 pb-3">
      <div className="flex">
        {nav("뒤로", ArrowLeftIcon, canBack, onBack)}
        {nav("앞으로", ArrowRightIcon, canForward, onForward)}
        {nav("위로", ArrowUpIcon, canUp, onUp)}
      </div>
      {typing ? (
        <Input
          autoFocus
          aria-label="경로"
          defaultValue={full}
          className="flex-1 bg-background"
          onFocus={(e) => e.target.select()}
          onBlur={() => setTyping(false)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setTyping(false)
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              setTyping(false)
              onType(e.currentTarget.value.trim().replace(/^"|"$/g, ""))
            }
          }}
        />
      ) : (
        <div
          className="flex h-8 min-w-0 flex-1 cursor-text items-center rounded-lg border bg-background px-2.5"
          title={full || "내 PC"}
          onClick={(e) => !(e.target as HTMLElement).closest("a") && setTyping(true)}
        >
          <Breadcrumb className="min-w-0">
            <BreadcrumbList className="flex-nowrap gap-1.5">
              {shown.map((crumb, i) => (
                <Fragment key={i}>
                  {i > 0 && <BreadcrumbSeparator />}
                  <BreadcrumbItem className="min-w-0 last:shrink-0">
                    {!crumb ? (
                      <BreadcrumbEllipsis className="size-4" />
                    ) : i === shown.length - 1 ? (
                      <BreadcrumbPage className="flex max-w-80 items-center gap-1.5 font-medium">
                        {crumb.archive && <RowIcon row={{ name: baseName(crumb.label), folder: false }} />}
                        <span className="truncate">{crumb.label}</span>
                      </BreadcrumbPage>
                    ) : (
                      <BreadcrumbLink asChild>
                        <a
                          href="#"
                          className="flex items-center gap-1.5 truncate"
                          onClick={(e) => {
                            e.preventDefault()
                            onGo(crumb.place)
                          }}
                        >
                          {i === 0 && <MonitorIcon aria-hidden className="size-3.5 shrink-0" />}
                          {crumb.archive && <RowIcon row={{ name: crumb.label, folder: false }} />}
                          <span className="truncate">{crumb.label}</span>
                        </a>
                      </BreadcrumbLink>
                    )}
                  </BreadcrumbItem>
                </Fragment>
              ))}
            </BreadcrumbList>
          </Breadcrumb>
        </div>
      )}
      <div className="relative w-52">
        <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          id="filter"
          aria-label={searchLabel}
          placeholder={searchLabel}
          value={filter}
          className="bg-background pl-8"
          onChange={(e) => onFilter(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && (onFilter(""), e.currentTarget.blur())}
        />
      </div>
    </div>
  )
}
