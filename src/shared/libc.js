import { dlopen, linkSymbols, ptr, read, toArrayBuffer } from "bun:ffi";
import { hostTarget } from "../abi/target.js";

// The build preserves this relative path from dist/commands.
export const target = hostTarget();
const profile = new URL(`../abi/${target}.js`, import.meta.url);
const { library, functions, constants } = await import(profile.href);
export { constants as abi };

function bind(name) {
  const { symbol = name, args, returns } = functions[name];
  return dlopen(library, { [symbol]: { args, returns } }).symbols[symbol];
}

// Resolve errno before any call that might set it. Loading another symbol
// between a failed call and reading errno can overwrite the error.
const symbols = Object.create(null);
symbols.errnoPointer = bind("errnoPointer");
export const libc = { symbols };

// Keep optional extensions out of the startup path of unrelated commands.
for (const name of Object.keys(functions)) {
  if (name === "errnoPointer") continue;
  Object.defineProperty(symbols, name, {
    configurable: true,
    get() {
      let fn;
      try {
        fn = bind(name);
      } catch (error) {
        if (name !== "statx" && name !== "renameat2") throw error;
        fn = syscallFallback(name);
      }
      Object.defineProperty(symbols, name, { value: fn });
      return fn;
    },
  });
}

// Some Linux libcs omit these wrappers even when the kernel supports them.
function syscallFallback(name) {
  if (name === "statx") {
    return (fd, path, flags, mask, out) =>
      Number(symbols.syscall(constants.__NR_statx, fd, ptr(path), flags, mask, ptr(out)));
  }
  return (fd, path, destFd, dest, flags) =>
    Number(symbols.syscall(constants.__NR_renameat2, fd, ptr(path), destFd, ptr(dest), flags));
}

if (constants.__NR_renameat2 !== undefined && !functions.renameat2) {
  symbols.renameat2 = syscallFallback("renameat2");
}

// Preserve LD_PRELOAD lookup for commands that deliberately observe it.
export function interposedFunctions(names) {
  if (process.platform !== "linux") {
    return Object.fromEntries(names.map(name => [name, symbols[name]]));
  }
  const definitions = {};
  for (const name of names) {
    const { symbol = name, args, returns } = functions[name];
    const address = symbols.dlsym(0, ptr(Buffer.from(symbol + "\0")));
    if (!address) throw new Error("Missing libc symbol " + symbol);
    definitions[name] = { ptr: address, args, returns };
  }
  return linkSymbols(definitions).symbols;
}

export function direntName(address) {
  const length = read.u16(address, constants.dirent_d_reclen) - constants.dirent_d_name;
  const start = address + constants.dirent_d_name;
  let size = 0;
  while (size < length && read.u8(start, size) !== 0) size++;
  // readdir reuses this memory on the next call.
  return Buffer.from(new Uint8Array(toArrayBuffer(start, 0, size)));
}
