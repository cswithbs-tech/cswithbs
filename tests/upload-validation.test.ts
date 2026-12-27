import assert from "node:assert/strict";
import sharp from "sharp";
import {
  PayloadTooLargeError,
  readBodyWithinLimit,
} from "../lib/security";
import {
  computeContentHash,
  MAX_IMAGE_HEIGHT,
  MAX_IMAGE_WIDTH,
  validateDecodedImage,
  validateImageDimensions,
} from "../lib/upload-validation";

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

async function main() {
  await test("readBodyWithinLimit accepts bounded streams and rejects oversized streams without Content-Length", async () => {
    const okStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
        controller.enqueue(new Uint8Array([4, 5]));
        controller.close();
      },
    });
    const okReq = new Request("https://www.cswithbs.com/api/upload", {
      method: "POST",
      body: okStream,
      duplex: "half",
    } as RequestInit);
    const bytes = await readBodyWithinLimit(okReq, 5);
    assert.equal(bytes.byteLength, 5);

    const bigStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3, 4]));
        controller.enqueue(new Uint8Array([5, 6, 7, 8]));
        controller.close();
      },
    });
    const bigReq = new Request("https://www.cswithbs.com/api/upload", {
      method: "POST",
      body: bigStream,
      duplex: "half",
    } as RequestInit);
    await assert.rejects(
      () => readBodyWithinLimit(bigReq, 5),
      (err: unknown) => err instanceof PayloadTooLargeError,
    );
  });

  await test("validateDecodedImage accepts valid PNG, rejects corrupt payloads and MIME mismatches", async () => {
    const validPng = await sharp({
      create: {
        width: 16,
        height: 16,
        channels: 4,
        background: { r: 20, g: 40, b: 80, alpha: 1 },
      },
    })
      .png()
      .toBuffer();

    const ok = await validateDecodedImage(validPng, "image/png");
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.equal(ok.width, 16);
      assert.equal(ok.height, 16);
      assert.equal(ok.format, "png");
    }

    const mismatch = await validateDecodedImage(validPng, "image/jpeg");
    assert.equal(mismatch.ok, false);

    // PNG magic bytes followed by garbage truncated payload
    const corrupt = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0xff, 0xff,
    ]);
    const bad = await validateDecodedImage(corrupt, "image/png");
    assert.equal(bad.ok, false);
  });

  await test("validateImageDimensions blocks excessive dimensions and pixel bombs", () => {
    assert.equal(validateImageDimensions(1920, 1080).ok, true);
    assert.equal(validateImageDimensions(MAX_IMAGE_WIDTH + 1, 100).ok, false);
    assert.equal(validateImageDimensions(100, MAX_IMAGE_HEIGHT + 1).ok, false);
    // 7000x7000 = 49 MP (> 40 MP cap even though each side <= 8000)
    assert.equal(validateImageDimensions(7000, 7000).ok, false);
    assert.equal(validateImageDimensions(0, 100).ok, false);
  });

  await test("computeContentHash distinguishes different buffers with identical byte length", () => {
    const a = Buffer.from("same-len-file-A!");
    const b = Buffer.from("same-len-file-B!");
    assert.equal(a.length, b.length);
    const hashA = computeContentHash(a);
    const hashB = computeContentHash(b);
    assert.equal(hashA.length, 64);
    assert.notEqual(hashA, hashB);
    assert.equal(hashA, computeContentHash(Buffer.from("same-len-file-A!")));
  });

  console.log(`\nALL ${passed} UPLOAD VALIDATION TESTS PASSED`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
