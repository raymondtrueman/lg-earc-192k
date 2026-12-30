#!/usr/bin/env node
'use strict';
/*
 * LG webOS eARC 192 kHz Passthrough Unlocker (earc_192k.js)
 * Universal webOS 4.5 through webOS 26 (C9 / CX / C1 / C2 / C3 / C4 / G4 / G5).
 * Strict Node.js 0.12+ / ES5-compatible syntax — zero external packages, zero python3 required.
 */
var fs = require('fs');
var path = require('path');
var crypto = require('crypto');
var cp = require('child_process');
var os = require('os');
var zlib = require('zlib');

var VERSION = "1.0.9";
var APP_ID = "io.earc192k.unlock";
var STATE_DIR = "/var/lib/earc-192k";
var RUN_PRIMARY = "/run/earc-192k";
var RUN_FALLBACK = "/var/lib/earc-192k/run";
var INIT_HOOK = "/var/lib/webosbrew/init.d/99-earc-192k";
var AVR_MOD_NAME = "earc_avr_flag";

var HDMI_PROC_ROOTS = [
  "/proc/lg/hdmi20",
  "/proc/lg/hdmi21",
  "/proc/lgtv-driver/hdmi20",
  "/proc/lgtv-driver/hdmi21",
  "/proc/lgtv-driver/hdmi"
];

var _FS_CONST = fs.constants || (function () {
  try { return require('constants'); } catch (e) { return {}; }
})();
var O_NOFOLLOW = (typeof _FS_CONST.O_NOFOLLOW === 'number') ? _FS_CONST.O_NOFOLLOW : 0;
var O_WRONLY = (typeof _FS_CONST.O_WRONLY === 'number') ? _FS_CONST.O_WRONLY : 1;
var O_RDWR = (typeof _FS_CONST.O_RDWR === 'number') ? _FS_CONST.O_RDWR : 2;
var O_CREAT = (typeof _FS_CONST.O_CREAT === 'number') ? _FS_CONST.O_CREAT : 64;
var O_EXCL = (typeof _FS_CONST.O_EXCL === 'number') ? _FS_CONST.O_EXCL : 128;
var O_TRUNC = (typeof _FS_CONST.O_TRUNC === 'number') ? _FS_CONST.O_TRUNC : 512;
var X_OK = (typeof _FS_CONST.X_OK === 'number') ? _FS_CONST.X_OK : ((typeof fs.X_OK === 'number') ? fs.X_OK : 1);

function bufAlloc(size) {
  var n = Number(size);
  if (isNaN(n) || n < 0) {
    throw new RangeError("Invalid buffer size");
  }
  n = Math.floor(n);
  if (typeof Buffer.alloc === 'function') {
    return Buffer.alloc(n);
  }
  var b = new Buffer(n);
  if (n > 0) {
    b.fill(0);
  }
  return b;
}

function bufFrom(input, enc) {
  if (typeof Buffer.from === 'function' && (! global.Uint8Array || Buffer.from !== global.Uint8Array.from)) {
    if (typeof input === 'string') {
      return enc ? Buffer.from(input, enc) : Buffer.from(input);
    }
    return Buffer.from(input);
  }
  if (typeof input === 'string') {
    return enc ? new Buffer(input, enc) : new Buffer(input);
  }
  if (Buffer.isBuffer(input)) {
    var copy = new Buffer(input.length);
    if (input.length > 0) {
      input.copy(copy);
    }
    return copy;
  }
  if (input && typeof input.length === 'number') {
    var out = new Buffer(input.length);
    for (var i = 0; i < input.length; i++) {
      out[i] = input[i] & 255;
    }
    return out;
  }
  throw new TypeError("Unsupported buffer input");
}

