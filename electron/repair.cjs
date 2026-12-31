// Rebuilds a damaged ZIP from the files in it that are still whole. The damaged file itself is only read.
const fsp = require("node:fs/promises")
const zlib = require("node:zlib")

const LOCAL = 0x04034b50
const CENTRAL = 0x02014b50
const END = 0x06054b50
const DESCRIPTOR = 0x08074b50
const MAX32 = 0xffffffff
const CHUNK = 1 << 20
const METHODS = new Set([0, 8, 9, 12, 14, 93, 95, 98, 99])
const LOCKED = 1
const SIZES_FOLLOW = 8
const UTF8 = 0x800
const HIDDEN_HEADERS = 0x2000

const signature = (value) => {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(value)
  return b
}
const u64 = (b, at) => Number(b.readBigUInt64LE(at))

// Reads the file through one buffer, because most records in a ZIP are small and next to each other.
class Source {
  constructor(handle, size, signal) {
    Object.assign(this, { handle, size, signal, at: 0, buffer: Buffer.alloc(0) })
  }
  async read(at, length) {
    this.signal?.throwIfAborted()
    length = Math.min(length, this.size - at)
    // Damaged numbers can point anywhere.
    if (!(at >= 0 && length > 0)) return Buffer.alloc(0)
    if (at < this.at || at + length > this.at + this.buffer.length) {
      const wanted = Math.min(Math.max(length, 256 * 1024), this.size - at)
      const { buffer, bytesRead } = await this.handle.read(Buffer.allocUnsafe(wanted), 0, wanted, at)
      this.at = at
      this.buffer = buffer.subarray(0, bytesRead)
    }
    return this.buffer.subarray(at - this.at, at - this.at + length)
  }
  async find(bytes, from) {
    for (let at = from; at + bytes.length <= this.size; at += CHUNK) {
      const hit = (await this.read(at, CHUNK + bytes.length - 1)).indexOf(bytes)
      if (hit >= 0) return at + hit
    }
    return -1
  }
}

function* fields(extra) {
  for (let i = 0; i + 4 <= extra.length; ) {
    const length = extra.readUInt16LE(i + 2)
    if (i + 4 + length > extra.length) return
    yield { id: extra.readUInt16LE(i), data: extra.subarray(i + 4, i + 4 + length) }
    i += 4 + length
  }
}
const field = (id, data) => {
  const head = Buffer.alloc(4)
  head.writeUInt16LE(id, 0)
  head.writeUInt16LE(data.length, 2)
  return Buffer.concat([head, data])
}
// Sizes over 4 GB are kept in an extra field, in this order.
function widen(record) {
  const wide = [...fields(record.extra)].find((f) => f.id === 1)?.data
  let at = 0
  for (const key of ["usize", "csize", "offset"]) {
    if (record[key] !== MAX32 || !wide || at + 8 > wide.length) continue
    record[key] = u64(wide, at)
    at += 8
  }
  return record
}
// Written again from the real sizes. The time field is shorter in the list at the end than in front of a file.
const plainExtra = (extra, forList) =>
  Buffer.concat([...fields(extra)].filter((f) => f.id !== 1).map((f) => field(f.id, forList && f.id === 0x5455 ? f.data.subarray(0, 5) : f.data)))

async function readLocal(src, offset) {
  const h = await src.read(offset, 30)
  if (h.length < 30 || h.readUInt32LE(0) !== LOCAL) return null
  const [flags, method, nameLength, extraLength] = [6, 8, 26, 28].map((i) => h.readUInt16LE(i))
  const record = { offset, version: h.readUInt16LE(4), flags, method, time: h.readUInt32LE(10), crc: h.readUInt32LE(14), csize: h.readUInt32LE(18), usize: h.readUInt32LE(22) }
  if (!METHODS.has(method) || flags & HIDDEN_HEADERS || !nameLength) return null
  const rest = Buffer.from(await src.read(offset + 30, nameLength + extraLength))
  if (rest.length < nameLength + extraLength) return null
  record.name = rest.subarray(0, nameLength)
  if (record.name.some((b) => b < 32)) return null
  record.extra = rest.subarray(nameLength)
  record.start = offset + 30 + nameLength + extraLength
  const { offset: _, ...sizes } = widen({ ...record, offset: 0 })
  record.sized = !(flags & SIZES_FOLLOW) || record.csize > 0
  return { ...record, ...sizes }
}

