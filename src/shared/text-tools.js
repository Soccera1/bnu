import { dlopen, FFIType, ptr, read } from "bun:ffi";
import { readFileSync } from "node:fs";
import { decodeSurrogateEscapedBytes, libc, readAll } from "./common.js";
import { abi } from "./libc.js";
import { InvocationError, encodeSurrogateEscapedString } from "./diagnostics.js";

const regexApi = libc.symbols;
const captureCount = 32;

function readOffset(matches, offset) {
  return abi.regoff_size === 8 ? Number(matches.readBigInt64LE(offset)) : matches.readInt32LE(offset);
}

function writeOffset(matches, offset, value) {
  if (abi.regoff_size === 8) matches.writeBigInt64LE(BigInt(value), offset);
  else matches.writeInt32LE(value, offset);
}

function executeRegex(storage, input, start, matches, newline) {
  let flags = start > 0 ? abi.REG_NOTBOL : 0;
  if (abi.REG_STARTEND !== undefined) {
    writeOffset(matches, abi.match_rm_so, start);
    writeOffset(matches, abi.match_rm_eo, input.length - 1);
    const code = regexApi.regexec(ptr(storage), ptr(input), captureCount, ptr(matches), abi.REG_STARTEND | flags);
    return { code, base: 0 };
  }

  // Without REG_STARTEND regexec stops at NUL. Search each remaining
  // segment without introducing artificial ^ or $ boundaries.
  for (let base = start; ; ) {
    const end = input.indexOf(0, base);
    const last = end === input.length - 1;
    flags = base && !(newline && input[base - 1] === 10) ? abi.REG_NOTBOL : 0;
    if (!last) flags |= abi.REG_NOTEOL;
    const code = regexApi.regexec(ptr(storage), ptr(input) + base, captureCount, ptr(matches), flags);
    if (last || code !== abi.REG_NOMATCH) return { code, base };
    base = end + 1;
  }
}
const finalizer = new FinalizationRegistry((storage) => regexApi.regfree(ptr(storage)));

let pcreApi;
function getPcreApi() {
  if (pcreApi) return pcreApi;
  try {
    pcreApi = dlopen("libpcre2-8.so.0", {
      pcre2_compile_8:{args:[FFIType.ptr,FFIType.u64,FFIType.u32,FFIType.ptr,FFIType.ptr,FFIType.ptr],returns:FFIType.ptr},
      pcre2_match_data_create_from_pattern_8:{args:[FFIType.ptr,FFIType.ptr],returns:FFIType.ptr},
      pcre2_match_8:{args:[FFIType.ptr,FFIType.ptr,FFIType.u64,FFIType.u64,FFIType.u32,FFIType.ptr,FFIType.ptr],returns:FFIType.i32},
      pcre2_get_ovector_pointer_8:{args:[FFIType.ptr],returns:FFIType.ptr},
      pcre2_get_error_message_8:{args:[FFIType.i32,FFIType.ptr,FFIType.u64],returns:FFIType.i32},
      pcre2_code_free_8:{args:[FFIType.ptr],returns:FFIType.void},
      pcre2_match_data_free_8:{args:[FFIType.ptr],returns:FFIType.void},
    }).symbols;
  } catch { throw new InvocationError("Perl matching requires libpcre2-8",2,false); }
  return pcreApi;
}
export class PerlRegex {
  constructor(pattern,{ignoreCase = false} = {}) {
    const api = getPcreApi(), bytes = encodeSurrogateEscapedString(pattern), error = new Int32Array(1), offset = new BigUint64Array(1);
    const locale = process.env.LC_ALL || process.env.LC_CTYPE || process.env.LANG || "";
    const flags = (ignoreCase ? 8 : 0) | (/utf-?8/i.test(locale) ? 0x04080000 : 0);
    this.code = api.pcre2_compile_8(ptr(Buffer.concat([bytes,Buffer.from([0])])),bytes.length,flags,ptr(error),ptr(offset),null);
    if (!this.code) { const message = Buffer.alloc(512); api.pcre2_get_error_message_8(error[0],ptr(message),message.length); throw new InvocationError(message.toString().split("\0",1)[0],2,false); }
    this.data = api.pcre2_match_data_create_from_pattern_8(this.code,null);
  }
  exec(text,start = 0) {
    const api = getPcreApi(), bytes = encodeSurrogateEscapedString(text), offset = encodeSurrogateEscapedString(text.slice(0,start)).length;
    const count = api.pcre2_match_8(this.code,ptr(Buffer.concat([bytes,Buffer.from([0])])),bytes.length,offset,0,this.data,null);
    if (count === -1) return null;
    if (count < 0) throw new InvocationError(`PCRE2 matching failed (${count})`,2,false);
    const vector = api.pcre2_get_ovector_pointer_8(this.data), result = [];
    for (let i = 0; i < count; i++) {
      const begin = Number(read.u64(vector,16*i)), end = Number(read.u64(vector,16*i+8));
      result.push(begin > bytes.length ? undefined : decodeSurrogateEscapedBytes(bytes.subarray(begin,end)));
    }
    result.byteIndex = Number(read.u64(vector,0)); result.index = decodeSurrogateEscapedBytes(bytes.subarray(0,result.byteIndex)).length;
    return result;
  }
  close() { if (!this.code) return; const api = getPcreApi(); api.pcre2_match_data_free_8(this.data); api.pcre2_code_free_8(this.code); this.code = null; }
}

