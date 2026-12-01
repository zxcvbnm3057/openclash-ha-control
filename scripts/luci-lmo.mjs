// LuCI uses Paul Hsieh's SuperFastHash for catalog lookups.
function keyHash(key) {
  const bytes = Buffer.from(key);
  let hash = bytes.length;
  let i = 0;
  for (; i + 4 <= bytes.length; i += 4) {
    hash += bytes.readUInt16LE(i);
    hash = (hash << 16) ^ (bytes.readUInt16LE(i + 2) << 11) ^ hash;
    hash += hash >>> 11;
  }
  const remaining = bytes.length - i;
  if (remaining === 3) {
    hash += bytes.readUInt16LE(i);
    hash ^= (hash << 16) ^ (bytes.readInt8(i + 2) << 18);
    hash += hash >>> 11;
  } else if (remaining === 2) {
    hash += bytes.readUInt16LE(i);
    hash ^= hash << 11;
    hash += hash >>> 17;
  } else if (remaining === 1) {
    hash += bytes.readInt8(i);
    hash ^= hash << 10;
    hash += hash >>> 1;
  }
  hash ^= hash << 3;
  hash += hash >>> 5;
  hash ^= hash << 4;
  hash += hash >>> 17;
  hash ^= hash << 25;
  return (hash + (hash >>> 6)) >>> 0;
}

export function compileLmo(source) {
  const values = [], index = new Map();
  let offset = 0;
  // This catalog only uses singular, context-free messages and a gettext header.
  for (const block of source.trim().split(/\r?\n[\t ]*\r?\n/)) {
    const lines = block.split(/\r?\n/).filter(line => !line.startsWith('#'));
    if (!lines.length || lines[0] === 'msgid ""') continue;
    if (lines.length !== 2 || !/^msgid "/.test(lines[0]) || !/^msgstr "/.test(lines[1])) {
      throw new Error(`Unsupported LuCI PO entry: ${lines[0]}`);
    }
    const key = JSON.parse(lines[0].slice(6));
    const value = JSON.parse(lines[1].slice(7));
    if (!value || key === value) continue;
    const id = keyHash(key);
    if (!id || index.has(id)) throw new Error(`Duplicate or invalid LuCI translation hash: ${key}`);
    const text = Buffer.from(value);
    const aligned = Buffer.alloc(Math.ceil(text.length / 4) * 4);
    text.copy(aligned);
    values.push(aligned);
    index.set(id, { offset, length: text.length });
    offset += aligned.length;
  }
  if (!index.size) throw new Error('Empty LuCI translation catalog');
  const table = Buffer.alloc(index.size * 16 + 4);
  [...index.keys()].sort((a, b) => a - b).forEach((id, i) => {
    const entry = index.get(id);
    table.writeUInt32BE(id, i * 16);
    table.writeUInt32BE(1, i * 16 + 4);
    table.writeUInt32BE(entry.offset, i * 16 + 8);
    table.writeUInt32BE(entry.length, i * 16 + 12);
  });
  table.writeUInt32BE(offset, index.size * 16);
  return Buffer.concat([...values, table]);
}
