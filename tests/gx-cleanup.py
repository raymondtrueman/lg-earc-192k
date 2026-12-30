"""Run the production cleanup function with simulated driver state."""
from pathlib import Path
from tempfile import TemporaryDirectory
import ctypes, os, subprocess

here = Path(__file__).resolve().parent
source = (here.parent / "kmod/earc_avr_flag.c").read_text(encoding="utf8")
start = source.index("void cleanup_module(void)")
body = source[start:source.index("\n}", start) + 2]
body = body.replace('__asm__ volatile("dsb sy" ::: "memory");', '/* host mock */')
with TemporaryDirectory() as tmp:
    exe = Path(tmp) / "check.exe"
    (Path(tmp) / "gx-cleanup-body.h").write_text(body, encoding="utf8")
    args = ["clang", "-I", tmp, str(here / "gx-cleanup.c")]
    if os.name == "nt":
        dll = Path(tmp) / "check.dll"
        subprocess.run(args + ["-shared", "-nostdlib", "-Wl,--entry,dll_entry", "-Wl,--export-all-symbols", "-o", str(dll)], check=True)
        lib = ctypes.CDLL(str(dll))
        result = lib.runtest()
        import _ctypes
        _ctypes.FreeLibrary(lib._handle)
        if result:
            raise SystemExit(f"Failed at line {result}")
    else:
        subprocess.run(args + ["-o", str(exe)], check=True)
        subprocess.run([str(exe)], check=True)
print("PASS 32 GX cleanup combinations")
