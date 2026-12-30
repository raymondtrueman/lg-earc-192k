"use strict";
const fs = require("fs"),
  vm = require("vm"),
  assert = require("assert"),
  EventEmitter = require("events");
const payload = fs.readFileSync(require.resolve("../app/payload/earc_192k.js"), "utf8");
const source = payload.slice(payload.indexOf("var GX_KERNEL"), payload.indexOf("function syncAvrFlag("));

function context() {
  return { path: require("path"), RUN_PRIMARY: "/run/earc-192k" };
}
const log =
  "[10.2] hdmi20 HDMI21_HAL_Rx_Get_AudioType  829: HDMI[0] byte0[aud:4, link:0], pc[aud:fefe, link:411], dvi[0] HBR[0]";
const gap = "HDMIConnected=1\nSamplingRate=192000\nN=24576\nAudioData=0\nCodec=NO_AUDIO";
let tests = 0;

function test(name, fn) {
  fn();
  console.log(++tests, name);
}

function setup() {
  const ctx = {
    ...context(),
    __filename: "test",
    os: { release: () => ctx.GX_KERNEL },
    now: 100,
    monoMs: () => ctx.now,
    readDriverEarcOn: () => true,
    raw: gap,
    route: true,
    tag: true,
    count: "10",
    owner: null,
    val: [0, 0, 0, 0],
    module: true,
    bufFrom: Buffer.from,
    crypto: require("crypto"),
    cp: { fork: () => ctx.kid },
    fs: {
      unlinkSync: () => {
        ctx.owner = null;
      }
    },
    kid: Object.assign(new EventEmitter(), { connected: true, send: () => {} }),
    writeNewFileExclusiveSync: (_, b) => {
      assert(!ctx.owner);
      ctx.owner = b;
    },
    atomicWriteBytes: (_, b) => {
      ctx.owner = b;
    }
  };
  vm.runInNewContext(source, ctx);
  Object.assign(ctx, {
    gxRead: f => (f === ctx.GX_OWNER ? ctx.owner : ctx.raw),
    gxVerified: () => true,
    gxRoute: () => ctx.route,
    gxLine: () => 0,
    gxValues: () => ctx.val,
    gxControl: (i, v) => {
      ctx.val[i === 30 ? 3 : i === 34 ? 2 : 1] = v;
    },
    gxProbe: () => ctx.tag,
    gxLiveCounter: () => ctx.count,
    avrModuleLoaded: () => ctx.module
  });
  ctx.tick = (n = 250, ok = true, r = true) => {
    ctx.now += n;
    ctx.gxTick({ avrFixEnabled: ok }, ".", r);
  };
  ctx.start = () => {
    ctx.tick();
    ctx.kid.emit("message", "ready");
    ctx.tick();
  };
  ctx.live = () => {
    ctx.start();
    assert.deepEqual(ctx.val, [0, 2, 2, 8]);
    ctx.raw = gap.replace("NO_AUDIO", "PCM").replace("Data=0", "Data=1");
    ctx.tick(1050);
  };
  ctx.check = () => {
    assert.deepEqual(ctx.val, [0, 0, 0, 0]);
    assert(!ctx.owner);
  };
  return ctx;
}

test("fresh exact link", () => assert(setup().gxMatch(log + "\n" + log, 10, 0)));

for (const v of ["link:16", "link:0", "link:311", "link:4110"])
  test("reject " + v, () => assert(!setup().gxMatch(log + "\n" + log.replace("link:411", v), 10, 0)));

test("reject stale", () => assert(!setup().gxMatch(log + "\n" + log, 11, 0)));

for (const codec of ["PCM", "MAT", "UNKNOWN_AC3", "UNKNOWN_EAC3", "UNKNOWN_DTS_HD"])
  test("ignore " + codec, () => {
    const ctx = setup();
    ctx.raw = gap.replace("NO_AUDIO", codec);
    ctx.start();
    ctx.check();
  });

for (const k of ["route", "tag"])
  test("reject " + k, () => {
    const ctx = setup();
    ctx[k] = false;
    ctx.start();
    ctx.check();
  });

test("do not own external changes", () => {
  const ctx = setup();
  ctx.val[1] = 3;
  ctx.start();
  assert.equal(ctx.val[1], 3);
  assert(!ctx.owner);
});

for (const k of [
  "disabled",
  "lost route",
  "exit",
  "stall",
  "rate",
  "not ready",
  "missing helper",
  "read error"
])
  test("restore on " + k, () => {
    const ctx = setup();
    ctx.live();
    if (k === "disabled") ctx.tick(100, false);
    if (k === "lost route") {
      ctx.route = false;
      ctx.tick(1100);
    }
    if (k === "exit") ctx.kid.emit("exit");
    if (k === "stall") ctx.tick(1050);
    if (k === "rate") {
      ctx.raw = ctx.raw.replace("192000", "48000");
      ctx.tick();
    }
    if (k === "not ready") ctx.tick(100, true, false);
    if (k === "missing helper") {
      ctx.module = false;
      ctx.count = "12";
      ctx.tick(3800);
    }
    if (k === "read error") {
      ctx.gxLiveCounter = () => {
        throw Error();
      };
      ctx.tick();
    }
    ctx.check();
  });

test("continuous ES flow", () => {
  const ctx = setup();
  ctx.live();
  for (let i = 0; i < 300; i++) {
    ctx.count = String(i + 11);
    ctx.tick();
  }
  assert.deepEqual(ctx.val, [0, 2, 2, 8]);
});

test("dead watcher timeout", () => {
  const ctx = setup();
  ctx.live();
  let cb;
  ctx.process = Object.assign(new EventEmitter(), { send: () => {}, exit: () => {} });
  ctx.setInterval = f => {
    cb = f;
  };
  ctx.gxGuard(ctx.gx.guard.id);
  ctx.now += 2500;
  cb();
  ctx.check();
});

