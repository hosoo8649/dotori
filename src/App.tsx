import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react"
import {
  ArchiveIcon,
  CopyIcon,
  EllipsisIcon,
  EyeIcon,
  FolderInputIcon,
  FolderPlusIcon,
  HashIcon,
  InfoIcon,
  KeyRoundIcon,
  LanguagesIcon,
  PackageOpenIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchXIcon,
  SettingsIcon,
  ShieldCheckIcon,
  Trash2Icon,
  WrenchIcon,
} from "lucide-react"
import { toast } from "sonner"
import {
  CompressDialog,
  DeleteDialog,
  ExtractDialog,
  HashDialog,
  JobDialog,
  NameDialog,
  PasswordDialog,
  PasswordsDialog,
  PreviewDialog,
  PropertiesDialog,
  RepairedDialog,
  ReplaceDialog,
  SaveBackDialog,
  SettingsDialog,
  type CompressChoice,
  type CompressExtra,
  type ExtractChoice,
} from "@/components/dialogs"
import { FileTable } from "@/components/file-table"
import { PathBar } from "@/components/path-bar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@/components/ui/context-menu"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Separator } from "@/components/ui/separator"
import { Toaster } from "@/components/ui/sonner"
import { ApiError, call, isStopped, messageOf, type Archive, type Edited, type Engine, type Repaired, type ShellTask } from "@/lib/api"
import { archiveRows, baseName, canPreview, diskRows, formatSize, isArchive, isZip, joinPath, parentDir, searchBelow, sortRows, stem, type Place, type Row, type Sort, type SortKey } from "@/lib/files"
import { useSettings } from "@/lib/settings"

type Modal =
  | { type: "extract"; archives: string[]; items: string[]; base: string; dest: string }
  | { type: "transfer"; move: boolean; paths: string[]; dest: string }
  | { type: "compress"; files: string[]; needsTar: boolean; dir: string; name: string; error?: string; menu?: boolean }
  | { type: "delete"; rows: Row[] }
  | { type: "replace"; files: string[]; what: string }
  | { type: "rename"; row: Row }
  | { type: "folder" }
  | { type: "properties"; row: Row | null }
  | { type: "hash"; files: string[] }
  | { type: "preview"; rows: Row[]; start: number }
  | { type: "passwords" }
  | { type: "repaired"; result: Repaired }
  | { type: "settings" }

type View = { place: Place; rows: Row[]; archive: Archive | null }
type Action = { label: string; icon: typeof PlusIcon; run: () => void; enabled: boolean; keys?: string; danger?: boolean }

// How old ZIP files may have stored their names.
const CODEPAGES: [string, string][] = [
  ["auto", "자동"],
  ["949", "한국어"],
  ["932", "일본어"],
  ["936", "중국어 (간체)"],
  ["950", "중국어 (번체)"],
  ["65001", "유니코드 (UTF-8)"],
]

const START: View = { place: { kind: "disk", dir: "" }, rows: [], archive: null }

