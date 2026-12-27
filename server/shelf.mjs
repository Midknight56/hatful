// Keeps the Zcash blocks that the keeper has read in one file, one after the other. So a visitor
// who counts again gets them from here, and the keeper asks the light server for no block twice.
// Each block stands as the light server sent it: 5 bytes that say how long it is, then the block.
// A block is kept only when its own height is the next one. So a file with a hole, or with a block
// twice, is cut at that place, and the rest is asked for again.
import fs from 'node:fs';
import { heightOf } from '../count/light-server.mjs';

export class Shelf {
  constructor(file, from) {
    Object.assign(this, { file, from, starts: [0] }); // starts[i]: where block from + i begins
    if (!fs.existsSync(file)) fs.writeFileSync(file, '');
    this.index(fs.readFileSync(file));
    fs.truncateSync(file, this.starts.at(-1)); // a stop in the middle of a write leaves a part behind
  }

  index(bytes) {
    let at = 0;
    while (at + 5 <= bytes.length) {
      const end = at + 5 + bytes.readUInt32BE(at + 1);
      if (end > bytes.length) break;
      if (heightOf(bytes.subarray(at + 5, end)) !== this.next) break;
      this.starts.push(this.starts.at(-1) + end - at);
      at = end;
    }
  }

  get next() { return this.from + this.starts.length - 1; }

  /** Blocks from one height to another, or null when they are not all here. */
  take(from, to) {
    if (from < this.from || to < from || to >= this.next) return null;
    const [a, b] = [this.starts[from - this.from], this.starts[to - this.from + 1]];
    const out = Buffer.alloc(b - a);
    const fd = fs.openSync(this.file, 'r');
    try { fs.readSync(fd, out, 0, out.length, a); } finally { fs.closeSync(fd); }
    return out;
  }

  /** Puts an answer of the light server after the last block. Gives the answer back. */
  put(from, body) {
    if (from > this.next) return body; // there would be a hole
    this.cut(from);
    const bytes = Buffer.from(body.buffer, body.byteOffset, body.byteLength);
    const blocks = [];
    for (let at = 0; at + 5 <= bytes.length;) {
      const end = at + 5 + bytes.readUInt32BE(at + 1);
      if (!(bytes[at] & 0x80)) {
        if (heightOf(bytes.subarray(at + 5, end)) !== from + blocks.length) break;
        blocks.push(bytes.subarray(at, end));
      }
      at = end;
    }
    const all = Buffer.concat(blocks);
    fs.appendFileSync(this.file, all);
    this.index(all);
    return body;
  }

  /** Asks for the blocks that are missing before `height`. They can be missing after a cut. */
  async fill(height, server, step = 1000) {
    while (this.next < height) {
      const from = this.next;
      this.put(from, await server.blocks(from, Math.min(height - 1, from + step - 1)));
      if (this.next === from) throw new Error(`the light server did not send block ${from}`);
    }
  }

  /** Drops this block and all after it. */
  cut(height) {
    const keep = Math.max(0, height - this.from);
    if (keep >= this.starts.length - 1) return;
    this.starts.length = keep + 1;
    fs.truncateSync(this.file, this.starts[keep]);
  }
}
