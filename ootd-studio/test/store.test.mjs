// Storage helpers: ids that become paths, atomic writes, JSON lines, hashing.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { EXIT, InputError, appendJsonl, assertIssueId, issueDir, listIssues, readJson, readJsonl, readText, sha256, studioDir, workspaceDir, writeJson, writeText } from "../skills/ootd-studio/scripts/lib/store.mjs";
import { tempDir } from "./helpers.mjs";

test("issue ids are validated before they become paths", () => {
  for (const id of ["2026-12-15-w09", "2027-02-06-x01", "2028-01-01-abcdefghijklmnopqrstuvwx"]) assert.equal(assertIssueId(id), id);
  for (const id of ["not-an-id", "../etc", "2026-12-15", "2026-12-15-W09", "2026-12-15-w09/../x", "2026-12-15-abcdefghijklmnopqrstuvwxy", "2026-12-15-w09 ", "", undefined, "2026-1-5-w09"]) {
    assert.throws(() => assertIssueId(id), InputError, String(id));
  }
});

test("workspace and studio directories", () => {
  assert.equal(workspaceDir(), resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd()));
  assert.equal(studioDir(), join(workspaceDir(), "ootd-studio"));
  const dir = tempDir("store");
  assert.equal(studioDir(dir), resolve(dir));
  assert.equal(studioDir(join(dir, "x")), resolve(join(dir, "x")));
  assert.equal(issueDir(dir, "2026-12-15-w09"), join(dir, "2026-12-15-w09"));
});

test("JSON and text files are written whole and read back", () => {
  const dir = tempDir("store");
  const file = join(dir, "nested", "state.json");
  assert.equal(readJson(file, null), null);
  writeJson(file, { a: 1, b: [1, 2] });
  assert.deepEqual(readJson(file), { a: 1, b: [1, 2] });
  writeText(join(dir, "a.md"), "line");
  assert.equal(readText(join(dir, "a.md")), "line\n", "a text file always ends with a newline");
  writeText(join(dir, "b.md"), "x\n");
  assert.equal(readText(join(dir, "b.md")), "x\n");
  assert.deepEqual(readdirSync(join(dir, "nested")), ["state.json"], "no temporary file is left behind");
  writeFileSync(join(dir, "bad.json"), "{oops");
  assert.throws(() => readJson(join(dir, "bad.json")), InputError);
  assert.throws(() => readText(join(dir, "missing.md")), InputError);
});

test("JSON lines", () => {
  const dir = tempDir("store");
  const file = join(dir, "history.jsonl");
  assert.deepEqual(readJsonl(file), []);
  appendJsonl(file, { a: 1 });
  appendJsonl(file, { a: 2 });
  assert.deepEqual(readJsonl(file), [{ a: 1 }, { a: 2 }]);
  assert.equal(readText(file), '{"a":1}\n{"a":2}\n');
  writeText(file, '{"a":1}\nnot json\n');
  assert.throws(() => readJsonl(file), InputError);
});

test("sha256 and exit codes", () => {
  assert.equal(sha256(Buffer.from("abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(sha256(Buffer.from("")).length, 64);
  assert.deepEqual(EXIT, { ok: 0, unexpected: 1, usage: 2, gate: 3 });
});

test("listIssues finds only directories that hold an issue state", () => {
  const studio = tempDir("store-list");
  const state = (id) => join(issueDir(studio, id), "issue.json");
  writeJson(state("2026-12-15-w01"), { stage: "picked" });
  writeJson(state("2026-12-16-w09"), { stage: "picked" });
  mkdirSync(issueDir(studio, "2026-12-17-w09"));
  writeJson(join(studio, "persona", "issue.json"), { x: 1 });
  assert.deepEqual(listIssues(studio), ["2026-12-15-w01", "2026-12-16-w09"]);
  assert.deepEqual(listIssues(join(studio, "missing")), []);
  assert.equal(existsSync(join(studio, "2026-12-17-w09")), true, "an untouched directory is never removed");
});
