import { expect, test } from "bun:test";
import { closeSync, lstatSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { abi, interposedFunctions, libc, target } from "../src/shared/libc.js";
import { cstrPath, libcErrno, nativeStatNanoseconds } from "../src/shared/common.js";
import { rmReadDirectoryEntries } from "../src/commands/rm.js";
import { TextRegex } from "../src/shared/text-tools.js";

test("generated libc profiles preserve target-specific types, extensions and symbol aliases", async () => {
  for (const arch of ["x64", "arm64"]) {
    const gnu = await import(`../src/abi/linux-${arch}-gnu.js`);
    const musl = await import(`../src/abi/linux-${arch}-musl.js`);
    const darwin = await import(`../src/abi/darwin-${arch}.js`);
    expect(gnu.constants.match_size).toBe(8);
    expect(musl.constants.match_size).toBe(16);
    expect(musl.constants.REG_STARTEND).toBeUndefined();
    expect(musl.constants.__NR_renameat2).toBe(arch === "x64" ? 316 : 276);
    expect(gnu.constants.stat_st_mode).toBe(arch === "x64" ? 24 : 16);
    expect(darwin.functions.statx).toBeUndefined();
    expect(darwin.functions.poll.args[1]).toBe("u32");
    if (arch === "x64") expect(darwin.functions.readdir.symbol).toBe("readdir$INODE64");
  }
});

test("host libc resolves file operations, errno and interposed calls", () => {
  expect(target.startsWith(process.platform + "-" + process.arch)).toBe(true);
  const fd = openSync(import.meta.path, "r");
  try {
    expect(libc.symbols.lseek(fd, 17n, abi.SEEK_SET)).toBe(17n);
    expect(libc.symbols.lseek(fd, 0n, abi.SEEK_CUR)).toBe(17n);
    if (process.platform === "linux") {
      const { fstat } = interposedFunctions(["fstat"]);
      const out = Buffer.alloc(abi.stat_size);
      expect(fstat(fd, out)).toBe(0);
      expect(out.readUIntLE(abi.stat_st_mode, abi.mode_size)).toBe(lstatSync(import.meta.path).mode);
    }
  } finally {
    closeSync(fd);
  }
  expect(libc.symbols.opendir(cstrPath(import.meta.path + ".missing"))).toBeNull();
  expect(libcErrno()).toBe(2);
});

test("generated directory and stat layouts preserve filename bytes and timestamps", () => {
  if (process.platform !== "linux") return;
  const dir = mkdtempSync(join(tmpdir(), "bnu-abi-"));
  try {
    const name = Buffer.from([0xfe, 0xff]);
    const file = Buffer.concat([Buffer.from(dir + "/"), name]);
    writeFileSync(file, "first");
    expect(rmReadDirectoryEntries(dir)).toEqual([name]);
    expect(nativeStatNanoseconds(file, false).mtimeNs).toBe(lstatSync(file, { bigint: true }).mtimeNs);
    const other = join(dir, "other");
    writeFileSync(other, "second");
    const status = libc.symbols.renameat2(abi.AT_FDCWD, cstrPath(file),
      abi.AT_FDCWD, cstrPath(other), abi.RENAME_EXCHANGE);
    expect(status).toBe(0);
    expect(readFileSync(file, "utf8")).toBe("second");
    expect(readFileSync(other, "utf8")).toBe("first");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("POSIX regex respects capture widths, byte positions, NUL and anchors", () => {
  const regex = new TextRegex("(ab)(c)?", { extended: true });
  const anchored = new TextRegex("^ab");
  try {
    const match = regex.exec("abcé\0ab", 3);
    expect(match.slice(0, 3)).toEqual(["ab", "ab", undefined]);
    expect(match.index).toBe(5);
    expect(match.byteIndex).toBe(6);
    expect(anchored.exec("xxab", 2)).toBeNull();
    expect(anchored.exec("x\0ab")).toBeNull();
  } finally {
    regex.close();
    anchored.close();
  }
});