function bufEquals(a, b) {
  if (!Buffer.isBuffer(a) || !Buffer.isBuffer(b)) return false;
  if (typeof a.equals === 'function') return a.equals(b);
  if (a.length !== b.length) return false;
  for (var i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function existsSyncSafe(p) {
  try {
    fs.lstatSync(p);
    return true;
  } catch (e) {
    return false;
  }
}

function isFileSyncSafe(p) {
  try {
    return fs.statSync(p).isFile();
  } catch (e) {
    return false;
  }
}

function isDirSyncSafe(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch (e) {
    return false;
  }
}

function isExecutableSync(p) {
  if (!p) return false;
  try {
    var st = fs.statSync(p);
    if (!st.isFile()) return false;
    if (typeof fs.accessSync === 'function') {
      fs.accessSync(p, X_OK);
      return true;
    }
    return (st.mode & 73) !== 0;
  } catch (e) {
    return false;
  }
}

function mkdirpSync(dir, mode) {
  if (!dir || dir === '/') return;
  if (existsSyncSafe(dir)) return;
  mkdirpSync(path.dirname(dir), mode);
  try {
    fs.mkdirSync(dir, mode);
  } catch (e) {
    if (!e || e.code !== 'EEXIST') throw e;
  }
}

function rmTreeSync(target) {
  var st;
  try {
    st = fs.lstatSync(target);
  } catch (e) {
    return;
  }
  if (st.isDirectory() && !st.isSymbolicLink()) {
    var entries = [];
    try { entries = fs.readdirSync(target); } catch (e) { entries = []; }
    for (var i = 0; i < entries.length; i++) {
      rmTreeSync(path.join(target, entries[i]));
    }
    try { fs.rmdirSync(target); } catch (e) {}
  } else {
    try { fs.unlinkSync(target); } catch (e) {}
  }
}

function monoMs() {
  var hr = process.hrtime();
  return hr[0] * 1000 + Math.floor(hr[1] / 1e6);
}

function readProcUptimeSec() {
  try {
    var raw = fs.readFileSync("/proc/uptime", 'utf8');
    var v = parseFloat(raw.trim().split(/\s+/)[0]);
    if (!isNaN(v) && v >= 0) return v;
  } catch (e) {}
  try {
    var up = os.uptime();
    if (typeof up === 'number' && !isNaN(up) && up >= 0) return up;
  } catch (e2) {}
  return 0;
}

function sleepMsSync(ms) {
  var secs = Math.max(0.01, ms / 1000.0).toFixed(3);
  try {
    cp.execFileSync('/bin/sleep', [secs], { stdio: 'ignore' });
    return;
  } catch (e) {}
  // BusyBox / fallback sleep if fractional seconds unsupported
  var end = monoMs() + ms;
  while (monoMs() < end) {
    // bounded fallback
  }
}

function ensureSecureDir(dirPath) {
  var parent = path.dirname(dirPath);
  if (parent && !existsSyncSafe(parent)) {
    try { mkdirpSync(parent, 493); } catch (e) {}
  }
  if (!existsSyncSafe(dirPath)) {
    fs.mkdirSync(dirPath, 448);
  }
  var st = fs.lstatSync(dirPath);
  if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== 0) {
    throw new Error("Insecure runtime directory: " + dirPath);
  }
  if ((st.mode & 511) !== 448) {
    fs.chmodSync(dirPath, 448);
  }
  return dirPath;
}

function getRunDir() {
  var candidates = [RUN_PRIMARY, RUN_FALLBACK];
  for (var i = 0; i < candidates.length; i++) {
    try {
      return ensureSecureDir(candidates[i]);
    } catch (e) {}
  }
  throw new Error("Unable to establish root-owned runtime directory");
}

function writeNewFileExclusiveSync(filePath, buf, mode) {
  var targetMode = mode || 384;
  var fd = fs.openSync(filePath, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, targetMode);
  try {
    var offset = 0;
    while (offset < buf.length) {
      var n = fs.writeSync(fd, buf, offset, buf.length - offset);
      if (n <= 0) break;
      offset += n;
    }
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function atomicWriteBytes(filePath, buf, mode) {
  var targetMode = mode || 384;
  var tmp = filePath + ".tmp." + process.pid;
  try { fs.unlinkSync(tmp); } catch (e0) {}
  writeNewFileExclusiveSync(tmp, buf, targetMode);
  try {
    fs.chmodSync(tmp, targetMode);
    fs.renameSync(tmp, filePath);
  } catch (e1) {
    try { fs.unlinkSync(tmp); } catch (e2) {}
    throw e1;
  }
}

function atomicWriteJson(filePath, obj) {
  var keys = Object.keys(obj).sort();
  var sorted = {};
  for (var i = 0; i < keys.length; i++) {
    sorted[keys[i]] = obj[keys[i]];
  }
  var raw = bufFrom(JSON.stringify(sorted, null, 2) + "\n", 'utf8');
  atomicWriteBytes(filePath, raw, 384);
}

function readJson(filePath, defaultVal) {
  try {
    var st = fs.lstatSync(filePath);
    if (!st.isFile() || st.isSymbolicLink() || st.uid !== 0) {
      return defaultVal;
    }
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (e) {
    return defaultVal;
  }
}

function procStarttime(pid) {
  try {
    var raw = fs.readFileSync("/proc/" + pid + "/stat", 'utf8');
    var idx = raw.lastIndexOf(')');
    if (idx < 0) return null;
    var parts = raw.slice(idx + 1).trim().split(/\s+/);
    return parts.length > 19 ? parts[19] : null;
  } catch (e) {
    return null;
  }
}

function isLockHolderAlive(lockPath) {
  try {
    var st = fs.lstatSync(lockPath);
    var myUid = (typeof process.getuid === 'function') ? process.getuid() : 0;
    if (!st.isFile() || st.isSymbolicLink() || (st.uid !== 0 && st.uid !== myUid)) {
      return false;
    }
    var txt = fs.readFileSync(lockPath, 'utf8').trim();
    if (!txt) return false;
    var parts = txt.split(/\s+/);
    if (parts.length < 2) {
      return false;
    }
    var pid = parseInt(parts[0], 10);
    var expectedStart = parts[1];
    if (!pid || pid <= 1) return false;
    if (parts.length >= 3) {
      var lockUp = parseFloat(parts[2]);
      var curUp = readProcUptimeSec();
      if (!isNaN(lockUp) && curUp > 0 && lockUp > (curUp + 5.0)) {
        return false;
      }
    }
    var actualStart = procStarttime(pid);
    if (actualStart !== null && expectedStart !== "0") {
      return actualStart === expectedStart;
    }
    if (existsSyncSafe("/proc/self/stat") && actualStart === null) {
      return false;
    }
    // Non-/proc fallback (e.g. unit tests)
    try {
      process.kill(pid, 0);
      return true;
    } catch (ke) {
      return Boolean(ke && ke.code === 'EPERM');
    }
  } catch (e) {
    return false;
  }
}

var _REAP_FIRST_SEEN = {};

function writeLockTokenViaLink(targetPath, tokenBuf) {
  var tmp = targetPath + ".tmp." + process.pid;
  try { fs.unlinkSync(tmp); } catch (e0) {}
  writeNewFileExclusiveSync(tmp, tokenBuf, 384);
  try {
    fs.linkSync(tmp, targetPath);
  } finally {
    try { fs.unlinkSync(tmp); } catch (e1) {}
  }
}

function reclaimStaleLock(lockPath, observedIno) {
  var reapPath = lockPath + ".reap";
  var curUp = readProcUptimeSec();
  var myStart = procStarttime(process.pid) || "0";
  var reapTok = bufFrom(process.pid + " " + myStart + " " + curUp.toFixed(2) + "\n", 'ascii');
  try {
    writeLockTokenViaLink(reapPath, reapTok);
  } catch (e) {
    // Another contender is actively reaping (or reap lock itself is stale >10s)
    try {
      var raw = fs.readFileSync(reapPath, 'utf8').trim();
      var parts = raw ? raw.split(/\s+/) : [];
      if (parts.length >= 3) {
        var rUp = parseFloat(parts[2]);
        if (!isLockHolderAlive(reapPath) || (!isNaN(rUp) && curUp > 0 && ((curUp - rUp) > 10.0 || rUp > (curUp + 5.0)))) {
          fs.unlinkSync(reapPath);
          delete _REAP_FIRST_SEEN[reapPath];
        }
      } else {
        if (!_REAP_FIRST_SEEN[reapPath]) {
          _REAP_FIRST_SEEN[reapPath] = monoMs();
        } else if ((monoMs() - _REAP_FIRST_SEEN[reapPath]) > 10000) {
          fs.unlinkSync(reapPath);
          delete _REAP_FIRST_SEEN[reapPath];
        }
      }
    } catch (re) {}
    return;
  }
  delete _REAP_FIRST_SEEN[reapPath];
  try {
    var curSt = fs.lstatSync(lockPath);
    if (curSt.ino === observedIno && !isLockHolderAlive(lockPath)) {
      fs.unlinkSync(lockPath);
    }
  } catch (e2) {
  } finally {
    try { fs.unlinkSync(reapPath); } catch (ue) {}
  }
}

function acquireLockFile(lockPath, timeoutMs) {
  var waitMs = (typeof timeoutMs === 'number' && !isNaN(timeoutMs) && timeoutMs >= 0) ? timeoutMs : 15000;
  var deadline = monoMs() + waitMs;
  var myStart = procStarttime(process.pid) || "0";
  while (true) {
    var token = bufFrom(process.pid + " " + myStart + " " + readProcUptimeSec().toFixed(2) + "\n", 'ascii');
    try {
      writeLockTokenViaLink(lockPath, token);
      return lockPath;
    } catch (e) {
      if (!e || e.code !== 'EEXIST') throw e;
      var st = null;
      try { st = fs.lstatSync(lockPath); } catch (se) { st = null; }
      if (st && !isLockHolderAlive(lockPath)) {
        reclaimStaleLock(lockPath, st.ino);
      }
      if (monoMs() >= deadline) {
        throw new Error("Timed out waiting for lock: " + lockPath);
      }
      sleepMsSync(50);
    }
  }
}

function releaseLockFile(lockPath) {
  if (!lockPath) return;
  try {
    var parts = fs.readFileSync(lockPath, 'utf8').trim().split(/\s+/);
    if (parts.length >= 1 && parseInt(parts[0], 10) === process.pid) {
      fs.unlinkSync(lockPath);
    }
  } catch (e) {}
}

function withTxLock(fn) {
  var rdir = getRunDir();
  var lockPath = acquireLockFile(path.join(rdir, "sync.lock"), 15000);
  try {
    return fn();
  } finally {
    releaseLockFile(lockPath);
  }
}

function loadConfig() {
  var cfg = readJson(path.join(STATE_DIR, "config.json"), {});
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) {
    cfg = {};
  }
  return {
    enabled: cfg.enabled === undefined ? true : Boolean(cfg.enabled),
    avrFixEnabled: Boolean(cfg.avrFixEnabled),
    cachedArcPort: cfg.cachedArcPort === undefined ? null : cfg.cachedArcPort,
    appOrigin: cfg.appOrigin || ""
  };
}

function saveConfig(cfg) {
  ensureSecureDir(STATE_DIR);
  atomicWriteJson(path.join(STATE_DIR, "config.json"), cfg);
}

function loadLedger() {
  var rdir = getRunDir();
  var data = readJson(path.join(rdir, "ledger.json"), {});
  return (data && typeof data === 'object' && !Array.isArray(data)) ? data : {};
}

function saveLedger(ledger) {
  var rdir = getRunDir();
  atomicWriteJson(path.join(rdir, "ledger.json"), ledger);
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function md5Hex(buf) {
  return crypto.createHash('md5').update(buf).digest('hex');
}

function lunaCall(uri, payload, timeoutMs) {
  try {
    var out = cp.execFileSync(
      "/usr/bin/luna-send",
      ["-n", "1", uri, JSON.stringify(payload || {})],
      {
        encoding: 'utf8',
        timeout: timeoutMs || 2500,
        stdio: ['ignore', 'pipe', 'ignore']
      }
    );
    var lines = String(out || "").trim().split(/\r?\n/);
    for (var i = lines.length - 1; i >= 0; i--) {
      var line = lines[i].trim();
      if (line.charAt(0) === '{' && line.charAt(line.length - 1) === '}') {
        return JSON.parse(line);
      }
    }
  } catch (e) {}
  return {};
}

function parseArcPortInt(val) {
  if (typeof val === 'boolean' || val === null || val === undefined) return null;
  if (typeof val === 'number' && Math.floor(val) === val && val >= 1 && val <= 8) return val;
  if (typeof val === 'string' && /^\s*\d+\s*$/.test(val)) {
    var n = parseInt(val.trim(), 10);
    if (n >= 1 && n <= 8) return n;
  }
  return null;
}

function readDriverEarcOn() {
  try {
    var txt = fs.readFileSync("/proc/lgtv-driver/audio/sndout", 'utf8').slice(0, 4096).replace(/ /g, '');
    if (txt.indexOf("EArcOnOff=") === -1) return null;
    return txt.indexOf("EArcOnOff=On") !== -1;
  } catch (e) {
    return null;
  }
}

function isEarcLinkActive(topo) {
  return String(topo.activation || "").toLowerCase() === "earc" || Boolean(topo.driverEarcOn);
}

var SETTINGS_URIS_GET = [
  "luna://com.webos.service.settings/getSystemSettings",
  "luna://com.webos.settingsservice/getSystemSettings"
];
var SETTINGS_URIS_SET = [
  "luna://com.webos.service.settings/setSystemSettings",
  "luna://com.webos.settingsservice/setSystemSettings"
];

function lunaGetSettings(payload) {
  for (var i = 0; i < SETTINGS_URIS_GET.length; i++) {
    var resp = lunaCall(SETTINGS_URIS_GET[i], payload);
    if (resp && resp.settings && typeof resp.settings === 'object' && !Array.isArray(resp.settings)) {
      if (Object.keys(resp.settings).length > 0 || resp.returnValue === true) {
        return resp.settings;
      }
    }
  }
  return {};
}

function lunaSetSettings(payload) {
  for (var i = 0; i < SETTINGS_URIS_SET.length; i++) {
    var resp = lunaCall(SETTINGS_URIS_SET[i], payload);
    if (resp && resp.returnValue === true) {
      return resp;
    }
  }
  return {};
}

function getEarcTopology(cfg, persistCache, steadyGx) {
  var edidInfo = lunaCall("luna://com.webos.service.arccontroller/getARCEDIDInfo", {});
  var arcState = steadyGx && gxRedundantArcState(cfg, edidInfo) ? {} :
    lunaCall("luna://com.webos.service.arccontroller/getARCState", {});
  var sndCat = lunaGetSettings({ category: "sound" });
  var sndNamed = lunaGetSettings({
    category: "sound",
    keys: ["soundOutput", "soundOutputDigital", "eArcSupport"]
  });

  var snd = {};
  var k;
  if (sndCat && typeof sndCat === 'object') {
    for (k in sndCat) { if (Object.prototype.hasOwnProperty.call(sndCat, k)) snd[k] = sndCat[k]; }
  }
  if (sndNamed && typeof sndNamed === 'object') {
    for (k in sndNamed) { if (Object.prototype.hasOwnProperty.call(sndNamed, k)) snd[k] = sndNamed[k]; }
  }
  if (snd.eArcSupport === undefined && snd.eARCSupport === undefined) {
    var sndUpper = lunaGetSettings({
      category: "sound",
      keys: ["soundOutput", "soundOutputDigital", "eARCSupport"]
    });
    if (sndUpper && typeof sndUpper === 'object') {
      for (k in sndUpper) { if (Object.prototype.hasOwnProperty.call(sndUpper, k)) snd[k] = sndUpper[k]; }
    }
  }
  if (snd.soundOutput === undefined || snd.soundOutputDigital === undefined) {
    var sndBase = lunaGetSettings({
      category: "sound",
      keys: ["soundOutput", "soundOutputDigital"]
    });
    if (sndBase && typeof sndBase === 'object') {
      for (k in sndBase) { if (Object.prototype.hasOwnProperty.call(sndBase, k)) snd[k] = sndBase[k]; }
    }
  }

  var optSettings = lunaGetSettings({ category: "option", keys: ["hdmiInputAudioFormat"] });
  var hdmiFmt = (optSettings && optSettings.hdmiInputAudioFormat) || {};
  if (!hdmiFmt || typeof hdmiFmt !== 'object' || Array.isArray(hdmiFmt)) {
    hdmiFmt = {};
  }

  var arcPort = parseArcPortInt(edidInfo.arcHDMIPort);
  if (arcPort === null) {
    arcPort = parseArcPortInt(arcState.arcHDMIPort);
  }
  if (arcPort !== null && cfg.cachedArcPort !== arcPort) {
    cfg.cachedArcPort = arcPort;
    if (persistCache) {
      try {
        var fresh = loadConfig();
        fresh.cachedArcPort = arcPort;
        saveConfig(fresh);
      } catch (e) {}
    }
  } else if (arcPort === null) {
    arcPort = parseArcPortInt(cfg.cachedArcPort);
  }

  var activation = String(arcState.arcActivation || "").trim();
  var driverEarc = (readDriverEarcOn() === true);
  if (driverEarc && activation.toLowerCase() !== "earc") {
    activation = "eARC";
  }

  var caps = arcState.earcCapability;
  var adv = arcState.advancedEarcCapability;
  var sinkMultich = false;
  var multichSet = {
    AC3: 1, DD: 1, EAC3: 1, "DD+": 1, TRUEHD: 1,
    MAT: 1, MAT2PCM: 1, DTS: 1, DTSHD: 1, DTSHD_MA: 1
  };
  var i;
  if (Array.isArray(caps)) {
    for (i = 0; i < caps.length; i++) {
      if (multichSet[String(caps[i]).toUpperCase()]) sinkMultich = true;
    }
  }
  if (Array.isArray(adv)) {
    for (i = 0; i < adv.length; i++) {
      var item = adv[i];
      if (item && typeof item === 'object' && Number(item.maxChannelNumber || 0) > 2) {
        sinkMultich = true;
      }
    }
  }

  return {
    arcPort: arcPort,
    topologyReady: arcPort !== null,
    activation: activation,
    driverEarcOn: driverEarc,
    snd: snd,
    hdmiFmt: hdmiFmt,
    sinkMultichannel: sinkMultich
  };
}

var _CACHED_ACTIVE_LINKS = {};

function readActivatedHdmiLinkCount(baseDir) {
  if (Object.prototype.hasOwnProperty.call(_CACHED_ACTIVE_LINKS, baseDir)) {
    return _CACHED_ACTIVE_LINKS[baseDir];
  }
  var count = 0;
  try {
    var txt = fs.readFileSync(path.join(baseDir, "devctrl", "video"), 'utf8').slice(0, 8192);
    var m = /NUMBER_OF_ACTIVATED_LINK\s*\]\s*=>\s*\[\s*(?:0x)?([0-9a-fA-F]+)\s*\]/i.exec(txt);
    if (m) {
      var n = parseInt(m[1], 16);
      if (!isNaN(n) && n >= 1 && n <= 8) count = n;
    }
  } catch (e) {}
  if (count > 0) {
    _CACHED_ACTIVE_LINKS[baseDir] = count;
  }
  return count;
}

function discoverPortsDetailed() {
  var raw = [];
  var seen = {};
  var r, i;
  for (r = 0; r < HDMI_PROC_ROOTS.length; r++) {
    var base = HDMI_PROC_ROOTS[r];
    var entries = [];
    try {
      entries = fs.readdirSync(base);
    } catch (e) {
      continue;
    }
    var activeLinks = readActivatedHdmiLinkCount(base);
    for (i = 0; i < entries.length; i++) {
      var m = /^port(\d+)$/.exec(entries[i]);
      if (!m) continue;
      var idx = parseInt(m[1], 10);
      if (Object.prototype.hasOwnProperty.call(seen, idx)) continue;
      var rwPath = path.join(base, entries[i], "edid_file_rw");
      if (existsSyncSafe(rwPath)) {
        seen[idx] = true;
        raw.push([idx, rwPath, activeLinks]);
      }
    }
  }
  raw.sort(function (a, b) { return a[0] - b[0]; });
  var out = [];
  var phantoms = {};
  var seenPhys = {};
  var metaByIndex = {};
  for (i = 0; i < raw.length; i++) {
    var idx2 = raw[i][0];
    var rw2 = raw[i][1];
    var act2 = raw[i][2];
    var phys = null;
    var meta2 = null;
    try {
      var edid = parseEdidText(fs.readFileSync(rw2));
      if (edid) {
        meta2 = inspectEdidCta(edid);
        phys = meta2.physPort;
      }
    } catch (e2) {}
    var matchesSlot = (phys !== null && phys === (idx2 + 1));
    var overLinkLimit = (act2 >= 3 && idx2 >= act2 && (idx2 >= 4 || !matchesSlot));
    var dupPhantom = (phys !== null && Object.prototype.hasOwnProperty.call(seenPhys, phys) && !matchesSlot);
    if (overLinkLimit || dupPhantom) {
      phantoms["port" + idx2] = true;
      continue;
    }
    if (phys !== null) {
      seenPhys[phys] = true;
    }
    if (meta2) {
      metaByIndex[idx2] = meta2;
    }
    out.push([idx2, rw2]);
  }
  return { ports: out, phantoms: phantoms, metaByIndex: metaByIndex };
}

function discoverPorts() {
  return discoverPortsDetailed().ports;
}

function getDeclaredEdidBlocks(edid) {
  var maxBlocks = edid.length >> 7;
  var extCount = edid[0x7e];
  // Support HDMI 2.1 HF-EEODB (Extended Tag 7, code 0x78 at start of Block 1)
  if (maxBlocks >= 2 && edid[128] === 0x02) {
    var dtdOff = edid[130];
    if (dtdOff >= 7 && dtdOff <= 127) {
      var hdr = edid[132];
      var tag = (hdr >> 5) & 0x07;
      var blen = hdr & 0x1f;
      if (tag === 7 && blen >= 2 && (132 + 1 + blen) <= (128 + dtdOff) && edid[133] === 0x78) {
        if (edid[134] > extCount) {
          extCount = edid[134];
        }
      }
    }
  }
  return Math.min(maxBlocks, 1 + extCount);
}

function parseEdidText(rawBuf) {
  var txt = Buffer.isBuffer(rawBuf) ? rawBuf.toString('ascii') : String(rawBuf || "");
  var tokens = txt.trim().split(/\s+/).filter(Boolean);
  if (tokens.length < 256 || tokens.length > 512 || (tokens.length % 128) !== 0) return null;
  var edid = bufAlloc(tokens.length);
  for (var i = 0; i < tokens.length; i++) {
    if (!/^(?:0x)?[0-9a-fA-F]{1,2}$/.test(tokens[i])) return null;
    var v = parseInt(tokens[i], 16);
    if (isNaN(v) || v < 0 || v > 255) return null;
    edid[i] = v;
  }
  var hdr = [0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x00];
  for (var h = 0; h < 8; h++) {
    if (edid[h] !== hdr[h]) return null;
  }
  var declaredBlocks = getDeclaredEdidBlocks(edid);
  if (declaredBlocks < 2) return null;
  for (var blk = 0; blk < declaredBlocks; blk++) {
    var base = blk * 128;
    var sum = 0;
    for (var j = 0; j < 128; j++) sum += edid[base + j];
    if ((sum & 0xff) !== 0) return null;
  }
  return edid;
}

function pad2Hex(b) {
  return (b < 16 ? "0" : "") + b.toString(16);
}

function formatEdidText(edid) {
  var rows = edid.length >> 4;
  var lines = [];
  for (var r = 0; r < rows; r++) {
    var parts = [];
    for (var c = 0; c < 16; c++) {
      parts.push("0x" + pad2Hex(edid[r * 16 + c]));
    }
    lines.push(parts.join(" ") + "\n");
  }
  return bufFrom(lines.join(""), 'ascii');
}

function inspectEdidCta(edid) {
  var declaredBlocks = getDeclaredEdidBlocks(edid);
  var lpcmSads = []; // [blk, offset, chCount, rateMask, depthMask]
  var hasCompressed = false;
  var physPort = null;

  for (var blk = 1; blk < declaredBlocks; blk++) {
    var base = blk * 128;
    if (edid[base] !== 0x02) continue;
    var dtdOff = edid[base + 2];
    if (dtdOff < 4 || dtdOff > 127) continue;
    var pos = base + 4;
    var end = base + dtdOff;
    while (pos < end) {
      var tag = (edid[pos] >> 5) & 0x07;
      var blen = edid[pos] & 0x1f;
      if (pos + 1 + blen > end) break;
      if (tag === 1) { // Audio Data Block
        for (var s = pos + 1; s < pos + 1 + blen - 2; s += 3) {
          var fmtCode = (edid[s] >> 3) & 0x0f;
          if (fmtCode === 1) {
            var ch = (edid[s] & 0x07) + 1;
            lpcmSads.push([blk, s, ch, edid[s + 1], edid[s + 2]]);
          } else if (fmtCode === 2 || fmtCode === 7 || fmtCode === 10 || fmtCode === 11 || fmtCode === 12) {
            hasCompressed = true;
          }
        }
      } else if (tag === 3 && blen >= 5) { // Vendor-Specific Data Block (HDMI Licensing LLC 00-0C-03)
        if (edid[pos + 1] === 0x03 && edid[pos + 2] === 0x0c && edid[pos + 3] === 0x00) {
          var aNibble = (edid[pos + 4] >> 4) & 0x0f;
          if (aNibble >= 1 && aNibble <= 8) {
            physPort = aNibble;
          }
        }
      }
      pos += 1 + blen;
    }
  }

  var unlocked192k = false;
  for (var i = 0; i < lpcmSads.length; i++) {
    if (lpcmSads[i][2] >= 8 && (lpcmSads[i][3] & 0x40) !== 0) {
      unlocked192k = true;
      break;
    }
  }
  return {
    lpcmSads: lpcmSads,
    hasBitstreamSads: hasCompressed,
    unlocked192k: unlocked192k,
    physPort: physPort
  };
}

function recomputeBlockChecksum(edid, blkIdx) {
  var base = blkIdx * 128;
  var sum = 0;
  for (var i = 0; i < 127; i++) sum += edid[base + i];
  edid[base + 127] = (256 - (sum & 0xff)) & 0xff;
}

function writeEdidAtomic(procPath, payloadBuf) {
  var fd = fs.openSync(procPath, O_WRONLY);
  try {
    var written = fs.writeSync(fd, payloadBuf, 0, payloadBuf.length);
    return written === payloadBuf.length;
  } finally {
    fs.closeSync(fd);
  }
}

function isTruthyEarcVal(ev) {
  if (typeof ev === 'string') {
    var s = ev.toLowerCase();
    return s === "on" || s === "true" || s === "1" || s === "enable" || s === "enabled";
  }
  return ev === true || ev === 1;
}

function earcSettingsValid(topo) {
  if (!topo || typeof topo !== 'object') return false;
  var snd = topo.snd || {};
  var hasLower = Object.prototype.hasOwnProperty.call(snd, 'eArcSupport') && snd.eArcSupport !== undefined && snd.eArcSupport !== null && snd.eArcSupport !== "";
  var hasUpper = Object.prototype.hasOwnProperty.call(snd, 'eARCSupport') && snd.eARCSupport !== undefined && snd.eARCSupport !== null && snd.eARCSupport !== "";
  var earcOn = false;
  if (hasLower || hasUpper) {
    earcOn = (hasLower && isTruthyEarcVal(snd.eArcSupport)) ||
             (hasUpper && isTruthyEarcVal(snd.eARCSupport));
  } else if (isEarcLinkActive(topo)) {
    earcOn = true;
  }
  return snd.soundOutput === "external_arc" && earcOn && snd.soundOutputDigital === "passThrough";
}

function computeEdidUnlockPatch(edid, lpcmSads) {
  var patched = bufFrom(edid);
  var edits = [];
  var touchedBlocks = {};
  var bestSad = lpcmSads[0];
  var i;
  for (i = 1; i < lpcmSads.length; i++) {
    if (lpcmSads[i][2] > bestSad[2]) bestSad = lpcmSads[i];
  }
  for (i = 0; i < lpcmSads.length; i++) {
    var blk = lpcmSads[i][0];
    var off = lpcmSads[i][1];
    var rates = lpcmSads[i][3];
    var depths = lpcmSads[i][4];
    var o0 = patched[off];
    var o1 = patched[off + 1];
    var o2 = patched[off + 2];
    var newB0 = (off === bestSad[1]) ? 0x0f : o0;
    var newB1 = rates | 0x7f;
    var newB2 = depths | 0x07;
    if (newB0 !== o0 || newB1 !== o1 || newB2 !== o2) {
      edits.push([off, pad2Hex(o0) + pad2Hex(o1) + pad2Hex(o2)]);
      patched[off] = newB0;
      patched[off + 1] = newB1;
      patched[off + 2] = newB2;
      touchedBlocks[blk] = true;
    }
  }
  var bkeys = Object.keys(touchedBlocks);
  for (i = 0; i < bkeys.length; i++) {
    recomputeBlockChecksum(patched, parseInt(bkeys[i], 10));
  }
  return { patched: patched, edits: edits };
}

/* Optional HPD ioctl helper: uses stock python3/python when available (webOS 22-26),
 * and degrades gracefully on older webOS 4.5-6 TVs without Python (user unplugs HDMI 3s). */
var _CACHED_PY_BIN = undefined;
var _CACHED_HPD_V4L2 = null;
var _LAST_HPD_PROBE_FAIL_MS = -10000;

function findPythonBin() {
  if (_CACHED_PY_BIN !== undefined) return _CACHED_PY_BIN;
  var candidates = ["/usr/bin/python3", "/opt/bin/python3", "/usr/bin/python", "/opt/bin/python"];
  for (var i = 0; i < candidates.length; i++) {
    if (isExecutableSync(candidates[i])) {
      _CACHED_PY_BIN = candidates[i];
      return _CACHED_PY_BIN;
    }
  }
  _CACHED_PY_BIN = null;
  return null;
}

var PY_V4L2_HELPER = [
  "import ctypes,fcntl,glob,os,stat,struct,sys",
  "CID=0x00985909",
  "def ioc_call(fd,is_set,which,port,cmd):",
  " p=ctypes.create_string_buffer(struct.pack('<ii',int(port),int(cmd)),8)",
  " ec=ctypes.create_string_buffer(struct.pack('<IIIQ',CID,8,0,ctypes.addressof(p)),20)",
  " ca=ctypes.addressof(ec);ps=ctypes.sizeof(ctypes.c_void_p);nr=72 if is_set else 71",
  " if ps==8: b=bytearray(struct.pack('<IIIiIIQ',which,1,0,0,0,0,ca));req=(3<<30)|(32<<16)|(ord('V')<<8)|nr",
  " else: b=bytearray(struct.pack('<IIIiII',which,1,0,0,0,ca&0xFFFFFFFF));req=(3<<30)|(24<<16)|(ord('V')<<8)|nr",
  " fcntl.ioctl(fd,req,b,True)",
  "if sys.argv[1]=='probe':",
  " pref=[]",
  " for np in sorted(glob.glob('/sys/class/video4linux/video*/name')):",
  "  dp='/dev/'+os.path.basename(os.path.dirname(np))",
  "  try:",
  "   if not stat.S_ISCHR(os.lstat(dp).st_mode): continue",
  "   lbl=open(np,'r').read(64).strip().lower()",
  "  except Exception: continue",
  "  if 'earc' in lbl or 'cec' in lbl: continue",
  "  if 'hdmi' in lbl or lbl in ('o18','o20','o20n','e60','o22','o22n','m23','o24','o24n','o26'): pref.append(dp)",
  " for dp in pref:",
  "  fd=None",
  "  try:",
  "   fd=os.open(dp,os.O_RDWR|os.O_NONBLOCK)",
  "   for w in (0,0x00980000):",
  "    try: ioc_call(fd,False,w,1,0);sys.stdout.write('%s %d\\n'%(dp,w));sys.exit(0)",
  "    except Exception: pass",
  "  except Exception: pass",
  "  finally:",
  "   if fd is not None:",
  "    try: os.close(fd)",
  "    except Exception: pass",
  " sys.exit(1)",
  "elif sys.argv[1]=='pulse':",
  " fd=os.open(sys.argv[2],os.O_RDWR|os.O_NONBLOCK)",
  " try: ioc_call(fd,True,int(sys.argv[3]),int(sys.argv[4]),2)",
  " finally: os.close(fd)"
].join("\n");

function discoverHdmiV4l2Hpd() {
  if (_CACHED_HPD_V4L2 !== null && _CACHED_HPD_V4L2[0]) return _CACHED_HPD_V4L2;
  var cachePath = null;
  var curUp = readProcUptimeSec();
  try {
    cachePath = path.join(getRunDir(), "v4l2_hpd.json");
    var cached = readJson(cachePath, null);
    if (cached && typeof cached === 'object' && typeof cached.dev === 'string' && cached.dev.length > 0 && typeof cached.which === 'number') {
      var cUp = (typeof cached.uptime === 'number') ? cached.uptime : -1;
      if (cUp >= 0 && (curUp <= 0 || cUp <= (curUp + 5.0))) {
        _CACHED_HPD_V4L2 = [cached.dev, cached.which];
        return _CACHED_HPD_V4L2;
      }
    }
  } catch (ce) {}
  var py = findPythonBin();
  if (!py) {
    _CACHED_HPD_V4L2 = ["", 0];
    return _CACHED_HPD_V4L2;
  }
  var nowMs = monoMs();
  if (_CACHED_HPD_V4L2 === null && (nowMs - _LAST_HPD_PROBE_FAIL_MS) < 10000) {
    return ["", 0];
  }
  var res = ["", 0];
  try {
    var out = cp.execFileSync(py, ["-c", PY_V4L2_HELPER, "probe"], {
      encoding: 'utf8',
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    var parts = out.split(/\s+/);
    if (parts.length === 2 && parts[0]) {
      res = [parts[0], parseInt(parts[1], 10) || 0];
    }
  } catch (e) {}
  if (res[0]) {
    _CACHED_HPD_V4L2 = res;
    if (cachePath) {
      try {
        atomicWriteJson(cachePath, { dev: res[0], which: res[1], uptime: curUp });
      } catch (we) {}
    }
    return _CACHED_HPD_V4L2;
  }
  _CACHED_HPD_V4L2 = null;
  _LAST_HPD_PROBE_FAIL_MS = monoMs();
  return res;
}

function pulsePortHpd(hdmiPortNum) {
  var portNum = parseInt(hdmiPortNum, 10);
  if (isNaN(portNum) || portNum < 1 || portNum > 8) return false;
  var info = discoverHdmiV4l2Hpd();
  var py = findPythonBin();
  if (!info[0] || !py) return false;
  try {
    cp.execFileSync(py, ["-c", PY_V4L2_HELPER, "pulse", info[0], String(info[1]), String(portNum)], {
      timeout: 2000,
      stdio: 'ignore'
    });
    return true;
  } catch (e) {
    _CACHED_HPD_V4L2 = null;
    _LAST_HPD_PROBE_FAIL_MS = -10000;
    try { fs.unlinkSync(path.join(getRunDir(), "v4l2_hpd.json")); } catch (ue) {}
    return false;
  }
}

function resolvePortStatusPath(portIdx, portDir) {
  if (portDir) {
    var direct = path.join(portDir, "status");
    if (existsSyncSafe(direct)) return direct;
    var nested = path.join(portDir, "port" + portIdx, "status");
    if (existsSyncSafe(nested)) return nested;
  }
  var ports = discoverPorts();
  for (var i = 0; i < ports.length; i++) {
    if (ports[i][0] === portIdx) {
      return path.join(path.dirname(ports[i][1]), "status");
    }
  }
  for (var r = 0; r < HDMI_PROC_ROOTS.length; r++) {
    var cand = path.join(HDMI_PROC_ROOTS[r], "port" + portIdx, "status");
    if (existsSyncSafe(cand)) return cand;
  }
  return "/proc/lg/hdmi20/port" + portIdx + "/status";
}

function readPortVideoStatus(portIdx, portDir) {
  var statusPath = resolvePortStatusPath(portIdx, portDir);
  var info = { connected: false, has5v: false, pin5v: null, resolution: "", dolbyVision: false };
  try {
    var lines = fs.readFileSync(statusPath, 'utf8').split(/\r?\n/).slice(0, 26);
    var head = lines.join("\n");
    if (/is5Vconnected\[1\]|connected:\s*on\b/i.test(head)) {
      info.pin5v = true;
      info.has5v = true;
    } else if (/is5Vconnected\[0\]|connected:\s*off\b/i.test(head)) {
      info.pin5v = false;
    }
    if (/PHY\s+Lock\[1\]/i.test(head)) {
      info.has5v = true;
    }
    var mDv = /Dolby HDR Info\[(\d+)\]/.exec(head);
    if (mDv && parseInt(mDv[1], 10) > 0) {
      info.dolbyVision = true;
    }
    var mSig = /\[Stable Sync Info\][\s\S]*?Sig:\[(\d+)\]\(\d+\)x\[(\d+)\]\(\d+\)@\[(\d+)\]Hz/.exec(head);
    if (mSig && parseInt(mSig[1], 10) > 0) {
      info.connected = true;
      info.has5v = true;
      info.resolution = mSig[1] + "x" + mSig[2] + "@" + mSig[3] + "Hz";
    }
  } catch (e) {}
  return info;
}

function pulseConnectedInputs(topo, cfg, onlyUnlocked, opts) {
  if (!cfg) cfg = loadConfig();
  if (!topo) topo = getEarcTopology(cfg, false);
  opts = opts || {};
  var recommitEdid = Boolean(opts.recommitEdid);
  var onlyPortIndices = opts.onlyPortIndices || null;
  var skipLabels = opts.skipLabels || null;
  var pulsedIdxOut = opts.pulsedIdxOut || null;
  var failedIdxOut = opts.failedIdxOut || null;
  var pulsed = [];
  var ports = discoverPorts();
  var expectPulse = Boolean(findPythonBin());
  var canPulse = expectPulse ? Boolean(discoverHdmiV4l2Hpd()[0]) : false;
  for (var i = 0; i < ports.length; i++) {
    var portIdx = ports[i][0];
    if (onlyPortIndices && !onlyPortIndices[portIdx]) continue;
    var rwPath = ports[i][1];
    var portDir = path.dirname(rwPath);
    var edid = null;
    try { edid = parseEdidText(fs.readFileSync(rwPath)); } catch (e) {}
    if (!edid) continue;
    var meta = inspectEdidCta(edid);
    if (onlyUnlocked && !meta.unlocked192k) continue;
    var hdmiLabel = (meta.physPort !== null) ? meta.physPort : (portIdx + 1);
    if (topo.topologyReady && hdmiLabel === topo.arcPort) continue;
    var labelStr = "HDMI " + hdmiLabel;
    if (skipLabels && skipLabels[labelStr]) continue;
    var vid = readPortVideoStatus(portIdx, portDir);
    if (vid.has5v || vid.connected) {
      var needRecommit = Boolean(recommitEdid && cfg.enabled && topo.topologyReady && meta.unlocked192k);
      var wroteOk = true;
      if (needRecommit) {
        try {
          wroteOk = Boolean(writeEdidAtomic(rwPath, formatEdidText(edid)));
        } catch (we) {
          wroteOk = false;
        }
        if (!wroteOk) {
          if (failedIdxOut) failedIdxOut[portIdx] = true;
          continue;
        }
        if (canPulse) {
          sleepMsSync(100);
        }
      }
      if (canPulse) {
        if (pulsePortHpd(hdmiLabel)) {
          pulsed.push(labelStr);
          if (pulsedIdxOut) pulsedIdxOut[portIdx] = true;
        } else {
          if (failedIdxOut) failedIdxOut[portIdx] = true;
        }
      } else if (expectPulse) {
        if (failedIdxOut) failedIdxOut[portIdx] = true;
      }
    }
  }
  return pulsed;
}

function syncPorts(cfg, topo, pulseHpd) {
  if (pulseHpd === undefined) pulseHpd = true;
  var disc = discoverPortsDetailed();
  var ports = disc.ports;
  var phantoms = disc.phantoms;
  if (!ports.length) return { changed: [], pulsed: [] };
  if (!topo) topo = getEarcTopology(cfg, true);

  var ledger = loadLedger();
  var ledgerKeys = Object.keys(ledger);
  var prunedLedger = false;
  var pi;
  for (pi = 0; pi < ledgerKeys.length; pi++) {
    var lk = ledgerKeys[pi];
    if (Object.prototype.hasOwnProperty.call(phantoms, lk)) {
      delete ledger[lk];
      prunedLedger = true;
    }
  }
  if (prunedLedger) {
    saveLedger(ledger);
  }
  var changedLabels = [];
  var pulsedLabels = [];
  var pulsedIndices = {};
  var earcReady = topo.topologyReady && earcSettingsValid(topo) && isEarcLinkActive(topo);

  for (var i = 0; i < ports.length; i++) {
    var portIdx = ports[i][0];
    var rwPath = ports[i][1];
    var portDir = path.dirname(rwPath);
    var key = "port" + portIdx;
    var raw;
    try { raw = fs.readFileSync(rwPath); } catch (e) { continue; }
    var edid = parseEdidText(raw);
    if (!edid) continue;

    var curHash = sha256Hex(edid);
    var meta = inspectEdidCta(edid);
    var hdmiLabel = (meta.physPort !== null) ? meta.physPort : (portIdx + 1);
    var isEarcPort = topo.topologyReady && (hdmiLabel === topo.arcPort);
    var fmtSetting = String((topo.hdmiFmt && topo.hdmiFmt["hdmi" + hdmiLabel]) || "bitstream").toLowerCase();

    var wantUnlock = (
      Boolean(cfg.enabled) &&
      earcReady &&
      !isEarcPort &&
      fmtSetting !== "pcm" &&
      meta.lpcmSads.length > 0 &&
      (meta.hasBitstreamSads || topo.sinkMultichannel)
    );

    var owned = ledger[key];
    var isOwnedCurrent = Boolean(owned && typeof owned === 'object' && owned.patchedSha256 === curHash);

    if (wantUnlock) {
      if (isOwnedCurrent || meta.unlocked192k) continue;
      var res = computeEdidUnlockPatch(edid, meta.lpcmSads);
      if (!res.edits.length) continue;
      var patchedHash = sha256Hex(res.patched);
      // Persist write-ahead ownership record BEFORE writing EDID to /proc
      ledger[key] = {
        patchedSha256: patchedHash,
        origSha256: curHash,
        edits: res.edits
      };
      saveLedger(ledger);
      var wroteOk = false;
      try { wroteOk = writeEdidAtomic(rwPath, formatEdidText(res.patched)); } catch (e) { wroteOk = false; }
      var rbHash = "";
      try {
        var rb = parseEdidText(fs.readFileSync(rwPath));
        if (rb) rbHash = sha256Hex(rb);
      } catch (e) {}
      if (wroteOk && rbHash === patchedHash) {
        changedLabels.push("HDMI " + hdmiLabel);
        if (pulseHpd) {
          var vid = readPortVideoStatus(portIdx, portDir);
          if ((vid.has5v || vid.connected) && discoverHdmiV4l2Hpd()[0]) {
            sleepMsSync(100);
            if (pulsePortHpd(hdmiLabel)) {
              pulsedLabels.push("HDMI " + hdmiLabel);
              pulsedIndices[portIdx] = true;
            }
          }
        }
      } else if (rbHash === curHash) {
        delete ledger[key];
        saveLedger(ledger);
      }
    } else {
      // Revert ONLY edits demonstrably owned by us on this exact EDID generation
      if (!isOwnedCurrent) {
        if (Object.prototype.hasOwnProperty.call(ledger, key)) {
          delete ledger[key];
          saveLedger(ledger);
        }
        continue;
      }
      var touchedBlocks = {};
      var validRevert = true;
      var edits = Array.isArray(owned.edits) ? owned.edits : [];
      var j;
      for (j = 0; j < edits.length; j++) {
        var pair = edits[j];
        if (!Array.isArray(pair) || pair.length !== 2) {
          validRevert = false;
          break;
        }
        var off = parseInt(pair[0], 10);
        var hexStr = String(pair[1]);
        if (!/^[0-9a-fA-F]{6}$/.test(hexStr)) {
          validRevert = false;
          break;
        }
        var origBytes = bufFrom(hexStr, 'hex');
        if (isNaN(off) || off < 128 || off + 3 > edid.length || origBytes.length !== 3) {
          validRevert = false;
          break;
        }
        edid[off] = origBytes[0];
        edid[off + 1] = origBytes[1];
        edid[off + 2] = origBytes[2];
        touchedBlocks[Math.floor(off / 128)] = true;
      }
      var tbKeys = Object.keys(touchedBlocks);
      if (!validRevert || !tbKeys.length) continue;
      for (j = 0; j < tbKeys.length; j++) {
        recomputeBlockChecksum(edid, parseInt(tbKeys[j], 10));
      }
      var expectedRevHash = sha256Hex(edid);
      var revOk = false;
      try { revOk = writeEdidAtomic(rwPath, formatEdidText(edid)); } catch (e) { revOk = false; }
      var revRbHash = "";
      try {
        var revRb = parseEdidText(fs.readFileSync(rwPath));
        if (revRb) revRbHash = sha256Hex(revRb);
      } catch (e) {}
      if (revOk && revRbHash === expectedRevHash) {
        delete ledger[key];
        saveLedger(ledger);
        changedLabels.push("HDMI " + hdmiLabel);
        if (pulseHpd) {
          var rvid = readPortVideoStatus(portIdx, portDir);
          if ((rvid.has5v || rvid.connected) && discoverHdmiV4l2Hpd()[0]) {
            sleepMsSync(100);
            if (pulsePortHpd(hdmiLabel)) {
              pulsedLabels.push("HDMI " + hdmiLabel);
              pulsedIndices[portIdx] = true;
            }
          }
        }
      }
    }
  }
  return { changed: changedLabels, pulsed: pulsedLabels, pulsedIndices: pulsedIndices };
}

function avrKoPath(scriptDir) {
  var rel = "";
  try { rel = os.release() || ""; } catch (e) { rel = ""; }
  if (!rel) return null;
  var candidate = path.join(scriptDir, "earc_avr_flag_" + rel + ".ko");
  if (isFileSyncSafe(candidate)) return candidate;
  var installed = path.join(STATE_DIR, "earc_avr_flag_" + rel + ".ko");
  if (isFileSyncSafe(installed)) return installed;
  return null;
}

function shouldRunWatcher(cfg, scriptDir) {
  return Boolean(cfg && (cfg.enabled || (cfg.avrFixEnabled && avrKoPath(scriptDir) !== null)));
}

function avrModuleLoaded() {
  try {
    var lines = fs.readFileSync("/proc/modules", 'utf8').split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var first = lines[i].trim().split(/\s+/)[0];
      if (first === AVR_MOD_NAME) return true;
    }
  } catch (e) {}
  return false;
}

function withAvrLock(fn, forceOnTimeout) {
  var lockPath = null;
  try {
    lockPath = acquireLockFile(path.join(getRunDir(), "avr.lock"), 3000);
  } catch (e) {
    if (forceOnTimeout) {
      return fn();
    }
    return;
  }
  try {
    return fn();
  } finally {
    releaseLockFile(lockPath);
  }
}

function unloadAvrModuleUnlocked() {
  if (avrModuleLoaded()) {
    try {
      cp.execFileSync("/sbin/rmmod", [AVR_MOD_NAME], { stdio: 'ignore' });
    } catch (e) {}
  }
}

function unloadAvrModule(forceOnTimeout) {
  withAvrLock(function () {
    unloadAvrModuleUnlocked();
  }, Boolean(forceOnTimeout));
}

function readAvrSysfsParam(name) {
  var p = "/sys/module/" + AVR_MOD_NAME + "/parameters/" + name;
  try {
    return fs.readFileSync(p, 'utf8').trim();
  } catch (e) {
    if (e && e.code === 'ENOENT') return undefined;
    return null;
  }
}

function clearAvrLastError() {
  var cands = [path.join(RUN_PRIMARY, "avr_last_error"), path.join(RUN_FALLBACK, "avr_last_error")];
  for (var i = 0; i < cands.length; i++) {
    try {
      var st = fs.lstatSync(cands[i]);
      if (st.isFile() && !st.isSymbolicLink() && st.uid === 0) {
        fs.unlinkSync(cands[i]);
      }
    } catch (e) {}
  }
}

function writeAvrLastError(errMsg) {
  try {
    var clean = String(errMsg || "").replace(/\s+/g, " ").trim().slice(0, 200) || "insmod failed";
    atomicWriteBytes(path.join(getRunDir(), "avr_last_error"), bufFrom(clean + "\n", 'utf8'), 384);
  } catch (e) {}
}

function readAvrLastError() {
  try {
    var p = path.join(getRunDir(), "avr_last_error");
    var st = fs.lstatSync(p);
    if (!st.isFile() || st.isSymbolicLink() || st.uid !== 0) return "";
    return fs.readFileSync(p, 'utf8').replace(/\s+/g, " ").trim().slice(0, 200);
  } catch (e) {
    return "";
  }
}

function loadAvrModule(ko, ch) {
  try {
    cp.execFileSync("/sbin/insmod", [ko, "channels=" + ch, "rate=192000"], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    });
    clearAvrLastError();
    return { ok: true, error: "" };
  } catch (e) {
    var rawErr = "";
    if (e && e.stderr) {
      rawErr = Buffer.isBuffer(e.stderr) ? e.stderr.toString('utf8') : String(e.stderr);
    }
    if (!rawErr.trim() && e && e.message) {
      rawErr = String(e.message);
    }
    var cleanErr = rawErr.replace(/\s+/g, " ").trim().slice(0, 200) || "insmod failed";
    writeAvrLastError(cleanErr);
    return { ok: false, error: cleanErr };
  }
}

function readActiveHdmiAudio() {
  var out = {};
  try {
    var lines = fs.readFileSync("/proc/lgtv-driver/audio/hdmi", 'utf8').split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var mKv = /^([^=:]+)[=:](.*)$/.exec(lines[i]);
      if (mKv) {
        out[mKv[1].trim()] = mKv[2].trim();
      }
    }
  } catch (e) {}
  var m = /\d+/.exec(out.SamplingRate || "0");
  var rate = m ? parseInt(m[0], 10) : 0;
  return { codec: out.Codec || "", sampleRate: rate };
}

function readOutputArcChannels(aud) {
  var bases = [
    "/proc/aaudio/processors/dsp1/output_arc",
    "/proc/aaudio/processors/dsp0/output_arc"
  ];
  for (var b = 0; b < bases.length; b++) {
    var base = bases[b];
    var entries = [];
    try { entries = fs.readdirSync(base); } catch (e) { continue; }
    for (var i = 0; i < entries.length; i++) {
      try {
        var txt = fs.readFileSync(path.join(base, entries[i], "prop"), 'utf8').slice(0, 4096);
        var m = /^stride-shift=\(int\)(\d+)/m.exec(txt);
        if (m) {
          var shift = parseInt(m[1], 10);
          if (shift >= 5) return 8;
          if (shift === 3) return 2;
        }
      } catch (e2) {}
    }
  }
  var outesNon192Active = false;
  try {
    var outesTxt = fs.readFileSync("/proc/aaudio/module/OUTES_ARC/status", 'utf8').slice(0, 4096);
    var mOutState = /^\s*=?\s*(?:Module\s+)?State\s*:\s*(\d+)/im.exec(outesTxt);
    if (mOutState && parseInt(mOutState[1], 10) === 2) {
      var mOutFreq = /^\s*=?\s*Freq\s*:\s*(\d+)/im.exec(outesTxt);
      if (mOutFreq && parseInt(mOutFreq[1], 10) !== 192000) {
        outesNon192Active = true;
      } else {
        var mOutCh = /^\s*=?\s*Ch\s*:\s*(\d+)/im.exec(outesTxt);
        if (mOutCh) {
          var outCh = parseInt(mOutCh[1], 10);
          if (outCh === 2 || outCh === 8) return outCh;
        }
      }
    }
  } catch (eOut) {}
  if (!outesNon192Active) {
    var arcProcBases = [
      "/proc/aaudio/processors/dsp1/ARC",
      "/proc/aaudio/processors/dsp0/ARC"
    ];
    for (var ab = 0; ab < arcProcBases.length; ab++) {
      var arcEntries = [];
      try { arcEntries = fs.readdirSync(arcProcBases[ab]); } catch (eAb) { continue; }
      for (var ai = 0; ai < arcEntries.length; ai++) {
        try {
          var arcProp = fs.readFileSync(path.join(arcProcBases[ab], arcEntries[ai], "prop"), 'utf8').slice(0, 4096);
          if (/^state=running\b/m.test(arcProp)) {
            var mPropCh = /^channels=\(int\)(2|8)\b/m.exec(arcProp);
            if (mPropCh) {
              return parseInt(mPropCh[1], 10);
            }
          }
        } catch (eAp) {}
      }
    }
    try {
      var arcTxt = fs.readFileSync("/proc/aaudio/module/ARC/status", 'utf8').slice(0, 4096);
      var mArcState = /^\s*=?\s*(?:Module\s+)?State\s*:\s*(\d+)/im.exec(arcTxt);
      if (mArcState && parseInt(mArcState[1], 10) === 2) {
        var mArcCh = /^\s*=?\s*channel\s*:\s*(\d+)/im.exec(arcTxt);
        if (mArcCh) {
          var arcCh = parseInt(mArcCh[1], 10);
          if (arcCh === 2 || arcCh === 8) return arcCh;
        }
      }
    } catch (eArc) {}
    try {
      var hdmiInTxt = fs.readFileSync("/proc/aaudio/module/HDMI_IN_0/status", 'utf8').slice(0, 4096);
      var mInState = /^\s*=?\s*(?:Module\s+)?State\s*:\s*(\d+)/im.exec(hdmiInTxt);
      if (mInState && parseInt(mInState[1], 10) === 2) {
        var mInCh = /^\s*=?\s*Number of Channels\s*:\s*(\d+)/im.exec(hdmiInTxt);
        if (mInCh) {
          var inCh = parseInt(mInCh[1], 10);
          if (inCh === 2 || inCh === 8) return inCh;
        }
      }
    } catch (eIn) {}
  }
  if (!aud) aud = readActiveHdmiAudio();
  if (aud && aud.sampleRate === 192000 && aud.codec === "PCM") {
    if (outesNon192Active) return 0;
    try {
      var hdmiLines = fs.readFileSync("/proc/lgtv-driver/audio/hdmi", 'utf8').split(/\r?\n/);
      for (var h = 0; h < hdmiLines.length; h++) {
        var mCh = /^\s*Channel(?:Count)?\s*[=:]\s*(\d+)/i.exec(hdmiLines[h]);
        if (mCh) {
          var parsedCh = parseInt(mCh[1], 10);
          return (parsedCh === 2 || parsedCh === 8) ? parsedCh : 0;
        }
      }
    } catch (e3) {}
    return 8;
  }
  return 0;
}

// GX DTS-HD input recovery. Keep this in the single-file boot payload.
var GX_KERNEL = "4.4.84-219.jcl4tvmr.6";
var GX_MODULE_SHA256 = "047fb9f224650b98cb634dc2995e37ed04d06c59c17ecfa60e421d2f4e24441f";
var GX_IMAGE_SHA256 = "f93b7ad963f071ae8812274d9a261ee4c1661697be140deea6bbd260e003bed0";
var GX_PATH = "/proc/lg/hdmi20/";
var GX_OWNER = path.join(RUN_PRIMARY, "gx-dts.json");
var gx = {
  next: 0, phase: "idle", guard: null, port: null, verified: null,
  justStopped: false, postStopUntil: 0, pendingResetId: null, pendingResetAt: 0,
  routeAt: 0, routeConfirmedAt: 0, routeEvGen: 0, routeFail: 0
};

function gxRead(file) {
  return fs.readFileSync(file, "utf8");
}

function gxWrite(file, data) {
  var fd = fs.openSync(file, "r+");
  try {
    if (fs.writeSync(fd, data) !== data.length) throw Error("short driver write");
  } finally {
    fs.closeSync(fd);
  }
}

function gxControl(index, value) {
  gxWrite(GX_PATH + "devctrl/audio", index + " " + value + "\n");
}

// Controls are shared across inputs. Never set FORCE_UNMUTE.
var gxControlReads = 0;
function gxValues() {
  gxControlReads++;
  var lines = gxRead(GX_PATH + "devctrl/audio").split("\n");
  return ["27 UNMUTE", "28 TYPE", "34 HBR", "30 CHANNEL"].map(function (key) {
    var parts = key.split(" ");
    var prefix = "[#" + parts[0] + "]. [HDMI21__AUDIO_FORCE_" + parts[1] + " ";
    var rows = lines.filter(function (line) { return line.indexOf(prefix) === 0; });
    if (rows.length !== 1) throw Error("GX schema");
    return parseInt(/\[(0x[0-9a-fA-F]{8})\]/.exec(rows[0])[1], 16);
  });
}

function gxLine() {
  return Number(/\[(\d+)\]/.exec(gxRead(GX_PATH + "line_aud"))[1]);
}

function gxOwnerCheck(id) {
  var raw;
  try {
    raw = gxRead(GX_OWNER);
  } catch (e) {
    if (e && e.code === "ENOENT") return "not_owned";
    return "error";
  }
  if (raw === null || raw === undefined) return "not_owned";
  try {
    var parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || typeof parsed.id !== "string") return "error";
    return parsed.id === id ? "owned" : "not_owned";
  } catch (e2) {
    return "error";
  }
}

function gxOwned(id) {
  return gxOwnerCheck(id) === "owned";
}

function gxControlsMatch(type, hbr, channels) {
  var values = gxValues();
  return values[0] === 0 && values[1] === type && values[2] === hbr && values[3] === channels;
}

function gxWithResetLock(fn) {
  var lockPath = null;
  if (typeof acquireLockFile === "function" && typeof releaseLockFile === "function" &&
      typeof getRunDir === "function") {
    try {
      lockPath = acquireLockFile(path.join(getRunDir(), "gx-reset.lock"), 500);
    } catch (e) {
      return "failed";
    }
  }
  try {
    return fn();
  } finally {
    if (lockPath) releaseLockFile(lockPath);
  }
}

function gxResetState(id, onBeforeUnlink) {
  var st0 = gxOwnerCheck(id);
  if (st0 === "not_owned") return "not_owned";
  if (st0 === "error") return "failed";
  return gxWithResetLock(function () {
    var st = gxOwnerCheck(id);
    if (st === "not_owned") return "not_owned";
    if (st === "error") return "failed";
    try {
      var lease = JSON.parse(gxRead(GX_OWNER));
      if (lease.id !== id) return "not_owned";
      if (lease.stage === "probe" && gxLine() === 4) gxWrite(GX_PATH + "line_aud", "0\n");
      if (lease.stage === "active") {
        var cur = gxValues();
        var changed = false;
        if (cur[2] === 2) { gxControl(34, 0); changed = true; }
        if (cur[1] === 2) { gxControl(28, 0); changed = true; }
        if (cur[3] === 8) { gxControl(30, 0); changed = true; }
        if (changed) {
          var v = gxValues();
          if (v[1] === 2 || v[2] === 2 || v[3] === 8) return "failed";
        }
      }
      if (typeof onBeforeUnlink === "function") {
        try { onBeforeUnlink(); } catch (eCb) {}
      }
      if (gxOwnerCheck(id) === "owned") fs.unlinkSync(GX_OWNER);
      return "owned_reset";
    } catch (e) {
      return "failed";
    }
  });
}

function gxReset(id) {
  return gxResetState(id) !== "failed";
}
var gxResetDefault = gxReset;

function gxRetryPendingReset(now) {
  if (!gx.pendingResetId) return false;
  if (now >= (gx.pendingResetAt || 0)) {
    if (gxReset(gx.pendingResetId)) {
      gx.pendingResetId = null;
      gx.pendingResetAt = 0;
      gx.justStopped = true;
      gx.postStopUntil = now + 250;
    } else {
      gx.pendingResetAt = now + 500;
    }
  }
  return true;
}

function gxCleanStaleOwner() {
  if (os.release() !== GX_KERNEL) return;
  try {
    var lease = JSON.parse(gxRead(GX_OWNER));
    if (!lease || typeof lease.id !== "string") return;
    if (lease.pid && lease.pid !== process.pid && typeof procStarttime === "function") {
      var liveStart = procStarttime(lease.pid);
      if (liveStart !== null && (!lease.starttime || liveStart === lease.starttime)) {
        return;
      }
    }
    if (!gxReset(lease.id)) {
      gx.pendingResetId = lease.id;
      gx.pendingResetAt = (typeof monoMs === "function") ? (monoMs() + 500) : 0;
    }
  } catch (e) {}
}

// This child only restores the controls owned by its parent. During a
// synchronous topology refresh it checks the data path independently.
function gxGuard(id) {
  if (!process.send || os.release() !== GX_KERNEL || !gxOwned(id)) return;
  gx.port = JSON.parse(gxRead(GX_OWNER)).port;
  var expiry = monoMs() + 2400;
  var closing = false;
  var closingDeadman = false;
  var resetTries = 0;
  var inspect = 0;
  var last = null;

  function rollbackAvr() {
    if (typeof unloadAvrModule === "function" && typeof avrModuleLoaded === "function" && avrModuleLoaded()) {
      try { unloadAvrModule(false); } catch (e) {}
    }
  }
  function attemptReset(onBeforeUnlink) {
    if (gxReset !== gxResetDefault) {
      var stMock = gxOwnerCheck(id);
      if (stMock === "not_owned") return "not_owned";
      if (stMock === "error") return "failed";
      if (!gxReset(id)) return "failed";
      if (typeof onBeforeUnlink === "function") {
        try { onBeforeUnlink(); } catch (eCb) {}
      }
      return "owned_reset";
    }
    return gxResetState(id, onBeforeUnlink);
  }
  function close(deadman) {
    closing = true;
    if (deadman) closingDeadman = true;
    var state = attemptReset(closingDeadman ? rollbackAvr : null);
    if (state !== "failed") {
      process.exit(0);
      return;
    }
    resetTries++;
    if (resetTries >= 5) {
      process.exit(1);
    }
  }
  process.on("disconnect", function () { close(true); });
  process.on("SIGTERM", function () { close(true); });
  process.on("message", function (msg) {
    if (msg === "end") return close(false);
    if (monoMs() > expiry) return close(true);
    if (msg === id && !closing) {
      expiry = monoMs() + 2400;
      inspect = 0;
    }
    if (msg === "topology" && !closing) {
      expiry = monoMs() + 6500;
      inspect = monoMs() + 900;
      last = null;
    }
  });
  setInterval(function () {
    if (closing) return close(closingDeadman);
    if (monoMs() > expiry || !gxOwned(id)) return close(true);
    if (inspect && monoMs() >= inspect) {
      try {
        if (!readDriverEarcOn() || !avrModuleLoaded()) {
          return close(true);
        }
        var v = gxLiveCounter();
        if (
          !v ||
          v === last ||
          !gxRoute() ||
          !gxControlsMatch(2, 2, 8)
        ) {
          return close(true);
        }
        last = v;
        inspect = monoMs() + 550;
      } catch (e) {
        close(true);
      }
    }
  }, 150);
  process.send("ready");
}

// Opt-in GX transition trace in private volatile storage (no fsync on hot path).
var gxHistory = [];
function gxTrace(event) {
  if (typeof process === "undefined") return;
  var envOn = !!(process.env && process.env.EARC_GX_TRACE === "1");
  var legacyTrial = process.argv && process.argv[1] === "/var/lib/earc-192k/stablegx-earc_192k.js";
  if (!envOn && !legacyTrial) return;
  try {
    gxHistory.push(monoMs() + " " + event);
    if (gxHistory.length > 100) gxHistory.shift();
    var out = bufFrom(gxHistory.join("\n") + "\n", "ascii");
    var logPath = path.join(RUN_PRIMARY, "gx-transition.log");
    if (envOn && typeof fs.writeFileSync === "function") {
      fs.writeFileSync(logPath, out, { mode: 384 });
    } else {
      atomicWriteBytes(logPath, out, 384);
    }
  } catch (e) {}
}

function gxStop(ms) {
  gxPendingUntil = 0;
  if (gx.guard || ms) gxTrace("stop " + gx.phase + " " + ms);
  var lease = gx.guard;
  var wasActive = (gx.phase === "active");
  var now = monoMs();
  gx.phase = "idle";
  gx.next = now + ms;
  gx.guard = null;
  gx.port = null;
  gx.routeAt = 0;
  gx.routeConfirmedAt = 0;
  gx.routeFail = 0;
  if (!lease) return;
  var readyCb = (typeof lease.onReady === "function") ? lease.onReady : null;
  lease.onReady = null;
  if (lease.child && lease.child.connected) {
    try {
      lease.child.send("end");
    } catch (e) {}
  }
  var resetOk = gxReset(lease.id);
  if (!resetOk) {
    gx.pendingResetId = lease.id;
    gx.pendingResetAt = now + 500;
  }
  if (wasActive || !resetOk) {
    gx.justStopped = true;
    gx.postStopUntil = now + 250;
  } else {
    gx.justStopped = false;
    gx.postStopUntil = 0;
  }
  if (readyCb && typeof setTimeout === "function") {
    setTimeout(readyCb, 0);
  }
}

function gxVerified(dir) {
  if (gx.verified !== null) return gx.verified;
  if (os.release() !== GX_KERNEL || dir !== STATE_DIR || getRunDir() !== RUN_PRIMARY) return false;
  var ko = avrKoPath(dir);
  gx.verified = !!ko && sha256Hex(fs.readFileSync(ko)) === GX_MODULE_SHA256 &&
    sha256Hex(fs.readFileSync("/boot/Image.lz4-" + GX_KERNEL)) === GX_IMAGE_SHA256;
  return gx.verified;
}

// On the GX getARCState times out after 2.5 s, longer than the probe
// heartbeat. Across a video resync its three results are redundant
// only if the live controller identifies the known port, the driver confirms
// eARC, and non-ARC ports advertise unlocked 192 kHz + bitstream descriptors.
function gxRedundantArcState(cfg, info) {
  try {
    if (os.release() !== GX_KERNEL || !cfg.enabled || !cfg.avrFixEnabled ||
        !info || info.returnValue !== true || info.eARC !== true ||
        Number(info.arcHDMIPort) !== 2 || Number(cfg.cachedArcPort) !== 2 ||
        readDriverEarcOn() !== true) return false;
    var arcLabel = Number(info.arcHDMIPort);
    var ports = discoverPorts();
    if (ports.length !== 4) return false;
    var seen = {};
    return ports.every(function (p) {
      var meta = inspectEdidCta(parseEdidText(fs.readFileSync(p[1])));
      if (!meta || !meta.hasBitstreamSads ||
          !/^[1-4]$/.test(String(meta.physPort)) || seen[meta.physPort]) return false;
      if (Number(meta.physPort) !== arcLabel && !meta.unlocked192k) return false;
      seen[meta.physPort] = true;
      return true;
    });
  } catch (e) { return false; }
}

function gxMap(label, arc, rows) {
  if (!/^[1-4]$/.test(String(label)) || !/^[1-4]$/.test(String(arc)) || label === arc) return null;
  var found = rows.filter(function (r) {
    return r.label === label;
  });
  if (found.length !== 1 || !found[0].connected || !found[0].ready) return null;
  var idx = found[0].index;
  if (
    !/^[0-3]$/.test(String(idx)) ||
    rows.filter(function (r) {
      return r.index === idx;
    }).length !== 1
  ) {
    return null;
  }
  return { label: label, index: idx };
}

function gxPorts() {
  var detailed = (typeof discoverPortsDetailed === "function") ? discoverPortsDetailed() : null;
  var ports = detailed ? detailed.ports : discoverPorts();
  var metas = (detailed && detailed.metaByIndex) ? detailed.metaByIndex : null;
  return ports.map(function (p) {
    var info = (metas && metas[p[0]]) ? metas[p[0]] : inspectEdidCta(parseEdidText(fs.readFileSync(p[1])));
    return {
      label: info.physPort,
      index: p[0],
      ready: info.unlocked192k,
      connected: readPortVideoStatus(p[0], path.dirname(p[1])).connected
    };
  });
}

function gxRoute(allowTransient) {
  var result = lunaCall("luna://com.webos.settingsservice/getSystemSettings", { category: "sound" }, 700);
  if (!result || typeof result !== "object" || Object.keys(result).length === 0) {
    if (allowTransient && gx.port) {
      gx.routeFail = (gx.routeFail || 0) + 1;
      return gx.routeFail < 2;
    }
    gx.routeFail = 0;
    return false;
  }
  gx.routeFail = 0;
  if (!result.returnValue || !result.settings || !result.dimension) return false;
  var s = result.settings;
  var m = /^hdmi([1-4])$/.exec(result.dimension.input);
  if (
    !m ||
    s["inputAudioFormatHDMI" + m[1]] !== "bitstream" ||
    s.soundOutputDigital !== "passThrough" ||
    s.eArcSupport !== "on" ||
    s.soundOutput !== "external_arc"
  ) {
    return false;
  }
  var selected = gxMap(Number(m[1]), Number(loadConfig().cachedArcPort), gxPorts());
  if (!selected || (gx.port && (gx.port.index !== selected.index || gx.port.label !== selected.label)))
    return false;
  gx.port = selected;
  var routeNow = (typeof monoMs === "function") ? monoMs() : 0;
  gx.routeAt = routeNow;
  gx.routeConfirmedAt = routeNow;
  gx.routeEvGen = gxEvGen;
  return true;
}

// The GX suppresses DTS-HD before it reaches the decoder. Require fresh
// IEC 61937 type 0x11 on the active link, including the suppressed audio side.
function gxRows(log, since, idx) {
  var rows = log.split("\n").filter(function (l) {
    var m = /^\[\s*([0-9.]+)\]/.exec(l);
    return (
      m &&
      Number(m[1]) > since &&
      l.indexOf("HDMI21_HAL_Rx_Get_AudioType") >= 0 &&
      l.indexOf("HDMI[" + idx + "] byte0") >= 0
    );
  });
  return rows;
}

// Resampling and switching the decoder are independent decisions. During a
// seek the two decoder words change separately from the wire. Classify the
// wire first. A partial DTS preamble is not a reason to abandon the worker,
// and is never evidence that the stream is ready.
function gxEmptyProbe(log, since, idx) {
  var rows = gxRows(log, since, idx);
  if (rows.length < 2) return false;
  // Divergent seek on HDMI 4: one link status byte flickered to e0
  // between clean DTS-HD samples. Retry only, never authorize this frame.
  if (idx === 0 && rows.length >= 3) {
    var flicker = rows.filter(function (row) {
      return /byte0\[aud:4, link:e0\], pc\[aud:fefe, link:411\], dvi\[0\] HBR\[0\]/i.test(row);
    });
    if (flicker.length === 1 && gxMatch(rows.filter(function (row) {
      return row !== flicker[0];
    }).join("\n"), since, idx)) return true;
  }
  var unsettled = false;
  for (var i = 0; i < rows.length; i++) {
    var m = /byte0\[aud:([0-9a-f]{1,2}), link:0\], pc\[aud:([0-9a-f]{1,4}), link:(0|3|411)\], dvi\[0\] HBR\[0\]/i.exec(rows[i]);
    if (!m) return false;
    if (m[3] !== "411") {
      unsettled = true;
      continue;
    }
    var decoder = m[2].toLowerCase();
    if (decoder !== "fefe" && decoder !== "3" && decoder !== "0") return false;
    if (m[1] !== "4" || decoder !== "fefe") unsettled = true;
  }
  return unsettled;
}

function gxMatch(log, since, idx) {
  var rows = gxRows(log, since, idx);
  return (
    rows.length >= 2 &&
    rows.every(function (l) {
      return /byte0\[aud:4, link:0\], pc\[aud:fefe, link:411\], dvi\[0\] HBR\[0\]/i.test(l);
    })
  );
}

var gxWaitSab = null;
function gxSleepMs(ms) {
  var t0 = (typeof monoMs === "function") ? monoMs() : 0;
  if (typeof SharedArrayBuffer === "function" && typeof Atomics === "object" &&
      typeof Atomics.wait === "function") {
    try {
      if (!gxWaitSab) gxWaitSab = new Int32Array(new SharedArrayBuffer(4));
      Atomics.wait(gxWaitSab, 0, 0, ms);
      if (typeof monoMs !== "function") return;
      var rem = ms - (monoMs() - t0);
      if (rem <= 5) return;
      ms = rem;
    } catch (e) {}
  }
  try {
    cp.execFileSync("/bin/usleep", [String(Math.round(ms * 1000))], { timeout: Math.max(400, ms + 250) });
    return;
  } catch (e2) {}
  if (typeof sleepMsSync === "function") sleepMsSync(ms);
}

function gxMaxLogTs(log) {
  var lines = String(log || "").split("\n");
  var maxTs = -1;
  var scanned = 0;
  for (var i = lines.length - 1; i >= 0; i--) {
    if (!lines[i]) continue;
    var m = /^\[\s*([0-9.]+)\]/.exec(lines[i]);
    if (m) {
      var v = Number(m[1]);
      if (!isNaN(v) && v > maxTs) maxTs = v;
      scanned++;
      if (scanned >= 64) break;
    }
  }
  return maxTs;
}

function gxOpenKmsgNonBlock() {
  var c = (typeof _FS_CONST === "object" && _FS_CONST && typeof _FS_CONST.O_NONBLOCK === "number")
    ? _FS_CONST
    : (typeof require === "function" ? require("constants") : null);
  if (!c || typeof c.O_NONBLOCK !== "number" || typeof fs.openSync !== "function") return null;
  return fs.openSync("/dev/kmsg", (c.O_RDONLY || 0) | c.O_NONBLOCK);
}

function gxReadKmsgProbe(fd, buf, collect, maxRecs) {
  var maxTs = -1;
  var out = collect ? [] : null;
  var hitEagain = false;
  for (var i = 0; i < maxRecs; i++) {
    var n;
    try {
      n = fs.readSync(fd, buf, 0, buf.length, null);
    } catch (e) {
      if (e && e.code === "EAGAIN") { hitEagain = true; break; }
      return null;
    }
    if (!n) return null;
    var raw = buf.toString("utf8", 0, n);
    var semi = raw.indexOf(";");
    if (semi <= 0) continue;
    var hdr = raw.slice(0, semi).split(",");
    if (hdr.length < 3) continue;
    var tsUs = Number(hdr[2]);
    if (isNaN(tsUs) || tsUs < 0) continue;
    var tsSec = tsUs / 1000000;
    if (tsSec > maxTs) maxTs = tsSec;
    if (collect) {
      out.push("[" + tsSec.toFixed(6) + "] " + raw.slice(semi + 1).replace(/\r?\n$/, ""));
    }
  }
  if (!hitEagain) return null;
  return { maxTs: maxTs, lines: out };
}

function gxProbe() {
  if (gxLine() !== 0) return false;
  var kfd = null;
  var kbuf = null;
  var start = -1;
  var useKmsg = false;
  var lineSet = false;
  try {
    try {
      kfd = gxOpenKmsgNonBlock();
      if (kfd !== null) {
        kbuf = (typeof bufAlloc === "function") ? bufAlloc(8192) : (Buffer.alloc ? Buffer.alloc(8192) : new Buffer(8192));
        var pre = gxReadKmsgProbe(kfd, kbuf, false, 16384);
        if (pre !== null) {
          useKmsg = true;
          start = pre.maxTs >= 0 ? pre.maxTs : -1;
        }
      }
    } catch (ek) {
      useKmsg = false;
    }
    if (!useKmsg) {
      if (kfd !== null) { try { fs.closeSync(kfd); } catch (ec) {} kfd = null; }
      try {
        var preLog = cp.execFileSync("/bin/dmesg", [], { encoding: "utf8", maxBuffer: 4194304, timeout: 600 });
        start = gxMaxLogTs(preLog);
      } catch (ed) {
        start = (typeof readProcUptimeSec === "function") ? (readProcUptimeSec() + 0.01) : -1;
      }
    }
    lineSet = true;
    gxWrite(GX_PATH + "line_aud", "4\n");
    gxSleepMs(135);
    if (gxLine() === 4) gxWrite(GX_PATH + "line_aud", "0\n");
    lineSet = false;
    if (gxLine() !== 0) return false;
    var log = "";
    if (useKmsg) {
      var post = gxReadKmsgProbe(kfd, kbuf, true, 1024);
      if (!post) return false;
      log = post.lines.join("\n");
    } else {
      log = cp.execFileSync("/bin/dmesg", [], { encoding: "utf8", maxBuffer: 4194304, timeout: 600 });
    }
    if (gxMatch(log, start, gx.port.index)) return true;
    if (gx.port.label === 4 && gx.port.index === 0 && gxEmptyProbe(log, start, 0)) return "empty";
    return false;
  } finally {
    if (lineSet) {
      try { if (gxLine() === 4) gxWrite(GX_PATH + "line_aud", "0\n"); } catch (el) {}
    }
    if (kfd !== null) {
      try { fs.closeSync(kfd); } catch (ec2) {}
    }
  }
}

// Start one inert, single-use guard while HDMI 4 DTS is healthy. A seek
// still releases all overrides and requires a new port, owner and IEC probe.
// Only process startup is moved off the seek path.
var gxSpare = null;
var gxSpareAfter = 0;

function gxStandby() {
  if (!process.send || os.release() !== GX_KERNEL) return;
  function abandoned() { process.exit(0); }
  process.once("disconnect", abandoned);
  process.once("message", function (msg) {
    if (!msg || typeof msg.claim !== "string" || !/^[0-9a-f]{32}$/.test(msg.claim) ||
        !gxOwned(msg.claim)) return abandoned();
    process.removeListener("disconnect", abandoned);
    gxGuard(msg.claim);
  });
  process.send("standby");
}

function gxRetireSpare() {
  var spare = gxSpare;
  gxSpare = null;
  if (spare && spare.child.connected) {
    try { spare.child.disconnect(); } catch (e) {}
  }
}

// A new HDMI 4 stream may report NO_AUDIO briefly before TrueHD PCM
// appears. During that interval do not start a blocking DTS link probe.
// Leave the spare unclaimed, and let normal AVR sync run on the first PCM.
var gxPendingUntil = 0;
function gxOpening(raw, now) {
  if (gx.guard || !gxSpare || !gxSpare.menu || !gxCandidate(raw)) {
    gxPendingUntil = 0;
    return false;
  }
  if (!gxPendingUntil) gxPendingUntil = now + 180;
  if (now < gxPendingUntil) return true;
  gxPendingUntil = 0;
  return false;
}

// Pressure relief owns only the unclaimed prewarmer. A claimed
// guard and its seek spare must survive even a critical reading.
var gxMemory = { next: 0, low: 0, high: 0, hold: false };
function gxWatchMemory(now) {
  var w = gxMemory;
  if (now < w.next) return;
  w.next = now + 10000;
  try {
    var m = /^MemAvailable:\s+(\d+) kB/m.exec(gxRead("/proc/meminfo"));
    if (!m) return;
    var kb = Number(m[1]);
    var busy = false;
    try {
      var psi = /^full avg10=([\d.]+)/m.exec(gxRead("/proc/pressure/memory"));
      busy = !!psi && Number(psi[1]) >= 1;
    } catch (ignored) {}
    w.low = kb < 131072 || (busy && kb < 262144) ? w.low + 1 : 0;
    w.high = kb > 262144 && !busy ? w.high + 1 : 0;
    if (!w.hold && (w.low >= 3 || kb < 65536)) {
      w.hold = true;
      gxTrace("memory hold " + kb);
    } else if (w.hold && w.high >= 6) {
      w.hold = false;
      gxTrace("memory restored " + kb);
    }
  } catch (ignored) {}
}

// These Linux counters are continuity hints only. The DSP irq_status
// files reset on read. Never use either to establish channel count.
// Use the extra 1.0.9 hardware flags only for continuity, never acquisition.
function gxHardwareEight() {
  return typeof readAvrSysfsParam === "function" &&
    readAvrSysfsParam("hw_ch") === "8" && readAvrSysfsParam("hw_arc_es") === "1";
}
function gxPulse() {
  try {
    function unit(name) {
      var ids = fs.readdirSync("/proc/aaudio/processors/" + name).filter(function (s) {
        return /^[0-9a-f]{8}$/i.test(s);
      });
      if (ids.length !== 1) throw Error("ambiguous DSP instance");
      return ids[0];
    }
    var irq = gxRead("/proc/interrupts");
    function total(name) {
      var m = new RegExp("^\\s*\\d+:((?:[ \\t]+\\d+)+)[^\\n]*\\s" + name + "[ \\t]*$", "m").exec(irq);
      if (!m) throw Error("missing audio interrupt");
      return m[1].trim().split(/\s+/).reduce(function (a, b) { return a + Number(b); }, 0);
    }
    var arc = gxRead("/proc/lgtv-driver/audio/sndout").split("[ARC]")[1];
    if (!arc) return null;
    arc = arc.split("[")[0];
    if (!/^Open=1$/m.test(arc) || !/^Connect=1$/m.test(arc)) return null;
    var modes = arc.match(/^ArcMode=.*$/gm);
    if (!modes || modes.length !== 1) return null;
    var mode = modes[0];
    if (mode !== "ArcMode=BYPASS" &&
        !(mode === "ArcMode=BYPASS_EAC3" && gxHardwareEight() && gxLocked() && readDriverEarcOn())) return null;
    return { mode: mode, id: unit("dsp0/HDMI_IN_0") + "/" + unit("dsp1/ARC"), a: total("aud0"), b: total("aud1") };
  } catch (ignored) { return null; }
}
function gxContinuous(a, b) {
  // aud1 also counts diagnostic replies. A quiet ARC can legitimately
  // have no such replies. Invalidate on reset, loss of bypass, DSP swap
  // or missing audio input interrupts. None of this proves ES delivery.
  return !!(a && b && a.mode === b.mode && a.id === b.id && b.a > a.a && b.b >= a.b);
}
var gxMenuRaw = "", gxPcmProof = null;
var gxMenuSince = null;
var gxMenuCheck = 0;

// An idle child has no control rights. Its first claim still needs the
// full route check, nonce, guard handshake and fresh type-0x11 probe.
function gxMenu(raw, now, dir) {
  if (!/^HDMIConnected=1$/m.test(raw) || !( (/^SamplingRate=44100$/m.test(raw) && /^N=6272$/m.test(raw)) ||
        (/^SamplingRate=48000$/m.test(raw) && /^N=6144$/m.test(raw)) ) ||
      !/^Codec=PCM$/m.test(raw) || !/^AudioData=1$/m.test(raw)) {
    gxMenuRaw = "";
    gxMenuSince = null;
    return;
  }
  if (gxMenuSince === null) gxMenuSince = now;
  if (now - gxMenuSince < 1200 || now < gxMenuCheck) return;
  gxMenuCheck = now + 3000;
  if (gxMemory.hold) {
    if (gxSpare) { gxRetireSpare(); gxTrace("released idle spare"); }
    gxMenuRaw = "";
    return;
  }
  var key = raw.split("\n").filter(function (x) { return /^(SamplingRate|N)=/.test(x); }).join("/");
  if (gxSpare && gxSpare.menu && key === gxMenuRaw && readDriverEarcOn() &&
      !avrModuleLoaded() && gxNoChange()) {
    gxSpare.lastActive = now;
    return;
  }
  gxMenuRaw = "";
  var input = gxInput();
  if (!/Hdmi Port No\.\s*:\s*0\b/.test(input) || !/Number of Channels\s*:\s*(2|8)\b/.test(input) ||
      !/\bState\s*:\s*2\b/.test(input) || !readDriverEarcOn() || avrModuleLoaded() ||
      !gxVerified(dir)) return;
  var port = gxMap(4, Number(loadConfig().cachedArcPort), gxPorts());
  if (!port || port.index !== 0) return;
  if (!gxSpare && now >= gxSpareAfter) gxSpawnSpare(now);
  if (gxSpare) { gxSpare.lastActive = now; gxSpare.menu = true; gxMenuRaw = key; }
}

function gxPrepareSpare(now) {
  if (gxSpare || now < gxSpareAfter || !gx.port || gx.port.label !== 4 ||
      gx.phase !== "active" || !gx.guard || !gx.guard.last || !avrModuleLoaded()) return;
  gxSpawnSpare(now);
}

function gxSpawnSpare(now) {
  gxSpareAfter = now + 10000;
  try {
    var child = cp.fork(__filename, ["--gx-standby"], { silent: true });
    var spare = { child: child, ready: false, start: now };
    gxSpare = spare;
    function gone() { if (gxSpare === spare) gxRetireSpare(); }
    child.on("error", gone);
    child.on("exit", gone);
    child.on("disconnect", gone);
    child.once("message", function (m) {
      if (m !== "standby") return gone();
      spare.ready = true;
    });
  } catch (e) { gxRetireSpare(); }
}

function gxClaim() {
  var id = crypto.randomBytes(16).toString("hex");
  var pid = (typeof process !== "undefined" && process.pid) ? process.pid : 0;
  var st = (pid && typeof procStarttime === "function") ? procStarttime(pid) : null;
  writeNewFileExclusiveSync(
    GX_OWNER,
    bufFrom(JSON.stringify({ id: id, pid: pid, starttime: st, port: gx.port, stage: "probe" }), "ascii"),
    384
  );
  var lease = { id: id, start: monoMs(), ready: false, evGen: gxEvGen, onReady: null };
  gx.guard = lease;
  gx.phase = "probe";
  var spare = gxSpare;
  if (spare && spare.ready && spare.child.connected && gx.port && gx.port.label === 4) {
    gxTrace("warm");
    gxSpare = null;
    gxSpareAfter = monoMs() + 1000;
    lease.child = spare.child;
  } else {
    gxRetireSpare();
    gxTrace("cold");
    lease.child = cp.fork(__filename, ["--gx-lease", id], { silent: true });
  }
  lease.child.on("message", function (m) {
    if (m === "ready") {
      lease.ready = true;
      gxTrace("ready");
      if (typeof lease.onReady === "function") {
        var cb = lease.onReady;
        lease.onReady = null;
        cb();
      }
    }
  });
  function failed() {
    if (gx.guard === lease) gxStop(5000);
  }
  lease.child.on("exit", failed);
  lease.child.on("error", failed);
  if (spare && lease.child === spare.child) lease.child.send({ claim: id });
}

function gxInputOk(status, port) {
  var m = /Hdmi Port No\.\s*:\s*(\d+)/.exec(status);
  return !!(
    port &&
    m &&
    Number(m[1]) === port.index &&
    /Number of Channels\s*:\s*8\b/.test(status) &&
    /\bState\s*:\s*2\b/.test(status)
  );
}

function gxInput() {
  return gxRead("/proc/aaudio/module/HDMI_IN_0/status");
}

// The output helper can report Master Audio even when the input opened
// with only two channels. Wait for the decoder to settle before loading it.
// Kernel log events invalidate an observation, never authorize format
// changes. No log text is retained or exported.
var gxEventsFd = null, gxEventsBuf = null, gxEvGen = 0;

function gxInitEvents() {
  if (os.release() !== GX_KERNEL || gxEventsFd !== null) return;
  try {
    var fd = gxOpenKmsgNonBlock();
    if (fd === null) return;
    gxEventsFd = fd;
    gxEventsBuf = Buffer.alloc ? Buffer.alloc(8192) : new Buffer(8192);
    var deadline = (typeof monoMs === "function") ? (monoMs() + 150) : 0;
    var seen = 0;
    while (true) {
      try {
        var n = fs.readSync(gxEventsFd, gxEventsBuf, 0, gxEventsBuf.length, null);
        if (!n) break;
        seen++;
        if (deadline && (seen & 63) === 0 && monoMs() >= deadline) break;
      } catch (e) {
        if (e && e.code === "EAGAIN") break;
        if (e && e.code === "EPIPE") {
          if (deadline && monoMs() >= deadline) break;
          continue;
        }
        try { fs.closeSync(gxEventsFd); } catch (e2) {}
        gxEventsFd = null;
        break;
      }
    }
  } catch (e3) {}
}

function gxNoChange() {
  try {
    if (gxEventsFd === null) {
      var fd = gxOpenKmsgNonBlock();
      if (fd === null) { gxEvGen++; return false; }
      gxEventsFd = fd;
      gxEventsBuf = Buffer.alloc ? Buffer.alloc(8192) : new Buffer(8192);
    }
    var idx = (gx.port && typeof gx.port.index === "number") ? gx.port.index : 0;
    var re = new RegExp("HDMI\\[" + idx + "\\] Audio (type change|Fs change|High Bit Rate Audio stop)|hdmi audio type changed, hdmi port " + idx + "|input 0x1 port 1 mute |MIXED_IP_AUDIO_SetEarcOutputFormat");
    var quiet = true;
    var deadline = (typeof monoMs === "function") ? (monoMs() + 10) : 0;
    for (var i = 0; i < 2048; i++) {
      var n = fs.readSync(gxEventsFd, gxEventsBuf, 0, gxEventsBuf.length, null);
      if (!n) { gxEvGen++; return false; }
      if (re.test(gxEventsBuf.toString("utf8", 0, n))) {
        quiet = false;
        gxEvGen++;
      }
      if (deadline && (i & 63) === 63 && monoMs() >= deadline) return false;
    }
    return false;
  } catch (e) {
    if (e.code === "EAGAIN") return quiet === true;
    gxEvGen++;
    if (gxEventsFd !== null && e.code !== "EPIPE") {
      try { fs.closeSync(gxEventsFd); } catch (ignored) {}
      gxEventsFd = null;
    }
    return false;
  }
}

function gxHwHealthy(expectedCh) {
  if (typeof readAvrSysfsParam !== "function" || !avrModuleLoaded()) return false;
  var chStr = String(expectedCh || 8);
  if (readAvrSysfsParam("hw_nonpcm") !== "1" ||
      readAvrSysfsParam("hw_rate") !== "192000" ||
      readAvrSysfsParam("channels") !== chStr) return false;
  var hwCh = readAvrSysfsParam("hw_ch");
  if (hwCh !== undefined && hwCh !== chStr) return false;
  var hwArcEs = readAvrSysfsParam("hw_arc_es");
  if (hwArcEs !== undefined && hwArcEs !== "1") return false;
  return true;
}

function gxLocked() {
  return gxHwHealthy(8);
}

// No devctrl dump for a periodic ES sample alone. The GX retains
// about 32 KiB per dump. Ownership, route, counter, eight channels
// and module health remain independent. A quiet poll cannot apply
// any controls. Start, signal changes and recovery re-read the driver.
function gxQuietControls(lease, raw, now) {
  if (!gx.port || gx.port.label !== 4 || gx.port.index !== 0 ||
      !lease.last || now - lease.since < 2500 ||
      !/^Codec=PCM$/m.test(raw) || !/^AudioData=1$/m.test(raw) ||
      !gxLocked()) return false;
  var noEvt = gxNoChange();
  var stickyEdge = (lease.evGen !== undefined && lease.evGen !== gxEvGen);
  lease.evGen = gxEvGen;
  if (!noEvt || stickyEdge) {
    if (!lease.checkUntil || now >= lease.checkUntil) gxTrace("verify edge");
    lease.checkUntil = now + 1400;
    return false;
  }
  var recent = lease.pulseAt || lease.flow;
  return now >= (lease.checkUntil || 0) && now >= recent &&
    now - recent <= 900 && !lease.checkStall;
}
function gxKeep(pass, state) {
  if (!pass || !gx.guard || pass.owner !== gx.guard || pass.port !== gx.port ||
      !gx.port || gx.port.label !== 4 || gx.port.index !== 0 ||
      !state || state.channels !== 8 || state.failSig || !gxLocked()) return false;
  var age = monoMs() - pass.start;
  return age >= 0 && age <= 25;
}
function gxReady(pass, state) {
  var lease = gx.guard;
  return (
    !!lease &&
    gx.phase === "active" &&
    monoMs() - lease.since >= 1050 &&
    gxOwned(lease.id) &&
    (gxKeep(pass, state) || (gxControlsMatch(2, 2, 8) && gxInputOk(gxInput(), gx.port)))
  );
}

function gxLiveCounter() {
  var status = gxInput();
  if (
    !gxInputOk(status, gx.port) ||
    !/channel\s*:\s*8\b/.test(gxRead("/proc/aaudio/module/ARC/status")) ||
    !/Hdmi mode\s*:\s*4\b/.test(status)
  ) {
    return null;
  }
  var m = /\(Only ES\)\s*:\s*(\d+)\/(\d+)/.exec(status);
  return m && Number(m[1]) > 0 && Number(m[2]) > 0 ? m[2] : null;
}

function gxCandidate(raw) {
  return (
    /^HDMIConnected=1$/m.test(raw) &&
    /^SamplingRate=192000$/m.test(raw) &&
    /^N=24576$/m.test(raw) &&
    /^Codec=NO_AUDIO$/m.test(raw) &&
    /^AudioData=0$/m.test(raw)
  );
}

// Only the watcher in STATE_DIR may start a probe. Retry after a seek,
// but do not carry a previous stream's overrides into the next one.
function gxTick(cfg, dir, ready) {
  gx.justStopped = false;
  try {
    if (os.release() !== GX_KERNEL) return;
    var now = monoMs();
    gxWatchMemory(now);
    if (gxRetryPendingReset(now)) return;
    var lease = gx.guard;
    if (gxSpare && (!ready || !cfg.avrFixEnabled ||
        (!gxSpare.ready && now - gxSpare.start > 5500) ||
        (!lease && now - gxSpare.lastActive > (gxSpare.menu ? 16000 : 8000)))) gxRetireSpare();
    if (lease || !ready || !cfg.avrFixEnabled) gxPcmProof = null;
    if (!lease && now < gx.next) return;
    if (!ready || !cfg.avrFixEnabled) return gxStop(0);
    var raw = gxRead("/proc/lgtv-driver/audio/hdmi");
    if (!lease) gxMenu(raw, now, dir);
    if (!/^SamplingRate=192000$/m.test(raw) || !/^AudioData=1$/m.test(raw) || !/^Codec=PCM$/m.test(raw) || !/^N=24576$/m.test(raw)) gxPcmProof = null;
    if (!lease && gxOpening(raw, now)) return;
    if (lease && gx.phase === "probe") gxTrace("probe " +
      ((/^Codec=([A-Z0-9_]+)/m.exec(raw) || [])[1] || "-") + " " +
      ((/^SamplingRate=([0-9]+)/m.exec(raw) || [])[1] || "-"));
    if (!/^HDMIConnected=1$/m.test(raw) || !/^SamplingRate=192000$/m.test(raw) || !/^N=24576$/m.test(raw))
      return gxStop(0);
    var gap = gxCandidate(raw);
    if (!lease && !gap) return;
    if (!gxVerified(dir) || !readDriverEarcOn()) return gxStop(3000);
    if (!lease) {
      if (!gxControlsMatch(0, 0, 0) || gxLine() !== 0 || !gxRoute(false)) return gxStop(3000);
      return gxClaim();
    }
    if (!gxOwned(lease.id) || !lease.child.connected) return gxStop(2000);
    if (gx.phase === "probe" && !gap && gx.port && gx.port.label === 4) return gxStop(0);
    if (!lease.ready) {
      if (now - lease.start > 5500) gxStop(3000);
      return;
    }
    lease.child.send(lease.id);
    if (gx.phase === "probe") {
      if (!gap) return gxStop(0);
      if (lease.retryAt && now < lease.retryAt) return;
      if (!gxControlsMatch(0, 0, 0)) return gxStop(5500);
      if (!lease.probeDeadline) lease.probeDeadline = now + 4500;
      var probe = gxProbe();
      gxTrace("sample " + probe);
      // A failed probe can never be promoted by a retry. Recheck ownership
      // and route separately so a changing carrier is not treated as an
      // unsupported format with a 5.5 second penalty.
      var retry = probe === "empty" && gx.port && gx.port.label === 4 &&
        (lease.retries || 0) < 8 && monoMs() < lease.probeDeadline;
      if (!retry && probe !== true) return gxStop(5500);
      var routeFresh = retry && gx.routeAt > 0 && monoMs() >= gx.routeAt &&
        (monoMs() - gx.routeAt) < 500 && gx.routeEvGen === gxEvGen && gxNoChange();
      if (!routeFresh && !gxRoute(false)) { gxTrace("route"); return gxStop(5500); }
      if (!gxControlsMatch(0, 0, 0) || !gxOwned(lease.id)) {
        gxTrace("ownership");
        return gxStop(5500);
      }
      if (!gxCandidate(gxRead("/proc/lgtv-driver/audio/hdmi"))) {
        gxTrace("carrier changed");
        return gxStop(retry ? 0 : 5500);
      }
      if (monoMs() - now > 1500) { gxTrace("stale"); return gxStop(5500); }
      if (retry) {
        lease.retries = (lease.retries || 0) + 1;
        lease.retryAt = monoMs() + (lease.retries > 3 ? 280 : 150);
        return;
      }
      var activePid = (typeof process !== "undefined" && process.pid) ? process.pid : 0;
      var activeStart = (activePid && typeof procStarttime === "function") ? procStarttime(activePid) : null;
      var activated = gxWithResetLock(function () {
        if (gxOwnerCheck(lease.id) !== "owned") return "failed";
        atomicWriteBytes(
          GX_OWNER,
          bufFrom(JSON.stringify({ id: lease.id, pid: activePid, starttime: activeStart, port: gx.port, stage: "active" }), "ascii"),
          384
        );
        gxControl(30, 8);
        gxControl(28, 2);
        gxControl(34, 2);
        return gxControlsMatch(2, 2, 8) ? "ok" : "failed";
      });
      if (activated !== "ok") {
        gx.phase = "active";
        return gxStop(5000);
      }
      gx.phase = "active";
      lease.since = monoMs();
      lease.route = lease.since;
      lease.routeOkAt = lease.since;
      lease.flow = lease.since;
      lease.evGen = gxEvGen;
      gxTrace("active");
      return;
    }
    var quiet = gxQuietControls(lease, raw, now);
    var pulse = quiet ? gxPulse() : null;
    // On GX both status dumps retain kernel memory. For a proven stream
    // with live hardware flags, invalidate on events, route or pulse changes.
    // Legacy modules keep the timer. A fully silent ES freeze with all
    // continuity hints healthy cannot be identified by the flags alone.
    var liveEight = quiet && lease.proven && pulse && gxHardwareEight() &&
      gxContinuous(lease.pulse, pulse);
    var esDue = !liveEight && (now - lease.flow) >= 10000;
    var stable = quiet && !esDue && lease.proven && gxContinuous(lease.pulse, pulse);
    var observe = stable || (quiet && !esDue && !lease.pulse && !pulse && now - lease.flow < 730);
    if (!quiet || (lease.pulse && !gxContinuous(lease.pulse, pulse))) {
      lease.proven = false;
      lease.pulseAt = 0;
    }
    if (observe) lease.quick = (lease.quick || 0) + 1;
    else lease.full = (lease.full || 0) + 1;
    if (now - (lease.report || lease.since) >= 30000) {
      gxTrace("checks " + (lease.quick || 0) + " fast " + (lease.full || 0) + " full " + gxControlReads + " control reads");
      lease.report = now;
    }
    if (!quiet && !gxControlsMatch(2, 2, 8)) return gxStop(3000);
    var routeInterval = (quiet && lease.proven) ? 4000 : 950;
    if (now - lease.route > routeInterval) {
      var allowTrans = quiet && lease.proven && (!lease.routeOkAt || (now - lease.routeOkAt) < 10000);
      var preConfirmed = gx.routeConfirmedAt;
      if (!gxRoute(allowTrans)) return gxStop(0);
      lease.route = now;
      if (gx.routeConfirmedAt !== preConfirmed || gx.routeFail === 0) lease.routeOkAt = now;
    }
    if (now - lease.since < 950) return;
    if (!/^Codec=PCM$/m.test(raw) || !/^AudioData=1$/m.test(raw)) return gxStop(300);
    if (stable && monoMs() - now < 250 && (monoMs() - now <= 25 ||
        (gxNoChange() && raw === gxRead("/proc/lgtv-driver/audio/hdmi") && gxLocked()))) {
      lease.pulse = pulse;
      lease.pulseAt = now;
      gxPrepareSpare(now);
      if (gxSpare) gxSpare.lastActive = now;
      return { owner: lease, port: gx.port, start: monoMs() };
    }
    if (observe && !stable && monoMs() - now <= 25 && monoMs() - lease.flow < 730)
      return { owner: lease, port: gx.port, start: now };
    if (quiet && !esDue && (lease.pulse || monoMs() - lease.flow > 900) && !gxControlsMatch(2, 2, 8)) return gxStop(3000);
    var readAt = monoMs();
    var count = gxLiveCounter();
    lease.proven = !!(pulse && lease.last && count && Number(count) > Number(lease.last));
    lease.pulse = pulse;
    lease.pulseAt = (esDue && lease.proven) ? now : 0;
    lease.checkStall = !count || count === lease.last;
    if (quiet && lease.checkStall && !gxControlsMatch(2, 2, 8)) return gxStop(3000);
    if (lease.last && (!count || Number(count) < Number(lease.last))) return gxStop(150);
    if (count && count !== lease.last) {
      lease.flow = now;
      lease.last = count;
      if (now - lease.since >= 1200) gxPrepareSpare(now);
      if (gxSpare) gxSpare.lastActive = now;
    }
    if (
      (now - lease.since > 4600 && !avrModuleLoaded()) ||
      now - lease.flow > (lease.last ? 900 : 4300)
    ) {
      return gxStop(400);
    }
    if (count && !lease.checkStall) return { owner: lease, port: gx.port, start: readAt };
  } catch (e) {
    gxTrace("error");
    gxStop(3000);
  }
}

function gxTopologyRefresh() {
  var lease = gx.guard;
  if (!lease || gx.phase !== "active" || !lease.child.connected) return;
  try {
    var recent = lease.proven && lease.pulseAt && monoMs() >= lease.pulseAt &&
      monoMs() - lease.pulseAt < 650 && gxLocked();
    if ((recent || gxLiveCounter() !== null) && avrModuleLoaded()) lease.child.send("topology");
  } catch (e) {
    gxTrace("error");
    gxStop(3000);
  }
}

// A stale PCM stride can indicate stereo after HDMI_IN has opened
// eight channels. Check the active decoder and ARC before selecting HBR.
function gxPcmChannels(aud, dir, state, fresh) {
  var prev = gxPcmProof;
  gxPcmProof = null;
  if (prev && !fresh && !gx.guard && state && state.channels === 8 && !state.failSig &&
      dir === STATE_DIR && monoMs() >= prev.at && monoMs() - prev.at < 900 &&
      gxLocked() && readDriverEarcOn() && gxNoChange() && prev.evGen === gxEvGen) {
    var pulse = gxPulse();
    if (gxContinuous(prev.pulse, pulse) && gxPcmCarrier()) {
      gxPcmProof = { at: monoMs(), pulse: pulse, evGen: gxEvGen };
      return 8;
    }
  }
  var reported = readOutputArcChannels(aud);
  if (os.release() !== GX_KERNEL || dir !== STATE_DIR || !gxVerified(dir)) return reported;
  var input = gxInput();
  if (!/Hdmi Port No\.\s*:\s*0\b/.test(input)) return reported;
  var raw = gxRead("/proc/lgtv-driver/audio/hdmi");
  if (!/^HDMIConnected=1$/m.test(raw) || !/^N=24576$/m.test(raw) ||
      !/^SamplingRate=192000$/m.test(raw) || !/^AudioData=1$/m.test(raw) ||
      !/^Codec=PCM$/m.test(raw)) return reported;
  if (!gxInputOk(input, {index: 0})) return reported;
  var arc = gxRead("/proc/aaudio/module/ARC/status");
  if (!/Module State\s*:\s*2\b/.test(arc) || !/channel\s*:\s*8\b/.test(arc)) return 0;
  if (!gxInputOk(gxInput(), {index: 0})) return 0;
  if (!gx.guard && state && state.channels === 8 && gxLocked() && gxNoChange())
    gxPcmProof = { at: monoMs(), pulse: gxPulse(), evGen: gxEvGen };
  return 8;
}

function gxPcmCarrier() {
  var raw = gxRead("/proc/lgtv-driver/audio/hdmi");
  return /^HDMIConnected=1$/m.test(raw) && /^SamplingRate=192000$/m.test(raw) &&
    /^Codec=PCM$/m.test(raw) && /^AudioData=1$/m.test(raw) && /^N=24576$/m.test(raw);
}

// HDMI 4: only wake an existing poll early. No writes and no devctrl dumps from this timer.
function gxPcmEdge() {
  if (gx.guard || gx.pendingResetId) return false;
  if (gx.postStopUntil && monoMs() < gx.postStopUntil) return false;
  var raw = gxRead("/proc/lgtv-driver/audio/hdmi");
  if (!/^HDMIConnected=1$/m.test(raw) || !/^SamplingRate=192000$/m.test(raw) ||
      !/^Codec=PCM$/m.test(raw) || !/^AudioData=1$/m.test(raw) ||
      !/^N=24576$/m.test(raw)) return false;
  if (avrModuleLoaded() || !readDriverEarcOn()) return false;
  var arc = gxRead("/proc/aaudio/module/ARC/status");
  return gxInputOk(gxInput(), {index: 0}) &&
    /Module State\s*:\s*2\b/.test(arc) && /channel\s*:\s*8\b/.test(arc);
}

function gxWaitForPoll(enabled, next, retryAfterMs) {
  if (!enabled || os.release() !== GX_KERNEL) return setTimeout(next, 250);
  var now = monoMs();
  var lease = gx.guard;
  if (!lease && gxPendingUntil) {
    var deadline = gxPendingUntil;
    function watchOpening() {
      if (gx.guard || gxPendingUntil !== deadline || monoMs() >= deadline) return next();
      var pending = false;
      try { pending = gxCandidate(gxRead("/proc/lgtv-driver/audio/hdmi")); } catch (e) {}
      if (!pending) return next();
      setTimeout(watchOpening, 5);
    }
    return setTimeout(watchOpening, 5);
  }
  if (lease && lease.retryAt && lease.retryAt > now) return setTimeout(next, Math.max(1, lease.retryAt - now));
  if (lease && gx.phase === "probe" && gx.port && gx.port.label === 4) {
    // Wake immediately when guard IPC replies "ready" (bounded fallback 15 ms poll).
    if (lease.ready) return setTimeout(next, 1);
    var until = now + 250;
    var fired = false;
    var timer = null;
    function finishReady() {
      if (fired) return;
      fired = true;
      if (lease.onReady === finishReady) lease.onReady = null;
      if (timer && typeof clearTimeout === "function") clearTimeout(timer);
      timer = null;
      next();
    }
    lease.onReady = finishReady;
    function waitGuard() {
      if (fired) return;
      if (gx.guard !== lease || lease.ready || monoMs() >= until) return finishReady();
      timer = setTimeout(waitGuard, 15);
    }
    timer = setTimeout(waitGuard, 15);
    return;
  }
  // Preserve the full 1,050 ms settling floor on every DTS start/seek,
  // waking on the exact settling deadline instead of overshooting by up to 249 ms.
  if (lease) {
    if (gx.phase === "active" && lease.since && !avrModuleLoaded()) {
      var remain = 1050 - (now - lease.since);
      if (remain > 0) return setTimeout(next, Math.min(250, Math.max(10, remain)));
      if (retryAfterMs && retryAfterMs > now) return setTimeout(next, Math.min(250, Math.max(10, retryAfterMs - now)));
    }
    return setTimeout(next, 250);
  }
  var cap = 250;
  if (gx.pendingResetId && gx.pendingResetAt > now) cap = Math.min(cap, Math.max(10, gx.pendingResetAt - now));
  if (gx.next > now) cap = Math.min(cap, Math.max(1, gx.next - now));
  if (retryAfterMs && retryAfterMs > now) cap = Math.min(cap, Math.max(10, retryAfterMs - now));
  var initPcmBlocked = !!(gx.pendingResetId ||
    (retryAfterMs && now < retryAfterMs) ||
    (gx.postStopUntil && now < gx.postStopUntil));
  if (initPcmBlocked && !(gxSpare && gxSpare.ready)) {
    return setTimeout(next, cap);
  }
  var end = now + cap;
  function sample() {
    var cur = monoMs();
    if (end <= cur || gx.guard) return next();
    var wake = false;
    try {
      var pcmBlocked = !!(gx.pendingResetId ||
        (retryAfterMs && cur < retryAfterMs) ||
        (gx.postStopUntil && cur < gx.postStopUntil));
      wake = (!pcmBlocked && gxPcmEdge()) ||
        (!gx.pendingResetId && gxSpare && gxSpare.ready && cur >= gx.next &&
          gxCandidate(gxRead("/proc/lgtv-driver/audio/hdmi")));
    } catch (e) {
      return setTimeout(next, Math.max(0, end - monoMs()));
    }
    if (wake) return next();
    setTimeout(sample, Math.max(0, Math.min(20, end - monoMs())));
  }
  setTimeout(sample, Math.min(20, cap));
}

function syncAvrFlag(cfg, scriptDir, activeState, earcReady, pass) {
  if (!activeState) activeState = { channels: 0, failSig: "", failCount: 0, retryAfterMs: 0 };
  var backoffMs = [150, 300, 600, 1200, 5000];
  var result = false;
  var nowTick = monoMs();
  var postStopBlocked = !!(gx.justStopped || gx.pendingResetId ||
    (!gx.guard && gx.postStopUntil && nowTick < gx.postStopUntil));
  var wantReady = !postStopBlocked && earcReady;

  // Lock-free steady-state fast path (avoids avr.lock fsyncSync 14,400x/hr and zero devctrl dumps when !loaded).
  if (cfg && cfg.avrFixEnabled !== undefined) {
    var fastLoaded = avrModuleLoaded();
    if (!wantReady || !cfg.avrFixEnabled) {
      if (!fastLoaded) {
        activeState.channels = 0;
        activeState.failSig = "";
        activeState.failCount = 0;
        activeState.retryAfterMs = 0;
        return false;
      }
    } else if (!fastLoaded) {
      var fastAud0 = readActiveHdmiAudio();
      if (fastAud0.sampleRate !== 192000 || fastAud0.codec !== "PCM") {
        activeState.failSig = "";
        activeState.failCount = 0;
        activeState.retryAfterMs = 0;
        return false;
      }
      if (gx.guard && (gx.phase !== "active" || !gx.guard.since || (nowTick - gx.guard.since) < 1050)) {
        return false;
      }
      if (activeState.retryAfterMs && nowTick < activeState.retryAfterMs && activeState.failSig) {
        var fastSuffix = "|" + fastAud0.sampleRate + "|" + fastAud0.codec;
        if (activeState.failSig.slice(-fastSuffix.length) === fastSuffix) {
          var liveCh0 = gx.guard ? 8 : gxPcmChannels(fastAud0, scriptDir, activeState);
          var chSuffix = "|" + liveCh0 + fastSuffix;
          if ((liveCh0 === 2 || liveCh0 === 8) &&
              activeState.failSig.slice(-chSuffix.length) === chSuffix) {
            return false;
          }
        }
      }
    } else if ((activeState.channels === 2 || activeState.channels === 8) && gxHwHealthy(activeState.channels)) {
      var fastAud1 = readActiveHdmiAudio();
      if (fastAud1.sampleRate === 192000 && fastAud1.codec === "PCM" &&
          (!gx.guard || gxReady(pass, activeState))) {
        var fastCh = gx.guard ? 8 : gxPcmChannels(fastAud1, scriptDir, activeState);
        if (fastCh === activeState.channels) {
          activeState.failSig = "";
          activeState.failCount = 0;
          activeState.retryAfterMs = 0;
          return true;
        }
      }
    }
  }

  withAvrLock(function () {
    var liveCfg = loadConfig();
    var ko = avrKoPath(scriptDir);
    if (!earcReady || !liveCfg.avrFixEnabled || !ko) {
      if (avrModuleLoaded()) unloadAvrModuleUnlocked();
      if (!liveCfg.avrFixEnabled) clearAvrLastError();
      activeState.channels = 0;
      activeState.failSig = "";
      activeState.failCount = 0;
      activeState.retryAfterMs = 0;
      return;
    }
    var aud = readActiveHdmiAudio();
    if (!postStopBlocked && aud.sampleRate === 192000 && aud.codec === "PCM" && (!gx.guard || gxReady(pass, activeState))) {
      var ch = gx.guard ? 8 : gxPcmChannels(aud, scriptDir, activeState);
      if (ch === 2 || ch === 8) {
        var loaded = avrModuleLoaded();
        var curSig = ko + "|" + ch + "|" + aud.sampleRate + "|" + aud.codec;
        if (loaded) {
          clearAvrLastError();
          var hwRate = readAvrSysfsParam("hw_rate");
          if (hwRate && hwRate !== "192000") {
            unloadAvrModuleUnlocked();
            activeState.channels = 0;
            activeState.failSig = curSig;
            activeState.failCount = 0;
            activeState.retryAfterMs = monoMs() + 1000;
            return;
          }
        }
        var needReload = (!loaded || activeState.channels !== ch || !gxHwHealthy(ch));
        if (needReload) {
          if ((!gx.guard && gxPcmProof && gxPcmChannels(aud, scriptDir, activeState, true) !== ch) ||
              (pass && gx.guard && loaded && !gxReady())) {
            if (loaded) unloadAvrModuleUnlocked();
            activeState.channels = 0;
            return;
          }
          var nowMs = monoMs();
          if (!loaded && activeState.failSig === curSig && activeState.retryAfterMs && nowMs < activeState.retryAfterMs) {
            return;
          }
          if (typeof readDriverEarcOn === "function" && readDriverEarcOn() === false) {
            if (loaded) unloadAvrModuleUnlocked();
            activeState.channels = 0;
            return;
          }
          if (loaded) unloadAvrModuleUnlocked();
          var loadRes = loadAvrModule(ko, ch);
          if (loadRes.ok) {
            activeState.channels = ch;
            activeState.failSig = "";
            activeState.failCount = 0;
            activeState.retryAfterMs = 0;
            result = true;
          } else {
            var count = (activeState.failSig === curSig) ? (activeState.failCount || 0) : 0;
            var delayMs = backoffMs[Math.min(count, backoffMs.length - 1)];
            activeState.channels = 0;
            activeState.failSig = curSig;
            activeState.failCount = count + 1;
            activeState.retryAfterMs = monoMs() + delayMs;
          }
        } else if (loaded) {
          activeState.failSig = "";
          activeState.failCount = 0;
          activeState.retryAfterMs = 0;
          result = true;
        }
        return;
      }
      // Fail CLOSED when gxPcmChannels() returns 0 (settling/invalid): fall through to unload.
    }
    activeState.failSig = "";
    activeState.failCount = 0;
    activeState.retryAfterMs = 0;
    if (avrModuleLoaded()) {
      unloadAvrModuleUnlocked();
      activeState.channels = 0;
    }
  }, false);
  return result;
}

function isWatcherCmdline(cmd) {
  return (cmd.indexOf("earc_192k.js") !== -1 || cmd.indexOf("earc_192k.py") !== -1);
}

function watcherPidInfo() {
  try {
    var rdir = getRunDir();
    var pfile = path.join(rdir, "watch.pid");
    var st = fs.lstatSync(pfile);
    if (!st.isFile() || st.isSymbolicLink() || st.uid !== 0) return null;
    var parts = fs.readFileSync(pfile, 'utf8').trim().split(/\s+/);
    if (parts.length !== 2) return null;
    var pid = parseInt(parts[0], 10);
    var expectedStart = parts[1];
    if (!pid || pid <= 1) return null;
    if (procStarttime(pid) !== expectedStart) return null;
    var cmd = fs.readFileSync("/proc/" + pid + "/cmdline", 'utf8');
    if (!isWatcherCmdline(cmd)) return null;
    return pid;
  } catch (e) {
    return null;
  }
}

function findRunningWatcherPids() {
  var myPid = process.pid;
  var pids = [];
  var pFromFile = watcherPidInfo();
  if (pFromFile !== null && pFromFile !== myPid) pids.push(pFromFile);
  var entries = [];
  try { entries = fs.readdirSync("/proc"); } catch (e) { entries = []; }
  for (var i = 0; i < entries.length; i++) {
    if (!/^\d+$/.test(entries[i])) continue;
    var pid = parseInt(entries[i], 10);
    if (pid <= 1 || pid === myPid || pids.indexOf(pid) !== -1) continue;
    var cpath = "/proc/" + pid + "/cmdline";
    try {
      var st = fs.lstatSync(cpath);
      if (st.uid !== 0) continue;
      var raw = fs.readFileSync(cpath, 'utf8');
      if (isWatcherCmdline(raw) && /--watch(?:-daemon)?(?:\0|\s|$)/.test(raw)) {
        pids.push(pid);
      }
    } catch (e) {}
  }
  return pids;
}

function stopWatcher() {
  var pids = findRunningWatcherPids();
  var i;
  for (i = 0; i < pids.length; i++) {
    try { process.kill(pids[i], 'SIGTERM'); } catch (e) {}
  }
  if (pids.length) {
    for (i = 0; i < 15; i++) {
      if (!findRunningWatcherPids().length) break;
      sleepMsSync(100);
    }
    var remaining = findRunningWatcherPids();
    if (remaining.length) {
      for (i = 0; i < remaining.length; i++) {
        try { process.kill(remaining[i], 'SIGKILL'); } catch (e) {}
      }
      for (i = 0; i < 5; i++) {
        if (!findRunningWatcherPids().length) break;
        sleepMsSync(100);
      }
    }
  }
  var pfiles = [path.join(getRunDir(), "watch.pid"), "/tmp/earc-192k-watch.pid"];
  for (i = 0; i < pfiles.length; i++) {
    try {
      var st = fs.lstatSync(pfiles[i]);
      if (st.uid === 0 && st.isFile() && !st.isSymbolicLink()) {
        fs.unlinkSync(pfiles[i]);
      }
    } catch (e) {}
  }
}

function migrateLegacyV1State() {
  var legacyDir = "/tmp/earc-192k-stock";
  var st;
  try { st = fs.lstatSync(legacyDir); } catch (e) { return; }
  if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== 0) return;
  var ledger = loadLedger();
  var dirty = false;
  var ports = discoverPorts();
  for (var i = 0; i < ports.length; i++) {
    var portIdx = ports[i][0];
    var rwPath = ports[i][1];
    var key = "port" + portIdx;
    if (Object.prototype.hasOwnProperty.call(ledger, key)) continue;
    var bfile = path.join(legacyDir, key + ".edid");
    try {
      var bst = fs.lstatSync(bfile);
      if (!bst.isFile() || bst.isSymbolicLink() || bst.uid !== 0) continue;
      var stockEdid = parseEdidText(fs.readFileSync(bfile));
      var curEdid = parseEdidText(fs.readFileSync(rwPath));
      if (!stockEdid || !curEdid || stockEdid.length !== curEdid.length) continue;
      var stockMeta = inspectEdidCta(stockEdid);
      if (!stockMeta.lpcmSads.length) continue;
      var sim = computeEdidUnlockPatch(stockEdid, stockMeta.lpcmSads);
      if (sim.edits.length && bufEquals(sim.patched, curEdid)) {
        ledger[key] = {
          patchedSha256: sha256Hex(curEdid),
          origSha256: sha256Hex(stockEdid),
          edits: sim.edits
        };
        dirty = true;
      }
    } catch (e) {}
  }
  if (dirty) saveLedger(ledger);
  rmTreeSync(legacyDir);
}

