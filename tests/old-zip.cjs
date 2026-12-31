// Writes a ZIP the way old programs did: names as plain bytes, with nothing saying how they are written.
// A name given as text is marked as Unicode. Either way it goes in unchanged, also when no other program would write it.
const zlib = require("node:zlib")

module.exports = function oldZip(files) {
  const parts = []
  const index = []
  let at = 0
  for (const [given, text] of files) {
    const name = Buffer.from(given)
    const data = Buffer.from(text)
    const common = Buffer.alloc(26)
    common.writeUInt16LE(20, 0)
    if (typeof given === "string") common.writeUInt16LE(0x800, 2)
    common.writeUInt16LE(0x5a21, 8)
    common.writeUInt32LE(zlib.crc32(data), 10)
    common.writeUInt32LE(data.length, 14)
    common.writeUInt32LE(data.length, 18)
    common.writeUInt16LE(name.length, 22)
    parts.push(Buffer.from("PK\x03\x04"), common, name, data)
    const tail = Buffer.alloc(14)
    tail.writeUInt32LE(at, 10)
    index.push(Buffer.from("PK\x01\x02"), Buffer.from([20, 0]), common, tail, name)
    at += 30 + name.length + data.length
  }
  const list = Buffer.concat(index)
  const end = Buffer.alloc(18)
  end.writeUInt16LE(files.length, 4)
  end.writeUInt16LE(files.length, 6)
  end.writeUInt32LE(list.length, 8)
  end.writeUInt32LE(at, 12)
  return Buffer.concat([...parts, list, Buffer.from("PK\x05\x06"), end])
}
// "日本.txt" in Japanese Shift-JIS.
module.exports.JAPANESE = Buffer.from([0x93, 0xfa, 0x96, 0x7b, 0x2e, 0x74, 0x78, 0x74])
