// Compile to LLVM IR only. No target code runs, and no C++ runtime is linked.
#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif
#include <dirent.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <grp.h>
#include <langinfo.h>
#include <locale.h>
#include <poll.h>
#include <regex.h>
#include <sched.h>
#include <signal.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <termios.h>
#include <time.h>
#include <unistd.h>
#ifdef __linux__
#include <sys/inotify.h>
#include <sys/statfs.h>
#include <sys/xattr.h>
#include <linux/fs.h>
#include <asm/unistd.h>
#else
#include <sys/mount.h>
#endif

static_assert(sizeof(void *) == 8 && __BYTE_ORDER__ == __ORDER_LITTLE_ENDIAN__);
#if defined(BNU_GLIBC) != defined(__GLIBC__) || defined(BNU_DARWIN) != defined(__APPLE__)
#error "Compiler headers do not match the selected libc profile"
#endif

// Encode scalar types as signed byte widths. Pointers and void have
// distinct tags. Reject aggregates instead of guessing their calling ABI.
template<class T> constexpr int type() {
    if constexpr (__is_void(T)) return 0;
    else if constexpr (__is_pointer(T)) return 100;
    else if constexpr (__is_enum(T)) return type<__underlying_type(T)>();
    else {
        static_assert(__is_integral(T));
        return __is_signed(T) ? -int(sizeof(T)) : int(sizeof(T));
    }
}

template<int N> struct Signature { int types[N]; };

template<class R, class... Args>
constexpr auto signature(R (*)(Args...)) {
    return Signature<1 + sizeof...(Args)>{ { type<R>(), type<Args>()... } };
}

// Describe the fixed prefix only. JS supplies the trailing argument types
// for the specific variadic calls BNU makes.
template<class R, class... Args>
constexpr auto signature(R (*)(Args..., ...)) {
    return Signature<2 + sizeof...(Args)>{ { type<R>(), type<Args>()..., 101 } };
}

#define BIND(api, name) \
    auto symbol_##api = &name; \
    auto types_##api = signature(&name)
#define FUNCTION(name) BIND(name, name)
#define VALUE(name, expression) long long value_##name = (expression)
#define CONSTANT(name) long long value_##name = (name)
#define SIZE(name, T) VALUE(name##_size, sizeof(T))
#define FIELD(name, T, field) VALUE(name##_##field, offsetof(T, field))

