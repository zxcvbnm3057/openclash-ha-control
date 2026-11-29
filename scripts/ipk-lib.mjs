import { gzipSync, gunzipSync } from 'node:zlib';
export function tar(entries) {
  const blocks = [];
  for (const { name, data = '', mode = 0o644, type = '0' } of entries) {
    if (Buffer.byteLength(name) > 100 || name.startsWith('/') || name.split('/').includes('..')) throw new Error(`Invalid archive path ${name}`);
    if (type !== '0' && type !== '5') throw new Error('Unsupported tar entry type');
    const body = type === '5' ? Buffer.alloc(0) : Buffer.isBuffer(data) ? data : Buffer.from(data);
    const h = Buffer.alloc(512);
    h.write(name, 0, 100);
    const oct = (value, offset, length) => h.write(value.toString(8).padStart(length - 1, '0') + '\0', offset, length);
    oct(mode, 100, 8); oct(0, 108, 8); oct(0, 116, 8); oct(body.length, 124, 12); oct(0, 136, 12);
    h.fill(32, 148, 156); h[156] = type.charCodeAt(0); h.write('ustar\0', 257, 6); h.write('00', 263, 2);
    const checksum = h.reduce((sum, byte) => sum + byte, 0);
    h.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
    blocks.push(h, body, Buffer.alloc((512 - body.length % 512) % 512));
  }
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}
export const archive = entries => gzipSync(tar(entries), { level: 9, mtime: 0 });
export function untar(buffer) {
  const result = [];
  for (let offset = 0; offset + 512 <= buffer.length;) {
    const h = buffer.subarray(offset, offset + 512);
    if (h.every(byte => byte === 0)) break;
    const text = (start, end) => h.subarray(start, end).toString().replace(/\0.*$/s, '');
    const size = parseInt(text(124, 136).trim(), 8);
    const check = Buffer.from(h); check.fill(32, 148, 156);
    if (parseInt(text(148, 156).trim(), 8) !== check.reduce((a, b) => a + b, 0)) throw new Error('Tar checksum mismatch');
    if (!Number.isSafeInteger(size) || size < 0 || offset + 512 + size > buffer.length) throw new Error('Truncated archive');
    result.push({ name: text(0, 100), type: String.fromCharCode(h[156]), mode: parseInt(text(100, 108), 8), data: buffer.subarray(offset + 512, offset + 512 + size) });
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return result;
}
export const unpack = buffer => untar(gunzipSync(buffer));