test("unexpected external value preserved", () => {
  const ctx = setup();
  ctx.live();
  ctx.val[2] = 1;
  ctx.tick();
  assert.deepEqual(ctx.val, [0, 0, 1, 0]);
});

for (const mode of ["stalled", "route", "limit", "disconnect", "healthy"])
  test("topology " + mode, () => {
    const ctx = setup();
    ctx.live();
    let cb;
    ctx.process = Object.assign(new EventEmitter(), { send: () => {}, exit: () => {} });
    ctx.setInterval = f => {
      cb = f;
    };
    let id = ctx.gx.guard.id;
    ctx.gxGuard(id);
    ctx.process.emit("message", "topology");
    ctx.now += 950;
    cb();
    if (mode === "route") ctx.route = false;
    if (mode !== "stalled") ctx.count = "25";
    if (mode === "disconnect") ctx.process.emit("disconnect");
    ctx.now += mode === "limit" ? 6000 : 700;
    cb();
    if (mode === "healthy") {
      assert.deepEqual(ctx.val, [0, 2, 2, 8]);
      ctx.process.emit("message", id);
      ctx.now += 2450;
      cb();
    }
    ctx.check();
  });

test("slow startup without changes", () => {
  const ctx = setup();
  ctx.tick();
  ctx.tick(2000);
  assert.deepEqual(ctx.val, [0, 0, 0, 0]);
  ctx.tick(4000);
  ctx.check();
});

test("watcher dispatches the lease child", () => {
  assert(payload.includes("gxGuard(process.argv[3])"));
  assert(payload.includes("gxTick(cfgTick, scriptDir, lastEarcReady)"));
});

test("seek restarts verification", () => {
  const ctx = setup();
  ctx.live();
  ctx.count = "1";
  ctx.tick();
  ctx.check();
});
const baseRows = [1, 2, 3, 4].map(label => ({ label, index: 4 - label, connected: true, ready: true }));

for (const label of [1, 3, 4]) {
  test("mapping " + label, () => {
    let ctx = setup(),
      port = ctx.gxMap(label, 2, baseRows);
    assert.equal(port.index, 4 - label);
    let row = log.replace("HDMI[0]", "HDMI[" + port.index + "]");
    assert(ctx.gxMatch(row + "\n" + row, 10, port.index));
    assert(!ctx.gxMatch(row + "\n" + row, 10, (port.index + 1) % 4));
  });
}

for (const [what, rows] of [
  ["missing", []],
  ["duplicate", baseRows.concat(baseRows)],
  ["down", [{ label: 1, index: 3, connected: false, ready: true }]],
  ["ambiguous", baseRows.concat([{ label: 7, index: 3 }])]
])
  test(what, () => assert.strictEqual(setup().gxMap(1, 2, rows), null));

test("ARC excluded", () => assert.strictEqual(setup().gxMap(2, 2, baseRows), null));

test("channel override collision", () => {
  const ctx = setup();
  ctx.val[3] = 2;
  ctx.start();
  assert.deepEqual(ctx.val, [0, 0, 0, 2]);
  assert(!ctx.owner);
});

test("channel override changed externally", () => {
  const ctx = setup();
  ctx.live();
  ctx.val[3] = 6;
  ctx.tick();
  assert.deepEqual(ctx.val, [0, 0, 0, 6]);
});

for (const i of [30, 28, 34])
  test("fail writing " + i, () => {
    let ctx = setup(),
      write = ctx.gxControl;
    ctx.gxControl = (a, v) => {
      if (a === i && v) throw Error();
      write(a, v);
    };
    ctx.start();
    ctx.check();
  });

for (const n of [1, 2, 3, 4, 6, 8, 80])
  test("decoder channel count " + n, () => {
    const ctx = context();
    vm.runInNewContext(source, ctx);
    ctx.gx.port = { index: 3 };
    ctx.gxInput = () =>
      "= State : 2\n= Number of Channels : " +
      n +
      "\n= Hdmi mode : 4\n= Hdmi Port No. : 3\n= inbyte/outbyte (Only ES) : 415/45";
    ctx.gxRead = () => "= channel : 8";
    assert.strictEqual(ctx.gxLiveCounter(), n === 8 ? "45" : null);
    ctx.gxRead = () => "= channel : 2";
    assert.strictEqual(ctx.gxLiveCounter(), null);
    ctx.gx.port.index = 0;
    assert(!ctx.gxInputOk(ctx.gxInput(), ctx.gx.port));
  });

test("bundled helper matches the verified GX build", () => {
  const ctx = context();
  vm.runInNewContext(source, ctx);
  const file = require.resolve("../app/payload/earc_avr_flag_" + ctx.GX_KERNEL + ".ko");
  const digest = require("crypto").createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  assert.strictEqual(ctx.GX_MODULE_SHA256, digest);
});

test("other kernels never touch GX controls", () => {
  const ctx = setup();
  ctx.os.release = () => "4.4.84-229.kcl4tv.6";
  ctx.tick();
  ctx.check();
});

test("a different input cannot inherit an active route", () => {
  const ctx = context();
  vm.runInNewContext(source, ctx);
  ctx.gxPorts = () => baseRows;
  ctx.loadConfig = () => ({ cachedArcPort: 2 });
  const dimension = { input: "hdmi4" };
  const settings = {
    inputAudioFormatHDMI4: "bitstream",
    inputAudioFormatHDMI1: "bitstream",
    soundOutputDigital: "passThrough",
    eArcSupport: "on",
    soundOutput: "external_arc"
  };
  ctx.lunaCall = () => ({ returnValue: true, dimension, settings });
  assert(ctx.gxRoute());
  dimension.input = "hdmi1";
  assert(!ctx.gxRoute());
});