extern "C" {
FUNCTION(chdir);
FUNCTION(chroot);
FUNCTION(execve);
FUNCTION(execvp);
FUNCTION(dlsym);
FUNCTION(chmod);
FUNCTION(clock_settime);
FUNCTION(fcntl);
FUNCTION(lseek);
FUNCTION(memset);
FUNCTION(kill);
FUNCTION(poll);
FUNCTION(signal);
FUNCTION(sync);
FUNCTION(_exit);
FUNCTION(sethostname);
FUNCTION(setgid);
FUNCTION(setgroups);
FUNCTION(setuid);
FUNCTION(statfs);
FUNCTION(tcgetattr);
FUNCTION(tcsetattr);
FUNCTION(cfsetispeed);
FUNCTION(cfsetospeed);
FUNCTION(mkfifo);
FUNCTION(mknod);
FUNCTION(opendir);
FUNCTION(readdir);
FUNCTION(closedir);
FUNCTION(getpriority);
FUNCTION(setpriority);
FUNCTION(setlocale);
FUNCTION(nl_langinfo);
FUNCTION(strcoll);
FUNCTION(truncate);
FUNCTION(utimensat);
FUNCTION(fstat);
FUNCTION(fstatat);
FUNCTION(ftruncate);
FUNCTION(regcomp);
FUNCTION(regexec);
FUNCTION(regerror);
FUNCTION(regfree);

CONSTANT(AT_FDCWD);
CONSTANT(AT_SYMLINK_NOFOLLOW);
CONSTANT(F_GETFL);
CONSTANT(O_APPEND);
CONSTANT(POLLIN);
CONSTANT(POLLOUT);
CONSTANT(POLLERR);
CONSTANT(POLLHUP);
CONSTANT(POLLNVAL);
CONSTANT(SEEK_SET);
CONSTANT(SEEK_CUR);
CONSTANT(SEEK_END);
CONSTANT(SEEK_DATA);
CONSTANT(SEEK_HOLE);
CONSTANT(LC_COLLATE);
CONSTANT(LC_CTYPE);
CONSTANT(LC_TIME);
CONSTANT(CLOCK_REALTIME);
CONSTANT(ABMON_1);
CONSTANT(UTIME_NOW);
CONSTANT(UTIME_OMIT);
CONSTANT(REG_EXTENDED);
CONSTANT(REG_ICASE);
CONSTANT(REG_NEWLINE);
CONSTANT(REG_NOTBOL);
CONSTANT(REG_NOTEOL);
CONSTANT(REG_NOMATCH);
#ifdef REG_STARTEND
CONSTANT(REG_STARTEND);
#endif
SIZE(regex, regex_t);
VALUE(regex_align, alignof(regex_t));
SIZE(match, regmatch_t);
SIZE(regoff, regoff_t);
FIELD(match, regmatch_t, rm_so);
FIELD(match, regmatch_t, rm_eo);
SIZE(stat, struct stat);
SIZE(mode, mode_t);
FIELD(stat, struct stat, st_mode);
SIZE(statfs, struct statfs);
FIELD(statfs, struct statfs, f_fsid);
SIZE(pollfd, struct pollfd);
FIELD(pollfd, struct pollfd, fd);
FIELD(pollfd, struct pollfd, events);
FIELD(pollfd, struct pollfd, revents);
SIZE(timespec, struct timespec);
FIELD(timespec, struct timespec, tv_sec);
FIELD(timespec, struct timespec, tv_nsec);
FIELD(dirent, struct dirent, d_reclen);
FIELD(dirent, struct dirent, d_name);
FIELD(dirent, struct dirent, d_type);
FIELD(dirent, struct dirent, d_ino);
static_assert(sizeof(dirent::d_ino) == 8 && sizeof(dirent::d_reclen) == 2);

#ifdef __linux__
BIND(errnoPointer, __errno_location);
FUNCTION(ioctl);
FUNCTION(syscall);
FUNCTION(sched_getscheduler);
FUNCTION(posix_fadvise);
FUNCTION(inotify_init1);
FUNCTION(inotify_add_watch);
FUNCTION(inotify_rm_watch);
FUNCTION(getxattr);
FUNCTION(setxattr);
FUNCTION(lsetxattr);
FUNCTION(statx);
#ifdef __GLIBC__
FUNCTION(renameat2);
#endif
CONSTANT(__NR_renameat2);
CONSTANT(__NR_statx);
CONSTANT(__NR_capget);
#ifdef __NR_lsm_get_self_attr
CONSTANT(__NR_lsm_get_self_attr);
CONSTANT(__NR_lsm_set_self_attr);
#endif
CONSTANT(RENAME_EXCHANGE);
CONSTANT(POSIX_FADV_DONTNEED);
CONSTANT(IN_MODIFY);
CONSTANT(IN_ATTRIB);
CONSTANT(IN_CLOSE_WRITE);
CONSTANT(IN_MOVED_FROM);
CONSTANT(IN_MOVED_TO);
CONSTANT(IN_CREATE);
CONSTANT(IN_DELETE);
CONSTANT(IN_DELETE_SELF);
CONSTANT(IN_MOVE_SELF);
SIZE(inotify, struct inotify_event);
FIELD(inotify, struct inotify_event, wd);
FIELD(inotify, struct inotify_event, len);
CONSTANT(FICLONE);
CONSTANT(BLKGETSIZE64);
CONSTANT(TCSANOW);
CONSTANT(TCSADRAIN);
CONSTANT(TIOCGWINSZ);
CONSTANT(TIOCSWINSZ);
SIZE(termios, struct termios);
FIELD(termios, struct termios, c_iflag);
FIELD(termios, struct termios, c_oflag);
FIELD(termios, struct termios, c_cflag);
FIELD(termios, struct termios, c_lflag);
FIELD(termios, struct termios, c_line);
FIELD(termios, struct termios, c_cc);
#ifdef __GLIBC__
FIELD(termios, struct termios, c_ispeed);
FIELD(termios, struct termios, c_ospeed);
#else
VALUE(termios_c_ispeed, offsetof(struct termios, __c_ispeed));
VALUE(termios_c_ospeed, offsetof(struct termios, __c_ospeed));
#endif
SIZE(statx, struct statx);
FIELD(statx, struct statx, stx_mask);
FIELD(statx, struct statx, stx_atime);
FIELD(statx, struct statx, stx_btime);
FIELD(statx, struct statx, stx_ctime);
FIELD(statx, struct statx, stx_mtime);
FIELD(timestamp, struct statx_timestamp, tv_sec);
FIELD(timestamp, struct statx_timestamp, tv_nsec);
CONSTANT(STATX_MODE);
CONSTANT(STATX_ALL);
CONSTANT(STATX_ATIME);
CONSTANT(STATX_BTIME);
CONSTANT(STATX_CTIME);
CONSTANT(STATX_MTIME);
#else
BIND(errnoPointer, __error);
#endif
}
