# lg-earc-192k

This Homebrew Channel app lets supported LG webOS TVs advertise additional HDMI audio capabilities to connected devices. It requires a rooted TV and a compatible eARC receiver or soundbar. Video settings stay unchanged.

It needs root, it runs as root, and it writes to an LG driver interface that isn't a public API. No warranty. If that makes you nervous, read "How it works" and "What it won't do" first.

## Fork baseline · 1.0.9 GX01

This version improves audio recovery after input changes and adds memory monitoring and cleanup safeguards for the GX.

The GX watcher and module below were tested on a TV with the 1.0.8 app shell. The 1.0.9 package was verified offline. The other bundled modules passed ABI checks only.

| GX file | SHA-256 |
| --- | --- |
| earc_192k.js | a7df3e91d89b0f63a2b452c5c93209dd4331e4c37197bf5a4235be2b8fab8cc4 |
| 4.4.84-219.jcl4tvmr.6 | 047fb9f224650b98cb634dc2995e37ed04d06c59c17ecfa60e421d2f4e24441f |

**C3/G3 owners** should check the [separate firmware profiles](profiles/README.md) first. The default IPK uses O24 for 6.12.44-352. O22N uses different driver locations on the same kernel release. Never select a module by release alone.

Run `node tests/gx-dts.js`, `node tests/gx-standby-ipc.js` and `python tests/gx-cleanup.py` (Clang required). The cleanup test simulates driver ownership changes and omits the ARM memory barrier on the host.

## Formats

| Format | Stock LG to Sonos over eARC | With the app |
| --- | --- | --- |
| Dolby TrueHD Atmos | falls back to 7.1 PCM | Dolby Atmos (TrueHD) |
| Dolby Digital Plus 7.1 | falls back to PCM | Dolby Digital Plus 7.1 |
| DD+ Atmos (streaming) | Dolby Atmos | Dolby Atmos |
| DTS 5.1 | DTS Surround 5.1 | DTS Surround 5.1 |
| Dolby Digital 5.1 | Dolby Digital 5.1 | Dolby Digital 5.1 |
| DTS-HD MA / DTS:X | 7.1 LPCM on Sonos | 7.1 LPCM on Sonos, bitstream to an AV receiver with AV Receiver Fix on |
| 4K / 120 Hz / Dolby Vision / HDR10 | native | native, unchanged |

Available formats depend on the HDMI source, TV firmware and connected audio equipment.

## Requirements