export default function App() {
  const [engine, setEngine] = useState<Engine | null>(null)
  const [home, setHome] = useState("")
  const [micaAvailable, setMicaAvailable] = useState(false)
  const { settings, dark, update } = useSettings(micaAvailable)

  const [view, setView] = useState<View>(START)
  const [trail, setTrail] = useState<{ places: Place[]; index: number }>({ places: [], index: -1 })
  const [ready, setReady] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [cursor, setCursor] = useState<string | null>(null)
  const [sort, setSort] = useState<Sort>({ key: "name", desc: false })
  const [filter, setFilter] = useState("")
  const [modal, setModal] = useState<Modal | null>(null)
  const [job, setJob] = useState<{ id: string; title: string; percent: number | null } | null>(null)
  const [ask, setAsk] = useState<{ file: string; wrong: boolean; answer: (p: string | null, remember?: boolean) => void } | null>(null)
  const [dropping, setDropping] = useState(false)
  const [edited, setEdited] = useState<Edited[]>([])

  const passwords = useRef(new Map<string, string>())
  const loading = useRef(0)
  // Where a Shift selection starts. The cursor is the end that moves.
  const anchor = useRef<string | null>(null)
  // Files being dragged out of this window, so that dropping them back here does nothing.
  const dragging = useRef(false)
  const dragged = useRef(new Set<string>())
  // The open archive has to be read again although the file is the same.
  const stale = useRef(false)
  // Commands from the Explorer menu that are waiting or running, and whether one of them failed.
  const menuTasks = useRef(0)
  const menuFailed = useRef(false)
  // What event listeners call, so that they never use the state of an earlier moment.
  const latest = useRef({} as { show: typeof show; goPath: typeof goPath; runTask: typeof runTask; repair: typeof repair })
  const { place, archive } = view
  const inArchive = place.kind === "archive"

  const sorted = useMemo(() => sortRows(view.rows, sort), [view.rows, sort])
  const rows = useMemo(() => {
    const text = filter.trim().toLowerCase()
    if (!text) return sorted
    const near = sorted.filter((r) => r.name.toLowerCase().includes(text))
    const below = place.kind === "archive" && archive ? searchBelow(archive, place.inner, text) : []
    return below.length ? sortRows([...near, ...below], sort) : near
  }, [sorted, filter, sort, place, archive])
  const picked = useMemo(() => rows.filter((r) => selected.has(r.path)), [rows, selected])

  const work = useCallback(async <T,>(title: string, fn: (id: string) => Promise<T>): Promise<T> => {
    const id = crypto.randomUUID()
    setJob({ id, title, percent: null })
    try {
      return await fn(id)
    } finally {
      setJob((j) => (j?.id === id ? null : j))
    }
  }, [])

  // Runs fn, asking for a password when the archive needs one. Passwords stay in memory unless the user saves them.
  const unlock = useCallback(async <T,>(file: string, fn: (password?: string) => Promise<T>): Promise<T> => {
    let password = passwords.current.get(file)
    let remember = false
    for (;;) {
      try {
        const result = await fn(password)
        if (password) passwords.current.set(file, password)
        if (password && remember) await call("addPassword", { name: baseName(file), password }).catch(() => toast.error("암호를 저장하지 못했습니다."))
        return result
      } catch (e) {
        if (!(e instanceof ApiError) || !["PASSWORD_REQUIRED", "WRONG_PASSWORD"].includes(e.code)) throw e
        const saved = password ? null : await work("저장된 암호 확인 중", (id) => call("tryPasswords", { file }, id))
        if (saved) {
          password = saved
          continue
        }
        await call("showWindow", undefined)
        const answer = await new Promise<string | null>((resolve) =>
          setAsk({
            file,
            wrong: e.code === "WRONG_PASSWORD",
            answer: (p, keep = false) => {
              remember = keep
              resolve(p)
            },
          })
        )
        setAsk(null)
        if (answer === null) throw new ApiError("DISMISSED", "암호를 입력하지 않았습니다.")
        password = answer
      }
    }
  }, [work])

  // With the archive's name, a damaged ZIP is offered to be repaired.
  const report = useCallback((e: unknown, file?: string) => {
    if (isStopped(e, "CANCELLED", "DISMISSED")) return void toast("작업을 취소했습니다.")
    const fixable = file && isZip(file) && e instanceof ApiError && ["DAMAGED", "NOT_ARCHIVE"].includes(e.code)
    toast.error(messageOf(e), fixable ? { duration: 15000, action: { label: "복구하기", onClick: () => void latest.current.repair(file) } } : undefined)
  }, [])

  // One archive after another. One that fails does not keep the ones after it from being done, and is named at the end.
  // Returns whether everything went well.
  const forEach = useCallback(
    async (files: string[], problem: string, run: (file: string) => Promise<void>) => {
      const failed: { file: string; error: unknown }[] = []
      for (const [i, file] of files.entries()) {
        try {
          await run(file)
        } catch (error) {
          if (isStopped(error, "CANCELLED")) {
            const done = i - failed.length
            toast("작업을 취소했습니다.", { description: done ? `압축 파일 ${done}개는 이미 끝났습니다.` : undefined })
            return false
          }
          failed.push({ file, error })
        }
      }
      if (files.length === 1 && failed.length) report(failed[0].error, failed[0].file)
      else if (failed.length)
        toast.error(`압축 파일 ${files.length}개 중 ${failed.length}${problem}`, {
          duration: 15000,
          description: (
            <ul className="break-all">
              {failed.slice(0, 5).map((f) => (
                <li key={f.file}>{`${baseName(f.file)}: ${messageOf(f.error)}`}</li>
              ))}
              {failed.length > 5 && <li>외 {failed.length - 5}개</li>}
            </ul>
          ),
        })
      return !failed.length
    },
    [report]
  )

  const load = useCallback(
    async (next: Place): Promise<View> => {
      if (next.kind === "disk") return { place: next, rows: diskRows(await call("listDir", { dir: next.dir })), archive: null }
      const info = await unlock(next.file, (password) => call("openArchive", { file: next.file, password }))
      return { place: next, rows: archiveRows(info, next.inner), archive: info }
    },
    [unlock]
  )

  const show = useCallback(
    async (next: Place, history: "push" | "keep" | number = "push") => {
      const turn = ++loading.current
      try {
        // Moving around inside an open archive needs no new read.
        const same = history !== "keep" && !stale.current && next.kind === "archive" && archive?.path === next.file
        const result = same ? { place: next, rows: archiveRows(archive, next.inner), archive } : await load(next)
        if (turn !== loading.current) return false
        stale.current = false
        setView(result)
        if (history !== "keep") {
          setSelected(new Set())
          setCursor(null)
          anchor.current = null
          setFilter("")
          setTrail((t) => {
            if (typeof history === "number") return { ...t, index: history }
            const places = [...t.places.slice(0, t.index + 1), next]
            return { places, index: places.length - 1 }
          })
        } else {
          const left = new Set(result.rows.map((r) => r.path))
          setSelected((s) => new Set([...s].filter((p) => left.has(p))))
        }
        return true
      } catch (e) {
        if (turn === loading.current) report(e, next.kind === "archive" ? next.file : undefined)
        return false
      }
    },
    [archive, load, report]
  )
  const refresh = () => show(place, "keep")

  const goPath = async (target: string) => {
    if (!target) return show({ kind: "disk", dir: "" })
    const kind = await call("resolve", { target })
    if (kind === "folder") return show({ kind: "disk", dir: target })
    if (kind === "file") return show({ kind: "archive", file: target, inner: "" })
    toast.error("그런 폴더나 파일이 없습니다.")
  }

  // A command from the Explorer menu.
  const runTask = async ({ action, files }: ShellTask) => {
    // On a busy PC the last of several selected files can arrive after the dialog is already open.
    if (action === "pack" && modal?.type === "compress" && modal.menu && !job) return startCompress([...modal.files, ...files], true)
    if (modal || job || ask) {
      await call("showWindow", undefined)
      return void toast.error("지금 하는 작업이 끝난 뒤 다시 해 주세요.")
    }
    if (action === "pack") {
      await call("showWindow", undefined)
      return startCompress(files, true)
    }
    try {
      let dest = ""
      const fine = await forEach(files, "개를 풀지 못했습니다.", async (file) => {
        dest = await unlock(file, (password) =>
          work(`${baseName(file)} 푸는 중`, (id) =>
            call("extract", { archive: file, dest: parentDir(file), overwrite: "rename", smart: settings.smart, own: action === "folder", keepOrigin: settings.keepOrigin, password }, id)
          )
        )
      })
      if (fine) toast.success("압축을 풀었습니다.", { description: dest, action: { label: "폴더 열기", onClick: () => void call("showFolder", { dir: dest }) } })
      if (dest && settings.openAfter) await call("showFolder", { dir: dest })
      if (!inArchive) await refresh()
      // What went wrong has to be seen, so the window stays from then on. Otherwise it goes after the last task.
      if (!fine) menuFailed.current = true
      if (menuFailed.current) await call("showWindow", undefined)
      else if (menuTasks.current === 1) await call("menuDone", undefined)
    } catch (e) {
      menuFailed.current = true
      await call("showWindow", undefined)
      report(e)
    }
  }

  const repair = async (file: string) => {
    if (modal || job || ask) return
    try {
      const result = await work(`${baseName(file)} 복구하는 중`, (id) => call("repair", { archive: file }, id))
      setModal({ type: "repaired", result })
      if (!inArchive) await refresh()
    } catch (e) {
      report(e)
    }
  }

  latest.current = { show, goPath, runTask, repair }
  useEffect(() => {
    call("initial", undefined).then(async (info) => {
      setEngine(info.engine)
      setHome(info.home)
      setMicaAvailable(info.mica)
      if (!info.engine) toast.error("압축 엔진을 찾지 못했습니다.", {
          description: "도토리를 다시 설치하거나, 7-Zip을 설치한 뒤 다시 열어 주세요.",
          duration: Infinity,
          action: { label: "7-Zip 받기", onClick: () => void call("getEngine", undefined) },
        })
      const opened = info.path && (await call("resolve", { target: info.path })) === "file" && (await latest.current.show({ kind: "archive", file: info.path, inner: "" }))
      if (!opened) await latest.current.show({ kind: "disk", dir: info.folder ?? info.home })
      setReady(true)
    }, report)
    // One after another, because Explorer can send several.
    let queue = Promise.resolve()
    const offTask = window.sevenZip.on("shell-action", (task: ShellTask) => {
      menuTasks.current++
      queue = queue.then(() => latest.current.runTask(task)).finally(() => void menuTasks.current--)
    })
    const offEdited = window.sevenZip.on("edited", (list: Edited[]) => setEdited((old) => [...old, ...list]))
    const offPath = window.sevenZip.on("open-path", (file: string) => void latest.current.goPath(file))
    const offProgress = window.sevenZip.on("progress", (p: { id: string; percent: number }) => setJob((j) => (j?.id === p.id ? { ...j, percent: p.percent } : j)))
    return () => {
      offTask()
      offEdited()
      offPath()
      offProgress()
    }
  }, [report])

  const up = () => {
    if (place.kind === "disk") return place.dir && show({ kind: "disk", dir: parentDir(place.dir) })
    return place.inner ? show({ ...place, inner: parentDir(place.inner) }) : show({ kind: "disk", dir: parentDir(place.file) })
  }
  const step = (by: number) => {
    const next = trail.places[trail.index + by]
    if (next) show(next, trail.index + by)
  }

  const open = async (row: Row) => {
    if (place.kind === "disk") {
      if (row.folder) return show({ kind: "disk", dir: row.path })
      if (isArchive(row.name)) return show({ kind: "archive", file: row.path, inner: "" })
      return call("openFile", { file: row.path }).catch(report)
    }
    if (row.folder) return show({ ...place, inner: row.path })
    try {
      const result = await unlock(place.file, (password) => work(`${row.name} 여는 중`, (id) => call("openItem", { archive: place.file, item: row.path, password }, id)))
      if (result.archive) await show({ kind: "archive", file: result.archive, inner: "" })
    } catch (e) {
      report(e)
    }
  }

  const pick = (row: Row, mode: "one" | "toggle" | "range") => {
    setCursor(row.path)
    const a = mode === "range" ? rows.findIndex((r) => r.path === anchor.current) : -1
    if (a >= 0) {
      const b = rows.indexOf(row)
      setSelected(new Set(rows.slice(Math.min(a, b), Math.max(a, b) + 1).map((r) => r.path)))
      return
    }
    anchor.current = row.path
    setSelected((s) => {
      if (mode !== "toggle") return new Set([row.path])
      const next = new Set(s)
      if (!next.delete(row.path)) next.add(row.path)
      return next
    })
  }

  const here = place.kind === "disk" ? place.dir : parentDir(place.file)
  // An archive that was opened from inside another one is only a temporary copy.
  const isCopy = inArchive && !archive?.writable && /\\dotori-open-/.test(here)
  const nearby = !here || isCopy ? home : here
  const pickedArchives = place.kind === "disk" ? picked.filter((r) => !r.folder && isArchive(r.name)) : []
  const onlyArchives = pickedArchives.length > 0 && pickedArchives.length === picked.length
  const canWrite = place.kind === "disk" ? Boolean(place.dir) : Boolean(archive?.writable)

  const startCompress = async (files: string[], menu = false) => {
    const folder = files.length === 1 && (await call("resolve", { target: files[0] })) === "folder"
    const dir = parentDir(files[0]) || home
    const name = files.length > 1 ? baseName(dir).replace(":", "") || "압축" : folder ? baseName(files[0]) : stem(baseName(files[0]))
    setModal({ type: "compress", files, needsTar: folder || files.length > 1, dir, name, menu })
  }

  const addToArchive = async (files: string[], replace = false) => {
    if (place.kind !== "archive" || !archive || !files.length) return
    try {
      const locked = archive.encrypted
      // New files get the same password, so nothing lands unprotected in a locked archive.
      if (locked) await unlock(place.file, (password) => call("test", { archive: place.file, password }))
      const password = locked ? passwords.current.get(place.file) : undefined
      await work("파일 추가 중", (id) => call("add", { archive: place.file, files, format: archive.type, password, replace }, id))
      toast.success(`파일 ${files.length}개를 추가했습니다.`, { description: place.inner ? "압축 파일의 맨 위 폴더에 들어갔습니다." : undefined })
      await refresh()
    } catch (e) {
      if (e instanceof ApiError && e.code === "TAKEN") setModal({ type: "replace", files, what: e.message })
      else {
        report(e)
        if (e instanceof ApiError && e.code === "PARTLY") await refresh()
      }
    }
  }

  const doExtract = async (m: Extract<Modal, { type: "extract" }>, c: ExtractChoice) => {
    setModal(null)
    try {
      let dest = c.dest
      let done = 0
      const archives = await call("firstParts", { files: m.archives })
      const fine = await forEach(archives, "개를 풀지 못했습니다.", async (file) => {
        dest = await unlock(file, (password) =>
          work(`${baseName(file)} 푸는 중`, (id) =>
            call("extract", { archive: file, items: m.items, base: m.base, dest: c.dest, overwrite: c.overwrite, smart: c.smart, keepOrigin: settings.keepOrigin, password }, id)
          )
        )
        done++
        if (c.trash)
          await call("trashArchive", { file }).catch(() => {
            throw new ApiError("TRASH", "압축은 풀었지만 압축 파일을 휴지통으로 옮기지 못했습니다.")
          })
      })
      if (archives.length > 1) dest = c.dest
      if (fine) toast.success(c.trash ? "압축을 풀고 압축 파일은 휴지통으로 옮겼습니다." : "압축을 풀었습니다.", { description: dest, action: { label: "폴더 열기", onClick: () => void call("showFolder", { dir: dest }) } })
      if (done && c.openAfter) await call("showFolder", { dir: dest })
      if (!inArchive) await refresh()
      else if (fine && c.trash) await show({ kind: "disk", dir: here })
    } catch (e) {
      report(e)
    }
  }

  const doTransfer = async (m: Extract<Modal, { type: "transfer" }>, c: ExtractChoice) => {
    setModal(null)
    const verb = m.move ? "이동" : "복사"
    try {
      const common = { dest: c.dest, overwrite: c.overwrite, move: m.move }
      if (place.kind === "archive")
        await unlock(place.file, (password) =>
          work(`${verb}하는 중`, (id) => call("transfer", { ...common, archive: place.file, items: m.paths, base: place.inner, keepOrigin: settings.keepOrigin, password }, id))
        )
      else await work(`${verb}하는 중`, (id) => call("transfer", { ...common, files: m.paths }, id))
      toast.success(`${m.paths.length}개 항목을 ${verb}했습니다.`, { description: c.dest })
    } catch (e) {
      report(e)
    }
    if (m.move || !inArchive) await refresh()
  }

  // One archive for each file, named after it. Files that differ only in their ending keep it in the name.
  const compressEach = async (files: string[], c: CompressChoice, { dest, file: fileExt, folder: folderExt, whole }: NonNullable<CompressExtra["each"]>) => {
    const folders = await Promise.all(files.map(async (f) => (await call("resolve", { target: f })) === "folder"))
    const names = files.map((f, i) => (folders[i] || whole ? baseName(f) : stem(baseName(f))))
    const shared = (name: string) => names.filter((n) => n.toLowerCase() === name.toLowerCase()).length > 1
    let made = ""
    const failed: string[] = []
    for (const [i, file] of files.entries()) {
      const archive = joinPath(dest, `${shared(names[i]) ? baseName(file) : names[i]}.${folders[i] ? folderExt : fileExt}`)
      try {
        made = await work(`${baseName(file)} 압축하는 중 (${i + 1}/${files.length})`, (id) => call("add", { ...c, archive, files: [file], create: true, unique: true }, id))
      } catch (e) {
        if (isStopped(e, "CANCELLED") || files.length === 1) throw e
        failed.push(`${baseName(file)}: ${messageOf(e)}`)
      }
    }
    if (failed.length) throw new ApiError(made ? "PARTLY" : "FAILED", `${files.length}개 중 ${failed.length}개에 문제가 있습니다. ${failed[0]}`)
    return made
  }

  const doCompress = async (m: Extract<Modal, { type: "compress" }>, c: CompressChoice, { each, remember }: CompressExtra) => {
    const keepPassword = async () => {
      if (remember && c.password) await call("addPassword", { name: each ? `${baseName(each.dest)} 압축 파일` : baseName(c.archive), password: c.password }).catch(() => toast.error("암호를 저장하지 못했습니다."))
    }
    try {
      const last = each
        ? await compressEach(m.files, c, each)
        : await work(`${baseName(c.archive)} 만드는 중`, (id) => call("add", { ...c, files: m.files, create: true }, id))
      setModal(null)
      await keepPassword()
      toast.success(each ? `압축 파일 ${m.files.length}개를 만들었습니다.` : "압축했습니다.", { description: each ? each.dest : baseName(last), action: { label: "위치 열기", onClick: () => void call("reveal", { file: last }) } })
      if (!inArchive) await refresh()
    } catch (e) {
      if (e instanceof ApiError && e.code === "EXISTS") setModal({ ...m, error: e.message })
      else {
        setModal(null)
        // There are archives with this password all the same.
        if (e instanceof ApiError && ["PARTLY", "LEFT"].includes(e.code)) await keepPassword()
        report(e)
        // Part of the work may be done.
        if (!inArchive) await refresh()
      }
    }
  }

  const doTest = async () => {
    try {
      const files = await call("firstParts", { files: place.kind === "archive" ? [place.file] : pickedArchives.map((r) => r.path) })
      const fine = await forEach(files, "개에 문제가 있습니다.", async (file) => {
        await unlock(file, (password) => work(`${baseName(file)} 검사 중`, (id) => call("test", { archive: file, password }, id)))
      })
      if (fine) toast.success("오류가 없습니다.", { description: files.length === 1 ? baseName(files[0]) : `압축 파일 ${files.length}개` })
    } catch (e) {
      report(e)
    }
  }

  const doDelete = async (targets: Row[]) => {
    setModal(null)
    const paths = targets.map((r) => r.path)
    try {
      if (place.kind === "archive")
        await unlock(place.file, (password) => work("삭제하는 중", (id) => call("remove", { archive: place.file, items: paths, password }, id)))
      else await call("trash", { files: paths })
      toast.success(inArchive ? `${paths.length}개 항목을 삭제했습니다.` : `${paths.length}개 항목을 휴지통으로 옮겼습니다.`)
    } catch (e) {
      report(e)
    }
    await refresh()
  }

  const doName = async (name: string, row: Row | null) => {
    setModal(null)
    try {
      if (!row) await call("makeFolder", { dir: here, name })
      else if (place.kind === "archive") await unlock(place.file, (password) => work("이름 바꾸는 중", (id) => call("rename", { archive: place.file, item: row.path, name, password }, id)))
      else await call("rename", { item: row.path, name })
    } catch (e) {
      report(e)
    }
    await refresh()
  }

  const doSaveBack = async (item: Edited, save: boolean) => {
    setEdited((list) => list.filter((e) => e.id !== item.id))
    try {
      if (!save) return await call("answerChange", { id: item.id, save })
      await work(`${item.name} 저장하는 중`, (id) => call("answerChange", { id: item.id, save }, id))
      toast.success(item.elsewhere ? "바뀐 파일을 저장했습니다." : "바뀐 내용을 압축 파일에 저장했습니다.", { description: item.name })
      if (place.kind === "archive" && place.file === item.archive) await refresh()
    } catch (e) {
      report(e)
    }
  }

  const loadPreview = useCallback(
    (row: Row, id: string) =>
      place.kind === "archive" ? unlock(place.file, (password) => call("preview", { archive: place.file, item: row.path, password }, id)) : call("preview", { item: row.path }, id),
    [place, unlock]
  )

  const dragOut = async (row: Row, e: DragEvent) => {
    e.preventDefault()
    if (modal || job || ask) return
    const group = selected.has(row.path) ? picked : [row]
    if (!selected.has(row.path)) pick(row, "one")
    let held = true
    const release = () => (held = false)
    window.addEventListener("mouseup", release, { once: true, capture: true })
    try {
      const items = group.map((r) => r.path)
      const files =
        place.kind === "disk"
          ? items
          : await unlock(place.file, (password) =>
              work("꺼낼 파일 준비 중", (id) => call("dragPrepare", { archive: place.file, items, base: place.inner, keepOrigin: settings.keepOrigin, password }, id))
            )
      // Starting a drag after the button was let go would drop the files at once, wherever the pointer is.
      if (!held) return void toast("준비됐습니다. 다시 끌어서 꺼내세요.")
      dragged.current = new Set(files)
      dragging.current = true
      await call("startDrag", { files })
    } catch (err) {
      report(err)
    } finally {
      dragging.current = false
      window.removeEventListener("mouseup", release, { capture: true })
    }
  }

  const chooseCodepage = async (value: string) => {
    if (place.kind !== "archive") return
    try {
      await call("setCodepage", { file: place.file, codepage: value === "auto" ? null : value })
      stale.current = true
      await show({ ...place, inner: "" })
    } catch (e) {
      report(e)
    }
  }

  const zip = place.kind === "archive" ? (archive?.type === "zip" && !isCopy ? place.file : null) : picked.length === 1 && !picked[0].folder && isZip(picked[0].name) ? picked[0].path : null
  const previews = picked.length === 1 && canPreview(picked[0]) ? rows.filter(canPreview) : []
  const act = {
    preview: { label: "미리 보기", icon: EyeIcon, keys: "Space", enabled: previews.length > 0, run: () => setModal({ type: "preview", rows: previews, start: previews.indexOf(picked[0]) }) },
    extract: {
      label: "압축 풀기",
      icon: PackageOpenIcon,
      keys: "Ctrl+E",
      enabled: inArchive || onlyArchives,
      run: () =>
        place.kind === "archive"
          ? setModal({ type: "extract", archives: [place.file], items: picked.map((r) => r.path), base: picked.length ? place.inner : "", dest: nearby })
          : setModal({ type: "extract", archives: pickedArchives.map((r) => r.path), items: [], base: "", dest: nearby }),
    },
    add: inArchive
      ? { label: "파일 추가", icon: PlusIcon, enabled: canWrite, run: async () => addToArchive(await call("pickFiles", { folders: false })) }
      : { label: "압축하기", icon: ArchiveIcon, enabled: picked.length > 0 && Boolean(here), run: () => void startCompress(picked.map((r) => r.path)) },
    test: { label: "테스트", icon: ShieldCheckIcon, enabled: inArchive || onlyArchives, run: () => void doTest() },
    copy: { label: "복사", icon: CopyIcon, keys: "F5", enabled: picked.length > 0 && Boolean(here), run: () => setModal({ type: "transfer", move: false, paths: picked.map((r) => r.path), dest: nearby }) },
    move: { label: "이동", icon: FolderInputIcon, keys: "F6", enabled: picked.length > 0 && canWrite, run: () => setModal({ type: "transfer", move: true, paths: picked.map((r) => r.path), dest: nearby }) },
    remove: { label: "삭제", icon: Trash2Icon, keys: "Del", danger: true, enabled: picked.length > 0 && canWrite, run: () => setModal({ type: "delete", rows: picked }) },
    info: { label: "속성", icon: InfoIcon, keys: "Alt+Enter", enabled: picked.length === 1 || (inArchive && !picked.length), run: () => setModal({ type: "properties", row: picked[0] ?? null }) },
    rename: { label: "이름 바꾸기", icon: PencilIcon, keys: "F2", enabled: picked.length === 1 && canWrite, run: () => setModal({ type: "rename", row: picked[0] }) },
    hash: { label: "해시 계산", icon: HashIcon, enabled: !inArchive && picked.length > 0 && picked.every((r) => !r.folder), run: () => setModal({ type: "hash", files: picked.map((r) => r.path) }) },
    repair: { label: "손상된 ZIP 복구", icon: WrenchIcon, enabled: zip !== null, run: () => void (zip && repair(zip)) },
    passwords: { label: "암호 관리", icon: KeyRoundIcon, enabled: true, run: () => setModal({ type: "passwords" }) },
    folder: { label: "새 폴더", icon: FolderPlusIcon, enabled: !inArchive && Boolean(here), run: () => setModal({ type: "folder" }) },
    refresh: { label: "새로 고침", icon: RefreshCwIcon, keys: "Ctrl+R", enabled: true, run: () => void refresh() },
    settings: { label: "설정", icon: SettingsIcon, enabled: true, run: () => setModal({ type: "settings" }) },
  } satisfies Record<string, Action>

  // A message left on screen would cover the buttons of a dialog.
  useEffect(() => void (modal && toast.dismiss()), [modal])

  const onKey = (e: KeyboardEvent) => {
    if (modal || job || ask || (e.target as HTMLElement).closest('input, [role="menu"], [role="dialog"]')) return
    const at = rows.findIndex((r) => r.path === cursor)
    const jump = (to: number) => rows[to] && pick(rows[to], e.shiftKey ? "range" : "one")
    const run = (a: Action) => a.enabled && a.run()
    const page = Math.max(1, Math.floor((document.querySelector("main")?.clientHeight ?? 0) / 40) - 2)
    const onButton = (e.target as HTMLElement).closest("button, a")
    const keys: Record<string, () => unknown> = {
      ArrowDown: () => jump(Math.min(at + 1, rows.length - 1)),
      ArrowUp: () => jump(Math.max(at - 1, 0)),
      PageDown: () => jump(Math.min(at + page, rows.length - 1)),
      PageUp: () => jump(Math.max(at - page, 0)),
      Home: () => jump(0),
      End: () => jump(rows.length - 1),
      Backspace: up,
      Delete: () => run(act.remove),
      F2: () => run(act.rename),
      F5: () => run(act.copy),
      F6: () => run(act.move),
      Escape: () => setSelected(new Set()),
      ...(!onButton && { Enter: () => rows[at] && open(rows[at]), " ": () => run(act.preview) }),
      ...(e.ctrlKey && {
        a: () => setSelected(new Set(rows.map((r) => r.path))),
        e: () => run(act.extract),
        r: () => run(act.refresh),
        f: () => document.getElementById("filter")?.focus(),
      }),
      ...(e.altKey && { ArrowLeft: () => step(-1), ArrowRight: () => step(1), ArrowUp: up, Enter: () => run(act.info) }),
    }
    const action = keys[e.key]
    if (!action) return
    e.preventDefault()
    void action()
  }
  const keyHandler = useRef(onKey)
  keyHandler.current = onKey
  useEffect(() => {
    const listen = (e: KeyboardEvent) => keyHandler.current(e)
    window.addEventListener("keydown", listen)
    return () => window.removeEventListener("keydown", listen)
  }, [])

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDropping(false)
    const files = [...e.dataTransfer.files].map((f) => window.sevenZip.pathForFile(f)).filter(Boolean)
    if (!files.length || modal || job || files.every((f) => dragged.current.has(f))) return
    if (archive?.writable) void addToArchive(files)
    else if (files.length === 1 && isArchive(files[0])) void show({ kind: "archive", file: files[0], inner: "" })
    else void startCompress(files)
  }

  const primary = act.extract.enabled ? act.extract : act.add
  const secondary = primary === act.extract ? act.add : act.extract
  const tool = (a: Action, variant: "default" | "outline" | "ghost") => (
    <Button key={a.label} variant={variant} disabled={!a.enabled} onClick={a.run} title={a.keys}>
      <a.icon data-icon="inline-start" />
      {a.label}
    </Button>
  )
  const menuItems = (Item: typeof DropdownMenuItem | typeof ContextMenuItem, list: Action[]): ReactNode =>
    list.map((a) => (
      <Item key={a.label} disabled={!a.enabled} variant={a.danger ? "destructive" : "default"} onSelect={a.run}>
        <a.icon />
        {a.label}
        {a.keys && <DropdownMenuShortcut>{a.keys}</DropdownMenuShortcut>}
      </Item>
    ))

  const pickedSize = picked.reduce((sum, r) => sum + (r.size ?? 0), 0)
  const summary = picked.length ? `${rows.length.toLocaleString("ko")}개 중 ${picked.length.toLocaleString("ko")}개 선택${pickedSize ? ` · ${formatSize(pickedSize)}` : ""}` : `${rows.length.toLocaleString("ko")}개 항목`

  return (
    <div
      className="flex h-full flex-col"
      onDragOver={(e) => {
        if (dragging.current) return
        e.preventDefault()
        if (e.dataTransfer.types.includes("Files")) setDropping(true)
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDropping(false)}
      onDrop={onDrop}
    >
      <header className="drag flex h-11 shrink-0 items-center gap-2.5 pr-36 pl-4">
        <img src="./app.svg" alt="" className="size-5" />
        <h1 className="truncate text-sm font-medium">{place.kind === "archive" ? baseName(place.file) : "도토리"}</h1>
      </header>

      <div role="toolbar" aria-label="작업" className="flex items-center gap-1.5 px-3 pt-1 pb-3">
        {tool(primary, "default")}
        {tool(secondary, "outline")}
        <Separator orientation="vertical" className="mx-1.5 my-1.5" />
        {[act.test, act.copy, act.move, act.remove, act.info].map((a) => tool(a, "ghost"))}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" aria-label="더 보기" className="ml-auto">
              <EllipsisIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            {menuItems(DropdownMenuItem, [act.preview, act.folder, act.rename, act.hash, act.repair])}
            <DropdownMenuSub>
              <DropdownMenuSubTrigger disabled={archive?.type !== "zip"} className="data-[disabled]:pointer-events-none data-[disabled]:opacity-50">
                <LanguagesIcon />
                깨진 파일 이름 고치기
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuRadioGroup value={archive?.codepage ?? "auto"} onValueChange={(v) => void chooseCodepage(v)}>
                  {CODEPAGES.map(([value, label]) => (
                    <DropdownMenuRadioItem key={value} value={value}>
                      {label}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSeparator />
            {menuItems(DropdownMenuItem, [act.refresh, act.passwords, act.settings])}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <PathBar
        place={place}
        canBack={trail.index > 0}
        canForward={trail.index < trail.places.length - 1}
        canUp={inArchive || Boolean(here)}
        filter={filter}
        onFilter={setFilter}
        onBack={() => step(-1)}
        onForward={() => step(1)}
        onUp={up}
        onGo={show}
        onType={goPath}
      />

      <main className="relative mx-3 min-h-0 flex-1 overflow-hidden rounded-xl border bg-background">
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <div className="h-full [&>[data-slot=table-container]]:h-full [&>[data-slot=table-container]]:overflow-auto">
              {rows.length > 0 ? (
                <FileTable
                  rows={rows}
                  resetKey={`${JSON.stringify(place)}|${filter}|${sort.key}|${sort.desc}`}
                  inArchive={inArchive}
                  selected={selected}
                  cursor={cursor}
                  sort={sort}
                  onSort={(key: SortKey) => setSort((s) => ({ key, desc: s.key === key && !s.desc }))}
                  onPick={pick}
                  onPickAll={(all) => setSelected(new Set(all ? rows.map((r) => r.path) : []))}
                  onOpen={open}
                  onDragOut={here || inArchive ? dragOut : undefined}
                />
              ) : (
                ready && (
                  <Empty className="h-full">
                    <EmptyHeader>
                      <EmptyMedia variant="icon">{filter ? <SearchXIcon /> : <PackageOpenIcon />}</EmptyMedia>
                      <EmptyTitle>{filter ? "찾는 파일이 없습니다" : "비어 있습니다"}</EmptyTitle>
                      <EmptyDescription>
                        {filter ? "다른 이름으로 찾아보세요." : canWrite && inArchive ? "파일을 여기로 끌어다 놓으면 추가됩니다." : "압축할 파일이나 압축 파일을 여기로 끌어다 놓으세요."}
                      </EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                )
              )}
            </div>
          </ContextMenuTrigger>
          <ContextMenuContent className="w-52">
            {menuItems(ContextMenuItem, [act.preview, act.extract, act.add, act.test])}
            <ContextMenuSeparator />
            {menuItems(ContextMenuItem, [act.copy, act.move, act.rename, act.remove])}
            <ContextMenuSeparator />
            {menuItems(ContextMenuItem, [act.hash, act.info])}
          </ContextMenuContent>
        </ContextMenu>
        {dropping && (
          <div className="pointer-events-none absolute inset-1.5 z-20 grid place-items-center rounded-lg border-2 border-dashed border-primary/50 bg-background/90 text-sm font-medium">
            {archive?.writable ? "놓으면 이 압축 파일에 추가됩니다" : "놓으면 압축하거나 엽니다"}
          </div>
        )}
      </main>

      <footer className="flex h-10 shrink-0 items-center gap-2 px-4 text-xs text-muted-foreground">
        <span role="status">{summary}</span>
        {archive && (
          <div className="ml-auto flex items-center gap-1.5">
            {archive.encrypted && <Badge variant="outline">암호화됨</Badge>}
            {!archive.writable && <Badge variant="outline">읽기 전용</Badge>}
            <Badge variant="secondary">{archive.type.toUpperCase()}</Badge>
            <span>{formatSize(archive.physicalSize)}</span>
          </div>
        )}
      </footer>

      {modal?.type === "extract" && (
        <ExtractDialog
          mode="extract"
          what={modal.items.length ? `선택한 ${modal.items.length}개 항목` : modal.archives.length > 1 ? `압축 파일 ${modal.archives.length}개` : baseName(modal.archives[0])}
          whole={!modal.items.length}
          canTrash={!isCopy}
          dest={modal.dest}
          settings={settings}
          onSubmit={(c) => doExtract(modal, c)}
          onClose={() => setModal(null)}
        />
      )}
      {modal?.type === "transfer" && (
        <ExtractDialog
          mode={modal.move ? "move" : "copy"}
          what={modal.paths.length === 1 ? baseName(modal.paths[0]) : `${baseName(modal.paths[0])} 외 ${modal.paths.length - 1}개`}
          whole={false}
          dest={modal.dest}
          settings={settings}
          onSubmit={(c) => doTransfer(modal, c)}
          onClose={() => setModal(null)}
        />
      )}
      {modal?.type === "compress" && <CompressDialog key={modal.files.length} {...modal} engine={engine} onSubmit={(c, extra) => doCompress(modal, c, extra)} onClose={() => setModal(null)} />}
      {modal?.type === "delete" && <DeleteDialog rows={modal.rows} permanent={inArchive} onConfirm={() => doDelete(modal.rows)} onClose={() => setModal(null)} />}
      {modal?.type === "replace" && place.kind === "archive" && (
        <ReplaceDialog
          what={modal.what}
          archive={place.file}
          onConfirm={() => {
            setModal(null)
            void addToArchive(modal.files, true)
          }}
          onClose={() => setModal(null)}
        />
      )}
      {modal?.type === "rename" && <NameDialog title="이름 바꾸기" submit="바꾸기" initial={modal.row.name} onSubmit={(n) => doName(n, modal.row)} onClose={() => setModal(null)} />}
      {modal?.type === "folder" && <NameDialog title="새 폴더" submit="만들기" initial="" onSubmit={(n) => doName(n, null)} onClose={() => setModal(null)} />}
      {modal?.type === "properties" && <PropertiesDialog row={modal.row} archive={archive} onClose={() => setModal(null)} />}
      {modal?.type === "hash" && <HashDialog files={modal.files} onClose={() => setModal(null)} />}
      {modal?.type === "preview" && <PreviewDialog rows={modal.rows} start={modal.start} load={loadPreview} onClose={() => setModal(null)} />}
      {edited[0] && !job && !ask && <SaveBackDialog key={edited[0].id} item={edited[0]} onAnswer={(save) => doSaveBack(edited[0], save)} />}
      {modal?.type === "passwords" && <PasswordsDialog onClose={() => setModal(null)} />}
      {modal?.type === "repaired" && (
        <RepairedDialog
          result={modal.result}
          onOpen={() => {
            setModal(null)
            void show({ kind: "archive", file: modal.result.archive, inner: "" })
          }}
          onClose={() => setModal(null)}
        />
      )}
      {modal?.type === "settings" && <SettingsDialog settings={settings} micaAvailable={micaAvailable} engine={engine} onChange={update} onClose={() => setModal(null)} />}
      {job && <JobDialog title={job.title} percent={job.percent} onCancel={() => window.sevenZip.cancel(job.id)} />}
      {ask && <PasswordDialog key={String(ask.wrong) + ask.file} file={ask.file} wrong={ask.wrong} onAnswer={ask.answer} />}
      <Toaster theme={dark ? "dark" : "light"} position="bottom-right" />
    </div>
  )
}
