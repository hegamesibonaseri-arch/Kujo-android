#!/usr/bin/env node
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const root = path.resolve(__dirname, "..", "..");
const www = path.join(root, "www");

let passed = 0;
function test(name, fn) {
  try {
    fn();
    console.log("PASS:", name);
    passed++;
  } catch (err) {
    console.error("FAIL:", name);
    console.error(" ", err.message);
    process.exitCode = 1;
  }
}

test("JS syntax check on www/android-bridge.js, www/mobile-shell.js, www/proto/ui.js", () => {
  for (const rel of ["www/android-bridge.js", "www/mobile-shell.js", "www/proto/ui.js"]) {
    execFileSync(process.execPath, ["--check", path.join(root, rel)]);
  }
});

test("No duplicate root web/workflow files causing drift", () => {
  for (const f of ["index.html", "mobile.css", "mobile-shell.js", "android-bridge.js", "ui.js", "build-android.yml"]) {
    assert.strictEqual(fs.existsSync(path.join(root, f)), false, `Duplicate root file should not exist: ${f}`);
  }
});

test("www/index.html includes viewport-fit=cover for Android safe-area insets", () => {
  const html = fs.readFileSync(path.join(www, "index.html"), "utf8");
  assert.ok(html.includes("viewport-fit=cover"), "Missing viewport-fit=cover in www/index.html");
});

test("www/proto/ui.js escapes all XSS sinks and single quotes in esc()", () => {
  const ui = fs.readFileSync(path.join(www, "proto", "ui.js"), "utf8");
  assert.ok(ui.includes(`"'": "&#39;"`), "esc() must escape single quotes");
  assert.ok(ui.includes("<span>${esc(a.label)}</span>"), "arclegend must escape a.label");
  assert.ok(ui.includes(`<div class="lab">\${esc(sec.label)}</div>`), "sectionmap must escape sec.label");
  assert.ok(ui.includes("<span>${esc(f.kind)}</span>"), "renderVault must escape f.kind");
  assert.ok(ui.includes("<span>${esc(f.syllables)} syl</span>"), "renderVault must escape f.syllables");
  assert.ok(ui.includes('data-snap="${esc(h.id)}"'), "renderDrafts must escape h.id");
});

test("www/android-bridge.js implements atomic flushNow, backButton, pagehide, and boot error handling", () => {
  const bridge = fs.readFileSync(path.join(www, "android-bridge.js"), "utf8");
  assert.ok(bridge.includes("async function flushNow()"), "Missing flushNow()");
  assert.ok(bridge.includes("Filesystem.rename("), "Missing atomic rename in flushNow()");
  assert.ok(bridge.includes('App.addListener("backButton"'), "Missing Android hardware backButton listener");
  assert.ok(bridge.includes('addEventListener("pagehide"'), "Missing pagehide flush listener");
  assert.ok(bridge.includes("catch (err)"), "Missing try/catch in boot()");
});

if (process.exitCode) {
  process.exit(process.exitCode);
}
console.log(`\nAll ${passed} KUJO regression & security checks passed.`);
