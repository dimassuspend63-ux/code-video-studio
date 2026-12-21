const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { createServer } = require("./server");

const ROOT = __dirname;
const OUTPUT_DIR = path.join(ROOT, "outputs");
const TMP_DIR = path.join(ROOT, "tmp");

async function req(baseUrl, method, urlPath, body, headers = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, { method, body, headers });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  return { status: res.status, text, json };
}

function makeTestJpeg(outPath, w = 320, h = 240) {
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", `color=c=#2c3548:s=${w}x${h}:d=0.04`,
    "-frames:v", "1", outPath,
  ], { stdio: "ignore" });
  return fs.readFileSync(outPath);
}

async function main() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const createdVideos = [];
  const jpgPath = path.join(TMP_DIR, "_integ_test.jpg");

  try {
    // 1. HTTP 413 clean JSON with KB label for 256 KB limit
    const bigJson = Buffer.alloc(300 * 1024, "a");
    const r413 = await req(baseUrl, "POST", "/api/drive/config", bigJson, {
      "Content-Type": "application/json",
    });
    assert.strictEqual(r413.status, 413, `Expected 413, got ${r413.status}`);
    assert(r413.json && /256\s*KB/i.test(r413.json.error), `Expected 256 KB in error, got: ${r413.text}`);
    console.log("PASS 1: HTTP 413 JSON with KB label");

    // 2. Missing frames -> 400 "Frame tidak lengkap"
    const s2 = await req(baseUrl, "POST", "/api/render/start");
    assert.strictEqual(s2.status, 200);
    const job2 = s2.json.jobId;
    const jpgBuf = makeTestJpeg(jpgPath);
    for (let i = 0; i < 2; i++) {
      const rf = await req(baseUrl, "POST", `/api/render/frame?jobId=${job2}&index=${i}`, jpgBuf);
      assert.strictEqual(rf.status, 200);
    }
    const rMiss = await req(baseUrl, "POST", "/api/render/finish", JSON.stringify({
      jobId: job2, fps: 24, quality: "low", frames: 5,
    }), { "Content-Type": "application/json" });
    assert.strictEqual(rMiss.status, 400, `Expected 400, got ${rMiss.status}`);
    assert(rMiss.json && /Frame tidak lengkap/i.test(rMiss.json.error), `Unexpected msg: ${rMiss.text}`);
    assert(!fs.existsSync(path.join(TMP_DIR, job2)), "Job dir should be cleaned after missing frame error");
    console.log("PASS 2: Missing frames rejected with 400");

    // 3. Atomic render happy path
    const s3 = await req(baseUrl, "POST", "/api/render/start");
    assert.strictEqual(s3.status, 200);
    const job3 = s3.json.jobId;
    for (let i = 0; i < 12; i++) {
      const rf = await req(baseUrl, "POST", `/api/render/frame?jobId=${job3}&index=${i}`, jpgBuf);
      assert.strictEqual(rf.status, 200);
    }
    const rOk = await req(baseUrl, "POST", "/api/render/finish", JSON.stringify({
      jobId: job3, fps: 24, quality: "low", frames: 12,
    }), { "Content-Type": "application/json" });
    assert.strictEqual(rOk.status, 200, `Expected 200, got ${rOk.status}: ${rOk.text}`);
    assert(rOk.json && rOk.json.ok && rOk.json.name.endsWith(".mp4"));
    createdVideos.push(rOk.json.name);
    assert(fs.existsSync(path.join(OUTPUT_DIR, rOk.json.name)), "Output MP4 missing");
    assert(!fs.existsSync(path.join(TMP_DIR, job3)), "Job dir not cleaned after render");
    console.log("PASS 3: Atomic render completed cleanly");

    // 4. Cancel mid-FFmpeg encode -> HTTP 499 "Render dibatalkan." & zero corrupt mp4
    const beforeMp4s = new Set(fs.readdirSync(OUTPUT_DIR).filter((f) => f.endsWith(".mp4")));
    const s4 = await req(baseUrl, "POST", "/api/render/start");
    const job4 = s4.json.jobId;
    // Generate enough larger frames so FFmpeg medium/ultra encode stays running briefly
    const bigJpg = makeTestJpeg(jpgPath, 1080, 1920);
    for (let i = 0; i < 18; i++) {
      const rf = await req(baseUrl, "POST", `/api/render/frame?jobId=${job4}&index=${i}`, bigJpg);
      assert.strictEqual(rf.status, 200);
    }
    const finishPromise = req(baseUrl, "POST", "/api/render/finish", JSON.stringify({
      jobId: job4, fps: 24, quality: "ultra", frames: 18,
    }), { "Content-Type": "application/json" });
    await new Promise((r) => setTimeout(r, 80));
    const rCancel = await req(baseUrl, "POST", "/api/render/cancel", JSON.stringify({ jobId: job4 }), {
      "Content-Type": "application/json",
    });
    assert.strictEqual(rCancel.status, 200);
    const rFin4 = await finishPromise;
    assert(rFin4.status === 499 || rFin4.status === 200, `Expected 499 (or fast 200 race), got ${rFin4.status}: ${rFin4.text}`);
    if (rFin4.status === 499) {
      assert(/dibatalkan/i.test(rFin4.json.error), `Expected dibatalkan message, got ${rFin4.text}`);
      const afterMp4s = fs.readdirSync(OUTPUT_DIR).filter((f) => f.endsWith(".mp4") && !beforeMp4s.has(f));
      assert.strictEqual(afterMp4s.length, 0, `Corrupt MP4 left behind: ${afterMp4s}`);
      console.log("PASS 4: Cancel mid-FFmpeg returned 499 with zero corrupt output");
    } else {
      createdVideos.push(rFin4.json.name);
      console.log("PASS 4 (fast CPU finished before cancel signal arrived; status 200 clean)");
    }
    assert(!fs.existsSync(path.join(TMP_DIR, job4)), "Job dir not cleaned after cancel");

    console.log("ALL_INTEGRATION_TESTS_PASSED");
  } finally {
    try { fs.unlinkSync(jpgPath); } catch (_) {}
    for (const v of createdVideos) {
      try { fs.unlinkSync(path.join(OUTPUT_DIR, v)); } catch (_) {}
    }
    server.close();
  }
}

main().catch((err) => {
  console.error("INTEGRATION_TEST_FAILED:", err);
  process.exit(1);
});
