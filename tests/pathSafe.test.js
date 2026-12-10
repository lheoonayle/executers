import test from "node:test";
import assert from "node:assert/strict";
import { normalizeProjectPath } from "../src/security/pathSafe.js";

test("normalizeProjectPath accepts valid relative paths", () => {
  assert.equal(normalizeProjectPath("src/index.js"), "src/index.js");
  assert.equal(normalizeProjectPath("folder/nested/file.txt"), "folder/nested/file.txt");
});

test("normalizeProjectPath rejects traversal", () => {
  assert.throws(() => normalizeProjectPath("../secret.txt"));
  assert.throws(() => normalizeProjectPath("a/../../b"));
  assert.throws(() => normalizeProjectPath("/etc/passwd"));
});
