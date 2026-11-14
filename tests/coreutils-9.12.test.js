import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const launcher = join(root, "bin/bnu.js");
let directory;

beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), "bnu-912-")); });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

async function run(args, { input = "", env = {} } = {}) {
  const child = Bun.spawn([process.execPath, launcher, ...args], {
    cwd: directory,
    env: { ...process.env, GNULY_CORRECT: "1", LC_ALL: "C", QUOTING_STYLE: "shell-escape", ...env },
    stdin: new Blob([input]), stdout: "pipe", stderr: "pipe",
  });
  const [code, output, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).arrayBuffer(), new Response(child.stderr).text(),
  ]);
  return { code, output: Buffer.from(output), stdout: Buffer.from(output).toString(), stderr };
}

test("Coreutils 9.12 version is shared by dispatcher and single-call commands", async () => {
  for (const args of [["--version"], ["echo", "--version"], ["coreutils", "--version"], ["false", "--version"]]) {
    expect(await run(args)).toMatchObject({ code: args[0] === "false" ? 1 : 0, stdout: "bnu 9.12\n", stderr: "" });
  }
});

test("env0-from preserves raw entries and applies unset and operand assignments", async () => {
  const raw = Buffer.from("A=first\0opaque\0A=last\0\0=value\0B=\0");
  await writeFile(join(directory, "vars"), raw);
  expect((await run(["env", "--env0-from=vars", "-i", "-0"])).output).toEqual(raw);
  expect(await run(["env", "-i", "--env0-from", "vars", "-u", "A", "-0", "B=changed", "C=new"])).toMatchObject({
    code: 0, stdout: "opaque\0\0=value\0B=changed\0C=new\0", stderr: "",
  });
  const binary = Buffer.from([65, 61, 255, 0]);
  expect((await run(["env", "-i", "--env0-from=-", "-0"], { input: binary })).output).toEqual(binary);
  expect(await run(["env", "--env0-from=-"], { input: "A=unterminated" })).toMatchObject({ code: 125, stdout: "", stderr: "env: '-': file must end with a NUL byte\n" });
});

test("env0-from passes duplicate and nonstandard entries through exec", async () => {
  const raw = Buffer.from("A=first\0opaque\0A=last\0\0=value\0B=\0");
  await writeFile(join(directory, "vars"), raw);
  const result = await run(["env", "-i", "--env0-from=vars", process.execPath, launcher, "printenv", "-0"]);
  expect(result).toMatchObject({ code: 0, stderr: "" });
  expect(result.output).toEqual(raw);
});

test("environment listings quote names and values while NUL output remains raw", async () => {
  expect(await run(["env", "-i", "a b=c d", "EMPTY=", "LINE=a\nb"])).toMatchObject({ code: 0, stdout: "'a b'='c d'\nEMPTY=\nLINE='a'$'\\n''b'\n", stderr: "" });
  expect(await run(["env", "-i", "a b=c d"], { env: { QUOTING_STYLE: "c" } })).toMatchObject({ code: 0, stdout: '"a b"="c d"\n', stderr: "" });
  expect(await run(["env", "-i", "-0", "a b=c d"])).toMatchObject({ code: 0, stdout: "a b=c d\0", stderr: "" });
  expect(await run(["printenv", "TEST_912"], { env: { TEST_912: "c d" } })).toMatchObject({ code: 0, stdout: "c d\n", stderr: "" });
});

test("uname all-labeled reports each selected value on its own line", async () => {
  const short = await run(["uname", "-A"]);
  expect(short).toMatchObject({ code: 0, stderr: "" });
  expect((await run(["uname", "--all-labeled"])).stdout).toBe(short.stdout);
  for (const [label, option] of [["Kernel name", "-s"], ["Node name", "-n"], ["Kernel release", "-r"], ["Machine", "-m"], ["Operating system", "-o"]]) {
    expect(short.stdout).toContain(`${label}: ${(await run(["uname", option])).stdout}`);
  }
  expect((await run(["uname", "--all"])).stdout.trim().split("\n")).toHaveLength(1);
});

test("head and tail quote control characters in file headers", async () => {
  await writeFile(join(directory, "\n"), "");
  await writeFile(join(directory, "normal"), "");
  for (const command of ["head", "tail"]) {
    expect(await run([command, "-n1", "\n", "normal"])).toMatchObject({ code: 0, stdout: "==> ''$'\\n' <==\n\n==> normal <==\n", stderr: "" });
  }
});

test("stat quotes default and Qn names while preserving literal n formatting", async () => {
  await writeFile(join(directory, "a\nb"), "");
  expect(await run(["stat", "-c", "%n|%Qn|%N", "a\nb"])).toMatchObject({ code: 0, stdout: "a\nb|'a'$'\\n''b'|'a'$'\\n''b'\n", stderr: "" });
  expect((await run(["stat", "a\nb"])).stdout).toStartWith("  File: 'a'$'\\n''b'\n");
  expect(await run(["stat", "--format=a%9", "."])).toMatchObject({ code: 1, stdout: "a", stderr: "stat: '%9': invalid directive\n" });
});

test("du rejects negative maximum depth and test accepts logical operand strings", async () => {
  expect(await run(["du", "--max-depth=-1", "."])).toMatchObject({ code: 1, stdout: "", stderr: "du: invalid maximum depth '-1'\nTry 'du --help' for more information.\n" });
  expect(await run(["test", "-a", "-a", "-a"])).toMatchObject({ code: 0, stdout: "", stderr: "" });
  expect(await run(["test", "-o", "=", "-o"])).toMatchObject({ code: 0, stdout: "", stderr: "" });
});

test("path commands and printenv quote terminal output and preserve NUL output", async () => {
  await writeFile(join(directory, "f oo"), "x");
  await symlink("f oo", join(directory, "link"));
  const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
  const cases = [
    { args: ["basename", "f oo"], output: "'f oo'\n" },
    { args: ["dirname", "f oo/file"], output: "'f oo'\n" },
    { args: ["readlink", "link"], output: "'f oo'\n" },
    { args: ["realpath", "--relative-to=.", "f oo"], output: "'f oo'\n" },
    { args: ["du", "-b", "f oo"], output: "1\t'f oo'\n" },
    { args: ["printenv", "TEST_912"], output: "'f oo'\n" },
    { args: ["basename", "-z", "f oo"], output: "f oo\0" },
  ];
  for (const { args, output } of cases) {
    const child = Bun.spawn(["script", "-qefc", [process.execPath, launcher, ...args].map(quote).join(" "), "/dev/null"], {
      cwd: directory,
      env: { ...process.env, LC_ALL: "C", GNULY_CORRECT: "1", TEST_912: "f oo", QUOTING_STYLE: "shell-escape" },
      stdin: "ignore", stdout: "pipe", stderr: "pipe",
    });
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ code, stdout: stdout.replaceAll("\r\n", "\n"), stderr }).toEqual({ code: 0, stdout: output, stderr: "" });
  }
});
