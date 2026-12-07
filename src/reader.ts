// Little-endian cursor over a byte array. Every read is bounds-checked so a truncated or
// foreign file fails with a clear error instead of returning garbage.

export class FormatError extends Error {}

export class Reader {
  readonly dv: DataView;
  pos = 0;

  constructor(readonly bytes: Uint8Array, start = 0, readonly end = bytes.length) {
    this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.pos = start;
  }

  private need(n: number) {
    if (n < 0 || this.pos + n > this.end) {
      throw new FormatError(`read of ${n} bytes at ${this.pos} runs past ${this.end}`);
    }
  }

  get left() {
    return this.end - this.pos;
  }

  skip(n: number) {
    this.need(n);
    this.pos += n;
  }

  u8() {
    this.need(1);
    return this.dv.getUint8(this.pos++);
  }
  u16() {
    this.need(2);
    const v = this.dv.getUint16(this.pos, true);
    this.pos += 2;
    return v;
  }
  u32() {
    this.need(4);
    const v = this.dv.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }
  i32() {
    this.need(4);
    const v = this.dv.getInt32(this.pos, true);
    this.pos += 4;
    return v;
  }
  f32() {
    this.need(4);
    const v = this.dv.getFloat32(this.pos, true);
    this.pos += 4;
    return v;
  }
  f64() {
    this.need(8);
    const v = this.dv.getFloat64(this.pos, true);
    this.pos += 8;
    return v;
  }
  /** 64-bit integer as a JS number (timestamps fit comfortably). */
  i64() {
    this.need(8);
    const v = this.dv.getBigInt64(this.pos, true);
    this.pos += 8;
    return Number(v);
  }
  take(n: number) {
    this.need(n);
    const out = this.bytes.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
  /** u8 byte count, then a 0–4 byte little-endian bitfield. */
  bitfield() {
    const n = this.u8();
    if (n > 4) throw new FormatError(`bitfield of ${n} bytes`);
    let v = 0;
    for (let i = 0; i < n; i++) v |= this.u8() << (8 * i);
    return v >>> 0;
  }
  utf16(chars: number) {
    const raw = this.take(chars * 2);
    let s = "";
    for (let i = 0; i < chars; i++) s += String.fromCharCode(raw[2 * i] | (raw[2 * i + 1] << 8));
    return s;
  }
  /** u16 char count + UTF-16LE. */
  str16() {
    return this.utf16(this.u16());
  }
  /** u32 char count + UTF-16LE; 0xFFFFFFFF means null. */
  str32() {
    const n = this.u32();
    return n === 0xffffffff ? "" : this.utf16(n);
  }
  /** u16 byte count + UTF-8. */
  str8() {
    return new TextDecoder().decode(this.take(this.u16()));
  }
  /** A sub-reader over [pos, pos+n) that also advances this one. */
  sub(n: number) {
    this.need(n);
    const r = new Reader(this.bytes, this.pos, this.pos + n);
    this.pos += n;
    return r;
  }
}
