import { constants, createReadStream } from 'node:fs';
import { lstat, open, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { compose } from 'node:stream';
import * as zlib from 'node:zlib';

const flags = constants.O_RDONLY | constants.O_NOFOLLOW;
const maxHeader = 1024 * 1024;
const maxBytes = 2 * 1024 ** 3;
const cache = new Map();

// Node's streaming decoder can accept a truncated last block as EOF. Check the outer
// frame/block lengths (RFC 8878 §3.1.1) before exposing a partial transcript as complete.
// The decoder validates payloads and checksums. At most one incomplete block is retained.
async function* completeFrames(source) {
  let pending = Buffer.alloc(0), inFrame = false, checksum = 0;
  for await (const chunk of source) {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    while (pending.length) {
      if (!inFrame) {
        if (pending.length < 5) break;
        if (pending.readUInt32LE() !== 0xfd2fb528) throw Error('Invalid Codex Zstandard frame');
        const descriptor = pending[4], single = descriptor & 32;
        const header = 5 + (single ? 0 : 1) + [0, 1, 2, 4][descriptor & 3]
          + [single ? 1 : 0, 2, 4, 8][descriptor >> 6];
        if (pending.length < header) break;
        checksum = descriptor & 4 ? 4 : 0;
        pending = pending.subarray(header);
        inFrame = true;
      }
      if (pending.length < 3) break;
      const block = pending.readUIntLE(0, 3), last = block & 1, type = (block >> 1) & 3;
      const length = 3 + (type === 1 ? 1 : block >> 3) + (last ? checksum : 0);
      if (pending.length < length) break;
      pending = pending.subarray(length);
      if (last) inFrame = false;
    }
    yield chunk;
  }
  if (inFrame || pending.length) throw Error('Incomplete Codex Zstandard frame');
}

function decoded(path) {
  if (!zlib.createZstdDecompress) throw Error('Compressed Codex history requires Node.js with Zstandard support');
  return compose(createReadStream(path, { flags }), completeFrames, zlib.createZstdDecompress({
    chunkSize: 128 * 1024,
    params: { [zlib.constants.ZSTD_d_windowLogMax]: 26 },
  }));
}

function checkHeader(prefix, path, id) {
  const end = prefix.indexOf(10);
  if (end < 0) throw Error('Incomplete or oversized Codex session header');
  const row = JSON.parse(prefix.subarray(0, end));
  const actual = row?.payload?.id;
  if (row?.type !== 'session_meta' || !actual || (id && actual !== id) || !basename(path).endsWith('-' + actual + '.jsonl.zst'))
    throw Error('Compressed Codex history does not match the registered session');
}

/** Catalog and resume only need the beginning. Codex owns materialization on thread/resume. */
export async function codexHeader(path, id) {
  const chunks = [];
  let size = 0;
  for await (const chunk of decoded(path)) {
    chunks.push(chunk);
    size += chunk.length;
    if (size >= maxHeader || (size >= 131072 && chunks.some(c => c.includes(10)))) break;
  }
  const prefix = Buffer.concat(chunks);
  checkHeader(prefix, path, id);
  return prefix.subarray(0, Math.max(131072, prefix.indexOf(10) + 1)).toString('utf8');
}

export const compressedStamp = info => [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(':');

/** Keep seekable JSONL offsets for pages, tool details and search without writing into Codex's state.
 * Unlink before writing any text: a Worker exit also releases the private scratch file. */
async function expand(path, stamp, id) {
  const scratch = join(tmpdir(), 'wb-history-' + randomUUID());
  const handle = await open(scratch, 'wx+', 0o600);
  try {
    await unlink(scratch);
    let bytes = 0, prefix = [];
    for await (const chunk of decoded(path)) {
      bytes += chunk.length;
      if (bytes > maxBytes) throw Error('Compressed history is too large to preview; resume in Codex');
      if (prefix) {
        prefix.push(chunk);
        if (chunk.includes(10) || bytes >= maxHeader) {
          checkHeader(Buffer.concat(prefix), path, id);
          prefix = null;
        }
      }
      await handle.writeFile(chunk);
    }
    if (prefix || compressedStamp(await lstat(path)) !== stamp) throw Error('Codex history changed while reading');
    return { handle, bytes };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

function discard(key, entry) {
  clearTimeout(entry.timer);
  cache.delete(key);
  void entry.ready.then(({ handle }) => handle.close()).catch(() => {});
}

/** Share one expansion across concurrent readers. Only positional reads are exposed. */
export async function openHistory(path, id) {
  if (!path.endsWith('.jsonl.zst')) return open(path, flags);
  const info = await lstat(path);
  if (!info.isFile()) throw Error('Not a history file');
  const stamp = compressedStamp(info), key = JSON.stringify([path, stamp]);
  let entry = cache.get(key);
  if (!entry) {
    if (cache.size >= 2) {
      const idle = [...cache].find(([, value]) => !value.users);
      if (!idle) throw Error('Compressed history readers busy; retry shortly');
      discard(...idle);
    }
    entry = { users: 0, ready: expand(path, stamp, id) };
    cache.set(key, entry);
  }
  clearTimeout(entry.timer);
  entry.users++;
  try {
    const { handle, bytes } = await entry.ready;
    return {
      read: (...args) => handle.read(...args),
      stat: async () => Object.assign(info, { size: bytes, compressedRevision: stamp }),
      async close() {
        if (!--entry.users) entry.timer = setTimeout(() => discard(key, entry), 20000).unref();
      },
    };
  } catch (error) {
    cache.delete(key);
    throw error;
  }
}
