# Runtime and platform requirements

BNU targets Bun on Linux, with glibc Linux as the tested baseline. It is
JavaScript, but it is not a runtime-neutral JavaScript package: the command
entries use Bun extensions, Node-compatible APIs, native FFI, and Linux
interfaces. A runtime that can execute ordinary ECMAScript modules is not
sufficient. A non-glibc Linux libc may satisfy many or all of the native calls;
the exact requirements are distinguished below.

This document separates requirements that are checked while a module is loaded
from facilities needed only by particular commands or options. "Optional"
below means that the command can perform some useful operations without the
facility; it does not mean that BNU emulates the missing OS feature.

## Load-time requirements

All command entries require:

- Bun's ES module behavior, including `import.meta.main`, top-level `await`,
  `Bun.argv`, and, for `factor`, `import.meta.path`;
- Bun's Node compatibility layer, including `node:fs`, `node:fs/promises`,
  `node:path`, `node:os`, `node:crypto`, `process`, and `Buffer`;
- normal POSIX file descriptors, signals, environment variables, and filesystem
  semantics.

The repository currently declares Bun 1.3.14. Other Bun releases may work, but
the local and GNU compatibility suites, rather than ECMAScript conformance,
define the supported runtime behavior. The generated files in `dist/commands/`
and `dist/runtime/` are Bun-targeted bundles; building them does not remove the
Bun or native-library requirements. The Node-targeted npm launcher only locates
and starts Bun.

### Generated libc bindings

Commands that import `src/shared/common.js` load Bun FFI and the profile for
the running Bun binary, including on help and version paths. The top-level
launcher help, version and `echo` can run without the libc module.
`src/shared/libc.js` resolves the thread-local errno accessor up front so that
a first lookup cannot overwrite a pending error. Other functions are bound
and cached on first use. For example, `wc` can run without inotify or xattrs.

| Bun target | Library | Scope |
|---|---|---|
| Linux x64 and arm64, glibc | `libc.so.6` | Primary Linux target |
| Linux x64 and arm64, musl | `libc.so` | Linux bindings, with differences in regex and locale behavior |
| Darwin x64 and arm64 | `/usr/lib/libSystem.B.dylib` | Experimental POSIX subset, no Linux-only bindings |

Linux selection uses Bun's `process.report.getReport().header.glibcVersionRuntime`.
The two Linux variants assume a glibc or musl build of Bun. A glibc symlink
is unnecessary for musl. All profiles target little-endian 64-bit systems.
Generating a profile alone does not establish command compatibility.

### Regenerating and verifying profiles

The repository includes generated JavaScript in `src/abi/`. A normal
`bun run build` copies these files to `dist/abi/` alongside the command
bundles. Keep that directory with the commands. Users need no C compiler,
installation hook or additional BNU shared library.

```sh
# Regenerate all six profiles and bundle the package using Zig 0.15.2.
bun run build:abi
# Check the committed profiles without rewriting them.
bun run generate:abi --check
# Regenerate just the current target using clang++ and local development headers.
bun run generate:abi --host
bun test tests/libc.test.js
```

Edit `scripts/libc/probe.cpp` to add a declaration, constant or field.
The probe uses C++17 templates to inspect libc header declarations. The
generator reads symbol references, type tags and compiler-evaluated
constants from LLVM IR. Cross-generation needs no emulator. The host option
assumes Clang targets the same ABI as Bun and has recent platform headers.
Check generated changes before committing a host-specific build.

The compiler supplies the fixed portions of variadic signatures. Review
the argument lists in `scripts/libc/generate.js` before adding a new
`fcntl`, `ioctl` or `syscall` call. The generated `fcntl` shape covers
`F_GETFL` alone. Linux syscall numbers come from target headers. BNU uses
the kernel directly for `capget` and when `renameat2` or `statx` wrappers
are missing. The kernel and filesystem must still support the operation.

The POSIX regex adapter allocates the target's opaque regex storage and
match records. Without `REG_STARTEND` it searches NUL-delimited segments,
preserving byte offsets and avoiding new anchor boundaries. A single match
cannot span a NUL on that path. Locale data, collation and regex extensions
also depend on the host libc.

Copy, directory traversal, `dd` and terminal operations that use
`LD_PRELOAD` interposition still look up symbols through `dlsym` and
`linkSymbols`. SELinux, LLVM, C++ demangling and PCRE2 remain separate
optional libraries. See [Extended utilities](extended-utilities.md).

## Bun-specific APIs by behavior

These are in addition to `Bun.argv` and `import.meta.main`, which all single-call
entries use.

