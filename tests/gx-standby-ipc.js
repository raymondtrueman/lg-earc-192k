"use strict";
// Exercise real process IPC with a simulated GX driver. No device writes.
const fs = require("fs");
const vm = require("vm");
const path = require("path");
const cp = require("child_process");
const assert = require("assert");
const id = "a".repeat(32);
if (process.argv[2] === "child") {
  const payload = fs.readFileSync(require.resolve("../app/payload/earc_192k.js"), "utf8");
  const ctx = { process, path, RUN_PRIMARY: "/run/earc-192k", os: { release: () => ctx.GX_KERNEL },
    setInterval, monoMs: Date.now };
  vm.runInNewContext(payload.slice(payload.indexOf("var GX_KERNEL"), payload.indexOf("function syncAvrFlag(")), ctx);
  ctx.gxRead = () => JSON.stringify({id,port:{index:0,label:4}});
  ctx.gxReset = owner => { assert.strictEqual(owner,id); return process.argv[3] !== "failreset"; };
  ctx.gxStandby();
} else {
  async function trial(mode) {
    const args = mode === "bounded reset exit" ? ["child", "failreset"] : ["child"];
    const child = cp.fork(__filename, args, {silent:true});
    const seen = [];
    const timeout = setTimeout(() => child.kill(), 5000);
    child.on("message", m => {
      seen.push(m);
      if (m === "standby") {
        if (mode === "idle exit") child.disconnect();
        else child.send({claim: mode === "stale" ? "b".repeat(32) : id});
      } else if (m === "ready" && (mode === "active exit" || mode === "bounded reset exit")) child.disconnect();
      else if (m === "ready" && mode === "release") child.send("end");
    });
    await new Promise((resolve,reject) => {
      child.once("error",reject);
      child.once("exit", (code,signal) => {
        clearTimeout(timeout);
        const wantCode = mode === "bounded reset exit" ? 1 : 0;
        if (code !== wantCode || signal) reject(new Error(mode+" failed code="+code));
        else resolve();
      });
    });
    assert.deepStrictEqual(seen, ["stale","idle exit"].includes(mode) ? ["standby"] : ["standby","ready"]);
    console.log("pass", mode);
  }
  Promise.all(["idle exit","stale","active exit","release","heartbeat timeout","bounded reset exit"].map(trial))
    .catch(e => { console.error(e);process.exitCode=1; });
}
