import type { Settings } from "./settings"

export type Entry = {
  path: string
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
}

export type Archive = {
  path: string
  type: string
  physicalSize: number | null
  method: string | null
  solid: boolean
  comment: string | null
  writable: boolean
  encrypted: boolean
  codepage: string | null
  entries: Entry[]
}
export type Preview = { kind: "image"; url: string } | { kind: "text"; text: string }
export type ShellTask = { action: "here" | "folder" | "pack"; files: string[] }
// elsewhere: the changes cannot go back into the archive, only into a file of their own.
export type Edited = { id: string; name: string; archive: string; elsewhere: boolean }

export type DiskItem = { path: string; name: string; folder: boolean; size: number | null; modified: string | null; created: string | null }
export type Engine = {
  name: string
  version: string
  formats: { name: string; create: boolean; single: boolean }[]
  hashers: string[]
  sfx: boolean
}
export type HashRow = { name: string; size: number; values: Record<string, string> }
export type SavedPassword = { id: string; name: string }
// complete: the list of files in the ZIP was whole, so nothing can be missing without being named in lost.
export type Repaired = { archive: string; saved: number; lost: string[]; locked: number; complete: boolean }
export type Overwrite = "rename" | "overwrite" | "skip"

type Calls = {
  initial: [void, { path: string | null; home: string; folder: string | null; engine: Engine | null; mica: boolean }]
  listDir: [{ dir: string }, DiskItem[]]
  resolve: [{ target: string }, "folder" | "file" | null]
  openArchive: [{ file: string; password?: string }, Archive]
  setCodepage: [{ file: string; codepage: string | null }, void]
  preview: [{ archive?: string; item: string; password?: string }, Preview]
  dragPrepare: [{ archive: string; items: string[]; base: string; keepOrigin: boolean; password?: string }, string[]]
  startDrag: [{ files: string[] }, void]
  answerChange: [{ id: string; save: boolean }, void]
  getEngine: [void, void]
  showWindow: [void, void]
  menuDone: [void, void]
  openFile: [{ file: string }, void]
  showFolder: [{ dir: string }, void]
  reveal: [{ file: string }, void]
  pickFolder: [{ dir: string }, string | null]
  pickFiles: [{ folders: boolean }, string[]]
  trash: [{ files: string[] }, void]
  rename: [{ archive?: string; item: string; name: string; password?: string }, void]
  makeFolder: [{ dir: string; name: string }, void]
  setTheme: [{ theme: string }, void]
  setMica: [{ on: boolean }, void]
  extract: [
    { archive: string; items?: string[]; base?: string; dest: string; overwrite: Overwrite; smart?: boolean; own?: boolean; keepOrigin: boolean; password?: string },
    string,
  ]
  add: [
    {
      archive: string
      files: string[]
      format: string
      level?: number
      password?: string
      encryptNames?: boolean
      volume?: string
      sfx?: boolean
      create?: boolean
      unique?: boolean
      replace?: boolean
    },
    string,
  ]
  remove: [{ archive: string; items: string[]; password?: string }, void]
  firstParts: [{ files: string[] }, string[]]
  test: [{ archive: string; password?: string }, void]
  repair: [{ archive: string }, Repaired]
  saveSettings: [Settings, void]
  trashArchive: [{ file: string }, void]
  passwords: [void, SavedPassword[]]
  revealPassword: [{ id: string }, string | null]
  addPassword: [{ name: string; password: string }, void]
  removePassword: [{ id: string }, void]
  tryPasswords: [{ file: string }, string | null]
  hash: [{ files: string[] }, HashRow[]]
  transfer: [
    {
      archive?: string
      items?: string[]
      base?: string
      files?: string[]
      dest: string
      overwrite: Overwrite
      move: boolean
      keepOrigin?: boolean
      password?: string
    },
    void,
  ]
  openItem: [{ archive: string; item: string; password?: string }, { archive?: string }]
}

type Bridge = {
  call: (name: string, payload: unknown, jobId?: string) => Promise<{ ok: true; json?: string } | { ok: false; code: string; message: string }>
  cancel: (jobId: string) => void
  pathForFile: (file: File) => string
  on: (event: "progress" | "open-path" | "shell-action" | "edited", listener: (data: never) => void) => () => void
}

declare global {
  interface Window {
    sevenZip: Bridge
  }
}

export class ApiError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

export async function call<K extends keyof Calls>(name: K, payload: Calls[K][0], jobId?: string): Promise<Calls[K][1]> {
  const result = await window.sevenZip.call(name, payload, jobId)
  if (!result.ok) throw new ApiError(result.code, result.message)
  return (result.json === undefined ? undefined : JSON.parse(result.json)) as Calls[K][1]
}

// CANCELLED: the user stopped a job. DISMISSED: the user closed the question for a password.
export const isStopped = (e: unknown, ...codes: ("CANCELLED" | "DISMISSED")[]) => e instanceof ApiError && (codes as string[]).includes(e.code)
export const messageOf = (e: unknown) => (e instanceof Error ? e.message : "알 수 없는 오류가 났습니다.")