function startWatcherBg(targetJs) {
  if (watcherPidInfo() !== null) return;
  var nodeExe = process.execPath || "/usr/bin/node";
  var child = cp.spawn(nodeExe, [targetJs, "--watch-daemon"], {
    detached: true,
    stdio: 'ignore'
  });
  child.unref();
  for (var i = 0; i < 10; i++) {
    if (watcherPidInfo() !== null) break;
    sleepMsSync(100);
  }
}

function optimizeLgSettings(portsMeta, cfg) {
  lunaSetSettings({
    category: "sound",
    settings: { soundOutput: "external_arc" }
  });
  sleepMsSync(250);
  var rSound = lunaSetSettings({
    category: "sound",
    settings: { eArcSupport: "on", soundOutputDigital: "passThrough" }
  });
  if (!rSound || rSound.returnValue !== true) {
    lunaSetSettings({
      category: "sound",
      settings: { soundOutputDigital: "passThrough" }
    });
    lunaSetSettings({
      category: "sound",
      settings: { eARCSupport: "on" }
    });
  }
  var topo = getEarcTopology(cfg, false);
  if (!earcSettingsValid(topo)) {
    lunaSetSettings({
      category: "sound",
      settings: { eARCSupport: "on" }
    });
  }
  var existingKeys = Object.keys(topo.hdmiFmt || {});
  var i;
  if (!existingKeys.length) {
    for (i = 0; i < portsMeta.length; i++) {
      existingKeys.push("hdmi" + portsMeta[i].hdmi);
    }
  }
  var fmtMap = {};
  var count = 0;
  for (i = 0; i < existingKeys.length; i++) {
    var k = String(existingKeys[i]);
    if (/^hdmi\d+$/.test(k)) {
      fmtMap[k] = "bitstream";
      count++;
    }
  }
  if (count > 0) {
    lunaSetSettings({
      category: "option",
      settings: { hdmiInputAudioFormat: fmtMap }
    });
  }
}