async function readCentral(src, at) {
  const list = []
  for (;;) {
    const h = await src.read(at, 46)
    if (h.length < 46 || h.readUInt32LE(0) !== CENTRAL) return list
    const [flags, method, nameLength, extraLength, commentLength] = [8, 10, 28, 30, 32].map((i) => h.readUInt16LE(i))
    const [time, crc, csize, usize] = [12, 16, 20, 24].map((i) => h.readUInt32LE(i))
    const record = { madeBy: h.readUInt16LE(4), version: h.readUInt16LE(6), flags, method, time, crc, csize, usize, attributes: h.readUInt32LE(38), offset: h.readUInt32LE(42), sized: true }
    const rest = Buffer.from(await src.read(at + 46, nameLength + extraLength + commentLength))
    if (rest.length < nameLength + extraLength + commentLength || flags & HIDDEN_HEADERS) return list
    record.name = rest.subarray(0, nameLength)
    record.extra = rest.subarray(nameLength, nameLength + extraLength)
    record.comment = rest.subarray(nameLength + extraLength)
    list.push(widen(record))
    at += 46 + rest.length
  }
}

// The list of files at the end of the ZIP. It is trusted only when it is complete, and is a hint otherwise.
// Only a list that lies where the ZIP says it does is surely its own. Any other can belong to a ZIP inside this one.
async function findCentral(src) {
  const from = Math.max(0, src.size - 65557)
  const tail = Buffer.from(await src.read(from, 65557))
  const at = tail.lastIndexOf(signature(END))
  if (at >= 0 && at + 22 <= tail.length) {
    const count = tail.readUInt16LE(at + 10)
    const stated = tail.readUInt32LE(at + 16)
    for (const start of [stated, from + at - tail.readUInt32LE(at + 12)]) {
      const list = start >= 0 && start < src.size ? await readCentral(src, start) : []
      if (list.length) return { list, start, trusted: (list.length & 0xffff) === count, own: start === stated }
    }
  }
  const near = await src.find(signature(CENTRAL), Math.max(0, src.size - 32 * CHUNK))
  return near < 0 ? NO_LIST : { list: await readCentral(src, near), start: near, trusted: false, own: false }
}
const NO_LIST = { list: [], start: -1, trusted: false, own: false }

// Unpacks without keeping the result. Tells how long the packed data really was, or null when it is broken.
// cut means that nothing was wrong with it until the file ended.
async function inflate(src, start, end) {
  const z = zlib.createInflateRaw()
  const got = { csize: 0, usize: 0, crc: 0 }
  let over = false
  const done = new Promise((resolve, reject) => {
    z.on("data", (c) => {
      got.crc = zlib.crc32(c, got.crc)
      got.usize += c.length
    })
    z.on("end", () => {
      over = true
      got.csize = z.bytesWritten
      resolve()
    })
    z.on("error", reject)
  })
  done.catch(() => {})
  try {
    for (let at = start, step = 64 * 1024; at < end && !over; at += step, step = Math.min(step * 2, CHUNK)) {
      const chunk = Buffer.from(await src.read(at, Math.min(step, end - at)))
      if (!z.write(chunk)) await Promise.race([new Promise((next) => z.once("drain", next)), done])
    }
    z.end()
    await done
    return got
  } catch (e) {
    src.signal?.throwIfAborted()
    return e.code === "Z_BUF_ERROR" && end === src.size ? { cut: true } : null
  } finally {
    z.destroy()
  }
}
async function checksum(src, start, length) {
  let crc = 0
  for (let at = start; at < start + length; at += CHUNK) crc = zlib.crc32(await src.read(at, Math.min(CHUNK, start + length - at)), crc)
  return crc
}

