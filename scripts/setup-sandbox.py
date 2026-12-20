"""Build an in-memory Linux C11 lab. Never extract guest files onto the host."""
import concurrent.futures
import hashlib
import json
from pathlib import Path
import subprocess
import tarfile

root = Path(__file__).resolve().parents[1]
cache = root / "vendor/sandbox-cache"
out = root / "vendor/sandbox"
for directory in (cache, out):
    directory.mkdir(exist_ok=True, parents=True)
lock = json.loads((root / "scripts/sandbox.lock.json").read_text())


def fetch(name):
    target = cache / name
    urls = [f"https://{host}/alpine/v3.22/main/x86/{name}" for host in
            ("dl-cdn.alpinelinux.org", "mirrors.ustc.edu.cn", "mirrors.tuna.tsinghua.edu.cn")]
    if name.endswith(".bin"):
        urls = ["https://raw.githubusercontent.com/copy/v86/3d290f2/bios/" + name]
    for url in [None, *urls]:
        if url:
            subprocess.run(["curl", "-fsSL", "--max-time", "120", "-o", str(target), url])
        if target.is_file() and hashlib.sha256(target.read_bytes()).hexdigest() == lock[name]:
            return
    raise RuntimeError("Missing or mismatched image input: " + name)


with concurrent.futures.ThreadPoolExecutor(5) as pool:
    list(pool.map(fetch, lock))

# Linux newc archive. The worker appends the per-request files and trailer in RAM.
archive = bytearray()
seen = set()


def add(name, mode, data=b"", major=0, minor=0):
    if name in seen:
        return
    parent = name.rpartition("/")[0]
    if parent:
        add(parent, 0o40755)
    seen.add(name)
    path = name.encode() + b"\0"
    fields = (len(seen), mode, 0, 0, 1, 0, len(data), 0, 0, major, minor, len(path), 0)
    archive.extend(("070701" + "".join(f"{n:08x}" for n in fields)).encode() + path)
    archive.extend(bytes(-len(archive) % 4))
    archive.extend(data)
    archive.extend(bytes(-len(archive) % 4))


def wanted(name):
    if name.startswith(("usr/share/gdb/python/", "usr/lib/python3.12/lib-dynload/")):
        return True
    if name.startswith("usr/lib/python3.12/"):
        return name.endswith(".py") and "/test/" not in name
    if name.startswith(("usr/include/", "lib/", "usr/lib/", "usr/libexec/")):
        return not name.endswith((".pyc", "/lto1")) and "/modules/" not in name
    return name in ("bin/busybox", "usr/bin/gcc", "usr/bin/as", "usr/bin/ld", "usr/bin/gdb")


add("tmp", 0o41777)
add("work", 0o40755)
add("proc", 0o40555)
add("dev/console", 0o20600, major=5, minor=1)
add("dev/null", 0o20666, major=1, minor=3)
for name in lock:
    if name.endswith(".bin"):
        (out / name).write_bytes((cache / name).read_bytes())
        continue
    with tarfile.open(cache / name, ignore_zeros=True) as package:
        for member in package:
            path = member.name
            if path == "boot/vmlinuz-virt":
                (out / "kernel").write_bytes(package.extractfile(member).read())
            elif wanted(path):
                if member.issym():
                    add(path, 0o120777, member.linkname.encode())
                elif member.isfile() or member.islnk():
                    add(path, 0o100000 | member.mode, package.extractfile(member).read())

add("bin/sh", 0o120777, b"busybox")
add("etc/passwd", 0o100644, b"root:x:0:0::/:/bin/sh\nstudent:x:1000:1000::/work:/bin/sh\n")
add("etc/group", 0o100644, b"root:x:0:\nstudent:x:1000:\n")
for name in ["init", "check"]:
    add(name, 0o100755, (root / "scripts/sandbox" / name).read_text().encode())
(out / "root.cpio").write_bytes(archive)
print(f"Sandbox ready: {len(seen)} entries, {len(archive)} bytes")