function sq(s) {
  return "'" + String(s).replace(/'/g, "'\\''") + "'";
}

function ensureInstalled(scriptPath, fromApp) {
  ensureSecureDir(STATE_DIR);
  var absScript = path.resolve(scriptPath);
  var srcDir = path.dirname(absScript);
  var targetJs = path.join(STATE_DIR, "earc_192k.js");
  var legacyPy = path.join(STATE_DIR, "earc_192k.py");
  var changedCode = false;

  // Stop any running legacy Python watcher BEFORE writing targetJs, updating config, or migrating state
  if (existsSyncSafe(legacyPy) || existsSyncSafe("/tmp/earc-192k-watch.pid")) {
    changedCode = true;
    stopWatcher();
  }

  var srcBuf = fs.readFileSync(absScript);
  var oldBuf = null;
  if (isFileSyncSafe(targetJs)) {
    try { oldBuf = fs.readFileSync(targetJs); } catch (e) { oldBuf = null; }
  }
  if (!oldBuf || !bufEquals(srcBuf, oldBuf)) {
    changedCode = true;
    atomicWriteBytes(targetJs, srcBuf, 493);
  }

  // Clean up legacy <=1.0.3 Python payload if upgrading
  if (existsSyncSafe(legacyPy)) {
    changedCode = true;
    try { fs.unlinkSync(legacyPy); } catch (e) {}
  }

  // Copy any bundled exact-kernel AVR helper .ko files
  var srcEntries = [];
  try { srcEntries = fs.readdirSync(srcDir); } catch (e) { srcEntries = []; }
  for (var i = 0; i < srcEntries.length; i++) {
    var name = srcEntries[i];
    if (!/^earc_avr_flag_.*\.ko$/.test(name)) continue;
    var koFile = path.join(srcDir, name);
    var dstKo = path.join(STATE_DIR, name);
    try {
      var koBuf = fs.readFileSync(koFile);
      var dstBuf = isFileSyncSafe(dstKo) ? fs.readFileSync(dstKo) : null;
      if (!dstBuf || !bufEquals(koBuf, dstBuf)) {
        atomicWriteBytes(dstKo, koBuf, 384);
      }
    } catch (e) {}
  }

  var nodeExe = process.execPath || "/usr/bin/node";
  var bootSh = path.join(STATE_DIR, "boot.sh");
  var bootTxt = "#!/bin/sh\n" + sq(nodeExe) + " " + sq(targetJs) + " --boot >/dev/null 2>&1\n";
  atomicWriteBytes(bootSh, bufFrom(bootTxt, 'utf8'), 493);

  if (isDirSyncSafe("/var/lib/webosbrew/init.d")) {
    try {
      if (existsSyncSafe(INIT_HOOK)) fs.unlinkSync(INIT_HOOK);
      fs.symlinkSync(bootSh, INIT_HOOK);
    } catch (e) {}
  }

  var cfg = loadConfig();
  var origin = "";
  if (fromApp || absScript.indexOf(APP_ID) !== -1) {
    origin = absScript;
  } else {
    var prevOrigin = cfg.appOrigin || "";
    origin = (prevOrigin && existsSyncSafe(prevOrigin)) ? prevOrigin : "";
  }
  if (cfg.appOrigin !== origin) {
    cfg.appOrigin = origin;
    saveConfig(cfg);
  }

  migrateLegacyV1State();
  if (changedCode) {
    stopWatcher();
  }
  return { target: targetJs, upgraded: changedCode };
}

function performUninstall(cfg) {
  cfg.enabled = false;
  cfg.avrFixEnabled = false;
  try { saveConfig(cfg); } catch (e0) {}
  stopWatcher();
  unloadAvrModule(true);
  clearAvrLastError();
  var restored = syncPorts(cfg).changed;
  if (existsSyncSafe(INIT_HOOK)) {
    try { fs.unlinkSync(INIT_HOOK); } catch (e) {}
  }
  var unresolved = Object.keys(loadLedger()).length > 0;
  if (!unresolved && existsSyncSafe(RUN_PRIMARY)) {
    rmTreeSync(RUN_PRIMARY);
  }
  if (existsSyncSafe(STATE_DIR)) {
    if (unresolved) {
      var entries = [];
      try { entries = fs.readdirSync(STATE_DIR); } catch (e) { entries = []; }
      for (var i = 0; i < entries.length; i++) {
        if (entries[i] !== "run") {
          rmTreeSync(path.join(STATE_DIR, entries[i]));
        }
      }
    } else {
      rmTreeSync(STATE_DIR);
    }
  }
  return restored;
}

function collectStatus(scriptDir) {
  var portsRaw = discoverPorts();
  if (!portsRaw.length) {
    return {
      ok: false,
      version: VERSION,
      kernelRelease: (function () { try { return os.release() || ""; } catch (e) { return ""; } })(),
      error: "This LG TV model does not expose /proc HDMI EDID controls."
    };
  }

  var cfg = loadConfig();
  var topo = getEarcTopology(cfg, false);
  var audioLive = readActiveHdmiAudio();
  var ledger = loadLedger();
  var koSupported = avrKoPath(scriptDir) !== null;

  var ports = [];
  var i;
  for (i = 0; i < portsRaw.length; i++) {
    var portIdx = portsRaw[i][0];
    var rwPath = portsRaw[i][1];
    var edid = null;
    try { edid = parseEdidText(fs.readFileSync(rwPath)); } catch (e) {}
    if (!edid) continue;
    var m = inspectEdidCta(edid);
    var hdmiLabel = (m.physPort !== null) ? m.physPort : (portIdx + 1);
    var vid = readPortVideoStatus(portIdx, path.dirname(rwPath));
    var isEarc = topo.topologyReady && (hdmiLabel === topo.arcPort);
    var fmtSetting = String((topo.hdmiFmt && topo.hdmiFmt["hdmi" + hdmiLabel]) || "bitstream");
    ports.push({
      hdmi: hdmiLabel,
      portIndex: portIdx,
      isEarcPort: isEarc,
      unlocked192k: m.unlocked192k,
      ownedByApp: Object.prototype.hasOwnProperty.call(ledger, "port" + portIdx),
      hasBitstreamSads: m.hasBitstreamSads,
      inputFormat: fmtSetting,
      connected: vid.connected,
      resolution: vid.resolution,
      dolbyVision: vid.dolbyVision
    });
  }

  ports.sort(function (a, b) { return a.hdmi - b.hdmi; });
  var earcActive = isEarcLinkActive(topo);
  var settingsOk = earcSettingsValid(topo);
  var nonEarcPorts = ports.filter(function (p) { return !p.isEarcPort; });
  var unlockedCount = 0;
  var allInputsPcm = nonEarcPorts.length > 0;
  for (i = 0; i < nonEarcPorts.length; i++) {
    if (nonEarcPorts[i].unlocked192k) unlockedCount++;
    if (String(nonEarcPorts[i].inputFormat || "").toLowerCase() !== "pcm") allInputsPcm = false;
  }

  var modLoadedNow = avrModuleLoaded();
  if (modLoadedNow || !cfg.avrFixEnabled) {
    clearAvrLastError();
  }
  var avrErr = (cfg.avrFixEnabled && koSupported && !modLoadedNow) ? readAvrLastError() : "";

  var standbyReason = "";
  var avrActiveCfg = Boolean(cfg.avrFixEnabled && koSupported);
  if (cfg.enabled || avrActiveCfg) {
    if (!earcActive) {
      standbyReason = "Waiting for active eARC connection";
    } else if (!settingsOk) {
      standbyReason = "LG Pass-Through setting needed";
    } else if (unlockedCount === 0 && !(avrActiveCfg && modLoadedNow)) {
      if (cfg.enabled) {
        standbyReason = allInputsPcm
          ? "HDMI Input Audio Format is set to PCM (click Auto-Fix below)"
          : "Waiting for eligible HDMI input";
      } else {
        standbyReason = "Turn on Switch 1 if your receiver does not advertise 192 kHz";
      }
    }
  }

  return {
    ok: true,
    version: VERSION,
    enabled: cfg.enabled,
    avrFixEnabled: cfg.avrFixEnabled && koSupported,
    avrFixSupported: koSupported,
    avrFixActiveNow: modLoadedNow,
    avrFixError: avrErr,
    kernelRelease: (function () { try { return os.release() || ""; } catch (e) { return ""; } })(),
    watcherRunning: watcherPidInfo() !== null,
    bootHookInstalled: existsSyncSafe(INIT_HOOK),
    arcHDMIPort: topo.arcPort,
    arcActivation: topo.activation || "none",
    earcLinkActive: earcActive,
    lgSettingsOk: settingsOk,
    unlockedInputCount: unlockedCount,
    hpdSupported: Boolean(discoverHdmiV4l2Hpd()[0]),
    standbyReason: standbyReason,
    liveHdmiAudio: audioLive,
    ports: ports
  };
}

function readEdidFingerprints() {
  var fps = {};
  var ports = discoverPorts();
  for (var i = 0; i < ports.length; i++) {
    try {
      fps[ports[i][0]] = md5Hex(fs.readFileSync(ports[i][1]));
    } catch (e) {}
  }
  return fps;
}

function fingerprintsEqual(a, b) {
  var ka = Object.keys(a);
  var kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (var i = 0; i < ka.length; i++) {
    if (a[ka[i]] !== b[ka[i]]) return false;
  }
  return true;
}

function bootMonoDeltaMs() {
  var up = readProcUptimeSec();
  if (up > 0) return Math.round(up * 1000) - monoMs();
  return Date.now() - monoMs();
}

function readFastSignalState(fallbackEarcOn) {
  var drvEarc = readDriverEarcOn();
  var earcOn = (drvEarc === null) ? Boolean(fallbackEarcOn) : drvEarc;
  var ports = discoverPorts();
  var parts = [earcOn ? "E1" : "E0"];
  var pin5vByPort = {};
  for (var i = 0; i < ports.length; i++) {
    var pIdx = ports[i][0];
    var pDir = path.dirname(ports[i][1]);
    var vid = readPortVideoStatus(pIdx, pDir);
    pin5vByPort[pIdx] = vid.pin5v;
    parts.push("p" + pIdx + ":" + (vid.has5v ? "1" : "0") + (vid.connected ? "1" : "0") + (vid.pin5v === true ? "V" : (vid.pin5v === false ? "v" : "?")));
  }
  return {
    earcOn: earcOn,
    pin5vByPort: pin5vByPort,
    sig: parts.join("|")
  };
}

function runWatchDaemon(scriptDir) {
  try {
    process.on('SIGHUP', function () {});
  } catch (e0) {}

  var rdir = getRunDir();
  var dlockPath = path.join(rdir, "daemon.lock");
  try {
    acquireLockFile(dlockPath, 100);
  } catch (e) {
    return;
  }

  var cleanup = function () {
    releaseLockFile(dlockPath);
  };
  // Use default OS SIGTERM disposition so stopWatcher() terminates the daemon immediately
  // even while blocked in synchronous lock acquisition; daemon.lock self-heals on dead PID.
  process.on('exit', cleanup);

  var myPid = process.pid;
  var stTicks = procStarttime(myPid) || "0";
  var pfile = path.join(rdir, "watch.pid");
  atomicWriteBytes(pfile, bufFrom(myPid + " " + stTicks + "\n", 'ascii'), 384);

  var lastFps = {};
  var lastSignalSig = "";
  var lastDriverEarcOn = null;
  var lastTopoCheck = -15000;
  var lastEarcReady = false;
  var hasCompletedFirstTopo = false;
  var lastBootDelta = bootMonoDeltaMs();
  var pendingWakeResyncUntil = 0;
  var pin5vLowTicks = {};
  var pendingPortWakeUntil = {};
  var lastPortPulseMs = {};
  var avrState = { channels: 0, failSig: "", failCount: 0, retryAfterMs: 0 };
  if (avrModuleLoaded()) {
    var initCh = parseInt(readAvrSysfsParam("channels") || "0", 10);
    if (initCh === 2 || initCh === 8) {
      avrState.channels = initCh;
    }
  }
  if (os.release() === GX_KERNEL) {
    try { gxInitEvents(); } catch (eInitEv) {}
    try { gxCleanStaleOwner(); } catch (eCleanOwn) {}
    try { gxVerified(scriptDir); } catch (eVer) {}
  }

  var cfgCache = null;
  var cfgCacheAt = 0;
  var cfgCacheKey = "";
  var cfgPath = path.join(STATE_DIR, "config.json");
  function loadConfigFast(nowMs) {
    var key = "";
    try {
      var st = fs.lstatSync(cfgPath);
      if (st.isFile() && !st.isSymbolicLink() && st.uid === 0) {
        key = st.ino + ":" + st.size + ":" + st.mtime.getTime();
      }
    } catch (eCfg) {}
    if (cfgCache && key && key === cfgCacheKey && (nowMs - cfgCacheAt) < 5000) {
      return cfgCache;
    }
    cfgCache = loadConfig();
    cfgCacheAt = nowMs;
    cfgCacheKey = key;
    return cfgCache;
  }

  function avrPollLoop(remaining, done) {
    if (remaining <= 0) {
      done();
      return;
    }
    var cfgTick = null;
    try {
      var tickTime = monoMs();
      cfgTick = loadConfigFast(tickTime);
      if (avrState.lastTick && tickTime - avrState.lastTick > 750 && os.release() === GX_KERNEL)
        gxTrace("poll gap " + (tickTime - avrState.lastTick));
      avrState.lastTick = tickTime;
      var pass = gxTick(cfgTick, scriptDir, lastEarcReady);
      if (!cfgTick.avrFixEnabled || avrKoPath(scriptDir) === null) {
        if (avrModuleLoaded()) {
          unloadAvrModule(false);
        }
        avrState.channels = 0;
        done();
        return;
      }
      syncAvrFlag(cfgTick, scriptDir, avrState, lastEarcReady, pass);
    } catch (e) {}
    var watchEdge = lastEarcReady && cfgTick && cfgTick.avrFixEnabled &&
      avrState.channels === 0 && scriptDir === STATE_DIR;
    gxWaitForPoll(watchEdge, function () { avrPollLoop(remaining - 1, done); }, avrState.retryAfterMs);
  }

  function tick() {
    var nextDelay = 3000;
    try {
      if (os.release() === GX_KERNEL) {
        try { gxRetryPendingReset(monoMs()); } catch (ePr) {}
      }
      var cfg = loadConfig();
      var origin = cfg.appOrigin || "";
      if (origin && !existsSyncSafe(origin)) {
        // User deleted the app from LG Home Screen -> auto-clean everything!
        withTxLock(function () { performUninstall(cfg); });
        cleanup();
        process.exit(0);
        return;
      }

      if (!shouldRunWatcher(cfg, scriptDir)) {
        if (avrModuleLoaded()) {
          unloadAvrModule(false);
        }
        avrState.channels = 0;
        try {
          var pidParts = fs.readFileSync(pfile, 'utf8').trim().split(/\s+/);
          if (parseInt(pidParts[0], 10) === myPid) {
            fs.unlinkSync(pfile);
          }
        } catch (pe) {}
        cleanup();
        return;
      }

      var curEnabled = Boolean(cfg.enabled);
      var now = monoMs();
      var curBootDelta = bootMonoDeltaMs();
      var strJustResumed = (curBootDelta - lastBootDelta) >= 10000;
      lastBootDelta = curBootDelta;
      if (strJustResumed) {
        _CACHED_ACTIVE_LINKS = {};
        if (curEnabled) {
          pendingWakeResyncUntil = now + 30000;
        }
      }

      var curFps = curEnabled ? readEdidFingerprints() : {};
      var curSig = readFastSignalState(lastEarcReady);
      var earcJustWoke = (lastDriverEarcOn === false && curSig.earcOn === true);

      var pKeys = Object.keys(curSig.pin5vByPort);
      var pkIdx, pKey, pVal;
      for (pkIdx = 0; pkIdx < pKeys.length; pkIdx++) {
        pKey = pKeys[pkIdx];
        pVal = curSig.pin5vByPort[pKey];
        if (pVal === false) {
          pin5vLowTicks[pKey] = (pin5vLowTicks[pKey] || 0) + 1;
        } else if (pVal === true) {
          if ((pin5vLowTicks[pKey] || 0) >= 2 && curEnabled) {
            pendingPortWakeUntil[pKey] = now + 30000;
          }
          pin5vLowTicks[pKey] = 0;
        } else {
          pin5vLowTicks[pKey] = 0;
        }
      }

      var duePorts = {};
      var hasPendingPortWake = false;
      var pwKeys = Object.keys(pendingPortWakeUntil);
      for (pkIdx = 0; pkIdx < pwKeys.length; pkIdx++) {
        pKey = pwKeys[pkIdx];
        if (pendingPortWakeUntil[pKey] > now) {
          if (curSig.pin5vByPort[pKey] !== false && (now - (lastPortPulseMs[pKey] || -60000)) >= 15000) {
            duePorts[pKey] = true;
            hasPendingPortWake = true;
          }
        } else {
          delete pendingPortWakeUntil[pKey];
        }
      }
      var hasPendingStr = (pendingWakeResyncUntil > now);
      if (!hasPendingStr) {
        pendingWakeResyncUntil = 0;
      }

      if (
        strJustResumed ||
        hasPendingStr ||
        hasPendingPortWake ||
        !fingerprintsEqual(curFps, lastFps) ||
        curSig.sig !== lastSignalSig ||
        (now - lastTopoCheck) >= 15000
      ) {
        gxTopologyRefresh();
        withTxLock(function () {
          var freshCfg = loadConfig();
          cfg = freshCfg;
          curEnabled = Boolean(freshCfg.enabled);
          var prevEarcReady = lastEarcReady;
          var steadyGx = hasCompletedFirstTopo && prevEarcReady &&
            !strJustResumed && !hasPendingStr && !hasPendingPortWake && !earcJustWoke &&
            curSig.earcOn && lastDriverEarcOn && fingerprintsEqual(curFps, lastFps) &&
            os.release() === GX_KERNEL && gx.verified === true;
          var topo = getEarcTopology(freshCfg, true, steadyGx);
          var nowReady = topo.topologyReady && earcSettingsValid(topo) && isEarcLinkActive(topo);
          if ((lastDriverEarcOn === false && topo.driverEarcOn) || (hasCompletedFirstTopo && !prevEarcReady && nowReady)) {
            earcJustWoke = true;
          }
          lastEarcReady = nowReady;
          hasCompletedFirstTopo = true;
          var syncRes = syncPorts(freshCfg, topo, true);
          var skipLabels = {};
          var pulsedNow = {};
          var si;
          for (si = 0; si < syncRes.pulsed.length; si++) {
            skipLabels[syncRes.pulsed[si]] = true;
          }
          if (syncRes.pulsedIndices) {
            var spKeys = Object.keys(syncRes.pulsedIndices);
            for (si = 0; si < spKeys.length; si++) {
              pulsedNow[spKeys[si]] = true;
            }
          }
          if (curEnabled && lastEarcReady) {
            var failedNow = {};
            var fKeys;
            if (earcJustWoke || strJustResumed || hasPendingStr) {
              pulseConnectedInputs(topo, freshCfg, true, {
                recommitEdid: true,
                skipLabels: skipLabels,
                pulsedIdxOut: pulsedNow,
                failedIdxOut: failedNow
              });
              pendingWakeResyncUntil = 0;
              pendingPortWakeUntil = {};
              fKeys = Object.keys(failedNow);
              for (si = 0; si < fKeys.length; si++) {
                pendingPortWakeUntil[fKeys[si]] = now + 30000;
              }
            } else if (hasPendingPortWake) {
              pulseConnectedInputs(topo, freshCfg, true, {
                recommitEdid: true,
                onlyPortIndices: duePorts,
                skipLabels: skipLabels,
                pulsedIdxOut: pulsedNow,
                failedIdxOut: failedNow
              });
              var dpKeys = Object.keys(duePorts);
              for (si = 0; si < dpKeys.length; si++) {
                if (!failedNow[dpKeys[si]]) {
                  delete pendingPortWakeUntil[dpKeys[si]];
                }
              }
            }
          }
          var pNowMs = monoMs();
          var pnKeys = Object.keys(pulsedNow);
          for (si = 0; si < pnKeys.length; si++) {
            lastPortPulseMs[pnKeys[si]] = pNowMs;
          }
        });
        lastFps = curEnabled ? readEdidFingerprints() : {};
        var postSig = readFastSignalState(lastEarcReady);
        lastSignalSig = postSig.sig;
        lastDriverEarcOn = postSig.earcOn;
        lastTopoCheck = monoMs();
      } else {
        lastDriverEarcOn = curSig.earcOn;
      }

      if (cfg.avrFixEnabled && avrKoPath(scriptDir) !== null) {
        avrPollLoop(12, function () { setTimeout(tick, 50); });
        return;
      } else {
        if (avrModuleLoaded()) {
          unloadAvrModule(false);
          avrState.channels = 0;
        }
      }
    } catch (e) {
      nextDelay = 3000;
    }
    setTimeout(tick, nextDelay);
  }

  tick();
}

function execTextSafe(bin, args, timeoutMs) {
  try {
    var out = cp.execFileSync(bin, args || [], {
      encoding: 'utf8',
      timeout: timeoutMs || 3000,
      stdio: ['ignore', 'pipe', 'ignore']
    });
    return String(out || "");
  } catch (e) {
    return "";
  }
}

function matchesKernelSymFilter(sym) {
  if (!sym) return false;
  var dotIdx = sym.indexOf('.');
  var base = dotIdx > 0 ? sym.slice(0, dotIdx) : sym;
  if (
    base === "_stext" ||
    base === "printk" ||
    base === "_printk" ||
    base === "param_set_uint" ||
    base === "param_get_uint"
  ) {
    return true;
  }
  return (
    sym.indexOf("audio_hal_earc_") === 0 ||
    sym.indexOf("MIXED_IP_AUDIO_SetEarc") === 0 ||
    sym.indexOf("AUDIO_SetEarc") === 0 ||
    sym.indexOf("_SetEarc") === 0 ||
    sym.indexOf("gEarc") === 0 ||
    sym.indexOf("earc_") === 0 ||
    sym.indexOf("aud_") === 0 ||
    sym.indexOf("output_") === 0
  );
}

function scanFilteredKallsyms() {
  var kpath = "/proc/kallsyms";
  if (!existsSyncSafe(kpath)) {
    return { lines: [], count: 0, allZero: true };
  }
  var fd = -1;
  var chunkBuf = bufAlloc(65536);
  var carry = "";
  var matched = [];
  var nonZero = 0;
  function handleLine(line) {
    var trimmed = line.trim();
    if (!trimmed) return;
    var tabIdx = trimmed.indexOf('\t');
    var core = tabIdx >= 0 ? trimmed.slice(0, tabIdx).trim() : trimmed;
    var parts = core.split(/\s+/);
    if (parts.length < 3) return;
    if (matchesKernelSymFilter(parts[2])) {
      matched.push(trimmed);
      if (!/^0+$/.test(parts[0])) {
        nonZero++;
      }
    }
  }
  try {
    fd = fs.openSync(kpath, 0);
    while (true) {
      var n = fs.readSync(fd, chunkBuf, 0, chunkBuf.length, null);
      if (!n || n <= 0) break;
      var str = carry + chunkBuf.slice(0, n).toString('utf8');
      var nl = str.lastIndexOf('\n');
      if (nl < 0) {
        carry = str;
      } else {
        var block = str.slice(0, nl);
        carry = str.slice(nl + 1);
        var arr = block.split('\n');
        for (var i = 0; i < arr.length; i++) {
          handleLine(arr[i]);
        }
      }
    }
    if (carry) handleLine(carry);
  } catch (e) {
  } finally {
    if (fd >= 0) {
      try { fs.closeSync(fd); } catch (ce) {}
    }
  }
  return {
    lines: matched,
    count: matched.length,
    allZero: matched.length === 0 || nonZero === 0
  };
}

function collectFilteredKallsyms(onAbortCleanup) {
  var res = scanFilteredKallsyms();
  var kptrPath = "/proc/sys/kernel/kptr_restrict";
  if (res.allZero && existsSyncSafe("/proc/kallsyms") && existsSyncSafe(kptrPath)) {
    var origVal = null;
    try {
      origVal = fs.readFileSync(kptrPath, 'utf8');
    } catch (e0) {
      origVal = null;
    }
    if (origVal !== null && origVal.trim() !== "0") {
      var expectedTrim = origVal.trim();
      var writeAttempted = false;
      var writeZeroOk = false;
      var sigSpecs = [
        ["SIGINT", 130],
        ["SIGTERM", 143],
        ["SIGHUP", 129]
      ];
      var attached = [];
      for (var s = 0; s < sigSpecs.length; s++) {
        (function (sigName, exitCode) {
          var handler = function () {
            if (writeAttempted) {
              try { fs.writeFileSync(kptrPath, origVal); } catch (se) {}
            }
            if (onAbortCleanup) {
              try { onAbortCleanup(); } catch (ce) {}
            }
            process.exit(exitCode);
          };
          try {
            process.on(sigName, handler);
            attached.push([sigName, handler]);
          } catch (pe) {}
        })(sigSpecs[s][0], sigSpecs[s][1]);
      }
      try {
        try {
          writeAttempted = true;
          fs.writeFileSync(kptrPath, "0\n");
          writeZeroOk = true;
          res = scanFilteredKallsyms();
        } catch (e1) {
        } finally {
          if (writeAttempted) {
            var restoreErr = null;
            try {
              fs.writeFileSync(kptrPath, origVal);
            } catch (re1) {
              restoreErr = re1;
            }
            var readBack = null;
            try {
              readBack = fs.readFileSync(kptrPath, 'utf8').trim();
            } catch (re2) {
              if (!restoreErr) restoreErr = re2;
            }
            if ((writeZeroOk && restoreErr) || readBack !== expectedTrim) {
              throw new Error(
                "Failed to restore " + kptrPath + " to " + expectedTrim +
                (restoreErr && restoreErr.message ? (" (" + restoreErr.message + ")") : "")
              );
            }
          }
        }
      } finally {
        for (var r = 0; r < attached.length; r++) {
          try { process.removeListener(attached[r][0], attached[r][1]); } catch (rme) {}
        }
      }
    }
  }
  return res;
}

function findSmallStockKo(modRoot) {
  var bestPath = null;
  var bestSize = 204800;
  function walk(dir, depth) {
    if (depth > 6) return;
    var entries = [];
    try { entries = fs.readdirSync(dir); } catch (e) { return; }
    for (var i = 0; i < entries.length; i++) {
      var name = entries[i];
      if (name === "build" || name === "source" || name.indexOf("earc_avr_flag") === 0) continue;
      var full = path.join(dir, name);
      var st;
      try { st = fs.lstatSync(full); } catch (se) { continue; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        walk(full, depth + 1);
      } else if (st.isFile() && /\.ko$/.test(name) && st.size > 64 && st.size < bestSize) {
        var hdr = bufAlloc(4);
        var fd = -1;
        try {
          fd = fs.openSync(full, 0);
          var r = fs.readSync(fd, hdr, 0, 4, null);
          if (r === 4 && hdr[0] === 0x7f && hdr[1] === 0x45 && hdr[2] === 0x4c && hdr[3] === 0x46) {
            bestPath = full;
            bestSize = st.size;
          }
        } catch (fe) {
        } finally {
          if (fd >= 0) {
            try { fs.closeSync(fd); } catch (ce) {}
          }
        }
      }
    }
  }
  if (isDirSyncSafe(modRoot)) {
    walk(modRoot, 0);
  }
  return bestPath;
}

function buildUstarTarGz(baseDir, folderName, fileNames) {
  var blocks = [];
  var nowOct = Math.floor(os.uptime ? (1700000000) : 1700000000).toString(8);
  function putOctal(buf, off, width, val) {
    var s = val.toString(8);
    while (s.length < width - 1) s = "0" + s;
    buf.write(s.slice(0, width - 1), off, width - 1, 'ascii');
    buf[off + width - 1] = 0;
  }
  function addHeader(relName, size, typeFlag, modeVal) {
    var h = bufAlloc(512);
    var nm = relName.slice(0, 100);
    h.write(nm, 0, nm.length, 'ascii');
    putOctal(h, 100, 8, modeVal);
    putOctal(h, 108, 8, 0);
    putOctal(h, 116, 8, 0);
    putOctal(h, 124, 12, size);
    h.write(nowOct, 136, nowOct.length, 'ascii');
    for (var c = 148; c < 156; c++) h[c] = 32;
    h[156] = typeFlag.charCodeAt(0);
    h.write("ustar\0", 257, 6, 'ascii');
    h.write("00", 263, 2, 'ascii');
    var sum = 0;
    for (var i = 0; i < 512; i++) sum += h[i];
    putOctal(h, 148, 7, sum);
    h[155] = 32;
    blocks.push(h);
  }
  addHeader(folderName + "/", 0, "5", 493);
  for (var i = 0; i < fileNames.length; i++) {
    var fname = fileNames[i];
    var fbuf = fs.readFileSync(path.join(baseDir, folderName, fname));
    addHeader(folderName + "/" + fname, fbuf.length, "0", 384);
    blocks.push(fbuf);
    var rem = fbuf.length % 512;
    if (rem > 0) {
      blocks.push(bufAlloc(512 - rem));
    }
  }
  blocks.push(bufAlloc(1024));
  var tarRaw = Buffer.concat(blocks);
  return zlib.gzipSync(tarRaw);
}

var _SENSITIVE_KEY_BODY =
  "(?:[A-Za-z0-9_.-]*(?:serial|nduid|duid|uuid)[A-Za-z0-9_.-]*" +
  "|(?:[A-Za-z0-9_.-]*[_.-])?(?:eth\\d*addr|wifi\\w*addr|bt\\w*addr|wired\\w*addr|device_?id|chip_?id)" +
  "|(?:wifi_|bt_|eth\\d*_|wired_|wlan_|lan_)?mac(?:_?addr(?:ess)?)?\\d*" +
  "|(?:wired_|wifi_|local_|wan_|lan_|host_|device_)?ip(?:v[46])?(?:_?addr(?:ess)?)?)";
var _RE_JSON_STR_PII = new RegExp('("' + _SENSITIVE_KEY_BODY + '"\\s*:\\s*)"(?:\\\\.|[^"\\\\])*"', 'gi');
var _RE_JSON_VAL_PII = new RegExp('("' + _SENSITIVE_KEY_BODY + '"\\s*:\\s*)(?!")([^\\s,\\}\\]]+)', 'gi');
var _RE_KV_EQ_PII = new RegExp('(\\b' + _SENSITIVE_KEY_BODY + '\\s*=\\s*)(?:"[^"]*"|\'[^\']*\'|[^\\s,;|]+)', 'gi');
var _RE_KV_COLON_PII = new RegExp('(\\b' + _SENSITIVE_KEY_BODY + '\\s*:\\s*)(?!<REDACTED>|"<REDACTED>")(?:"[^"]*"|\'[^\']*\'|[^\\s,;\\}\\]]+)', 'gi');
var _RE_LINE_FALLBACK_PII = new RegExp(
  '^(\\s*"?(?:' + _SENSITIVE_KEY_BODY + '|[A-Za-z0-9_ .-]*?(?:serial|nduid|duid|uuid|wired_?addr|wifi_?addr|bt_?addr|eth\\d*addr|device_?id|chip_?id|\\bmac\\b|\\bip\\b)[A-Za-z0-9_ .-]*?)"?\\s*([:=])\\s*)(.*)$',
  'i'
);

function redactPiiText(raw) {
  if (!raw) return "";
  var scrubbed = String(raw)
    .replace(_RE_JSON_STR_PII, '$1"<REDACTED>"')
    .replace(_RE_JSON_VAL_PII, '$1"<REDACTED>"')
    .replace(_RE_KV_EQ_PII, '$1<REDACTED>')
    .replace(
      /\b(?:[0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}\b|\b(?:[0-9A-Fa-f]{2}-){5}[0-9A-Fa-f]{2}\b/g,
      "<REDACTED>"
    );
  var lines = scrubbed.split(/\r?\n/);
  var out = [];
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    var trimmed = line.trim();
    if (trimmed.charAt(0) === '{' || trimmed.charAt(0) === '[') {
      out.push(line);
      continue;
    }
    var mProp = _RE_LINE_FALLBACK_PII.exec(line);
    if (mProp && (mProp[2] === ':' || !/\s+[A-Za-z_][A-Za-z0-9_.-]*\s*=/.test(mProp[3]))) {
      out.push(mProp[1] + "<REDACTED>");
    } else {
      out.push(line.replace(_RE_KV_COLON_PII, '$1<REDACTED>'));
    }
  }
  return out.join("\n");
}

function redactDeviceInfo(raw) {
  return redactPiiText(raw);
}

function exportKernelInfo() {
  var rel = "";
  try { rel = String(os.release() || "").trim(); } catch (e) { rel = ""; }
  if (!rel) {
    rel = execTextSafe("/bin/uname", ["-r"]).trim() || "unknown";
  }
  var safeRel = rel.replace(/[^A-Za-z0-9._+-]/g, "_") || "unknown";
  var folderName = "earc-kernel-profile-" + safeRel;
  var outTarGz = "/tmp/" + folderName + ".tar.gz";
  var randHex = crypto.randomBytes(6).toString('hex');
  var stageRoot = "/tmp/.earc-kprof-" + process.pid + "-" + monoMs() + "-" + randHex;
  var pkgDir = path.join(stageRoot, folderName);

  fs.mkdirSync(stageRoot, 448);
  fs.chmodSync(stageRoot, 448);
  try {
    fs.mkdirSync(pkgDir, 448);
    var filesWritten = [];
    var addText = function (name, content) {
      writeNewFileExclusiveSync(path.join(pkgDir, name), bufFrom(String(content || ""), 'utf8'), 384);
      filesWritten.push(name);
    };

    var sysSummary = redactPiiText(os.type() + " " + rel + " " + os.arch());
    var procVer = "";
    if (existsSyncSafe("/proc/version")) {
      try {
        procVer = redactPiiText(fs.readFileSync("/proc/version", 'utf8').trim());
      } catch (ev) {
        procVer = "";
      }
    }
    var unameAll = sysSummary;
    addText("uname.txt", (procVer ? (sysSummary + "\n" + procVer) : sysSummary) + "\n");

    if (existsSyncSafe("/proc/cmdline")) {
      try {
        addText("cmdline.txt", redactPiiText(fs.readFileSync("/proc/cmdline", 'utf8').trim()) + "\n");
      } catch (ec) {}
    }
    if (existsSyncSafe("/proc/iomem")) {
      try {
        var iomemLines = fs.readFileSync("/proc/iomem", 'utf8').split(/\r?\n/);
        var kmemLines = [];
        for (var im = 0; im < iomemLines.length; im++) {
          if (/\b(?:Kernel\b|System RAM\b)/i.test(iomemLines[im])) {
            kmemLines.push(redactPiiText(iomemLines[im]));
          }
        }
        if (kmemLines.length) {
          addText("iomem-kernel.txt", kmemLines.join("\n") + "\n");
        }
      } catch (ei) {}
    }

    if (isFileSyncSafe("/etc/starfish-release")) {
      try { addText("starfish-release.txt", fs.readFileSync("/etc/starfish-release", 'utf8')); } catch (e1) {}
    }
    if (isFileSyncSafe("/etc/os-release")) {
      try { addText("os-release.txt", fs.readFileSync("/etc/os-release", 'utf8')); } catch (e2) {}
    }

    var nyxBins = ["/usr/bin/nyx-cmd", "/bin/nyx-cmd"];
    for (var nb = 0; nb < nyxBins.length; nb++) {
      if (isExecutableSync(nyxBins[nb])) {
        var osInfo = execTextSafe(nyxBins[nb], ["OSInfo", "query"]);
        if (osInfo) addText("nyx-osinfo.txt", redactPiiText(osInfo));
        var devInfo = execTextSafe(nyxBins[nb], ["DeviceInfo", "query"]);
        if (devInfo) addText("nyx-deviceinfo.txt", redactDeviceInfo(devInfo));
        break;
      }
    }

    var kallRes = collectFilteredKallsyms(function () { rmTreeSync(stageRoot); });
    addText("kallsyms-filtered.txt", kallRes.lines.length ? (kallRes.lines.join("\n") + "\n") : "");

    var modRoot = "/lib/modules/" + rel;
    var sampleKo = findSmallStockKo(modRoot);
    var sampleKoBytes = 0;
    if (sampleKo) {
      try {
        var koRaw = fs.readFileSync(sampleKo);
        writeNewFileExclusiveSync(path.join(pkgDir, "stock_sample.ko"), koRaw, 384);
        filesWritten.push("stock_sample.ko");
        sampleKoBytes = koRaw.length;
      } catch (ke) {
        sampleKo = null;
      }
    }

    var meta = {
      exporterVersion: VERSION,
      kernelRelease: rel,
      uname: unameAll,
      nodeVersion: process.version,
      userlandArch: process.arch,
      kallsymsMatched: kallRes.count,
      nonZeroAddresses: Boolean(kallRes.count > 0 && !kallRes.allZero),
      sampleKoPath: sampleKo || null,
      sampleKoBytes: sampleKoBytes
    };
    addText("profile.json", JSON.stringify(meta, null, 2) + "\n");

    var stageTarGz = path.join(stageRoot, "bundle.tar.gz");
    var tarOk = false;
    var tarBins = ["/bin/tar", "/usr/bin/tar"];
    for (var tb = 0; tb < tarBins.length; tb++) {
      if (!isExecutableSync(tarBins[tb])) continue;
      try {
        cp.execFileSync(tarBins[tb], ["-czf", stageTarGz, "-C", stageRoot, folderName], {
          timeout: 5000,
          stdio: 'ignore'
        });
        if (isFileSyncSafe(stageTarGz)) {
          tarOk = true;
          break;
        }
      } catch (te) {}
    }

    var gzBuf = tarOk ? fs.readFileSync(stageTarGz) : buildUstarTarGz(stageRoot, folderName, filesWritten);
    var finalStage = path.join(stageRoot, "final.tar.gz");
    writeNewFileExclusiveSync(finalStage, gzBuf, 384);
    fs.chmodSync(finalStage, 384);
    try {
      var exSt = fs.lstatSync(outTarGz);
      if (exSt.isDirectory() && !exSt.isSymbolicLink()) {
        throw new Error("Refusing to overwrite directory at " + outTarGz);
      }
    } catch (le) {
      if (le && le.code !== 'ENOENT') throw le;
    }
    fs.renameSync(finalStage, outTarGz);

    return {
      ok: true,
      version: VERSION,
      archivePath: outTarGz,
      archiveBytes: gzBuf.length,
      kernelRelease: rel,
      kallsymsMatched: kallRes.count,
      nonZeroAddresses: Boolean(kallRes.count > 0 && !kallRes.allZero),
      sampleKo: sampleKo || null
    };
  } finally {
    rmTreeSync(stageRoot);
  }
}

function main() {
  var cmd = process.argv.length > 2 ? process.argv[2] : "--status";
  var scriptPath = path.resolve(__filename);
  var scriptDir = path.dirname(scriptPath);
  var st;

  if (cmd === "--gx-standby") {
    gxStandby();
    return;
  }

  if (cmd === "--gx-lease") {
    gxGuard(process.argv[3]);
    return;
  }

  if (cmd === "--watch-daemon") {
    runWatchDaemon(scriptDir);
    return;
  }

  if (cmd === "--boot") {
    withTxLock(function () {
      var cfg = loadConfig();
      var origin = cfg.appOrigin || "";
      if (origin && !existsSyncSafe(origin)) {
        performUninstall(cfg);
        return;
      }
      if (cfg.enabled) {
        syncPorts(cfg);
      }
      if (shouldRunWatcher(cfg, scriptDir)) {
        startWatcherBg(scriptPath);
      }
    });
    return;
  }

  if (cmd === "--bootstrap") {
    if (!discoverPorts().length) {
      console.log(JSON.stringify(collectStatus(scriptDir)));
      return;
    }
    var bootPulsed = [];
    var bootTarget = scriptPath;
    withTxLock(function () {
      var inst = ensureInstalled(scriptPath, true);
      bootTarget = inst.target;
      var cfg = loadConfig();
      if (cfg.enabled) {
        var topo = getEarcTopology(cfg, true);
        var bootRes = syncPorts(cfg, topo, true);
        bootPulsed = bootRes.pulsed;
        if (inst.upgraded && !bootRes.changed.length) {
          bootPulsed = pulseConnectedInputs(topo, cfg, true, { recommitEdid: true });
        }
      }
      if (shouldRunWatcher(cfg, path.dirname(bootTarget))) {
        startWatcherBg(bootTarget);
      }
    });
    st = collectStatus(path.dirname(bootTarget));
    if (bootPulsed.length) st.pulsedPorts = bootPulsed;
    console.log(JSON.stringify(st));
    return;
  }

  if (cmd === "--enable") {
    if (!discoverPorts().length) {
      console.log(JSON.stringify(collectStatus(scriptDir)));
      return;
    }
    var enChanged = [];
    var enPulsed = [];
    var enTarget = scriptPath;
    withTxLock(function () {
      var inst = ensureInstalled(scriptPath, false);
      enTarget = inst.target;
      var cfg = loadConfig();
      cfg.enabled = true;
      saveConfig(cfg);
      var topo = getEarcTopology(cfg, true);
      var enRes = syncPorts(cfg, topo, true);
      enChanged = enRes.changed;
      enPulsed = enRes.pulsed;
      if (!enChanged.length) {
        enPulsed = pulseConnectedInputs(topo, cfg, true, { recommitEdid: true });
      }
      startWatcherBg(enTarget);
    });
    st = collectStatus(path.dirname(enTarget));
    st.changedPorts = enChanged;
    st.pulsedPorts = enPulsed;
    console.log(JSON.stringify(st));
    return;
  }

  if (cmd === "--pulse-hpd") {
    var pulsed = [];
    withTxLock(function () {
      var cfg = loadConfig();
      var topo = getEarcTopology(cfg, false);
      if (cfg.enabled) {
        syncPorts(cfg, topo, false);
      }
      pulsed = pulseConnectedInputs(topo, cfg, false, { recommitEdid: Boolean(cfg.enabled) });
    });
    st = collectStatus(scriptDir);
    st.pulsedPorts = pulsed;
    console.log(JSON.stringify(st));
    return;
  }

  if (cmd === "--disable") {
    var disChanged = [];
    var disDir = scriptDir;
    withTxLock(function () {
      var cfg = loadConfig();
      cfg.enabled = false;
      saveConfig(cfg);
      disChanged = syncPorts(cfg).changed;
      if (shouldRunWatcher(cfg, scriptDir)) {
        var installedJs = path.join(STATE_DIR, "earc_192k.js");
        if (isFileSyncSafe(installedJs)) {
          var inst = ensureInstalled(scriptPath, false);
          installedJs = inst.target;
          disDir = path.dirname(installedJs);
          cfg = loadConfig();
        }
        if (shouldRunWatcher(cfg, disDir)) {
          startWatcherBg(isFileSyncSafe(installedJs) ? installedJs : scriptPath);
        } else {
          stopWatcher();
          unloadAvrModule(true);
        }
      } else {
        stopWatcher();
        unloadAvrModule(true);
      }
    });
    st = collectStatus(disDir);
    st.changedPorts = disChanged;
    console.log(JSON.stringify(st));
    return;
  }

  if (cmd === "--avr-fix-on" || cmd === "--avr-fix-off") {
    var want = (cmd === "--avr-fix-on");
    var tdir = scriptDir;
    var earlyOut = null;
    withTxLock(function () {
      if (want && avrKoPath(scriptDir) === null) {
        var errSt = collectStatus(scriptDir);
        errSt.ok = false;
        errSt.error = "AV Receiver Fix is not supported on kernel " + (errSt.kernelRelease || "unknown") + " (not needed for Sonos).";
        earlyOut = errSt;
        return;
      }
      var inst = ensureInstalled(scriptPath, false);
      var avrTarget = inst.target;
      tdir = path.dirname(avrTarget);
      if (want && avrKoPath(tdir) === null) {
        var copyErrSt = collectStatus(tdir);
        copyErrSt.ok = false;
        copyErrSt.error = "Failed to install AV Receiver Fix kernel module into " + tdir + ".";
        earlyOut = copyErrSt;
        return;
      }
      clearAvrLastError();
      var cfg = loadConfig();
      cfg.avrFixEnabled = want;
      saveConfig(cfg);
      if (!want) {
        unloadAvrModule(true);
      }
      if (shouldRunWatcher(cfg, tdir)) {
        if (want) {
          stopWatcher();
        }
        startWatcherBg(avrTarget);
      } else {
        stopWatcher();
      }
    });
    console.log(JSON.stringify(earlyOut || collectStatus(tdir)));
    return;
  }

  if (cmd === "--fix-settings") {
    withTxLock(function () {
      var stPre = collectStatus(scriptDir);
      if (stPre.ok) {
        var cfg = loadConfig();
        optimizeLgSettings(stPre.ports || [], cfg);
        sleepMsSync(500);
        if (cfg.enabled) syncPorts(cfg);
      }
    });
    console.log(JSON.stringify(collectStatus(scriptDir)));
    return;
  }

  if (cmd === "--uninstall") {
    var restored = [];
    withTxLock(function () {
      var cfg = loadConfig();
      restored = performUninstall(cfg);
    });
    console.log(JSON.stringify({ ok: true, uninstalled: true, restoredPorts: restored }));
    return;
  }

  if (cmd === "--export-kernel-info") {
    try {
      var expRes = exportKernelInfo();
      console.log(JSON.stringify(expRes));
    } catch (e) {
      console.log(JSON.stringify({
        ok: false,
        version: VERSION,
        error: String((e && e.message) ? e.message : e)
      }));
      process.exit(1);
    }
    return;
  }

  if (cmd === "--json-status") {
    console.log(JSON.stringify(collectStatus(scriptDir)));
    return;
  }

  // Human-readable CLI --status
  st = collectStatus(scriptDir);
  if (!st.ok) {
    console.log("Error: " + (st.error || "Unsupported TV"));
    process.exit(1);
  }
  console.log("LG eARC 192 kHz Unlocker v" + st.version);
  console.log("  Enabled: " + st.enabled + " | Watcher: " + st.watcherRunning + " | Boot Hook: " + st.bootHookInstalled + " | AVR Fix: " + st.avrFixEnabled + (st.avrFixActiveNow ? " (ACTIVE NOW)" : ""));
  if (st.avrFixError) {
    console.log("  AVR Fix Error: " + st.avrFixError);
  }
  console.log("  eARC Port: HDMI " + (st.arcHDMIPort || "?") + " (" + st.arcActivation + ") | LG Settings OK: " + st.lgSettingsOk);
  if (st.standbyReason) {
    console.log("  Note: " + st.standbyReason);
  }
  if (st.liveHdmiAudio && st.liveHdmiAudio.sampleRate) {
    console.log("  Active HDMI Audio: " + st.liveHdmiAudio.codec + " @ " + st.liveHdmiAudio.sampleRate + " Hz");
  }
  for (var i = 0; i < st.ports.length; i++) {
    var p = st.ports[i];
    var role = p.isEarcPort
      ? "eARC Soundbar Out (untouched)"
      : (p.unlocked192k ? "8ch 192 kHz UNLOCKED" : "48 kHz stock");
    var sig = p.connected ? (" [" + p.resolution + (p.dolbyVision ? " DV" : "") + "]") : "";
    console.log("  HDMI " + p.hdmi + ": " + role + " (format=" + p.inputFormat + ")" + sig);
  }
}

if (require.main === module) {
  main();
} else {
  module.exports = {
    VERSION: VERSION,
    O_NOFOLLOW: O_NOFOLLOW,
    bufAlloc: bufAlloc,
    bufFrom: bufFrom,
    bufEquals: bufEquals,
    isExecutableSync: isExecutableSync,
    parseEdidText: parseEdidText,
    formatEdidText: formatEdidText,
    inspectEdidCta: inspectEdidCta,
    computeEdidUnlockPatch: computeEdidUnlockPatch,
    recomputeBlockChecksum: recomputeBlockChecksum,
    earcSettingsValid: earcSettingsValid,
    isEarcLinkActive: isEarcLinkActive,
    parseArcPortInt: parseArcPortInt,
    readOutputArcChannels: readOutputArcChannels,
    shouldRunWatcher: shouldRunWatcher,
    syncAvrFlag: syncAvrFlag,
    redactPiiText: redactPiiText,
    redactDeviceInfo: redactDeviceInfo,
    acquireLockFile: acquireLockFile,
    releaseLockFile: releaseLockFile
  };
}
