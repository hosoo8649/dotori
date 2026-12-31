// Reads .alz and .egg files on a thread of its own, so that the window stays responsive. One job per thread.
import fs from 'node:fs'
import path from 'node:path'
import { parentPort, workerData as job } from 'node:worker_threads'
import { openAlz, partName } from './alz.js'
import { openEgg } from './egg.js'
import { safePath } from './names.js'
import { PasswordError } from './zip.js'

class JobError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

// What the readers need of a Blob, straight from the disk.
class FileBlob {
  constructor(file, start = 0, end = fs.statSync(file).size) {
    Object.assign(this, { file, start, end, size: end - start })
  }
  slice(from = 0, to = this.size) {
    const at = (v) => this.start + Math.min(this.size, Math.max(0, v < 0 ? this.size + v : v))
    return new FileBlob(this.file, at(from), Math.max(at(from), at(to)))
  }
  async arrayBuffer() {
    const out = new Uint8Array(this.size)
    const handle = fs.openSync(this.file, 'r')
    try {
      for (let done = 0; done < out.length; ) {
        const got = fs.readSync(handle, out, done, out.length - done, this.start + done)
        if (!got) return out.slice(0, done).buffer
        done += got
      }
    } finally {
      fs.closeSync(handle)
    }
    return out.buffer
  }
}

// The other files of an archive that was saved in several parts.
function otherParts(file) {
  const dir = path.dirname(file)
  const name = path.basename(file)
  if (job.type === 'alz') {
    const parts = []
    for (let k = 1; fs.existsSync(path.join(dir, partName(name, k))); k++) parts.push(path.join(dir, partName(name, k)))
    return parts
  }
  const stem = name.match(/^(.*\.vol)\d+\.egg$/i)?.[1].toLowerCase()
  if (!stem) return []
  return fs.readdirSync(dir).filter((n) => n !== name && n.toLowerCase().startsWith(stem) && /^\d+\.egg$/i.test(n.slice(stem.length))).map((n) => path.join(dir, n))
}

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i
// Gives every entry a path that is safe to write and used only once.
function named(entries) {
  const paths = entries.map((e) => safePath(e.path).split('/').map((p) => (RESERVED.test(p) ? `_${p}` : p)).join('\\') || '이름 없음')
  const taken = new Set()
  entries.forEach((e, i) => {
    for (let dir = path.win32.dirname(e.isDir ? `${paths[i]}\\x` : paths[i]); dir !== '.'; dir = path.win32.dirname(dir)) taken.add(dir.toLowerCase())
  })
  return entries.map((entry, i) => {
    if (entry.isDir) return { entry, path: paths[i] }
    const { dir, name, ext } = path.win32.parse(paths[i])
    let free = paths[i]
    for (let n = 1; taken.has(free.toLowerCase()); n++) free = path.win32.join(dir, `${name}_${n}${ext}`)
    taken.add(free.toLowerCase())
    return { entry, path: free }
  })
}

const localTime = (d) => (d ? new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19) : null)
const crcOf = (e) => (e.isDir ? null : (e._crc ?? (e._blocks?.length === 1 ? e._blocks[0].crc : null)))
const pieces = (archive, entry) =>
  archive.pieces ? archive.pieces(entry, { password: job.password }) : (async function* () {
    yield archive.extract(entry, { password: job.password })
  })()