| Bun facility | Commands or behavior |
|---|---|
| `Bun.file(...).arrayBuffer()` | Shared bulk file input used by the base encoders, checksums, and many text utilities, including `cat`, `comm`, `csplit`, `cut`, `date`, `du`, `fmt`, `fold`, `head`, `join`, `nl`, `paste`, `pr`, `ptx`, `shuf`, `sort`, `split`, `tac`, `tr`, `tsort`, `uniq`, and `wc` |
| `Bun.stdin.arrayBuffer()` | `dircolors` when reading its database from standard input |
| `Bun.spawn` | Executing children in `chroot`, `env`, `nice`, `nohup`, `runcon`, `stdbuf`, and `timeout`; factor workers; `sort --compress-program`; `split --filter`; `install`/`ginstall --strip` |
| `Bun.spawnSync` | Locale, ACL, extended-attribute, and security-context helper fallbacks used by `date`, `cp`, `mv`, `ls`/`dir`/`vdir`, `chcon`, `id`, `install`/`ginstall`, `mkdir`, `mkfifo`, `mknod`, `runcon`, and `stat` |
| `Bun.sleep` | `sleep` and polling/follow loops in `tail` |
| `import.meta.path` | Multi-process `factor` execution |

Porting to another runtime therefore requires replacements with the same byte,
file-descriptor, stdio inheritance, signal, exit-status, and `argv[0]`
semantics. Merely renaming a similar API is unlikely to preserve coreutils
behavior.

## Native and Linux interfaces by command

The following table lists command-specific native behavior.

| Interface or ABI assumption | Commands or options | Portability class | Behavior if unavailable |
|---|---|---|---|
| `execve`, `execvp`, `chdir`, signal state, and Bun child processes | `chroot`, `env`, `nice`, `nohup`, `runcon`, `stdbuf`, `timeout` | Cross-libc Unix interfaces | These commands cannot faithfully run their child command. `nohup` additionally requires `/bin/sh`. |
| UID/GID, group, root-directory, hostname, priority, signal, and clock syscalls | `chroot`, `hostname`, `nice`, `kill`, `timeout`, `date --set` | Cross-libc POSIX/Linux interfaces | The operation fails when the syscall or necessary privilege is absent. |
| Linux `statx` layout for nanosecond timestamps | `cp`, `date --reference`, `du --time`, `install`/`ginstall`, `ls`/`dir`/`vdir` time modes, `stat`, `touch` | Linux/architecture ABI, not inherently glibc | BNU usually falls back to Bun/Node bigint stat data, which can have different precision or fields. |
| Linux `struct dirent` offsets and `opendir`/`readdir` | `ls`, `dir`, `vdir`, and recursive `rm` | Linux/architecture ABI, not inherently glibc | Directory traversal copies filename bytes using the generated offsets. |
| Linux termios layout, baud constants, and `TIOC*` ioctl values | `stty` | Linux/architecture ABI, not inherently glibc | `stty` is ABI-specific and is not portable to a different termios layout. |
| `lseek`, `poll`, `fcntl`, and file-descriptor behavior | `cat`, `head`, `tail`, `tac`, `tee`, and shared streaming/text paths | Cross-libc POSIX interfaces | Seek optimizations, nonblocking handling, and follow behavior can fail or differ. |
| Block-device and sparse/reflink ioctls (`BLKGETSIZE64`, `FICLONE`) plus `SEEK_DATA`/`SEEK_HOLE` | `dd`; `cp` and cross-filesystem `mv` | Linux kernel/filesystem ABI | The relevant block-device, reflink, or sparse-file operation is unavailable; options that permit fallback may use an ordinary copy. |
| Native `fstat`, `ftruncate`, `posix_fadvise`, `statfs`, `sync`, `truncate`, `mkfifo`, `mknod`, and `renameat2` | `dd`, `df`, `stat -f`, `sync`, `truncate`, `mkfifo`, `mknod`, `split --filter`, recursive `cp`/`mv`, and `mv --exchange` | Mixed POSIX and Linux wrappers; no glibc symbol versions | The requested operation fails or loses the GNU-specific behavior. `mv --exchange` specifically needs Linux `renameat2`. |
| Linux inotify | `tail --follow` / `tail -F` on regular files | Linux wrapper/kernel feature, not inherently glibc | BNU falls back to polling when inotify cannot be opened or maintained. |
| Linux process, mount, cgroup, CPU, and security pseudo-files | General raw-argument/SIGPIPE handling; especially `df`, `du`, `kill`, `logname`, `nproc`, `numfmt`, `tail`, `uname`, and `uptime` | Linux host interface, independent of libc identity | Some probes have fallbacks; exact raw byte arguments, mount/cgroup limits, CPU fields, or diagnostics can differ. Bun itself may fail to start if `/proc` is masked. |
| Tested glibc/Linux 384-byte little-endian `utmp` record layout and `/var/run/utmp` | `pinky`, `uptime`, `users`, `who` | libc/data-format sensitive | Other `utmp` layouts are decoded incorrectly or produce no records. `uptime` can use `/proc/stat` only for its default-file boot-time fallback. |
| Linux capabilities and `security.*` extended attributes | Color/context/mode output in `ls`/`dir`/`vdir`; context and metadata operations below | Linux kernel/filesystem feature, not inherently glibc | Output or preservation is incomplete when the kernel or filesystem lacks the relevant xattrs. |

