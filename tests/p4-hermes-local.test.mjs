import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { discoverHermesWebapp } from "../server/hermes-local.mjs";

function makeHome(yaml) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-"));
  fs.mkdirSync(path.join(home, "webapp"), { recursive: true });
  fs.writeFileSync(path.join(home, "webapp", "session-token"), "tok");
  if (yaml) fs.writeFileSync(path.join(home, "config.yaml"), yaml);
  return home;
}

test("discovers enabled local webapp with default port", (t) => {
  const home = makeHome("webapp:\n  enabled: true\n");
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const config = discoverHermesWebapp({ hermesBaseUrl: "http://127.0.0.1:8642", hermesHome: home });
  assert.equal(config.hermesWebappUrl, "http://127.0.0.1:9120");
  assert.equal(config.hermesHome, home);
});

test("uses explicit port and host settings", (t) => {
  const home = makeHome('webapp:\n  enabled: yes\n  port: 9443\n  host: "::1"\n');
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const config = discoverHermesWebapp({ hermesBaseUrl: "http://localhost:8642", hermesHome: home });
  assert.equal(config.hermesWebappUrl, "http://[::1]:9443");
});

test("leaves disabled webapp undiscovered", (t) => {
  const home = makeHome("webapp:\n  enabled: false\n  port: 9443\n");
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const config = discoverHermesWebapp({ hermesBaseUrl: "http://127.0.0.1:8642", hermesHome: home });
  assert.equal(config.hermesWebappUrl, undefined);
});

test("ignores remote URLs", (t) => {
  const home = makeHome("webapp:\n  enabled: true\n");
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const config = discoverHermesWebapp({ hermesBaseUrl: "https://hermes.example.com:8642", hermesHome: home });
  assert.equal(config.hermesWebappUrl, undefined);
});

test("discovers via HERMES_HOME on the default local port", (t) => {
  const home = makeHome("webapp:\n  enabled: on\n");
  const previous = process.env.HERMES_HOME;
  process.env.HERMES_HOME = home;
  t.after(() => {
    if (previous === undefined) delete process.env.HERMES_HOME;
    else process.env.HERMES_HOME = previous;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const config = discoverHermesWebapp({ hermesBaseUrl: "http://127.0.0.1:8642" });
  assert.equal(config.hermesHome, home);
  assert.equal(config.hermesWebappUrl, "http://127.0.0.1:9120");
});

test("preserves an explicit hermesWebappUrl", (t) => {
  const home = makeHome("webapp:\n  enabled: true\n  port: 9443\n");
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const config = discoverHermesWebapp({ hermesBaseUrl: "http://127.0.0.1:8642", hermesHome: home, hermesWebappUrl: "http://127.0.0.1:1234" });
  assert.equal(config.hermesWebappUrl, "http://127.0.0.1:1234");
});