export class TextRegex {
  constructor(pattern, { extended = false, ignoreCase = false, newline = false } = {}) {
    libc.symbols.setlocale(abi.LC_CTYPE, Buffer.from([0]));
    this.newline = newline;
    const storage = Buffer.alloc(abi.regex_size + abi.regex_align - 1);
    const offset = (abi.regex_align - ptr(storage) % abi.regex_align) % abi.regex_align;
    this.storage = storage.subarray(offset, offset + abi.regex_size);
    const flags = (extended ? abi.REG_EXTENDED : 0) | (ignoreCase ? abi.REG_ICASE : 0)
      | (newline ? abi.REG_NEWLINE : 0);
    const source = Buffer.concat([encodeSurrogateEscapedString(pattern), Buffer.from([0])]);
    const code = regexApi.regcomp(ptr(this.storage), ptr(source), flags);
    if (code) {
      const message = Buffer.alloc(1024);
      regexApi.regerror(code, ptr(this.storage), ptr(message), message.length);
      throw new InvocationError(message.toString().split("\0", 1)[0], 2, false);
    }
    finalizer.register(this, this.storage, this);
  }
  exec(text, start = 0) {
    const bytes = encodeSurrogateEscapedString(text);
    const matches = Buffer.alloc(captureCount * abi.match_size);
    const byteStart = encodeSurrogateEscapedString(text.slice(0, start)).length;
    const input = Buffer.concat([bytes, Buffer.from([0])]);
    const { code, base } = executeRegex(this.storage, input, byteStart, matches, this.newline);
    if (code === abi.REG_NOMATCH) return null;
    if (code) throw new InvocationError("regular expression matching failed", 2, false);
    const result = [];
    for (let i = 0; i < captureCount; i++) {
      const begin = readOffset(matches, i * abi.match_size + abi.match_rm_so);
      const end = readOffset(matches, i * abi.match_size + abi.match_rm_eo);
      result.push(begin < 0 ? undefined : decodeSurrogateEscapedBytes(bytes.subarray(base + begin, base + end)));
    }
    result.byteIndex = base + readOffset(matches, abi.match_rm_so);
    result.index = decodeSurrogateEscapedBytes(bytes.subarray(0, result.byteIndex)).length;
    return result;
  }
  test(text) { return this.exec(text) !== null; }
  close() {
    if (!this.storage) return;
    finalizer.unregister(this);
    regexApi.regfree(ptr(this.storage));
    this.storage = null;
  }
}

export async function textRead(file) { return decodeSurrogateEscapedBytes(await readAll(file)); }
export function textReadSync(file) { return decodeSurrogateEscapedBytes(readFileSync(file === "-" ? 0 : file)); }
export function textRecords(text, delimiter = "\n") {
  if (!text) return [];
  const terminated = text.endsWith(delimiter);
  const parts = text.split(delimiter);
  if (terminated) parts.pop();
  return parts.map((text, i) => ({ text, terminated: i < parts.length - 1 || terminated }));
}
export function textMeta(args, { valueShort = "", valueLong = [], stopAtOperand = false } = {}) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") break;
    if (arg === "--help" || arg === "--version") return arg;
    if (arg.startsWith("--")) { if (!arg.includes("=") && valueLong.includes(arg.slice(2))) i++; continue; }
    if (arg.startsWith("-") && arg !== "-") {
      for (let j = 1; j < arg.length; j++) if (valueShort.includes(arg[j])) { if (j === arg.length - 1) i++; break; }
    } else if (stopAtOperand) break;
  }
  return null;
}
export function textUnescape(text) {
  return text.replace(/\\(x[\da-fA-F]{1,2}|[0-7]{1,3}|.)/gs, (_, value) => {
    if (value[0] === "x" && value.length > 1) return String.fromCharCode(parseInt(value.slice(1), 16));
    if (/^[0-7]+$/.test(value)) return String.fromCharCode(parseInt(value, 8));
    return ({ a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" })[value] ?? value;
  });
}