// Some programs write the sizes after the data. This looks for that spot.
async function findSizes(src, start) {
  for (let at = await src.find(Buffer.from("PK"), start); at >= 0; at = await src.find(Buffer.from("PK"), at + 1)) {
    const d = await src.read(at, 24)
    if (d.length < 4) return null
    const kind = d.readUInt32LE(0)
    const length = at - start
    if (kind === DESCRIPTOR && d.length >= 16 && d.readUInt32LE(8) === length) return { crc: d.readUInt32LE(4), csize: length, usize: d.readUInt32LE(12) }
    if (kind === DESCRIPTOR && d.length >= 24 && u64(d, 8) === length) return { crc: d.readUInt32LE(4), csize: length, usize: u64(d, 16) }
    if ((kind === LOCAL || kind === CENTRAL) && length >= 12) {
      const before = await src.read(at - 12, 12)
      if (before.readUInt32LE(4) === length - 12) return { crc: before.readUInt32LE(0), csize: length - 12, usize: before.readUInt32LE(8) }
    }
  }
  return null
}

// The real sizes of a file whose data is whole, or null, or cut. Files that are locked or packed in a rarer way are "unchecked".
async function examine(src, record) {
  const locked = record.flags & LOCKED
  if (record.method === 8 && !locked) {
    const got = (record.sized && (await inflate(src, record.start, Math.min(src.size, record.start + record.csize)))) || (await inflate(src, record.start, src.size))
    if (!got || got.cut) return got
    if (record.sized && got.crc === record.crc) return { ...got, checked: true }
    const after = await src.read(record.start + got.csize, 8)
    const stated = [0, 4].some((i) => after.length >= i + 4 && after.readUInt32LE(i) === got.crc)
    return record.flags & SIZES_FOLLOW && stated ? { ...got, checked: true } : null
  }
  const sizes = record.sized ? { crc: record.crc, csize: record.csize, usize: record.usize } : await findSizes(src, record.start)
  if (!sizes || record.start + sizes.csize > src.size) return null
  if (record.method === 0 && !locked) return sizes.csize === sizes.usize && (await checksum(src, record.start, sizes.csize)) === sizes.crc ? { ...sizes, checked: true } : null
  const after = await src.read(record.start + sizes.csize, 2)
  return !after.length || after.toString() === "PK" || record.flags & SIZES_FOLLOW ? { ...sizes, checked: false } : null
}

