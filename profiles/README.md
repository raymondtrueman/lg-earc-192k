# C3 and G3 firmware profiles

Keep these files separate from the main IPK. Match the board, firmware, kernel, boot image and ABI before considering a device change. The same kernel release can use different driver addresses.

| Tested hardware and firmware | Kernel | Fork changes |
| --- | --- | --- |
| OLED83C3PUA 33.31.68 | 5.4.268-329.ptl4tv.5 | c3-fix checks live HDMI, DSP and return-channel readiness before a load. The original module stayed in place. |
| OLED83C3PUA and OLED65G3PUA, O22N_ATSC_US 43.22.04 | 6.12.44-352 | O22N-43.22.04 includes separate module source, build script, target header and binary. g3-watch guards transitions on both TVs and binds the guard to the O22N digest. |

The verified O22N boot image SHA-256 was `eb3ea6155d8c64d42ee3327854879066ba2054293e4f2d860b5c4138ab88ef98`. The O22N module is `56959afd0aadc02b1718b1a4371dd93185eb4955eb7edb5c29bc7a817325d0f8`. Keep it out of the main O24 payload. Rebuild separately with `python profiles/O22N-43.22.04/kmod/build_ko.py` using Clang and LLVM tools. A compiler change may alter the digest and disable the guard.

The earlier 5.4 module was stock SHA-256 `93e1bf48d15b6adbc9c108d84c812886e50a0e46bb07668b945455cd511ddd82`. The generic 5.4 binary in the main package is a separate build.

## Recreate the watchers offline

Use the original 1.0.11 earc_192k.js with SHA-256 `43bff9c295ab0f619d0f66dee6832c0d209cdef710f878fde428556a81b5e84b`. Each patch applies independently to this file. The original TV files and recovery data stay private.

```sh
python profiles/verify.py /path/to/original/earc_192k.js
```

Python, Git and Node are required. The script checks the input, both output hashes and the O22N module, then runs simulated readiness and channel-transition tests. Supply an optional empty output directory as a second argument to save the reconstructed files. It performs no device operations.
