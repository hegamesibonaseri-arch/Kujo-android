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

test("JS syntax check on www/kujo-core.js, www/android-bridge.js, www/mobile-shell.js, www/proto/ui.js", () => {
  for (const rel of ["www/kujo-core.js", "www/android-bridge.js", "www/mobile-shell.js", "www/proto/ui.js"]) {
    execFileSync(process.execPath, ["--check", path.join(root, rel)]);
  }
});

test("No duplicate root web/workflow files causing drift", () => {
  for (const f of ["index.html", "mobile.css", "mobile-shell.js", "android-bridge.js", "ui.js", "build-android.yml"]) {
    assert.strictEqual(fs.existsSync(path.join(root, f)), false, `Duplicate root file should not exist: ${f}`);
  }
});

test("www/index.html includes viewport-fit=cover, strict CSP, and zero inline scripts", () => {
  const html = fs.readFileSync(path.join(www, "index.html"), "utf8");
  assert.ok(html.includes("viewport-fit=cover"), "Missing viewport-fit=cover in www/index.html");
  assert.ok(html.includes("Content-Security-Policy"), "Missing CSP meta tag in www/index.html");
  assert.ok(html.includes("script-src 'self'"), "CSP must enforce script-src 'self'");
  assert.ok(!/<script>/.test(html), "www/index.html must not contain inline <script> blocks");
  assert.ok(html.includes('<script src="kujo-core.js"></script>'), "Missing external kujo-core.js reference");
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

test("www/android-bridge.js implements atomic flushNow, backButton, pagehide, boot catch, and HTML print share", () => {
  const bridge = fs.readFileSync(path.join(www, "android-bridge.js"), "utf8");
  assert.ok(bridge.includes("async function flushNow()"), "Missing flushNow()");
  assert.ok(bridge.includes("Filesystem.rename("), "Missing atomic rename in flushNow()");
  assert.ok(bridge.includes('App.addListener("backButton"'), "Missing Android hardware backButton listener");
  assert.ok(bridge.includes('addEventListener("pagehide"'), "Missing pagehide flush listener");
  assert.ok(bridge.includes("catch (err)"), "Missing try/catch in boot()");
  assert.ok(bridge.includes("Print / Share Lyric Sheet"), "Missing HTML print-sheet share fallback");
});

test("www/mobile-shell.js implements Material 3 nav icons, haptics, and keyboard Done chip", () => {
  const shell = fs.readFileSync(path.join(www, "mobile-shell.js"), "utf8");
  assert.ok(shell.includes("<svg viewBox="), "Missing inline SVG icons in bottom nav");
  assert.ok(shell.includes("function triggerHaptic("), "Missing triggerHaptic helper");
  assert.ok(shell.includes('kbdDone.id = "mKbdDone"'), "Missing floating keyboard Done chip");
});

if (process.exitCode) {
  process.exit(process.exitCode);
}
console.log(`\nAll ${passed} KUJO regression & security checks passed.`);