function warmCase() {
  const ctx = setup();
  ctx.gx.port = { label: 4, index: 0 };
  ctx.live();
  const spare = Object.assign(new EventEmitter(), {
    connected: true,
    disconnect() { this.connected = false; this.emit("disconnect"); },
    send(msg) { this.sent = msg; }
  });
  const forks = [];
  ctx.cp.fork = (_, args) => {
    forks.push(args[0]);
    return args[0] === "--gx-standby" ? spare : ctx.kid;
  };
  for (let i = 1; i <= 7; i++) {
    ctx.count = String(10 + i);
    ctx.tick();
  }
  assert.deepEqual(forks, ["--gx-standby"]);
  return { ctx, spare, forks };
}

test("standby has no authority until a new owner has been validated", () => {
  const {ctx, spare, forks} = warmCase();
  const old = ctx.gx.guard.id;
  spare.emit("message", "standby");
  ctx.raw = gap;
  ctx.tick();
  ctx.check();
  ctx.gx.port = { label: 4, index: 0 };
  ctx.tick(400);
  assert.notEqual(old, spare.sent.claim);
  assert.equal(ctx.gx.guard.id, spare.sent.claim);
  assert.deepEqual(ctx.val, [0, 0, 0, 0]);
  ctx.tick();
  assert.deepEqual(ctx.val, [0, 0, 0, 0]);
  spare.emit("message", "ready");
  ctx.tick();
  assert.deepEqual(ctx.val, [0, 2, 2, 8]);
  assert.deepEqual(forks, ["--gx-standby"]);
  spare.emit("error", Error("test"));
  ctx.check();
});
for (const reason of ["disabled","timeout","disconnect","other port","wrong tag","other rate"]) {
  test("standby fail closed: " + reason, () => {
    const {ctx, spare, forks} = warmCase();
    if (reason !== "timeout") spare.emit("message", "standby");
    ctx.raw = gap;
    ctx.tick();
    ctx.check();
    if (reason === "disabled") ctx.tick(400, false);
    if (reason === "timeout") {ctx.raw="";ctx.tick(5600);}
    if (reason === "disconnect") spare.disconnect();
    if (reason === "other rate") {ctx.raw=gap.replace("192000","48000");ctx.tick(9000);}
    if (reason === "other port" || reason === "wrong tag") {
      ctx.gx.port = { label: reason === "other port" ? 3 : 4, index: 0 };
      ctx.tag = false;
      ctx.tick(400);
      if (reason === "other port") {
        assert.equal(forks[1], "--gx-lease");
        ctx.kid.emit("message","ready");
      } else spare.emit("message","ready");
      ctx.tick();
    }
    assert(!ctx.gxSpare);
    ctx.check();
  });
}

