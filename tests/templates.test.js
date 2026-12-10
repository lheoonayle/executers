import test from "node:test";
import assert from "node:assert/strict";
import { getTemplateById, listTemplates } from "../src/templates/templates.js";

test("templates include blank and common languages", () => {
  const ids = listTemplates().map(t => t.id);
  assert.ok(ids.includes("blank"));
  assert.ok(ids.includes("nodejs"));
  assert.ok(ids.includes("python"));
  assert.ok(ids.includes("html-css-js"));
});

test("blank template has no files", () => {
  const blank = getTemplateById("blank");
  assert.equal(blank.files.length, 0);
});
