const assert = require("assert");
const fs = require("fs");
const path = require("path");

// Verify requiring server.js NEVER deletes an active render job in tmp/
const tmpJob = path.join(__dirname, "tmp", "job_9999999999999_active");
fs.mkdirSync(tmpJob, { recursive: true });
fs.writeFileSync(path.join(tmpJob, "frame_00000.jpg"), "dummy");

const { validJobId, parseRangeHeader, isInside, safeName } = require("./server");

assert.strictEqual(fs.existsSync(tmpJob), true, "npm test must not delete active tmp jobs!");
fs.rmSync(tmpJob, { recursive: true, force: true });

// 1. jobId validation blocks path traversal
assert.strictEqual(validJobId(".."), "");
assert.strictEqual(validJobId("../outputs"), "");
assert.strictEqual(validJobId("job_123_abc/../../"), "");
assert.strictEqual(validJobId("job_1700000000000_ab12cd"), "job_1700000000000_ab12cd");

// 2. isInside enforces path.sep boundary
assert.strictEqual(isInside("/tmp/app", "/tmp/app/file.txt"), true);
assert.strictEqual(isInside("/tmp/app", "/tmp/app-other/file.txt"), false);
assert.strictEqual(isInside("/tmp/app", "/tmp/app/.."), false);

// 3. Range header handles normal, suffix (-N), and out-of-range (416)
assert.deepStrictEqual(parseRangeHeader("bytes=0-9", 100), { start: 0, end: 9 });
assert.deepStrictEqual(parseRangeHeader("bytes=-10", 100), { start: 90, end: 99 });
assert.deepStrictEqual(parseRangeHeader("bytes=50-", 100), { start: 50, end: 99 });
assert.deepStrictEqual(parseRangeHeader("bytes=200-300", 100), { error: 416 });
assert.deepStrictEqual(parseRangeHeader("bytes=-0", 100), { error: 416 });
assert.deepStrictEqual(parseRangeHeader("bytes=80-20", 100), { error: 416 });

// 4. safeName preserves spaces while blocking traversal
assert.strictEqual(safeName("../jalan kota.glb"), "jalan kota.glb");
assert.strictEqual(safeName(".."), "");

console.log("ALL_TESTS_PASSED");