function edgeCase() {
  const ctx = setup();
  ctx.module = false;
  ctx.raw = gap.replace("NO_AUDIO","PCM").replace("Data=0","Data=1");
  ctx.gxInput = () => "= State : 2\n= Number of Channels : 8\n= Hdmi Port No. : 0";
  ctx.gxRead = file => file.includes("ARC/status") ? "= channel : 8" : ctx.raw;
  return ctx;
}
for (const kind of ["ok","disabled","rate","two","other","wrong-clock","lost","no-data","dts","override","lease","module","error","other kernel","output"]) {
  test("early poll " + kind, () => {
    const ctx = edgeCase();
    const original = ctx.gxInput();
    if (kind==="two") ctx.gxInput = () => original.replace(": 8",": 2");
    if (kind==="other") ctx.gxInput = () => original.replace(": 0",": 1");
    if (kind==="rate") ctx.raw=ctx.raw.replace("192000","48000");
    if (kind==="wrong-clock") ctx.raw=ctx.raw.replace("24576","6144");
    if (kind==="lost") ctx.readDriverEarcOn=()=>false;
    if (kind==="no-data") ctx.raw=ctx.raw.replace("Data=1","Data=0");
    if (kind==="dts") ctx.raw=gap;
    if (kind==="override") ctx.val[2]=2;
    if (kind==="lease") ctx.gx.guard={};
    if (kind==="module") ctx.module=true;
    if (kind==="error") ctx.gxInput=()=>{throw Error("unavailable")};
    if (kind==="other kernel") ctx.os.release=()=>"other";
    if (kind==="output") ctx.gxRead=file=>file.includes("ARC/status")?"= channel : 2":ctx.raw;
    let calls=0;
    ctx.setTimeout=(fn,ms)=>{ctx.now+=ms;fn();};
    ctx.gxWaitForPoll(kind!=="disabled",()=>calls++);
    assert.equal(calls,1);
    assert.equal(ctx.now-100,kind==="ok"?20:250);
    assert(!ctx.owner);
  });
}
function earlyDts() {
  const ctx = setup();
  ctx.module = false;
  ctx.gx.port = { label: 4, index: 0 };
  ctx.start();
  ctx.raw = gap.replace("NO_AUDIO","PCM").replace("Data=0","Data=1");
  ctx.input = "= State : 2\n= Hdmi Port No. : 0\n= Number of Channels : 8";
  ctx.arc = "= Module State : 2\n= channel : 8";
  ctx.gxInput = () => ctx.input;
  ctx.gxRead = f => f===ctx.GX_OWNER ? ctx.owner : f.includes("ARC/status") ? ctx.arc : ctx.raw;
  ctx.setTimeout = (fn,ms) => {ctx.now+=ms;fn();};
  ctx.poll = () => {
    let calls=0;
    ctx.gxWaitForPoll(true,()=>calls++);
    assert.strictEqual(calls,1);
  };
  return ctx;
}
test("1050 ms guard still requires eight input channels",()=>{
  const c=earlyDts();
  c.now+=1050;
  assert(c.gxReady());
  c.input=c.input.replace(": 8",": 2");
  assert(!c.gxReady());
});
test("standby handshake wakes only after reply",()=>{
  const c=setup();
  c.gx.port={label:4,index:0};
  c.tick();
  const start=c.now;
  c.setTimeout=(fn,ms)=>{c.now+=ms;if(c.now-start===30)c.kid.emit("message","ready");fn();};
  c.gxWaitForPoll(true,()=>assert(c.gx.guard.ready));
  assert.strictEqual(c.now-start,30);
});
const neutral=log.replace("aud:4","aud:0").replace("aud:fefe, link:411","aud:3, link:0");
for(const [rows,ok] of [[[neutral,neutral],true],[[neutral],false],[[neutral,log],true],[[neutral,neutral.replace("link:0","link:3")],false]]) {
  test("only known transitional words permit another measurement "+tests,()=>{
    const c=setup();
    assert.strictEqual(c.gxEmptyProbe(rows.join("\n"),10,0),ok);
    assert(!c.gxEmptyProbe(rows.join("\n"),11,0));
    assert(!c.gxEmptyProbe(rows.join("\n"),10,1));
  });
}
for (const kind of ["recover","other","changed","timeout","route","disabled","owner"]) {
  test("bounded empty probe "+kind,()=>{
    const c=setup();
    c.gx.port={label:4,index:0};
    c.tag="empty";
    c.start();
    const lease=c.gx.guard;
    assert(lease);
    assert.deepEqual(c.val,[0,0,0,0]);
    c.tick(100);
    assert.strictEqual(lease.retries,1);
    if(kind==="other") c.tag=false;
    if(kind==="changed") c.raw=gap.replace("192000","48000");
    if(kind==="route") c.route=false;
    if(kind==="owner") c.owner=null;
    if(kind==="recover" || kind==="owner") c.tag=true;
    c.tick(200,kind!=="disabled");
    if(kind==="recover") {
      assert.strictEqual(c.gx.guard,lease);
      assert.deepEqual(c.val,[0,2,2,8]);
    } else {
      if(kind==="timeout") {for(let i=0;i<7;i++) c.tick(400);assert.strictEqual(lease.retries,8);}
      c.check();
    }
  });
}
test("seek cannot use early gate even with eight channels",()=>{
  const c=earlyDts();
  c.poll();
  assert(!c.gxReady());
  c.now+=800;
  assert(c.gxReady());
});
for (const kind of ["ok","menu48","menu8","wrong port","rate","disabled","no link","output","module"]) {
  test("menu preparation "+kind,()=>{
    const c=setup();
    c.module=kind==="module";
    c.raw="HDMIConnected=1\nAudioData=1\nCodec=PCM\nSamplingRate="+(kind==="menu48"?"48000\nN=6144":kind==="rate"?"48000\nN=6272":"44100\nN=6272");
    c.gxInput=()=>"State : 2\nNumber of Channels : "+(kind==="menu8"?8:2)+"\nHdmi Port No. : "+(kind==="wrong port"?"1":"0");
    c.readDriverEarcOn=()=>kind!=="no link";
    c.loadConfig=()=>({cachedArcPort:2});
    c.gxPorts=()=>[{index:0,label:4,connected:true,ready:kind!=="output"}];
    c.tick();
    assert(!c.gxSpare);
    c.tick(1300,kind!=="disabled");
    assert.strictEqual(!!c.gxSpare,kind==="ok" || kind==="menu48" || kind==="menu8");
    c.check();
  });
}
test("recorded pause sequence retries, never authorizes",()=>{
  const c=setup();
  const samples=["4:0:3","4:3:3","0:3:3","c:3:3","c:0:3","c:0:0","0:0:0","8:0:3","8:0:0"];
  const rows=samples.map(t=>{
    const [a,b,h]=t.split(":");
    return neutral.replace("aud:0","aud:"+a).replace("aud:3, link:0","aud:"+b+", link:"+h);
  }).join("\n");
  assert(c.gxEmptyProbe(rows,10,0));
  assert(!c.gxMatch(rows,10,0));
  assert(!c.gxMatch(rows+"\n"+log+"\n"+log,10,0));
  assert(!c.gxEmptyProbe(rows+"\n"+log.replace("link:411","link:16"),10,0));
});
for(const [kind,result] of [["stale stereo",8],["arc settling",0],["input changed",0],["normal stereo",2],["other port",2],["other kernel",2],["other clock",2]]) {
  test("unowned PCM channel consistency "+kind,()=>{
    const c=edgeCase();
    c.STATE_DIR=".";
    c.readOutputArcChannels=()=>2;
    const input=c.gxInput();
    let reads=0;
    c.gxInput=()=>{
      if (kind==="other port") return input.replace(": 0",": 2");
      if (kind==="normal stereo" || (kind==="input changed" && reads++)) return input.replace(": 8",": 2");
      return input;
    };
    c.gxRead=f=>f.includes("ARC/status")?"Module State : 2\nchannel : "+(kind==="arc settling"?2:8):c.raw;
    if(kind==="other kernel") c.os.release=()=>"different";
    if(kind==="other clock") c.raw=c.raw.replace("24576","6144");
    assert.strictEqual(c.gxPcmChannels({},"."),result);
  });
}
test("Divergent pause with old 411 on audio side is retry-only",()=>{
  const c=setup();
  const old=neutral.replace("pc[aud:3","pc[aud:411");
  assert(!c.gxMatch(old+"\n"+old,10,0));
  assert(c.gxEmptyProbe(old+"\n"+neutral,10,0));
  assert(!c.gxEmptyProbe(old+"\n"+log.replace("link:411","link:16"),10,0));
  c.gx.port={label:4,index:0};
  c.tag="empty";
  c.start();
  const lease=c.gx.guard;
  for(let i=0;i<4;i++) c.tick(450);
  assert.strictEqual(lease.retries,5);
  assert.deepEqual(c.val,[0,0,0,0]);
  c.tag=true;
  c.tick(450);
  assert.strictEqual(c.gx.guard,lease);
  assert.deepEqual(c.val,[0,2,2,8]);
  assert(!c.gxReady());
});
test("slow pause probes cannot extend the retry period indefinitely",()=>{
  const c=setup();
  c.gx.port={label:4,index:0};
  c.tag="empty";
  c.start();
  c.tick(4600);
  c.check();
});
test("carrier changes after an empty reading do not trigger unsupported-format backoff",()=>{
  const c=setup();
  c.gx.port={label:4,index:0};
  c.gxProbe=()=>{c.raw=gap.replace("192000","48000");return "empty";};
  c.start();
  c.check();
  assert.strictEqual(c.gx.next,c.now);
});
test("volatile trial trace caps entries and omits actual owner data",()=>{
  const c=setup();
  c.process={argv:["node","/var/lib/earc-192k/stablegx-earc_192k.js"]};
  let body;
  c.atomicWriteBytes=(f,b,m)=>{body=b.toString();assert.strictEqual(m,384);};
  for(let i=0;i<125;i++)c.gxTrace("sample "+i);
  assert.strictEqual(body.trim().split("\n").length,100);
  assert(body.startsWith("100 sample 25\n"));
});
for(const kind of ["ok","kernel","disabled","port","controller","driver","missing","duplicate","compressed","locked","error"]) {
  test("GX ARC redundancy check "+kind,()=>{
    const c=setup();
    const cfg={cachedArcPort:2,enabled:true,avrFixEnabled:true};
    const info={arcHDMIPort:2,returnValue:true,eARC:true};
    const rows=[1,2,3,4].map(n=>[n,{physPort:n,hasBitstreamSads:true,unlocked192k:true}]);
    c.discoverPorts=()=>rows;
    c.fs.readFileSync=x=>x;
    c.parseEdidText=c.inspectEdidCta=x=>x;
    if(kind==="kernel") c.os.release=()=>"different";
    if(kind==="disabled") cfg.avrFixEnabled=false;
    if(kind==="port") cfg.cachedArcPort=1;
    if(kind==="controller") info.eARC=false;
    if(kind==="driver") c.readDriverEarcOn=()=>null;
    if(kind==="missing") rows.pop();
    if(kind==="duplicate") rows[0][1].physPort=4;
    if(kind==="compressed") rows[0][1].hasBitstreamSads=false;
    if(kind==="locked") rows[2][1].unlocked192k=false;
    if(kind==="error") c.fs.readFileSync=()=>{throw Error("read")};
    assert.strictEqual(c.gxRedundantArcState(cfg,info),kind==="ok");
  });
}

