import test from "node:test";
import assert from "node:assert/strict";
import {warningsForFile} from "../web/app/ws/file-warnings.mjs";

test("drawing viewer displays exact-file warnings without a similar filename", () => {
  const parent = "деталь.pdf, лист 2: Сверьте вручную.";
  const sibling = "деталь.pdf, лист 2.pdf, лист 3: Сверьте вручную.";
  const status = "деталь.pdf: не удалось прочитать лист.";
  const list = [null, parent, sibling, status, "деталь.pdf2, лист 4: Сверьте вручную."];
  assert.deepEqual(warningsForFile(list, "деталь.pdf"), [parent, status]);
  assert.deepEqual(warningsForFile(list, "деталь.pdf, лист 2.pdf"), [sibling]);
  assert.deepEqual(warningsForFile(list, "другая.pdf"), []);
  assert.deepEqual(warningsForFile(undefined, "деталь.pdf"), []);
});
