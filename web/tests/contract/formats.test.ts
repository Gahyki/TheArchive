import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ACCEPTED_MIMES,
  type AcceptedMime,
  declaredMimeFor,
  FORMATS,
  kindOfMime,
  mimeFromFileName,
} from "../../src/contract/formats.js";

test("every accepted type has a kind and at least one extension", () => {
  for (const mime of ACCEPTED_MIMES) {
    assert.ok(FORMATS[mime].extensions.length > 0, mime);
    assert.ok(["image", "video", "audio", "pdf"].includes(kindOfMime(mime)), mime);
  }
});

test("declared types: aliases map, generic types fall back to the extension", () => {
  assert.equal(declaredMimeFor("image/jpeg", "a.jpg"), "image/jpeg");
  assert.equal(declaredMimeFor("image/jpg", "a.jpg"), "image/jpeg");
  assert.equal(declaredMimeFor("audio/x-m4a", "a.m4a"), "audio/mp4");
  assert.equal(declaredMimeFor("", "IMG_0001.HEIC"), "image/heic");
  assert.equal(declaredMimeFor("application/octet-stream", "clip.MOV"), "video/quicktime");
  assert.equal(declaredMimeFor("video/mp4; codecs=avc1", "a.mp4"), "video/mp4");
});

test("declared types: every alias browsers send maps, in any case and with parameters", () => {
  const aliases: [string, AcceptedMime][] = [
    ["image/jpg", "image/jpeg"],
    ["image/pjpeg", "image/jpeg"],
    ["image/heic-sequence", "image/heic"],
    ["image/heif-sequence", "image/heif"],
    ["video/x-m4v", "video/mp4"],
    ["audio/mp3", "audio/mpeg"],
    ["audio/x-mp3", "audio/mpeg"],
    ["audio/x-mpeg", "audio/mpeg"],
    ["audio/m4a", "audio/mp4"],
    ["audio/x-m4a", "audio/mp4"],
    ["audio/x-aac", "audio/aac"],
    ["audio/aacp", "audio/aac"],
  ];
  for (const [alias, mime] of aliases) {
    // x.bin has no accepted extension, so only the alias can give the type.
    assert.equal(declaredMimeFor(alias, "x.bin"), mime, alias);
    assert.equal(declaredMimeFor(`${alias.toUpperCase()}; codecs=x`, "x.bin"), mime, alias);
  }
});

test("declared types: anything else is refused, whatever the extension says", () => {
  assert.equal(declaredMimeFor("text/html", "photo.jpg"), null);
  assert.equal(declaredMimeFor("image/svg+xml", "a.svg"), null);
  assert.equal(declaredMimeFor("application/zip", "a.zip"), null);
  assert.equal(declaredMimeFor("", "a.html"), null);
  assert.equal(declaredMimeFor("", "noextension"), null);
  assert.equal(declaredMimeFor("", "a.exe"), null);
});

test("extensions are matched case-insensitively", () => {
  assert.equal(mimeFromFileName("A.JPEG"), "image/jpeg");
  assert.equal(mimeFromFileName("song.Mp3"), "audio/mpeg");
  assert.equal(mimeFromFileName("archive.tar.gz"), null);
});