test("Interstellar sixth empty sample can recover without accepting 100 as DTS",()=>{
  const c=setup();
  const old=neutral.replace("pc[aud:3","pc[aud:100");
  const rows=old+"\n"+old.replace("aud:0","aud:c");
  assert(c.gxEmptyProbe(rows,10,0));
  assert(!c.gxMatch(rows,10,0));
  assert(!c.gxEmptyProbe(rows.replace("100, link:0","100, link:16"),10,0));
  assert(!c.gxEmptyProbe(rows.replace("100, link:0","100, link:411"),10,0));
  c.gx.port={label:4,index:0};
  c.tag="empty";
  c.start();
  const lease=c.gx.guard;
  for(let i=0;i<5;i++) c.tick(550);
  assert.strictEqual(lease.retries,6);
  assert.deepEqual(c.val,[0,0,0,0]);
  c.tag=true;
  c.tick(600);
  assert.strictEqual(c.gx.guard,lease);
  assert.deepEqual(c.val,[0,2,2,8]);
  assert(!c.gxReady());
});

test("mixed HDMI link and decoder pause readings never authorize DTS",()=>{
  const c=setup();
  const crossed=log.replace("aud:fefe","aud:3");
  const rows=[neutral.replace("aud:0","aud:8"),crossed,neutral].join("\n");
  assert(c.gxEmptyProbe(rows,10,0));
  assert(!c.gxMatch(rows,10,0));
  assert(!c.gxMatch(crossed+"\n"+crossed,10,0));
  assert(c.gxMatch(log+"\n"+log,10,0));
  for(const id of ["16","4110","311","1","b","15"]) {
    assert(!c.gxEmptyProbe(rows.replace("link:411","link:"+id),10,0));
  }
  assert(!c.gxEmptyProbe(rows.replace("HBR[0]","HBR[1]"),10,0));
  assert(!c.gxEmptyProbe(rows.replace("dvi[0]","dvi[1]"),10,0));
});

test("DTS decoder fields can settle in either order, only full agreement authorizes",()=>{
  const c=setup();
  for(const byte of ["0","4","8","c"]) for(const pc of ["0","3","fefe"]) {
    const row=log.replace("aud:4","aud:"+byte).replace("aud:fefe","aud:"+pc);
    const rows=row+"\n"+log;
    const exact=byte==="4" && pc==="fefe";
    assert.strictEqual(c.gxMatch(rows,10,0),exact);
    assert.strictEqual(c.gxEmptyProbe(rows,10,0),!exact);
    assert(!c.gxMatch(neutral+"\n"+rows,10,0));
    assert(c.gxEmptyProbe(neutral+"\n"+rows,10,0));
    for(const other of ["1","b","15","16","311","4110"]) {
      const wrong=rows.replace("link:411","link:"+other);
      assert(!c.gxMatch(wrong,10,0));
      assert(!c.gxEmptyProbe(wrong,10,0));
    }
  }
});
test("replay Interstellar failure at 4430.989403, then require an independent fresh probe",()=>{
  const c=setup();
  const mixed=[neutral,neutral.replace("aud:3","aud:0"),log.replace("aud:4","aud:0"),log,log,log].join("\n");
  const captures=[neutral+"\n"+neutral,neutral+"\n"+neutral,mixed,log+"\n"+log];
  c.gxProbe=()=>{
    const frame=captures.shift();
    return c.gxMatch(frame,10,0) || (c.gxEmptyProbe(frame,10,0)?"empty":false);
  };
  c.gx.port={label:4,index:0};
  c.start();
  const lease=c.gx.guard;
  c.tick(450);
  c.tick(450);
  assert.strictEqual(lease.retries,3);
  assert.deepEqual(c.val,[0,0,0,0]);
  c.tick(450);
  assert.strictEqual(c.gx.guard,lease);
  assert.strictEqual(c.gx.phase,"active");
  assert(!c.gxReady());
});