function nameOf(r) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(r.name)
  } catch {
    return new TextDecoder(r.flags & UTF8 ? "utf-8" : "euc-kr").decode(r.name)
  }
}
const isClean = (r) => !/[\x00-\x1f<>:"|?*\ufffd]/.test(nameOf(r))

async function collect(src, onProgress, central) {
  central ??= await findCentral(src)
  const key = (r) => r.name.toString("latin1")
  const byOffset = new Map(central.list.map((r) => [r.offset, r]))
  const byName = new Map(central.list.map((r) => [key(r), r]))
  const found = new Map()
  const bad = new Map()
  const covered = new Set()
  const keep = (record, listed, sizes) => {
    const exact = listed?.offset === record.offset
    covered.add(listed)
    // The name is stored twice. When the two differ, one of them is damaged.
    if (listed && !isClean(record) && isClean(listed)) record = { ...record, name: listed.name, flags: (record.flags & ~UTF8) | (listed.flags & UTF8) }
    // An older copy of the same file can still be in the ZIP. The listed one wins, then the later one.
    if (found.get(key(record))?.exact && !exact) return
    found.set(key(record), { ...record, ...sizes, exact, madeBy: listed?.madeBy ?? 20, attributes: listed?.attributes ?? (record.name.at(-1) === 47 ? 16 : 0), listExtra: listed?.extra ?? record.extra, comment: listed?.comment ?? Buffer.alloc(0) })
  }
  const next = (from) => src.find(signature(LOCAL), from)
  for (let at = await next(0); at >= 0; ) {
    onProgress?.(Math.floor((at / src.size) * 70))
    const record = await readLocal(src, at)
    if (!record) {
      at = await next(at + 4)
      continue
    }
    const same = byOffset.get(at)
    const mine = same && (key(same) === key(record) || same.crc === record.crc)
    let listed = mine ? same : byName.get(key(record))
    let sizes = await examine(src, record)
    const cut = Boolean(sizes?.cut)
    if (cut) sizes = null
    if (!sizes && listed) sizes = await examine(src, { ...record, crc: listed.crc, csize: listed.csize, usize: listed.usize, sized: true })
    if (sizes?.cut) sizes = null
    const reach = sizes ? record.start + sizes.csize : record.sized ? record.start + record.csize : cut ? Infinity : 0
    // The list lies within this file and does not name it, so it belongs to a ZIP inside this one.
    if (!central.own && !mine && listed?.crc !== record.crc && central.start > at && central.start < reach) return collect(src, onProgress, NO_LIST)
    if (sizes) {
      // The same name with other contents is an older copy, or a file of a ZIP inside this one.
      if (listed && listed.offset !== at && listed.crc !== sizes.crc) listed = undefined
      // Not in a complete list means that the file was deleted from the ZIP.
      if (listed || !central.trusted) keep(record, listed, sizes)
      at = await next(reach)
      continue
    }
    bad.set(key(record), record)
    // The ZIP was cut off within this file. What still looks like a file after this point is only part of its contents.
    // A file that is not packed has its size stored twice, which tells this apart from a damaged size.
    const plain = record.sized && record.method === 0 && !(record.flags & LOCKED) && record.csize === record.usize
    if (!central.list.length && reach > src.size && (cut || plain)) break
    // Jumps over the broken file when its end is clear, so that a ZIP inside it is not taken for part of this one.
    const end = record.start + (listed?.csize ?? record.csize)
    if (end > record.start && end < src.size && (await src.read(end, 2)).toString() === "PK") at = await next(end)
    else {
      const inner = (await src.read(record.start, 16)).includes(signature(LOCAL)) ? await src.find(signature(END), record.start) : -1
      const after = inner < 0 ? -1 : await next(inner)
      at = after < 0 ? await next(at + 4) : after
    }
  }
  if (central.trusted) {
    // The small header in front of a file can be the broken part. The list knows the same things.
    for (const listed of central.list) {
      if (covered.has(listed) || found.has(key(listed))) continue
      bad.set(key(listed), listed)
      if (listed.flags & LOCKED || (listed.method !== 0 && listed.method !== 8)) continue
      const h = await src.read(listed.offset, 30)
      const lengths = [h.length === 30 ? h.readUInt16LE(26) + h.readUInt16LE(28) : 0, listed.name.length, listed.name.length + listed.extra.length]
      for (const length of new Set(lengths)) {
        const record = { ...listed, start: listed.offset + 30 + length }
        const sizes = record.start <= src.size ? await examine(src, record) : null
        if (!sizes) continue
        keep(record, listed, sizes)
        break
      }
    }
  }
  return {
    files: [...found.values()].sort((a, b) => a.offset - b.offset),
    // Without a complete list nobody knows which files are missing altogether.
    complete: central.trusted,
    lost: [...bad].filter(([k, r]) => !found.has(k) && r.name.at(-1) !== 47).map(([, r]) => nameOf(r)),
  }
}

async function write(src, files, target, onProgress) {
  const out = await fsp.open(target, "wx")
  let at = 0
  const put = async (data) => {
    await out.write(data)
    at += data.length
  }
  const big = (...values) => values.some((v) => v >= MAX32)
  const numbers = (...values) => {
    const b = Buffer.alloc(values.length * 8)
    values.forEach((v, i) => b.writeBigUInt64LE(BigInt(v), i * 8))
    return b
  }
  const cap = (v) => Math.min(v, MAX32)
  try {
    const total = files.reduce((sum, f) => sum + f.csize, 0) || 1
    const list = []
    let copied = 0
    for (const f of files) {
      const offset = at
      const wide = big(f.usize, f.csize)
      // The old ZIP lock checks its password against a different value when the sizes come after the data.
      const follow = f.flags & LOCKED && f.flags & SIZES_FOLLOW
      const flags = follow ? f.flags : f.flags & ~SIZES_FOLLOW
      const extra = Buffer.concat([wide ? field(1, numbers(f.usize, f.csize)) : Buffer.alloc(0), plainExtra(f.extra, false)])
      const common = Buffer.alloc(26)
      common.writeUInt16LE(wide ? Math.max(45, f.version) : f.version, 0)
      common.writeUInt16LE(flags, 2)
      common.writeUInt16LE(f.method, 4)
      common.writeUInt32LE(f.time, 6)
      common.writeUInt32LE(f.crc, 10)
      common.writeUInt32LE(wide ? MAX32 : f.csize, 14)
      common.writeUInt32LE(wide ? MAX32 : f.usize, 18)
      common.writeUInt16LE(f.name.length, 22)
      common.writeUInt16LE(extra.length, 24)
      await put(Buffer.concat([signature(LOCAL), common, f.name, extra]))
      for (let done = 0; done < f.csize; done += CHUNK) await put(await src.read(f.start + done, Math.min(CHUNK, f.csize - done)))
      if (follow) {
        const d = Buffer.alloc(wide ? 24 : 16)
        d.writeUInt32LE(DESCRIPTOR, 0)
        d.writeUInt32LE(f.crc, 4)
        if (wide) numbers(f.csize, f.usize).copy(d, 8)
        else {
          d.writeUInt32LE(f.csize, 8)
          d.writeUInt32LE(f.usize, 12)
        }
        await put(d)
      }
      const listWide = big(f.usize, f.csize, offset)
      const listExtra = Buffer.concat([listWide ? field(1, numbers(f.usize, f.csize, offset)) : Buffer.alloc(0), plainExtra(f.listExtra, true)])
      const listCommon = Buffer.from(common)
      if (listWide) {
        listCommon.writeUInt16LE(Math.max(45, f.version), 0)
        listCommon.writeUInt32LE(MAX32, 14)
        listCommon.writeUInt32LE(MAX32, 18)
      }
      listCommon.writeUInt16LE(listExtra.length, 24)
      const madeBy = Buffer.alloc(2)
      madeBy.writeUInt16LE(f.madeBy)
      const tail = Buffer.alloc(14)
      tail.writeUInt16LE(f.comment.length, 0)
      tail.writeUInt32LE(f.attributes, 6)
      tail.writeUInt32LE(listWide ? MAX32 : offset, 10)
      list.push(Buffer.concat([signature(CENTRAL), madeBy, listCommon, tail, f.name, listExtra, f.comment]))
      copied += f.csize
      onProgress?.(70 + Math.floor((copied / total) * 30))
    }
    const start = at
    for (const record of list) await put(record)
    const size = at - start
    if (files.length >= 0xffff || big(start, size)) {
      const end64 = at
      const head = Buffer.alloc(24)
      head.writeUInt32LE(0x06064b50, 0)
      head.writeBigUInt64LE(44n, 4)
      head.writeUInt16LE(45, 12)
      head.writeUInt16LE(45, 14)
      await put(Buffer.concat([head, numbers(files.length, files.length, size, start)]))
      const locator = Buffer.alloc(20)
      locator.writeUInt32LE(0x07064b50, 0)
      locator.writeBigUInt64LE(BigInt(end64), 8)
      locator.writeUInt32LE(1, 16)
      await put(locator)
    }
    const end = Buffer.alloc(22)
    end.writeUInt32LE(END, 0)
    end.writeUInt16LE(Math.min(files.length, 0xffff), 8)
    end.writeUInt16LE(Math.min(files.length, 0xffff), 10)
    end.writeUInt32LE(cap(size), 12)
    end.writeUInt32LE(cap(start), 16)
    await put(end)
  } finally {
    await out.close()
  }
}

// Writes the whole files of archive into target. files says which of them could not be checked, in the order written.
module.exports = async function rebuildZip(archive, target, { signal, onProgress } = {}) {
  const handle = await fsp.open(archive, "r")
  try {
    const src = new Source(handle, (await handle.stat()).size, signal)
    const { files, lost, complete } = await collect(src, onProgress)
    if (files.length) await write(src, files, target, onProgress)
    return { files: files.map((f) => ({ checked: f.checked, locked: Boolean(f.flags & LOCKED), folder: f.name.at(-1) === 47 })), lost, complete }
  } finally {
    await handle.close()
  }
}
