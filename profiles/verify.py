"""Reconstruct and verify both watcher variants using the original 1.0.11 file."""
import hashlib
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

root = Path(__file__).resolve().parent
base = Path(sys.argv[1]).resolve()
def verify(path, expected):
    if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
        raise SystemExit(f"Unexpected SHA-256 for {path.name} expected {expected} actual {hashlib.sha256(path.read_bytes()).hexdigest()}")

verify(base, "43bff9c295ab0f619d0f66dee6832c0d209cdef710f878fde428556a81b5e84b")
verify(root / "O22N-43.22.04/app/payload/earc_avr_flag_6.12.44-352.ko",
       "56959afd0aadc02b1718b1a4371dd93185eb4955eb7edb5c29bc7a817325d0f8")
for name, digest in [
    ("c3-fix", "925242ffd211999534ddf4c03278fe6614c4851c1a7b4650c9b4290d855b3c2d"),
    ("g3-watch", "4ff35b32da4f4eeb0a02ad42e4042234236efef657c4f30ad6ba85b4a77662dd"),
]:
    folder = root / name
    with TemporaryDirectory() as tmp:
        candidate = Path(tmp) / "earc_192k.js"
        candidate.write_bytes(base.read_bytes())
        subprocess.run(["git", "-c", "core.autocrlf=false", "apply", "--unidiff-zero", str(folder / "watcher.patch")],
                       cwd=tmp, check=True)
        verify(candidate, digest)
        subprocess.run(["node", "test.js", str(candidate)], cwd=folder, check=True)
        if name == "g3-watch":
            subprocess.run(["node", "transition.js", str(base), str(candidate)], cwd=folder, check=True)
        if len(sys.argv) == 3:
            dest = Path(sys.argv[2]) / name
            dest.mkdir(parents=True, exist_ok=True)
            with (dest / candidate.name).open("xb") as out:
                out.write(candidate.read_bytes())
        print(name, digest, flush=True)