test("every byte0 audio value on idle or pause is retry only, regardless of decoder timing",()=>{
  const c=setup();
  for(let n=0;n<=255;n++) for(const link of ["0","3"]) {
    const frame=neutral.replace("aud:0","aud:"+n.toString(16)).replace("pc[aud:3, link:0","pc[aud:0, link:"+link);
    const rows=neutral+"\n"+frame+"\n"+neutral;
    assert(c.gxEmptyProbe(rows,10,0));
    assert(!c.gxMatch(rows,10,0));
    assert(!c.gxEmptyProbe(rows.replace("link:0]","link:1]"),10,0));
  }
});

for(const delay of [5,40,110,175,180,Infinity]) {
  test("menu opening edge "+delay,()=>{
    const c=setup();
    c.gx.port={label:4,index:0};
    c.gxSpare={menu:true,ready:true,child:c.kid,lastActive:c.now};
    c.module=false;
    c.tick();
    c.check();
    const start=c.now;
    let calls=0;
    c.setTimeout=(fn,ms)=>{
      c.now+=ms;
      if(c.now-start>=delay)c.raw=gap.replace("NO_AUDIO","PCM").replace("Data=0","Data=1");
      fn();
    };
    c.gxWaitForPoll(true,()=>{calls++;c.tick(0);});
    assert.strictEqual(calls,1);
    assert.strictEqual(c.now-start,Math.min(delay,180));
    assert.strictEqual(c.gxPendingUntil,0);
    if(delay!==Infinity) {c.check();assert(c.gxSpare);}
    else {assert.strictEqual(c.gx.phase,"probe");assert.deepEqual(c.val,[0,0,0,0]);}
  });
}
test("PCM arriving before the GX guard is ready releases a probe only",()=>{
  const c=setup();
  c.gx.port={label:4,index:0};
  c.tick();
  assert(c.gx.guard);
  c.raw=gap.replace("NO_AUDIO","PCM").replace("Data=0","Data=1");
  c.tick(20);
  c.check();
});
test("Divergent 5715.967 status flicker permits only a fresh probe",()=>{
  const c=setup();
  const edge=log.replace("link:0","link:e0");
  const rows=[log,edge,log,log,log].join("\n");
  assert(!c.gxMatch(rows,10,0));
  assert(c.gxEmptyProbe(rows,10,0));
  for(const bad of [edge+"\n"+log,rows+"\n"+edge,rows.replace("link:e0","link:e1"),rows.replace("link:411","link:16"),rows.replace("HBR[0]","HBR[1]")])
    assert(!c.gxEmptyProbe(bad,10,0));
});
function observed() {
 const {ctx:c}=warmCase();
 c.readAvrSysfsParam=k=>({channels:"8",hw_rate:"192000",hw_nonpcm:"1"})[k];
 c.gxNoChange=()=>true;
 c.reads=0;
 c.gxLiveCounter=()=>{c.reads++;return c.count};
 c.gxInput=()=> "State : 2\nNumber of Channels : 8\nHdmi Port No. : 0";
 return c;
}
for(const what of ["quiet","closing","clock","hw","flag","module","port","event","gap","timeout","disconnect","ownership","stuck","stall","silent reset","route","guard"]) {
 test("DTS observer "+what,()=>{
 const c=observed(),lease=c.gx.guard;
 if(what==="closing")c.raw=gap;
 if(what==="clock")c.raw=c.raw.replace("192000","48000");
 if(what==="hw")c.readAvrSysfsParam=()=>"2";
 if(what==="flag")c.readAvrSysfsParam=()=>"0";
 if(what==="module")c.module=false;
 if(what==="port")c.gx.port.label=3;
 if(what==="event"){c.gxNoChange=()=>false;c.count="1";}
 if(what==="gap")c.gxNoChange=()=>false;
 if(what==="timeout")c.now+=480;
 if(what==="disconnect")lease.child.connected=false;
 if(what==="ownership")c.owner=null;
 if(what==="stuck")lease.checkStall=true;
 if(what==="route"){c.route=false;lease.route-=1000;}
 if(what==="guard"){c.val[2]=0;c.gxNoChange=()=>false;}
 if(what==="silent reset")c.count="1";
 c.now+=250;
 const pass=c.gxTick({avrFixEnabled:true},".",true);
 if(["quiet","stall","silent reset"].includes(what)){
  assert.strictEqual(c.reads,0);
  assert(c.gxKeep(pass,{channels:8}));
  assert(!c.gxKeep(pass,{channels:2}));
  c.now+=26;
  assert(!c.gxKeep(pass,{channels:8}));
  c.tick(475);
  assert.strictEqual(c.reads,1);
  if(what==="stall")c.tick(250);
  if(what!=="quiet")assert(!c.gx.guard);
 }else if(["hw","flag","module","port","gap","timeout","stuck"].includes(what))assert.strictEqual(c.reads,1);
 else assert(!c.gx.guard);
 });
}
for(const change of ["HDMI[0] Audio type change(6 -> 1003)","HDMI[0] Audio Fs change(0 -> 192000)","input 0x1 port 1 mute 1.","other","EPIPE","denied","overflow"]) {
 test("kernel event "+change,()=>{
 const c=setup();c.Buffer=Buffer;c.require=()=>({O_RDONLY:0,O_NONBLOCK:2048});
 c.fs.openSync=(p,f)=>{assert.equal(f,2048);return 42};
 let calls=0;
 c.fs.readSync=(f,b)=>{
   if(change==="EPIPE"||change==="denied")throw {code:change};
   if(calls++ && change!=="overflow")throw {code:"EAGAIN"};
   return b.write(change);
 };
 assert.strictEqual(c.gxNoChange(),change==="other");
 });
}
test("steady 240 ticks, 80 full checks and immediate event detection",()=>{
 const c=observed();
 for(let i=0;i<240;i++){c.count=String(20+i);c.tick();assert(c.gx.guard);}
 assert.strictEqual(c.reads,80);
 c.gxNoChange=()=>false;c.count="1";c.tick();assert(!c.gx.guard);
});
function counted() {
  const c=observed(), original=c.gxValues;
  c.dumps=0;
  c.gxSpare.child.emit("message","standby");
  c.gxValues=()=>{c.dumps++;return original();};
  c.cycle=(ms=250)=>{
    c.now+=ms;
    const pass=c.gxTick({avrFixEnabled:true},".",true);
    if (!c.gx.guard) return false;
    return c.gxReady(pass,{channels:8});
  };
  return c;
}
for(const delay of [0,45]){
  test("steady verified DTS with route latency "+delay,()=>{
    const c=counted();
    c.gxRoute=()=>{c.now+=delay;return true;};
    for(let i=0;i<480;i++){c.count=String(100+i);assert(c.cycle());}
    assert.strictEqual(c.dumps,0);
    assert(c.reads>=160);
  });
}
for(const reason of ["event","stall","long gap","bad flag","other port","reload","stale pass","owner lost","counter reset","two channels","failure","route lost","guard lost"]){
 test("quiet control reads "+reason,()=>{
  const c=counted();
  c.count="60"; assert(c.cycle());assert.strictEqual(c.dumps,0);
  if(reason==="event")c.gxNoChange=()=>false;
  if(reason==="stall")c.count=c.gx.guard.last;
  if(reason==="long gap")c.now+=1000;
  if(reason==="bad flag")c.readAvrSysfsParam=()=>"0";
  if(reason==="other port")c.gx.port.label=3;
  if(reason==="owner lost")c.owner=null;
  if(reason==="counter reset")c.count="1";
  if(reason==="two channels")c.gxLiveCounter=()=>null;
  if(reason==="failure")c.gxNoChange=()=>false;
  if(reason==="route lost"){c.route=false;c.gx.guard.route-=1100;}
  if(reason==="guard lost")c.gx.guard.child.connected=false;
  if(reason==="reload"||reason==="stale pass"){
    c.now+=250;
    const pass=c.gxTick({avrFixEnabled:true},".",true);
    assert(pass);
    c.val[2]=0;
    if(reason==="stale pass") c.now+=26;
    assert(!c.gxReady(reason==="reload"?null:pass,{channels:8}));
    assert(c.dumps>0);
    return;
  }
  if(["event","stall","long gap","bad flag","other port","failure"].includes(reason))c.val[2]=0;
  assert(!c.cycle(500));assert(!c.gx.guard);
  if(reason!=="owner lost")assert(c.dumps>0);
 });
}
for(const scenario of ["steady","event","reload","changed controls","two-channel decoder","monitor error"]){
 test("end to end quiet poll "+scenario,()=>{
  const c=counted(), state={channels:8, failSig:""};
  let loads=0,unloads=0;
  Object.assign(c,{
    withAvrLock:fn=>fn(), loadConfig:()=>({avrFixEnabled:true}), avrKoPath:()=>"module",
    readActiveHdmiAudio:()=>({sampleRate:192000,codec:"PCM"}),
    clearAvrLastError:()=>{},loadAvrModule:(ko,ch)=>{assert(c.dumps>0);assert.equal(ch,8);loads++;c.module=true;return {ok:true};},
    unloadAvrModuleUnlocked:()=>{unloads++;c.module=false;}
  });
  vm.runInNewContext(payload.slice(payload.indexOf("function syncAvrFlag("),payload.indexOf("function isWatcherCmdline(")),c);
  for(let i=0;i<1200;i++){
    c.now+=250;c.count=String(100+i);
    const pass=c.gxTick({avrFixEnabled:true},".",true);
    assert(c.syncAvrFlag({},".",state,true,pass));
  }
  assert.equal(c.dumps,0); assert.equal(loads+unloads,0); assert.equal(c.reads,400);
  if(scenario==="steady")return;
  c.now+=250;c.count="1300";
  if(scenario==="event")c.gxNoChange=()=>false;
  if(scenario==="monitor error") {c.gxNoChange=setup().gxNoChange;}
  const pass=c.gxTick({avrFixEnabled:true},".",true);
  if(scenario==="reload" || scenario==="changed controls" || scenario==="two-channel decoder")c.module=false;
  if(scenario==="changed controls")c.val[1]=0;
  if(scenario==="two-channel decoder")c.gxInput=()=> "State : 2\nNumber of Channels : 2\nHdmi Port No. : 0";
  const on=c.syncAvrFlag({},".",state,true,pass);
  assert(c.dumps>0);
  assert.equal(on,scenario!=="changed controls" && scenario!=="two-channel decoder");
  assert.equal(loads,scenario==="reload"?1:0);
 });
}
test("audio IRQ sums and DSP identity",()=>{
 const c=setup();
 c.fs.readdirSync=()=>["cmd","02180004","status"];
 c.gxRead=p=>p.includes("sndout")?"[ARC]\nOpen=1\nConnect=1\nArcMode=BYPASS\n[EARC]":" 95:  117128  0  3  0   GIC  95 Level     aud0\n168: 47296  0 0 0   GIC 168 Level aud1\n";
 assert.equal(c.gxPulse().a,117131);assert.equal(c.gxPulse().b,47296);
 c.fs.readdirSync=()=>["02180004","02180003"];
 assert.equal(c.gxPulse(),null);
});
for(const why of ["steady","instance","stall","output reset","lost","event","gap","bad module","route","reload"]){
 test("continuity "+why,()=>{
  const c=counted();let n=0;
  c.gxPulse=()=>({id:"unit",a:++n,b:n});
  c.count="100";assert(c.cycle());
  const initial=c.reads;
  for(let i=0;i<1200;i++){assert(c.cycle());if(i%60===0)c.gxTopologyRefresh();}
  assert.equal(c.reads,initial);assert.equal(c.dumps,0);
  if(why==="steady"){c.gxPulse=()=>({id:"unit",a:++n,b:1201});for(let i=0;i<240;i++)assert(c.cycle());assert.equal(c.reads,initial);return;}
  if(why==="instance")c.gxPulse=()=>({id:"new",a:n+1,b:n+1});
  if(why==="stall")c.gxPulse=()=>({id:"unit",a:n,b:n+1});
  if(why==="output reset")c.gxPulse=()=>({id:"unit",a:++n,b:0});
  if(why==="lost")c.gxPulse=()=>null;
  if(why==="event")c.gxNoChange=()=>false;
  if(why==="gap")c.now+=1000;
  if(why==="bad module")c.module=false;
  if(why==="route"){c.route=false;c.gx.guard.route-=1100;}
  c.val[1]=0;
  if(why==="reload")assert(!c.gxReady());else assert(!c.cycle());
  assert(c.dumps>0);
 });
}
test("pressure hysteresis and active guard survival",()=>{
 const c=counted(),sp=c.gxSpare;
 let kb=120000;
 const read=c.gxRead;
 c.gxRead=p=>p==="/proc/meminfo"?"MemAvailable: "+kb+" kB":read(p);
 function tick(){c.now+=10000;c.gxWatchMemory(c.now);}
 tick();tick();assert(!c.gxMemory.hold);tick();assert(c.gxMemory.hold);
 assert(c.gxSpare===sp && c.gx.guard);
 c.gxStop(0);c.gxMenuSince=0;
 c.gxMenu("HDMIConnected=1\nSamplingRate=44100\nN=6272\nCodec=PCM\nAudioData=1",c.now,".");
 assert(!c.gxSpare);
 kb=400000;for(let i=0;i<5;i++)tick();assert(c.gxMemory.hold);
 tick();assert(!c.gxMemory.hold);
 kb=50000;tick();assert(c.gxMemory.hold);
});
test("PCM eight-channel continuity and invalidation",()=>{
 const c=edgeCase();let n=0,r=0;
 c.STATE_DIR=".";
 c.readOutputArcChannels=()=>{r++;return 2;};
 c.gxRead=f=>f.includes("ARC/status")?"Module State : 2\nchannel : 8":c.raw;
 c.gxLocked=()=>true;c.gxNoChange=()=>true;
 c.gxPulse=()=>({id:"unit",a:++n,b:n});
 const poll=()=>{c.now+=250;return c.gxPcmChannels({},".",{channels:8});};
 for(let i=0;i<1200;i++)assert.equal(poll(),8);
 assert.equal(r,1);
 c.gxNoChange=()=>false;c.gxInput=()=>"Hdmi Port No. : 2";
 assert.equal(poll(),2);assert.equal(r,2);assert(!c.gxPcmProof);
});
test("menu no periodic status dumps",()=>{
 const c=setup();let reads=0;
 c.module=false;c.gxNoChange=()=>true;
 c.raw="HDMIConnected=1\nAudioData=1\nCodec=PCM\nSamplingRate=44100\nN=6272";
 c.gxInput=()=>{reads++;return "State : 2\nNumber of Channels : 2\nHdmi Port No. : 0";};
 c.loadConfig=()=>({cachedArcPort:2});
 c.gxPorts=()=>[{index:0,label:4,connected:true,ready:true}];
 c.tick();c.tick(1300);c.gxSpare.child.emit("message","standby");
 for(let i=0;i<100;i++)c.tick(3100);
 assert.equal(reads,1);
 c.gxNoChange=()=>false;c.tick(3100);assert.equal(reads,2);
});
test("reject loss of ARC bypass or HDMI processor while IRQs continue",()=>{
 const c=setup();
 let mode="BYPASS",valid=true;
 c.fs.readdirSync=()=>valid?["0218000c"]:["cmd"];
 c.gxRead=p=>p.includes("sndout")?"[ARC]\nOpen=1\nConnect=1\nArcMode="+mode+"\n[EARC]":" 95: 100 0 GIC 95 Level aud0\n168: 29 0 GIC 168 Level aud1\n";
 assert(c.gxPulse());mode="PCM";assert.equal(c.gxPulse(),null);
 mode="BYPASS";valid=false;assert.equal(c.gxPulse(),null);
});
test("sustained full stalls prevent standby until six healthy samples",()=>{
 const c=setup();
 let busy=true;
 c.gxRead=p=>p.includes("meminfo")?"MemAvailable: 180000 kB":"full avg10="+(busy?"1.05":"0.00");
 for(let i=0;i<3;i++){c.now+=10000;c.gxWatchMemory(c.now);}
 assert(c.gxMemory.hold);busy=false;
 for(let i=0;i<7;i++){c.now+=10000;c.gxWatchMemory(c.now);}
 assert(c.gxMemory.hold);
 c.gxRead=p=>p.includes("meminfo")?"MemAvailable: 400000 kB":"full avg10=0.00";
 for(let i=0;i<6;i++){c.now+=10000;c.gxWatchMemory(c.now);}
 assert(!c.gxMemory.hold);
});