Some assumptions remain outside the generator, including Linux terminal flag
and baud tables, device-number encoding, security record formats and the
on-disk utmp layout. Audit these separately when adding a target.

## Security modules, ACLs, and extended attributes

Security behavior requires both runtime support and a supporting kernel and
filesystem:

| Facility | Commands or options | Additional requirement |
|---|---|---|
| SELinux/SMACK labels | `chcon`; `id -Z`; `runcon`; `stat %C`; `ls`/`dir`/`vdir -Z`; context/preservation options in `cp`, `mv`, `install`/`ginstall`, `mkdir`, `mkfifo`, and `mknod` | Active Linux security module and label-capable filesystem. SELinux operations prefer `libselinux.so.1`; some reads/writes fall back to xattr tools. `runcon` requires SELinux and its libselinux context APIs. |
| POSIX ACL display | Long-format `ls`, `dir`, and `vdir` | `getfacl`; without it the `+` ACL indicator can be omitted. |
| POSIX ACL preservation | `cp --preserve=mode`/`-a` and cross-filesystem `mv` fallback | `getfacl` and `setfacl`; absence can reduce preservation. |
| Arbitrary xattr preservation | `cp --preserve=xattr`/`--preserve=all`/`-a` and cross-filesystem `mv` fallback | `getfattr` and `setfattr`, plus xattr support on both filesystems. Explicitly required preservation can fail the command. |
| Default label restoration | `-Z`/`--context` paths in copy and creation commands | `restorecon` when the libselinux/native path cannot complete the operation. |

Detection may also consult `/sys/fs/selinux`, `/sys/fs/smackfs`,
`/sys/kernel/security/lsm`, `/proc/self/attr/current`, `getenforce`, and `ps`.
Missing fallback tools can affect command behavior even when the libc bindings load.

## External programs and files

The basic supported-host CLI has no JavaScript package installation step, but
some options intentionally invoke programs that are not bundled with BNU:

| Command or option | External dependency |
|---|---|
| `install` / `ginstall --strip` | `strip`, or the program named by `--strip-program` |
| `sort --compress-program=PROGRAM` | The named compressor/decompressor |
| `split --filter=COMMAND` | `$SHELL` or `/bin/sh`; one ranged path also uses `/usr/bin/dd` |
| `nohup COMMAND` | `/bin/sh` and the requested command |
| `stdbuf` | A GNU `libstdbuf.so` at `/usr/libexec/coreutils/libstdbuf.so` or `/usr/lib/coreutils/libstdbuf.so`; without it BNU can set `_STDBUF_*` but cannot enforce buffering for ordinary programs |
| `timeout COMMAND` | The requested command; Linux `setpriv` is used when available to install a parent-death signal and is otherwise skipped |
| Localized `date` formatting | `locale` is queried for `date_fmt`; built-in formatting is used when unavailable |
| ACL/xattr/security fallbacks | `getfacl`, `setfacl`, `getfattr`, `setfattr`, `restorecon`, `getenforce`, and `ps`, as described above |

Account-aware commands also read host databases directly: `/etc/passwd` and
`/etc/group` are used by `chgrp`, `chown`, `chroot`, `groups`, `id`,
`install`/`ginstall`, `ls`/`dir`/`vdir`, `pinky`, `stat`, and `whoami`-related
lookups. BNU does not currently call NSS APIs, so LDAP or other NSS-only users
and groups may not be represented like they are by GNU coreutils.

## Privileges and filesystem support

Even on a supported runtime and ABI, the host can reject an operation:

- `chroot`, changing another process identity, setting the hostname or system
  clock, raising priority, creating device nodes, and most security-label
  changes normally require capabilities or root;
- ownership, setuid/setgid bits, ACLs, xattrs, file capabilities, reflinks,
  sparse extents, and nanosecond timestamps depend on filesystem support and
  mount options;
- inotify, cgroups, `/proc`, `/sys`, terminal devices, account databases,
  locales, and mount namespaces affect observable output.

These are command-level environmental requirements, not facilities supplied by
a JavaScript engine.

## Porting checklist

Before describing a new runtime or platform as supported:

1. Replace or provide every Bun and Node-compatible API listed above.
2. Add a libc target and verify symbol lookup and variadic calling conventions.
3. Check generated values against target headers and audit remaining layout assumptions.
4. Define fallbacks for `/proc`, `/sys`, `utmp`, account lookup, locales,
   security modules, ACLs, and xattrs.
5. Run the local suite, relevant GNU command tests, and an environment matrix
   comparable to the one in [Testing](testing.md).
