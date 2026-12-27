// Last-Line Deduper: keep each distinct line once, at its last occurrence,
// in the order of those last occurrences. Least CPU time wins.
//
// Method: one backward pass over the raw input bytes. Lines are met from
// the last one to the first, so the first time a line is met in this pass
// is its last occurrence in the file: keep it then, drop every earlier
// copy. Kept lines are compacted in place toward the end of the same
// buffer (the write cursor never passes the line being copied), so the
// answer is a subarray of the input buffer and no output buffer is
// allocated. Nothing is decoded: lines are compared as bytes, so a
// byte-order mark, U+2028/U+2029/U+0085, blanks, capitals and accent
// composition all stay ordinary bytes, and only LF ends a line.
//
// Seen lines live in a custom open-addressing table of interleaved
// Int32 slots [start + 1, length, key1, key2]. A line of at most eight
// bytes is packed exactly into key1/key2 while it is scanned, so its
// identity is those two words plus its length and no byte comparison is
// needed. A longer line stores a 32-bit hash of all its bytes in key1
// and its last four bytes packed in key2; a slot that matches on length
// and both keys is still confirmed by comparing every byte, so crafted
// hash collisions (the tests plant lines that agree under the usual
// 32-bit hashes, and lines alike in length and at both ends) can only
// cost time, never merge two different lines. A sampled key (first /
// middle / last bytes) was measured and rejected: the practice file and
// same-prefix identifiers share those samples so often that the byte
// verification it triggers costs far more than hashing every byte.
//
// The slot records where a kept copy lands in the compacted output, not
// where it was found: compaction overwrites found positions, but a
// landed copy is never written again (later copies land below it), so
// byte verification against the landed copy stays exact.
//
// Table size and thresholds were measured on the kit practice file and
// on synthetic files shaped like the hidden tests (codes, same-prefix
// identifiers, long lines, words, very short lines, other scripts): a
// slot per twelve input bytes, growing at 70% load, beat larger tables
// (zeroing and cache misses) and smaller ones (probe chains); native
// copy/compare win from about 24 bytes up, byte loops below that.
//
// require, not import: each test is a fresh process, and the CommonJS
// load path starts cheaper than the ES module loader. Plain JavaScript
// in a .ts file: Node 22 runs it as-is, with no types to strip.
const fs = require('node:fs');

const imul = Math.imul;

function solve(buf) {
  const n = buf.length;
  if (n === 0) return buf;

  let size = 1024;
  let bits = 10;
  const want = (n / 12) | 0;
  while (size < want && size < 4194304) { size <<= 1; bits++; }
  let mask = size - 1;
  let shift = 32 - bits;
  let tab = new Int32Array(size << 2);
  let count = 0;
  let growAt = size * 0.7;

  let dest = n; // kept bytes occupy buf[dest..n)
  let end = n; // current line is buf[s..end), LF at end - 1
  while (end > 0) {
    // Scan the line backward from its last content byte to the LF (or
    // the start of the file), packing the last eight bytes and, for a
    // longer line, hashing every byte on the way.
    let p1 = 0; // bytes 5..8 from the end, packed little-endian
    let p2 = 0; // last four bytes, packed little-endian
    let h = 0;
    let k = 0; // bytes scanned so far, counted from the line's end
    let j = end - 2;
    while (j >= 0) {
      const c = buf[j];
      if (c === 10) break;
      if (k < 4) p2 |= c << (k << 3);
      else if (k < 8) p1 |= c << ((k - 4) << 3);
      else {
        if (k === 8) h = p1 ^ imul(p2, 0x85ebca6b);
        h = imul(h ^ c, 0x01000193);
      }
      k++;
      j--;
    }
    const s = j + 1;
    const len = end - 1 - s;
    const key1 = len <= 8 ? p1 : h;

    let idx = imul(key1 ^ imul(p2, 0x85ebca6b) ^ len, 0x9e3779b1) >>> shift;
    for (;;) {
      const o = idx << 2;
      const st = tab[o];
      if (st === 0) {
        const keepStart = dest - len - 1;
        tab[o] = keepStart + 1;
        tab[o + 1] = len;
        tab[o + 2] = key1;
        tab[o + 3] = p2;
        count++;
        if (dest !== end) {
          if (len >= 24) buf.copy(buf, keepStart, s, end);
          else {
            let d = dest;
            for (let t = end - 1; t >= s; t--) buf[--d] = buf[t];
          }
        }
        dest = keepStart;
        if (count > growAt) {
          const old = tab;
          size <<= 1;
          bits++;
          mask = size - 1;
          shift = 32 - bits;
          growAt = size * 0.7;
          tab = new Int32Array(size << 2);
          for (let q = 0; q < old.length; q += 4) {
            if (old[q] === 0) continue;
            const l2 = old[q + 1];
            let ni = imul(old[q + 2] ^ imul(old[q + 3], 0x85ebca6b) ^ l2, 0x9e3779b1) >>> shift;
            while (tab[ni << 2] !== 0) ni = (ni + 1) & mask;
            const no = ni << 2;
            tab[no] = old[q];
            tab[no + 1] = l2;
            tab[no + 2] = old[q + 2];
            tab[no + 3] = old[q + 3];
          }
        }
        break;
      }
      if (tab[o + 3] === p2 && tab[o + 2] === key1 && tab[o + 1] === len) {
        if (len <= 8) break; // packed bytes are the line itself: a copy
        // Long line: hash and tail agree; confirm every byte before
        // calling it a copy, so a crafted collision stays a new line.
        const s2 = st - 1;
        if (len >= 24) {
          if (buf.compare(buf, s2, s2 + len, s, s + len) === 0) break;
        } else {
          let t = 0;
          while (t < len && buf[s + t] === buf[s2 + t]) t++;
          if (t === len) break; // a copy: drop it
        }
      }
      idx = (idx + 1) & mask;
    }
    end = s;
  }
  return buf.subarray(dest, n);
}

// One run reads the only file in /input and writes /output/<id>.out.
// The kit's local grader points MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR
// at its own directories instead; the server grader mounts /input and
// /output and sets neither.
const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
const names = fs.readdirSync(inDir);
let name = names[0];
for (let i = 0; i < names.length; i++) {
  if (names[i].endsWith('.in')) { name = names[i]; break; }
}
const buf = fs.readFileSync(inDir + '/' + name);
const outName = name.endsWith('.in') ? name.slice(0, -3) + '.out' : name + '.out';
fs.writeFileSync(outDir + '/' + outName, solve(buf));
