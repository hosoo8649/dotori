import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react"
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, CopyIcon, EyeIcon, EyeOffIcon, FolderOpenIcon, KeyRoundIcon, MonitorIcon, MoonIcon, SunIcon, Trash2Icon } from "lucide-react"
import { toast } from "sonner"
import { RowIcon } from "@/components/file-table"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Progress } from "@/components/ui/progress"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { call, isStopped, messageOf, type Archive, type Edited, type Engine, type HashRow, type Overwrite, type Preview, type Repaired, type SavedPassword } from "@/lib/api"
import { baseName, endingOf, formatDate, formatSize, joinPath, savedPercent, type Row } from "@/lib/files"
import type { Settings } from "@/lib/settings"

type Base = { onClose: () => void }

function Field({ label, htmlFor, hint, children }: { label: string; htmlFor?: string; hint?: string; children: ReactNode }) {
  return (
    <div className="grid gap-2">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (on: boolean) => void }) {
  const id = useId()
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="grid gap-0.5">
        <Label htmlFor={id}>{label}</Label>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  )
}

function Choice<T extends string>({ id, value, options, onChange }: { id: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as T)}>
      <SelectTrigger id={id} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map(([v, label]) => (
          <SelectItem key={v} value={v}>
            {label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function FolderField({ value, onChange }: { value: string; onChange: (dir: string) => void }) {
  return (
    <Field label="저장할 위치" htmlFor="dest">
      <div className="flex gap-2">
        <Input id="dest" value={value} onChange={(e) => onChange(e.target.value)} onFocus={(e) => e.target.select()} spellCheck={false} />
        <Button type="button" variant="outline" onClick={async () => onChange((await call("pickFolder", { dir: value })) ?? value)}>
          <FolderOpenIcon data-icon="inline-start" />
          찾아보기
        </Button>
      </div>
    </Field>
  )
}

function PasswordInput({ id, value, onChange, autoFocus, children }: { id: string; value: string; onChange: (v: string) => void; autoFocus?: boolean; children?: ReactNode }) {
  const [visible, setVisible] = useState(false)
  return (
    <div className="flex gap-2">
      <Input id={id} type={visible ? "text" : "password"} autoComplete="off" autoFocus={autoFocus} value={value} onChange={(e) => onChange(e.target.value)} />
      <Button type="button" variant="outline" size="icon" aria-label={visible ? "암호 숨기기" : "암호 보기"} onClick={() => setVisible(!visible)}>
        {visible ? <EyeOffIcon /> : <EyeIcon />}
      </Button>
      {children}
    </div>
  )
}

const REMEMBER = "내 Windows 계정에서만 풀 수 있게 암호화해 둡니다."

function SavedPasswordMenu({ onPick }: { onPick: (password: string) => void }) {
  const [list, setList] = useState<SavedPassword[] | null>(null)
  const pick = (id: string) => call("revealPassword", { id }).then((p) => p && onPick(p), (e) => toast.error(messageOf(e)))
  return (
    <DropdownMenu onOpenChange={(open) => open && void call("passwords", undefined).then(setList, () => setList([]))}>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size="icon" aria-label="저장된 암호에서 고르기">
          <KeyRoundIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-64 max-w-72">
        {list?.map((p) => (
          <DropdownMenuItem key={p.id} onSelect={() => void pick(p.id)}>
            <span className="truncate">{p.name}</span>
          </DropdownMenuItem>
        ))}
        {!list?.length && <DropdownMenuItem disabled>저장된 암호가 없습니다</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function FormDialog({
  title,
  description,
  submit,
  disabled,
  onSubmit,
  onClose,
  children,
}: Base & { title: string; description?: ReactNode; submit: string; disabled?: boolean; onSubmit: () => void; children: ReactNode }) {
  const send = (e: FormEvent) => {
    e.preventDefault()
    if (!disabled) onSubmit()
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md" {...(!description && { "aria-describedby": undefined })}>
        <form onSubmit={send} className="grid min-w-0 gap-5">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description && <DialogDescription className="break-all">{description}</DialogDescription>}
          </DialogHeader>
          {children}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              취소
            </Button>
            <Button type="submit" disabled={disabled}>
              {submit}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

const OVERWRITE: [Overwrite, string][] = [
  ["rename", "둘 다 두기 (새 파일 이름 바꾸기)"],
  ["overwrite", "새 파일로 바꾸기"],
  ["skip", "건너뛰기"],
]

export type ExtractChoice = { dest: string; overwrite: Overwrite; smart: boolean; openAfter: boolean; trash: boolean }

export function ExtractDialog({
  mode,
  what,
  dest: initial,
  whole,
  canTrash = false,
  settings,
  onSubmit,
  onClose,
}: Base & { mode: "extract" | "copy" | "move"; what: string; dest: string; whole: boolean; canTrash?: boolean; settings: Settings; onSubmit: (c: ExtractChoice) => void }) {
  const [dest, setDest] = useState(initial)
  const [overwrite, setOverwrite] = useState<Overwrite>("rename")
  const [smart, setSmart] = useState(settings.smart)
  const [openAfter, setOpenAfter] = useState(settings.openAfter)
  const [trash, setTrash] = useState(false)
  // Skipped files exist only in the archive, so it has to stay.
  const mayTrash = whole && canTrash && overwrite !== "skip"
  const title = { extract: "압축 풀기", copy: "복사", move: "이동" }[mode]
  return (
    <FormDialog
      title={title}
      description={what}
      submit={title}
      disabled={!/^([A-Za-z]:\\|\\\\)/.test(dest.trim())}
      onSubmit={() => onSubmit({ dest: dest.trim(), overwrite, smart: whole && smart, openAfter, trash: mayTrash && trash })}
      onClose={onClose}
    >
      <FolderField value={dest} onChange={setDest} />
      <Field label="같은 이름의 파일이 있으면" htmlFor="overwrite">
        <Choice id="overwrite" value={overwrite} options={mode === "move" ? OVERWRITE.slice(0, 2) : OVERWRITE} onChange={setOverwrite} />
      </Field>
      {mode === "extract" && (
        <div className="grid gap-4 rounded-lg border p-3.5">
          {whole && <Toggle label="스마트 압축 풀기" hint="파일이 여러 개면 새 폴더에 모아서 풉니다." checked={smart} onChange={setSmart} />}
          <Toggle label="다 풀면 폴더 열기" checked={openAfter} onChange={setOpenAfter} />
          {mayTrash && <Toggle label="다 풀면 압축 파일 버리기" hint="휴지통으로 옮기므로 되돌릴 수 있습니다." checked={trash} onChange={setTrash} />}
        </div>
      )}
    </FormDialog>
  )
}

const FORMATS: Record<string, { label: string; ext: string }> = {
  zip: { label: "ZIP · 어디서나 열림", ext: "zip" },
  "7z": { label: "7Z · 더 작게 압축", ext: "7z" },
  tar: { label: "TAR · 묶기만 함", ext: "tar" },
  zstd: { label: "Zstandard · 아주 빠름", ext: "zst" },
  xz: { label: "XZ", ext: "xz" },
  gzip: { label: "GZIP", ext: "gz" },
  bzip2: { label: "BZIP2", ext: "bz2" },
  brotli: { label: "Brotli", ext: "br" },
  lz4: { label: "LZ4", ext: "lz4" },
  lz5: { label: "LZ5", ext: "lz5" },
  lizard: { label: "Lizard", ext: "liz" },
  wim: { label: "WIM · Windows 이미지", ext: "wim" },
}
const LEVELS: [string, string][] = [
  ["0", "압축 안 함"],
  ["1", "가장 빠르게"],
  ["5", "보통"],
  ["7", "더 작게"],
  ["9", "가장 작게 (느림)"],
]
const VOLUMES: [string, string][] = [
  ["none", "나누지 않음"],
  ["10m", "10 MB씩"],
  ["25m", "25 MB씩 (메일 첨부)"],
  ["100m", "100 MB씩"],
  ["1g", "1 GB씩"],
  ["4092m", "4 GB씩 (FAT32 USB)"],
]

export type CompressChoice = {
  archive: string
  format: string
  level: number
  password?: string
  encryptNames: boolean
  volume?: string
  sfx: boolean
}
export type CompressExtra = {
  // Set when every file gets an archive of its own. A folder can need another ending than a file.
  // whole: the ending of the file itself has to stay in the name, because the format does not remember it.
  each?: { dest: string; file: string; folder: string; whole: boolean }
  remember: boolean
}

export function CompressDialog({
  files,
  needsTar,
  dir,
  name: initial,
  engine,
  error,
  onSubmit,
  onClose,
}: Base & {
  files: string[]
  needsTar: boolean
  dir: string
  name: string
  engine: Engine | null
  error?: string
  onSubmit: (c: CompressChoice, extra: CompressExtra) => void
}) {
  const [name, setName] = useState(initial)
  const [dest, setDest] = useState(dir)
  const [format, setFormat] = useState("zip")
  const [level, setLevel] = useState("5")
  const [password, setPassword] = useState("")
  const [encryptNames, setEncryptNames] = useState(true)
  const [volume, setVolume] = useState("none")
  const [sfx, setSfx] = useState(false)
  const [each, setEach] = useState(false)
  const [remember, setRemember] = useState(false)

  const formats = Object.entries(FORMATS).filter(([key]) => engine?.formats.some((f) => f.name === key && f.create))
  const single = engine?.formats.find((f) => f.name === format)?.single
  const lockable = format === "zip" || format === "7z"
  const asExe = sfx && format === "7z"
  const ending = (tar: boolean) => (asExe ? "exe" : `${single && tar ? "tar." : ""}${FORMATS[format].ext}`)
  // Such a format gives the file back under the name of the archive, so report.docx has to become report.docx.xz.
  const whole = Boolean(single)
  const own = whole && !needsTar ? endingOf(baseName(files[0])).slice(1) : ""
  const ext = own ? `${own}.${ending(false)}` : ending(needsTar)
  // Programs do not agree on how to read other letters in a ZIP password.
  const badPassword = format === "zip" && /[^\x20-\x7e]/.test(password)
  const valid = (each || (name.trim() !== "" && !/[\\/:*?"<>|]/.test(name))) && dest.trim() !== "" && !badPassword
  const locking = lockable && password !== ""

  return (
    <FormDialog
      title="압축하기"
      description={files.length === 1 ? baseName(files[0]) : `${baseName(files[0])} 외 ${files.length - 1}개`}
      submit="압축하기"
      disabled={!valid}
      onSubmit={() =>
        onSubmit(
          {
            archive: joinPath(dest.trim(), `${name.trim()}.${ext}`),
            format,
            level: Number(level),
            password: locking ? password : undefined,
            encryptNames: format === "7z" && encryptNames,
            volume: volume === "none" ? undefined : volume,
            sfx: asExe,
          },
          { each: each ? { dest: dest.trim(), file: ending(false), folder: ending(true), whole } : undefined, remember: locking && remember }
        )
      }
      onClose={onClose}
    >
      <Field label="파일 이름" htmlFor="name">
        <div className="flex items-center gap-2">
          <Input
            id="name"
            value={each ? "각 파일의 이름 그대로" : name}
            disabled={each}
            autoFocus
            aria-invalid={Boolean(error)}
            onChange={(e) => setName(e.target.value)}
            onFocus={(e) => e.target.select()}
          />
          <span className="text-sm text-muted-foreground">.{each ? FORMATS[format].ext : ext}</span>
        </div>
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
      </Field>
      <FolderField value={dest} onChange={setDest} />
      <div className="grid grid-cols-2 gap-4">
        <Field label="형식" htmlFor="format">
          <Choice id="format" value={format} options={formats.map(([key, f]) => [key, f.label])} onChange={setFormat} />
        </Field>
        <Field label="압축률" htmlFor="level">
          <Choice id="level" value={level} options={LEVELS} onChange={setLevel} />
        </Field>
      </div>
      <Field label="나누어 저장" htmlFor="volume">
        <Choice id="volume" value={volume} options={VOLUMES} onChange={setVolume} />
      </Field>
      {lockable && (
        <Field label="암호 (선택)" htmlFor="password" hint={password && !badPassword ? "AES-256으로 암호화합니다. 암호를 잊으면 열 수 없습니다." : undefined}>
          <PasswordInput id="password" value={password} onChange={setPassword}>
            <SavedPasswordMenu onPick={setPassword} />
          </PasswordInput>
          {badPassword && (
            <p role="alert" className="text-xs text-destructive">
              ZIP 암호에는 영문, 숫자, 기호만 쓸 수 있습니다. 한글 암호를 쓰려면 7Z 형식을 고르세요.
            </p>
          )}
        </Field>
      )}
      {(files.length > 1 || locking || (format === "7z" && engine?.sfx)) && (
        <div className="grid gap-4 rounded-lg border p-3.5">
          {files.length > 1 && <Toggle label="파일마다 따로 압축하기" hint={`압축 파일 ${files.length}개를 만듭니다.`} checked={each} onChange={setEach} />}
          {locking && !badPassword && <Toggle label="이 암호 저장해 두기" hint={REMEMBER} checked={remember} onChange={setRemember} />}
          {locking && format === "7z" && <Toggle label="파일 이름도 숨기기" checked={encryptNames} onChange={setEncryptNames} />}
          {format === "7z" && engine?.sfx && <Toggle label="자동으로 풀리는 실행 파일(.exe)" hint="받는 사람에게 압축 프로그램이 없어도 됩니다." checked={sfx} onChange={setSfx} />}
        </div>
      )}
    </FormDialog>
  )
}

export function PasswordDialog({ file, wrong, onAnswer }: { file: string; wrong: boolean; onAnswer: (password: string | null, remember?: boolean) => void }) {
  const [password, setPassword] = useState("")
  const [remember, setRemember] = useState(false)
  return (
    <FormDialog title="암호 입력" description={baseName(file)} submit="확인" disabled={!password} onSubmit={() => onAnswer(password, remember)} onClose={() => onAnswer(null)}>
      <Field label="암호" htmlFor="unlock">
        <PasswordInput id="unlock" value={password} onChange={setPassword} autoFocus />
        {wrong && (
          <p role="alert" className="text-xs text-destructive">
            암호가 맞지 않습니다. 다시 입력해 주세요.
          </p>
        )}
      </Field>
      <Toggle label="이 암호 저장해 두기" hint="다음부터 이 암호로 잠긴 파일을 묻지 않고 엽니다." checked={remember} onChange={setRemember} />
    </FormDialog>
  )
}

export function PasswordsDialog({ onClose }: Base) {
  const [list, setList] = useState<SavedPassword[] | null>(null)
  const [shown, setShown] = useState<Record<string, string>>({})
  const [name, setName] = useState("")
  const [password, setPassword] = useState("")
  const reload = () => call("passwords", undefined).then(setList, () => toast.error("저장된 암호를 읽지 못했습니다."))
  useEffect(() => void reload(), [])

  const change = async (run: () => Promise<void>) => {
    try {
      await run()
      await reload()
      return true
    } catch (e) {
      toast.error(messageOf(e))
      return false
    }
  }
  const add = async (e: FormEvent) => {
    e.preventDefault()
    if (!password || !(await change(() => call("addPassword", { name, password })))) return
    setName("")
    setPassword("")
  }
  const toggle = async (id: string) => {
    if (id in shown) return setShown(({ [id]: _, ...rest }) => rest)
    const value = await call("revealPassword", { id }).catch(() => null)
    if (value !== null) setShown((s) => ({ ...s, [id]: value }))
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="grid-cols-[minmax(0,1fr)] sm:max-w-md">
        <DialogHeader>
          <DialogTitle>암호 관리</DialogTitle>
          <DialogDescription>잠긴 압축 파일을 열 때 여기 있는 암호를 먼저 넣어 봅니다. {REMEMBER}</DialogDescription>
        </DialogHeader>
        <form onSubmit={add} className="grid gap-4">
          <Field label="이름" htmlFor="saved-name">
            <Input id="saved-name" value={name} placeholder="예: 회사 자료" onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="암호" htmlFor="saved-password">
            <PasswordInput id="saved-password" value={password} onChange={setPassword}>
              <Button type="submit" disabled={!password}>
                저장
              </Button>
            </PasswordInput>
          </Field>
        </form>
        <ul aria-label="저장된 암호" className="max-h-56 overflow-y-auto rounded-lg border">
          {list?.map((p) => (
            <li key={p.id} className="flex items-center gap-1 border-b py-1.5 pr-1.5 pl-3 last:border-b-0">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm">{p.name}</p>
                {p.id in shown && <p className="font-mono text-xs break-all text-muted-foreground select-text">{shown[p.id]}</p>}
              </div>
              <Button variant="ghost" size="icon-sm" aria-label={`${p.name} ${p.id in shown ? "숨기기" : "보기"}`} onClick={() => void toggle(p.id)}>
                {p.id in shown ? <EyeOffIcon /> : <EyeIcon />}
              </Button>
              <Button variant="ghost" size="icon-sm" aria-label={`${p.name} 지우기`} onClick={() => void change(() => call("removePassword", { id: p.id }))}>
                <Trash2Icon />
              </Button>
            </li>
          ))}
          {list?.length === 0 && <li className="px-3 py-6 text-center text-sm text-muted-foreground">저장된 암호가 없습니다.</li>}
        </ul>
      </DialogContent>
    </Dialog>
  )
}

export function RepairedDialog({ result, onOpen, onClose }: Base & { result: Repaired; onOpen: () => void }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="grid-cols-[minmax(0,1fr)] sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{result.lost.length ? "일부 파일을 살렸습니다" : result.complete ? "모든 파일을 살렸습니다" : "남아 있는 파일을 살렸습니다"}</DialogTitle>
          <DialogDescription className="break-all">
            {`파일 ${result.saved.toLocaleString("ko")}개를 "${baseName(result.archive)}"에 담았습니다. 원래 파일은 그대로 있습니다.`}
          </DialogDescription>
        </DialogHeader>
        {!result.complete && <p className="text-sm text-muted-foreground">압축 파일의 끝부분에 있는 파일 목록이 없어졌습니다. 여기에 나오지 않는 파일이 더 있었을 수 있습니다.</p>}
        {result.locked > 0 && <p className="text-sm text-muted-foreground">{`암호가 걸린 파일 ${result.locked}개는 온전한지 확인하지 못했습니다. 풀어서 확인해 주세요.`}</p>}
        {result.lost.length > 0 && (
          <div className="grid gap-2">
            <p className="text-sm font-medium">살리지 못한 파일 {result.lost.length}개</p>
            <ul className="max-h-48 overflow-y-auto rounded-lg border px-3 py-2 text-sm break-all text-muted-foreground select-text">
              {result.lost.slice(0, 500).map((name) => (
                <li key={name}>{name}</li>
              ))}
              {result.lost.length > 500 && <li>외 {result.lost.length - 500}개</li>}
            </ul>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            닫기
          </Button>
          <Button onClick={onOpen}>열어 보기</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function NameDialog({ title, submit, initial, onSubmit, onClose }: Base & { title: string; submit: string; initial: string; onSubmit: (name: string) => void }) {
  const [name, setName] = useState(initial)
  const bad = /[\\/:*?"<>|]/.test(name)
  return (
    <FormDialog title={title} submit={submit} disabled={!name.trim() || bad || name === initial} onSubmit={() => onSubmit(name.trim())} onClose={onClose}>
      <Field label="이름" htmlFor="new-name" hint={bad ? '이름에 \\ / : * ? " < > | 는 쓸 수 없습니다.' : undefined}>
        <Input
          id="new-name"
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          onFocus={(e) => {
            const dot = e.target.value.lastIndexOf(".")
            e.target.setSelectionRange(0, dot > 0 ? dot : e.target.value.length)
          }}
        />
      </Field>
    </FormDialog>
  )
}

export function DeleteDialog({ rows, permanent, onConfirm, onClose }: Base & { rows: Row[]; permanent: boolean; onConfirm: () => void }) {
  const what = rows.length === 1 ? `"${rows[0].name}"` : `선택한 ${rows.length}개 항목`
  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{permanent ? "압축 파일에서 삭제할까요?" : "휴지통으로 옮길까요?"}</AlertDialogTitle>
          <AlertDialogDescription className="break-all">
            {permanent ? `${what}을(를) 압축 파일에서 지웁니다. 되돌릴 수 없습니다.` : `${what}을(를) 휴지통으로 옮깁니다.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>취소</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onConfirm}>
            {permanent ? "삭제" : "휴지통으로 이동"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function ReplaceDialog({ what, archive, onConfirm, onClose }: Base & { what: string; archive: string; onConfirm: () => void }) {
  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>압축 파일에 있는 파일을 바꿀까요?</AlertDialogTitle>
          <AlertDialogDescription className="break-all">{`${baseName(archive)}에 같은 이름의 파일이 있습니다: ${what}. 추가하면 압축 파일에 있던 내용은 없어지고, 되돌릴 수 없습니다.`}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>취소</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onConfirm}>
            바꾸기
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function SaveBackDialog({ item, onAnswer }: { item: Edited; onAnswer: (save: boolean) => void }) {
  return (
    <AlertDialog open>
      <AlertDialogContent onEscapeKeyDown={(e) => e.preventDefault()}>
        <AlertDialogHeader>
          <AlertDialogTitle>바뀐 내용을 저장할까요?</AlertDialogTitle>
          <AlertDialogDescription className="break-all">
            {item.elsewhere
              ? `"${item.name}" 파일이 바뀌었습니다. ${baseName(item.archive)}에는 다시 넣을 수 없어서 다른 곳에 저장합니다. 저장하지 않으면 바뀐 내용은 없어집니다.`
              : `"${item.name}" 파일이 바뀌었습니다. ${baseName(item.archive)} 안의 파일을 바뀐 내용으로 바꿉니다.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => onAnswer(false)}>저장 안 함</AlertDialogCancel>
          <AlertDialogAction onClick={() => onAnswer(true)}>{item.elsewhere ? "저장할 곳 고르기" : "저장"}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function PreviewDialog({ rows, start, load, onClose }: Base & { rows: Row[]; start: number; load: (row: Row, id: string) => Promise<Preview> }) {
  const [at, setAt] = useState(start)
  const [shown, setShown] = useState<{ row: Row; data?: Preview; error?: string } | null>(null)
  const row = rows[at]

  useEffect(() => {
    const id = crypto.randomUUID()
    let current = true
    load(row, id).then(
      (data) => current && setShown({ row, data }),
      (e) => {
        if (!current) return
        if (isStopped(e, "CANCELLED", "DISMISSED")) onClose()
        else setShown({ row, error: messageOf(e) })
      }
    )
    return () => {
      current = false
      window.sevenZip.cancel(id)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row])

  const move = (by: number) => rows[at + by] && setAt(at + by)
  const ready = shown?.row === row ? shown : null
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="grid-cols-[minmax(0,1fr)] sm:max-w-3xl"
        aria-describedby={undefined}
        onKeyDown={(e) => {
          const keys: Record<string, () => void> = { ArrowLeft: () => move(-1), ArrowRight: () => move(1), " ": onClose }
          if (!keys[e.key]) return
          e.preventDefault()
          keys[e.key]()
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2.5 pr-6">
            <RowIcon row={row} className="size-5" />
            <span className="truncate">{row.name}</span>
          </DialogTitle>
        </DialogHeader>
        <div className="relative grid h-[58vh] place-items-center overflow-hidden rounded-lg border bg-muted/40">
          {!ready ? (
            <Skeleton className="size-24" />
          ) : ready.error ? (
            <p role="alert" className="px-6 text-center text-sm text-muted-foreground">
              {ready.error}
            </p>
          ) : ready.data?.kind === "image" ? (
            <img
              src={ready.data.url}
              alt={row.name}
              className="absolute inset-0 size-full object-scale-down p-3"
              onError={() => setShown({ row, error: "이 이미지는 미리 볼 수 없습니다." })}
            />
          ) : (
            <pre tabIndex={0} className="absolute inset-0 overflow-auto p-4 font-sans text-sm leading-relaxed break-words whitespace-pre-wrap outline-none select-text">
              {ready.data?.text}
            </pre>
          )}
        </div>
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>{formatSize(row.size)}</span>
          {rows.length > 1 && (
            <div className="flex items-center gap-1">
              <Button variant="ghost" size="icon-sm" aria-label="이전 파일" disabled={at === 0} onClick={() => move(-1)}>
                <ChevronLeftIcon />
              </Button>
              <span>
                {at + 1} / {rows.length}
              </span>
              <Button variant="ghost" size="icon-sm" aria-label="다음 파일" disabled={at === rows.length - 1} onClick={() => move(1)}>
                <ChevronRightIcon />
              </Button>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

function Details({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[7rem_1fr] gap-x-4 gap-y-2.5 text-sm select-text">
      {items
        .filter(([, value]) => value !== null && value !== "" && value !== undefined)
        .map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 break-all">{value}</dd>
          </div>
        ))}
    </dl>
  )
}

export function PropertiesDialog({ row, archive, onClose }: Base & { row: Row | null; archive: Archive | null }) {
  const files = archive?.entries.filter((e) => !e.folder) ?? []
  const total = files.reduce((sum, e) => sum + (e.size ?? 0), 0)
  const bytes = (n: number | null) => (n === null ? null : `${formatSize(n)}${n >= 1024 ? ` (${n.toLocaleString("ko")} 바이트)` : ""}`)
  const saved = row ? savedPercent(row.size, row.packed) : savedPercent(total, archive?.physicalSize ?? null)
  const items: [string, ReactNode][] = row
    ? [
        ["경로", row.path],
        ["크기", bytes(row.size)],
        ["압축된 크기", bytes(row.packed)],
        ["절약", saved > 0 ? `${saved}%` : null],
        ["파일 수", row.files === null ? null : `${row.files.toLocaleString("ko")}개`],
        ["수정한 날짜", formatDate(row.modified)],
        ["만든 날짜", formatDate(row.created)],
        ["압축 방식", row.method],
        ["CRC32", row.crc && <span className="font-mono text-xs">{row.crc}</span>],
        ["암호화", row.encrypted ? "예" : null],
        ["속성", row.attributes],
        ["설명", row.comment],
      ]
    : archive
      ? [
          ["경로", archive.path],
          ["형식", archive.type.toUpperCase()],
          ["파일 수", `${files.length.toLocaleString("ko")}개`],
          ["원래 크기", bytes(total)],
          ["압축 파일 크기", bytes(archive.physicalSize)],
          ["절약", saved > 0 ? `${saved}%` : null],
          ["압축 방식", archive.method],
          ["솔리드 압축", archive.solid ? "예" : null],
          ["암호화", files.some((e) => e.encrypted) ? "예" : null],
          ["설명", archive.comment],
        ]
      : []
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2.5 pr-6 break-all">
            <RowIcon row={row ?? { name: baseName(archive?.path ?? ""), folder: false }} className="size-5" />
            {row?.name ?? baseName(archive?.path ?? "")}
          </DialogTitle>
        </DialogHeader>
        <Details items={items} />
      </DialogContent>
    </Dialog>
  )
}

export function HashDialog({ files, onClose }: Base & { files: string[] }) {
  const [rows, setRows] = useState<HashRow[] | null>(null)
  const [index, setIndex] = useState("0")
  const [expected, setExpected] = useState("")
  const [copied, setCopied] = useState("")

  useEffect(() => {
    const id = crypto.randomUUID()
    call("hash", { files }, id).then(setRows, (e) => {
      if (e.code !== "CANCELLED") toast.error(messageOf(e))
      onClose()
    })
    return () => window.sevenZip.cancel(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const wanted = expected.replace(/[\s:-]/g, "").toLowerCase()
  const values = Object.entries(rows?.[Number(index)]?.values ?? {})
  const match = wanted && values.find(([, v]) => v === wanted)?.[0]
  const copy = async (name: string, value: string) => {
    await navigator.clipboard.writeText(value).then(() => setCopied(name), () => toast.error("복사하지 못했습니다."))
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="grid-cols-[minmax(0,1fr)] sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>해시 계산</DialogTitle>
          <DialogDescription>{files.length === 1 ? baseName(files[0]) : `파일 ${files.length}개`}</DialogDescription>
        </DialogHeader>
        {rows && rows.length > 1 && <Choice id="hash-file" value={index} options={rows.map((r, i) => [String(i), baseName(r.name)])} onChange={setIndex} />}
        <Field label="비교할 해시" htmlFor="expected">
          <Input id="expected" spellCheck={false} placeholder="다운로드 페이지의 해시를 붙여넣으세요" value={expected} onChange={(e) => setExpected(e.target.value)} />
          {wanted && rows && (
            <p role="status" className={match ? "text-xs text-emerald-700 dark:text-emerald-400" : "text-xs text-destructive"}>
              {match ? `${match}와 일치합니다.` : "일치하는 해시가 없습니다."}
            </p>
          )}
        </Field>
        <div className="grid max-h-72 grid-cols-[minmax(0,1fr)] overflow-y-auto rounded-lg border">
          {rows
            ? values.map(([name, value]) => (
                <div key={name} className="flex items-center gap-3 border-b px-3 py-1.5 last:border-b-0">
                  <span className="w-20 shrink-0 text-xs font-medium">{name}</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground select-text" title={value}>
                    {value}
                  </span>
                  <Button variant="ghost" size="icon-sm" aria-label={`${name} 복사`} onClick={() => copy(name, value)}>
                    {copied === name ? <CheckIcon /> : <CopyIcon />}
                  </Button>
                </div>
              ))
            : Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="m-3 h-4" />)}
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function SettingsDialog({
  settings,
  micaAvailable,
  engine,
  onChange,
  onClose,
}: Base & { settings: Settings; micaAvailable: boolean; engine: Engine | null; onChange: (patch: Partial<Settings>) => void }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>설정</DialogTitle>
        </DialogHeader>
        <div className="grid gap-5">
          <div className="flex items-center justify-between gap-4">
            <Label id="theme-label">화면 모드</Label>
            <ToggleGroup
              type="single"
              variant="outline"
              aria-labelledby="theme-label"
              value={settings.theme}
              onValueChange={(v) => v && onChange({ theme: v as Settings["theme"] })}
            >
              <ToggleGroupItem value="system">
                <MonitorIcon /> 시스템
              </ToggleGroupItem>
              <ToggleGroupItem value="light">
                <SunIcon /> 밝게
              </ToggleGroupItem>
              <ToggleGroupItem value="dark">
                <MoonIcon /> 어둡게
              </ToggleGroupItem>
            </ToggleGroup>
          </div>
          {micaAvailable && <Toggle label="Mica 배경" hint="창 배경에 바탕화면 색이 은은하게 비칩니다." checked={settings.mica} onChange={(mica) => onChange({ mica })} />}
          <Toggle label="스마트 압축 풀기" hint="파일이 여러 개면 새 폴더에 모아서 풉니다." checked={settings.smart} onChange={(smart) => onChange({ smart })} />
          <Toggle label="다 풀면 폴더 열기" checked={settings.openAfter} onChange={(openAfter) => onChange({ openAfter })} />
          <Toggle
            label="인터넷 출처 표시 유지"
            hint="내려받은 압축 파일에서 나온 파일도 Windows가 주의해서 다룹니다."
            checked={settings.keepOrigin}
            onChange={(keepOrigin) => onChange({ keepOrigin })}
          />
        </div>
        <p className="border-t pt-4 text-xs text-muted-foreground">
          {engine
            ? `압축 엔진: ${engine.name} ${engine.version} · 형식 ${engine.formats.length}개 · 해시 ${engine.hashers.length}개`
            : "압축 엔진을 찾지 못했습니다. 도토리를 다시 설치해 주세요."}
          <br />
          도토리는 GNU LGPL 라이선스의 7-Zip(7-zip.org)을 사용합니다.
        </p>
      </DialogContent>
    </Dialog>
  )
}

export function JobDialog({ title, percent, onCancel }: { title: string; percent: number | null; onCancel: () => void }) {
  const [shown, setShown] = useState(false)
  // Short jobs finish before this appears, so the window does not flicker.
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), 350)
    return () => clearTimeout(timer)
  }, [])
  return (
    <Dialog open={shown}>
      <DialogContent className="sm:max-w-sm" showCloseButton={false} aria-describedby={undefined} onEscapeKeyDown={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <div className="flex items-center gap-3">
          <Progress value={percent ?? 0} className="flex-1" />
          <span className="w-10 text-right text-sm text-muted-foreground">{percent ?? 0}%</span>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            취소
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
