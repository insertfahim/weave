import { CrdtError } from './errors.js';

/** Growable byte buffer writing LEB128 varints and code-unit strings. */
export class Encoder {
  private buffer = new Uint8Array(64);
  private length = 0;

  writeByte(value: number): void {
    this.ensure(1);
    this.buffer[this.length++] = value;
  }

  /** Unsigned LEB128. Safe for integers up to Number.MAX_SAFE_INTEGER. */
  writeVarUint(value: number): void {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new CrdtError(`cannot encode ${value} as varuint`);
    }
    let rest = value;
    while (rest >= 0x80) {
      this.writeByte((rest % 0x80) | 0x80);
      rest = Math.floor(rest / 0x80);
    }
    this.writeByte(rest);
  }

  /**
   * Strings are written as a length followed by one varuint per UTF-16 code
   * unit. ASCII costs one byte per character and, unlike UTF-8, lone
   * surrogates (a split emoji) round-trip losslessly.
   */
  writeString(value: string): void {
    this.writeVarUint(value.length);
    for (let i = 0; i < value.length; i++) this.writeVarUint(value.charCodeAt(i));
  }

  toBytes(): Uint8Array {
    return this.buffer.slice(0, this.length);
  }

  private ensure(extra: number): void {
    if (this.length + extra <= this.buffer.length) return;
    const next = new Uint8Array(Math.max(this.buffer.length * 2, this.length + extra));
    next.set(this.buffer.subarray(0, this.length));
    this.buffer = next;
  }
}

const MAX_VARUINT_BYTES = 8;

/** Reader for bytes produced by {@link Encoder}; throws CrdtError on malformed input. */
export class Decoder {
  private offset = 0;

  constructor(private readonly bytes: Uint8Array) {}

  get done(): boolean {
    return this.offset >= this.bytes.length;
  }

  readByte(): number {
    const value = this.bytes[this.offset];
    if (value === undefined) throw new CrdtError('unexpected end of update');
    this.offset++;
    return value;
  }

  readVarUint(): number {
    let result = 0;
    let multiplier = 1;
    for (let i = 0; i < MAX_VARUINT_BYTES; i++) {
      const byte = this.readByte();
      result += (byte & 0x7f) * multiplier;
      if (byte < 0x80) return result;
      multiplier *= 0x80;
    }
    throw new CrdtError('varuint too long');
  }

  readString(maxLength: number): string {
    const length = this.readVarUint();
    if (length > maxLength) throw new CrdtError(`string length ${length} exceeds ${maxLength}`);
    const units = new Array<number>(length);
    for (let i = 0; i < length; i++) {
      const unit = this.readVarUint();
      if (unit > 0xffff) throw new CrdtError('invalid UTF-16 code unit');
      units[i] = unit;
    }
    return codeUnitsToString(units);
  }
}

const CHUNK = 8192;

const codeUnitsToString = (units: readonly number[]): string => {
  let out = '';
  for (let i = 0; i < units.length; i += CHUNK) {
    out += String.fromCharCode(...units.slice(i, i + CHUNK));
  }
  return out;
};
