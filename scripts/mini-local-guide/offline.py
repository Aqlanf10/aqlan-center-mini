"""Run an isolated test with a Linux kernel filter inherited by Node and llama.cpp."""
import ctypes as c
import errno
import os
import socket
import sys

def isolate():
    lib = c.CDLL("libseccomp.so.2")
    lib.seccomp_init.restype = c.c_void_p
    ctx = c.c_void_p(lib.seccomp_init(0x7fff0000))  # SCMP_ACT_ALLOW
    if not ctx:
        raise RuntimeError("seccomp_init failed")
    for name in (b"socket", b"connect", b"sendto", b"sendmsg", b"sendmmsg", b"io_uring_setup"):
        nr = lib.seccomp_syscall_resolve_name(name)
        if nr < 0 or lib.seccomp_rule_add(ctx, 0x50000 | errno.EPERM, nr, 0) != 0:
            raise RuntimeError("cannot block network syscall")
    if lib.seccomp_load(ctx) != 0:
        raise RuntimeError("seccomp_load failed")
    lib.seccomp_release(ctx)
    for af in (socket.AF_INET, socket.AF_INET6):
        try:
            socket.socket(af).close()
        except PermissionError:
            continue
        raise RuntimeError("network isolation failed")

if __name__ == "__main__":
    isolate()
    print("Linux seccomp active, IPv4 + IPv6 socket probes denied", file=sys.stderr)
    os.execv(sys.executable, [sys.executable, *sys.argv[1:]])
