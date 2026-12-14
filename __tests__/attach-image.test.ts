import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { attachedImageSize, keepsOriginal, KEEP_AS_IS_BYTES, MAX_IMAGE_EDGE } from "../lib/attach-image.js";
import { etagMatches, fileETag } from "../lib/file-etag.js";

// An attached image travels with the session on every load and save. A photo
// straight off a phone is scaled to what a model looks at; a small image is
// kept byte for byte.

describe("the size an attached image is kept at", () => {
  test("an image within the limit keeps its own size", () => {
    assert.deepEqual(attachedImageSize(545, 450), { width: 545, height: 450 });
    assert.deepEqual(attachedImageSize(MAX_IMAGE_EDGE, 100), { width: MAX_IMAGE_EDGE, height: 100 });
  });

  test("a larger one is scaled so its longer edge is the limit, keeping its shape", () => {
    assert.deepEqual(attachedImageSize(3024, 4032), { width: 1536, height: 2048 });
    assert.deepEqual(attachedImageSize(4032, 3024), { width: 2048, height: 1536 });
    assert.deepEqual(attachedImageSize(6000, 10), { width: 2048, height: 3 });
    assert.deepEqual(attachedImageSize(10, 60000), { width: 1, height: 2048 });
  });
});

describe("what is attached exactly as it came", () => {
  test("a small capture or screenshot", () => {
    assert.equal(keepsOriginal("image/png", 57 * 1024, 545, 450), true);
    assert.equal(keepsOriginal("image/png", 423 * 1024, 1259, 762), true);
    assert.equal(keepsOriginal("image/jpeg", KEEP_AS_IS_BYTES, MAX_IMAGE_EDGE, MAX_IMAGE_EDGE), true);
  });

  test("not a photo off a phone, nor a heavy image of modest size", () => {
    assert.equal(keepsOriginal("image/png", 9608 * 1024, 3024, 4032), false);
    assert.equal(keepsOriginal("image/jpeg", 300 * 1024, 4032, 3024), false);
    assert.equal(keepsOriginal("image/png", 6 * 1024 * 1024, 2000, 2000), false);
    assert.equal(keepsOriginal("IMAGE/PNG", 6 * 1024 * 1024, 2000, 2000), false);
  });

  test("an animation or a drawing, which a still JPEG cannot stand in for", () => {
    assert.equal(keepsOriginal("image/gif", 8 * 1024 * 1024, 4000, 4000), true);
    assert.equal(keepsOriginal("image/svg+xml", 2 * 1024 * 1024, 5000, 5000), true);
  });
});

// A paper opened again is not downloaded again: the file is served with a
// validator, and the browser's copy is confirmed instead.

describe("a file's validator", () => {
  test("names the attachment and the state of its file", () => {
    const tag = fileETag("ABCD1234", 301246, 1797000000000.4);
    assert.match(tag, /^"ABCD1234-[0-9a-z]+-[0-9a-z]+"$/);
    assert.equal(fileETag("ABCD1234", 301246, 1797000000000.4), tag);
    assert.notEqual(fileETag("ABCD1234", 301247, 1797000000000.4), tag);
    assert.notEqual(fileETag("ABCD1234", 301246, 1797000001000), tag);
    assert.notEqual(fileETag("WXYZ9876", 301246, 1797000000000.4), tag);
  });

  test("a browser's copy is current when it names the tag, weak or strong, alone or in a list", () => {
    const tag = fileETag("ABCD1234", 10, 20);
    assert.equal(etagMatches(tag, tag), true);
    assert.equal(etagMatches(`W/${tag}`, tag), true);
    assert.equal(etagMatches(`"other", ${tag}`, tag), true);
    assert.equal(etagMatches("*", tag), true);
  });

  test("and is not when it names another, or nothing", () => {
    const tag = fileETag("ABCD1234", 10, 20);
    assert.equal(etagMatches(fileETag("ABCD1234", 11, 20), tag), false);
    assert.equal(etagMatches(null, tag), false);
    assert.equal(etagMatches("", tag), false);
  });
});