async function run() {
  const parts = otherParts(job.file)
  const open = job.type === 'alz' ? openAlz : openEgg
  const archive = await open(new FileBlob(job.file), { name: path.basename(job.file), volumes: parts.map((p) => new FileBlob(p)) })
  const all = named(archive.entries)
  const files = all.filter(({ entry }) => !entry.isDir)

  if (job.command === 'list')
    return {
      physicalSize: [job.file, ...parts].reduce((sum, p) => sum + fs.statSync(p).size, 0),
      method: [...new Set(files.map(({ entry }) => entry.method))].join(' ') || null,
      solid: Boolean(archive.solid),
      volumes: archive.volumeCount,
      entries: all.map(({ entry: e, path: p }) => ({
        path: p,
        folder: e.isDir,
        size: e.usize,
        packed: e.csize,
        modified: localTime(e.mtime),
        created: null,
        attributes: null,
        encrypted: e.encrypted,
        crc: crcOf(e)?.toString(16).toUpperCase().padStart(8, '0') ?? null,
        method: e.isDir ? null : [e.cipher, e.method].filter(Boolean).join(' '),
        comment: null,
      })),
    }

  if (job.command === 'read') {
    const found = files.find((f) => f.path === job.item)
    if (!found) throw new JobError('NOT_FOUND', '파일을 찾을 수 없습니다.')
    if (found.entry.usize > job.limit) throw new JobError('TOO_BIG', '미리 보기에는 너무 큰 파일입니다.')
    const list = []
    for await (const piece of pieces(archive, found.entry)) list.push(piece)
    return Buffer.concat(list)
  }

  if (job.command === 'match') {
    // The smallest locked file is enough to tell whether a password fits.
    const locked = files.filter(({ entry }) => entry.encrypted).sort((a, b) => a.entry.csize - b.entry.csize)[0]
    for (const password of locked ? job.passwords : []) {
      try {
        await archive.extract(locked.entry, { password })
        return password
      } catch (e) {
        if (!(e instanceof PasswordError)) throw e
      }
    }
    return null
  }

  const wanted = job.items?.length ? all.filter((f) => job.items.some((i) => f.path === i || f.path.startsWith(`${i}\\`))) : all
  const total = wanted.reduce((sum, f) => sum + f.entry.usize, 0) || 1
  let done = 0
  for (const { entry, path: name } of wanted) {
    const target = job.command === 'extract' ? path.join(job.dest, name) : null
    if (target) fs.mkdirSync(entry.isDir ? target : path.dirname(target), { recursive: true })
    if (entry.isDir) continue
    const out = target && fs.openSync(target, 'wx')
    try {
      for await (const piece of pieces(archive, entry)) {
        for (let at = 0; out && at < piece.length; ) at += fs.writeSync(out, piece, at)
        done += piece.length
        parentPort.postMessage({ percent: Math.min(100, Math.floor((done / total) * 100)) })
      }
    } finally {
      if (out) fs.closeSync(out)
    }
    if (target && job.origin) {
      try {
        fs.writeFileSync(`${target}:Zone.Identifier`, job.origin)
      } catch {
        // USB drives with FAT32 or exFAT cannot hold this mark. The file itself is fine.
      }
    }
    if (target && entry.mtime) fs.utimesSync(target, entry.mtime, entry.mtime)
  }
  return null
}

function explain(e) {
  if (e instanceof JobError) return e
  if (e instanceof PasswordError) return job.password === undefined ? new JobError('PASSWORD_REQUIRED', '암호가 필요합니다.') : new JobError('WRONG_PASSWORD', '암호가 맞지 않습니다.')
  if (e.code === 'ENOSPC') return new JobError('NO_SPACE', '디스크 공간이 부족합니다.')
  if (e.code === 'EACCES' || e.code === 'EPERM') return new JobError('ACCESS', '이 위치에 접근할 권한이 없습니다.')
  const text = String(e.message)
  const part = text.match(/조각\((.+?)\)/)?.[1]
  if (part && text.includes('다음')) return new JobError('MISSING_PART', `나누어진 압축 파일입니다. 같은 폴더에 "${part}" 파일도 있어야 합니다.`)
  if (part) return new JobError('MISSING_PART', `나누어진 압축 파일입니다. 첫 번째 파일("${part}")을 열어 주세요.`)
  if (/아직 열 수 없어요|지원하지 않/.test(text)) return new JobError('UNSUPPORTED', '도토리가 아직 열지 못하는 방식으로 압축된 파일입니다.')
  if (e instanceof RangeError) return new JobError('TOO_BIG', '파일이 너무 커서 풀 수 없습니다.')
  return new JobError('DAMAGED', '압축 파일의 일부가 손상되었습니다.')
}

run().then(
  (result) => parentPort.postMessage({ result }),
  (e) => {
    const { code, message } = explain(e)
    parentPort.postMessage({ error: { code, message } })
  }
)