- LG webOS TV, rooted, with [Homebrew Channel](https://github.com/webosbrew/webos-homebrew-channel) installed and Root execution enabled in its settings.
- The HDMI driver has to expose `port*/edid_file_rw` under one of `/proc/lg/hdmi20`, `/proc/lg/hdmi21`, `/proc/lgtv-driver/hdmi20`, `/proc/lgtv-driver/hdmi21` or `/proc/lgtv-driver/hdmi`. If none does, the app says "This LG TV model does not expose /proc HDMI EDID controls" and does nothing.
- `node` on the TV, which stock webOS ships. It is looked up on `PATH`, then `/usr/bin/node`, then `/opt/bin/node`. The payload is plain ES5 with no packages. Python is not required. If the TV has it (webOS 22 and later do), it is used for the automatic HDMI handshake refresh; without it you replug the cable once.
- A 2020 or later set: webOS 5 through 26, CX through G5. The 2019 models (C9, E9, W9, webOS 4.5) route HDMI 2.1 and eARC through an external bridge chip and have no `edid_file_rw`, so the app reports them as unsupported.
- An eARC sink on the TV's eARC port. Plain ARC is not enough. Sonos Arc, Arc Ultra, Beam Gen 2, or any eARC AV receiver.
- AV Receiver Fix (optional) additionally needs a helper kernel module built for the TV's exact kernel release. Four are bundled: `6.12.44-352` (C4 / G4, webOS 25/26), `5.4.268-329.ptl4tv.5` (C3 / G3, webOS 25), `4.4.84-229.kcl4tv.6` (C1, webOS 6.5.3) and `4.4.84-219.jcl4tvmr.6` (GX). On any other kernel the toggle shows as unavailable and everything else works without it. Source and porting notes are in [`kmod/`](kmod/).

## Install

### From the .ipk

Grab `io.earc192k.unlock_1.0.9_all.ipk` from [`dist/`](dist/) and install it with [webOS Dev Manager](https://github.com/webosbrew/dev-manager-desktop), Homebrew Channel, or

```sh
ares-install io.earc192k.unlock_1.0.9_all.ipk
```

Open **eARC 192 kHz Unlock** on the TV. First launch copies the payload to `/var/lib/earc-192k`, adds a boot hook and enables the unlock. Wake the HDMI source. If the TV cannot refresh the connection automatically, disconnect the source cable for three seconds and reconnect it.

```
size    101482 bytes
sha256  646ca3b446ddea1782fe76250564aa908e578166a6be1f432e15a496eb00eaa4
```

### Over SSH

Copy the repo to the TV and run, as root:

```sh
sh install.sh
```

## Settings you need

Cabling: source into any HDMI input other than the eARC one, bar or receiver on the eARC port.

```
HDMI source --> LG HDMI input        LG eARC port --> Soundbar or AV receiver
```

On the TV, under Settings > Sound (the "Auto-Fix LG Sound Settings" button in the app sets all four):

| Setting | Value |
| --- | --- |
| Sound Out | HDMI (ARC) Device |
| Advanced > eARC Support | On |
| Advanced > Digital Sound Output | Pass Through |
| Advanced > HDMI Input Audio Format | Bitstream |

Check the audio output settings on the HDMI source and select a format supported by the receiver.

## The app

One screen. Magic Remote pointer works, so do arrow keys and OK.

`TrueHD Atmos & DD+ 7.1 Passthrough` is the main switch and defaults to on. Leave it on for Sonos and any other eARC bar. Switching it off puts the stock EDID back straight away.

**AV Receiver Fix** is optional and defaults to off. Use it only with a compatible receiver and a verified firmware profile. The switch shows `Armed (On)`, `Active Now` or `Load Failed`. Leave it off for Sonos and disable it before playing uncompressed 192 kHz PCM music. An incorrect setting can cause static.

The **Reconnect** control refreshes all connected HDMI inputs except the eARC port. The picture briefly drops. If the control is unavailable, reconnect the source cable manually.

`Auto-Fix LG Sound Settings` applies the four TV settings above.

`Refresh Status` re-reads everything. The screen also polls every 5 seconds on its own.

The chip in the top right shows `Active & Ready`, `Standby: <reason>` or `Off (Stock TV Behavior)`. Below that there is a card per HDMI port: whether it's the eARC port, whether it's unlocked, and what signal is on it.

## CLI

```sh
sh install.sh                 # install, unlock, enable on boot
sh install.sh --status        # status, read-only
sh install.sh --json-status   # same as JSON, read-only
sh install.sh --fix-settings  # Sound Out / eARC / Pass Through / Bitstream
sh install.sh --pulse-hpd     # re-trigger the HDMI handshake on connected inputs
sh install.sh --avr-fix-on    # only on kernels with a bundled helper module
sh install.sh --avr-fix-off
sh install.sh --export-kernel-info  # kernel profile for porting the AVR module
sh install.sh --disable       # stock EDID now, stays installed
sh install.sh --uninstall     # stock EDID, remove everything
```

After install the same flags work on `/var/lib/earc-192k/earc_192k.js` directly (`node earc_192k.js --status`).

`--status` prints something like this:

```
LG eARC 192 kHz Unlocker v1.0.9
  Enabled: True | Watcher: True | Boot Hook: True | AVR Fix: False
  eARC Port: HDMI 2 (eARC) | LG Settings OK: True
  HDMI 1: 8ch 192 kHz UNLOCKED (format=bitstream) [3840x2160@60Hz DV]
  HDMI 2: eARC Soundbar Out (untouched) (format=bitstream)
  HDMI 3: 8ch 192 kHz UNLOCKED (format=bitstream)
  HDMI 4: 8ch 192 kHz UNLOCKED (format=bitstream)
```

## How it works

For each input the payload reads the EDID from `portN/edid_file_rw` under the driver's procfs directory (`/proc/lg/hdmi20` on most sets) and checks the header and every block checksum. If anything is off it leaves that port alone.

The app updates the audio capabilities reported by each eligible HDMI input, verifies the result and requests a new HDMI handshake where supported. Video modes, HDR and VRR stay unchanged.

The patch is only applied while all of this is true, and it is reverted when any of it stops being true:

- the main switch is on
- the TV reports an active eARC link (not ARC, not TV speakers, not Bluetooth). Besides the arccontroller service the payload also accepts `EArcOnOff=On` in `/proc/lgtv-driver/audio/sndout`, because older firmware (webOS 22: C2, and C3 / G3 builds on the same platform) can report a live eARC link as plain ARC
- Sound Out, eARC Support and Pass Through are set as in the tables above (read from the whole `sound` settings category as well as by key, since older firmware doesn't answer the keyed query for all of them)
- the input is not the eARC port
- HDMI Input Audio Format for that input is not PCM
- the input already advertises compressed audio, or the eARC sink reports multichannel support

A watcher daemon keeps an eye on the EDIDs and on the driver's eARC and HDMI 5V/sync state in procfs, without going through the Luna bus for every check. So if you switch to headphones or TV speakers the inputs go back to stock, and they are unlocked again when eARC comes back. After a QuickStart+ standby wake that takes about 2 to 3 seconds. After a cold boot Homebrew Channel runs the boot hook, which unlocks the eligible ports and starts the watcher, so you don't have to open the app again. The eARC port number is asked from the TV instead of assumed, and each port's HDMI number is taken from the physical address in its own EDID, which is why it works on both 3-port and 4-port sets and whichever port carries eARC.

Files on the TV:

| Path | What |
| --- | --- |
| `/var/lib/earc-192k/earc_192k.js` | installed copy of the payload |
| `/var/lib/earc-192k/config.json` | the two switches, cached eARC port |
| `/var/lib/earc-192k/boot.sh` | boot script |
| `/var/lib/webosbrew/init.d/99-earc-192k` | symlink to `boot.sh`, picked up by Homebrew Channel at boot |
| `/run/earc-192k/` | locks, watcher PID, ownership ledger. Gone after a reboot |

## What it won't do

Before each write the payload stores the SHA-256 of the EDID it is about to produce together with the exact three bytes it replaced. It only ever reverts an EDID whose hash matches that record. If the TV regenerates an EDID in the meantime, say because you changed a 4K120, VRR or Dolby Vision setting, the stale record is thrown away and never applied on top of the new EDID.

An input that already advertises 8-channel 192 kHz is skipped and not claimed as ours.

The ledger entry is saved before the EDID write, and every write is verified by reading the port back.

State and runtime directories are created 0700 and must be owned by root. Files are opened with `O_NOFOLLOW`.

The UI can only pass a fixed allow-list of flags to the payload.

Nothing is written to the firmware image. Writes go to the driver's runtime EDID interface and to the app's own files under `/var/lib/earc-192k`.

The optional AV Receiver Fix uses a firmware-specific kernel module. A matching kernel version alone is insufficient. The helper checks the driver before applying changes. If those checks fail, leave the fix disabled and review the firmware profile. On unload, the helper restores saved state only where the stream still matches.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Standby: Waiting for active eARC connection | The sink is on ARC, not eARC, or it is off. eARC Support has to be On and the cable has to be in the TV's eARC port. |
| Standby: LG Pass-Through setting needed | Press Auto-Fix LG Sound Settings. |
| Standby: HDMI Input Audio Format is set to PCM | Same button. It sets every input to Bitstream. |
| Ports say Ready, source still sends PCM | Refresh the HDMI connection and check the source audio settings. |
| "node runtime not found on this TV" | No `node` on `PATH`, in `/usr/bin` or in `/opt/bin`. |
| "Homebrew Channel root service unavailable" or "Enable Root execution" | Enable Root execution in Homebrew Channel settings, reboot the TV. |
| "This LG TV model does not expose /proc HDMI EDID controls" | This firmware has no interface the app can use. |
| AV receiver plays static on TrueHD or DTS-HD | That is what AV Receiver Fix is for. It needs a helper module for your kernel. Bundled for `6.12.44-352`, `5.4.268-329.ptl4tv.5`, `4.4.84-229.kcl4tv.6` and `4.4.84-219.jcl4tvmr.6`. |
| AV Receiver Fix says "Load Failed" | The module matched the kernel name but refused to load. The reason is shown under the switch and in `--json-status` as `avrFixError`. A fingerprint mismatch means the firmware differs from the one the module was built for. |
| AV Receiver Fix says "Kernel N/A" and is greyed out | No helper module for this kernel. `--json-status` shows it under `kernelRelease`. `sh install.sh --export-kernel-info` collects what is needed to port one, see [`kmod/PORTING.md`](kmod/PORTING.md). |
| Stopped working after a firmware update | Open the app once. The main unlock has no kernel dependency. AV Receiver Fix needs a module built for the new kernel. |

For bug reports, attach the output of `sh install.sh --json-status` plus TV model and webOS version.

## Changelog

Full list in [CHANGELOG.md](CHANGELOG.md). 1.0.4, 1.0.6 and 1.0.7 were development builds without a GitHub release.

**1.0.8**

- AV Receiver Fix modules for C3 / G3 (`5.4.268-329.ptl4tv.5`) and C1 (`4.4.84-229.kcl4tv.6`), next to the existing C4 / G4 one.
- AV Receiver Fix can run without the main switch, reports `Armed` / `Active Now` / `Load Failed`, and names Sony receivers.
- Module refuses to load while the eARC transmitter is off, never logs through a hard-coded address after a fingerprint mismatch, and hides `hw_nonpcm` / `hw_rate` until the check has passed.
- EDID is re-committed and the handshake recovered after QuickStart+ and HDMI +5V wake. Phantom HDMI ports on the C1 are filtered out.
- Supported range stated as webOS 5 through 26. 2019 models (C9 / E9 / W9) are reported as unsupported.
- Kernel profile export redacts more.

**1.0.5**

- Payload rewritten in Node.js (`earc_192k.js`). No `python3` or Entware needed for the main unlock. Upgrading over a Python-based install is handled: the old watcher is stopped and replaced.
- More driver layouts: `/proc/lg/hdmi21` and `/proc/lgtv-driver/hdmi*` in addition to `/proc/lg/hdmi20`.
- HDMI handshake refresh is automatic where the TV has Python and falls back to a replug prompt where it doesn't.
- Watcher follows eARC and HDMI signal state through procfs and re-applies within about 2 to 3 seconds of a standby wake.
- AV Receiver Fix module checks 48-byte fingerprints (was 16) and exposes `hw_nonpcm` / `hw_rate` so mid-session resets are caught.
- New `--export-kernel-info` for porting the module to other kernels.
- `install.sh` reports payload errors instead of swallowing them. AV Receiver Fix shows "Kernel N/A" when no module matches.

**1.0.3**

- HDMI handshake is refreshed automatically (HPD pulse) whenever an input is unlocked or reverted, and once when upgrading from 1.0.2 or older. No more replugging the cable.
- Added HDMI reconnection from the app and the `--pulse-hpd` command line option.
- eARC detection falls back to `/proc/lgtv-driver/audio/sndout`, and sound settings are read by full category, so webOS 22 sets (C2 / C3 / G3) no longer show an active eARC link as ARC.

**1.0.2**

- First public release.

## Uninstall

Any of these puts the stock EDID back and removes the boot hook and all installed files:

- delete the app from the home screen. The package's `prerm` hook runs the cleanup. If the TV skips the hook, the watcher or the next boot notices the app is gone and cleans up then.
- `sh install.sh --uninstall`
- `node /var/lib/earc-192k/earc_192k.js --uninstall`

To turn it off but keep it installed, use the main switch or `--disable`.

## Building

`build_ipk.py` only needs Python 3 on your computer. No webOS SDK, no `ares-package`.

```sh
python3 build_ipk.py
```

Output goes to `dist/`:

- `io.earc192k.unlock_<version>_all.ipk`
- `io.earc192k.unlock.manifest.json` with the exact `ipkSize` and `sha256`
- `icon130.png`

Timestamps, owners and member order in the archives are fixed, so the same inputs produce the same SHA-256 on the same Python and zlib. A different zlib can compress differently and give another hash for identical contents. The build aborts if `version` in `app/appinfo.json` and `VERSION` in `app/payload/earc_192k.js` differ.

```
app/
  appinfo.json
  index.html                     TV UI
  icon80.png  icon130.png  splash.png
  payload/
    earc_192k.js                 everything that runs on the TV
    earc_avr_flag_<kernel>.ko    AV Receiver Fix modules (four kernels), built from kmod/
kmod/
  earc_avr_flag.c                module source (GPL-2.0-only)
  targets/<kernel>.h             addresses and fingerprints per kernel build
  build_ko.py                    builds and ABI-checks the .ko with clang
  PORTING.md                     how to add another kernel
  COPYING                        GPL-2.0 text
build_ipk.py                     packager
install.sh                       SSH installer / controller
dist/                            built package and manifest
```

### GX input recovery

GX recovery is specific to the verified firmware and helper for `4.4.84-219.jcl4tvmr.6`. The driver shares controls across HDMI inputs. Stop playback if you hear static. Other input mappings have only been tested with fixtures. Rebuilding the GX target updates the helper checksum and preserves the firmware check.

### Kernel module

Only needed if you change `kmod/` or add a kernel. Requires LLVM `clang`, `llvm-readelf` and `llvm-nm` (`brew install llvm` on macOS, `apt install clang llvm` on Debian/Ubuntu). No LG kernel tree is needed.

```sh
python3 kmod/build_ko.py
python3 build_ipk.py
```

`build_ko.py` compiles `earc_avr_flag.c` once per header in `kmod/targets/`, writes `earc_avr_flag_<uname -r>.ko` into `app/payload/`, and checks the `struct module` size, the init/exit offsets, the vermagic string, and that the only unresolved kernel symbols are `param_set_uint` and `param_get_uint`. [`kmod/PORTING.md`](kmod/PORTING.md) describes how to collect the addresses and fingerprints for another LG kernel.

`sh install.sh --export-kernel-info`, run on the TV, gathers the inputs for that into `/tmp/earc-kernel-profile-<uname -r>.tar.gz`: `uname`, the webOS release files, `nyx-cmd` OS and device info with serials, MAC addresses and device IDs redacted, a filtered slice of `/proc/kallsyms`, and one small stock `.ko` from `/lib/modules` for its `struct module` layout. To read real addresses it sets `/proc/sys/kernel/kptr_restrict` to 0 for the duration of the scan and then restores and verifies the previous value. Nothing is uploaded anywhere. Look at the archive before sharing it: the stock module in it is LG's file, not part of this project.

## No root?

Without root, use the audio formats supported by the TV and connected eARC device. Check the TV manual for model-specific passthrough support.

## License

The app, payload and build scripts are [MIT](LICENSE), (c) 2026 Open eARC Contributors. The kernel module source in `kmod/` is GPL-2.0-only, see [`kmod/COPYING`](kmod/COPYING).

Not affiliated with or endorsed by LG, Apple, Sonos, Dolby or DTS. Trademarks belong to their owners.
