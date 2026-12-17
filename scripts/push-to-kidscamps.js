/**
 * 把 data/courses.json（CourseData 格式）分批送到 kidscamps.xyz 的 /api/public/ingest。
 * 每批都帶同一份 lastUpdated / sourceStatus / stats，網站依此寫入課程、存當天快照並做停更警示。
 *
 * 用法：INGEST_TOKEN=... [INGEST_URL=...] node scripts/push-to-kidscamps.js [data/courses.json]
 */
import { readFile } from 'node:fs/promises';

const BATCH_SIZE = 200;
const MAX_RETRIES = 3;
const file = process.argv[2] ?? 'data/courses.json';
const INGEST_URL = process.env.INGEST_URL || 'https://kidscamps.xyz/api/public/ingest';
const { INGEST_TOKEN } = process.env;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function post(body) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(INGEST_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${INGEST_TOKEN}` },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    if (res.ok) return JSON.parse(text);
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt >= MAX_RETRIES) {
      throw new Error(`ingest ${res.status}: ${text.slice(0, 500)}`);
    }
    console.warn(`[push] ingest ${res.status}, retry ${attempt}/${MAX_RETRIES - 1}`);
    await sleep(2000 * attempt);
  }
}

async function main() {
  if (!INGEST_TOKEN) {
    console.warn('::warning::INGEST_TOKEN 未設定，略過推送到 kidscamps.xyz');
    return;
  }
  const data = JSON.parse(await readFile(file, 'utf8'));
  const head = { lastUpdated: data.lastUpdated, sourceStatus: data.sourceStatus, stats: data.stats };
  // _raw 不入庫，先拿掉以縮小傳輸量
  const courses = (data.courses ?? []).map(({ _raw, ...rest }) => rest);

  let upserted = 0, snapshots = 0, skipped = 0;
  const alerts = [];
  // 即使 0 筆也要送一次，讓網站記錄來源狀態與警示
  for (let i = 0; i === 0 || i < courses.length; i += BATCH_SIZE) {
    const r = await post({ ...head, courses: courses.slice(i, i + BATCH_SIZE) });
    upserted += r.upserted ?? 0;
    snapshots += r.snapshots ?? 0;
    skipped += r.skipped ?? 0;
    if (i === 0) alerts.push(...(r.alerts ?? []));
    console.log(`[push] batch ${i / BATCH_SIZE + 1}: upserted=${upserted}`);
  }
  console.log(`[push] done. courses=${courses.length} upserted=${upserted} snapshots=${snapshots} skipped=${skipped}`);
  for (const a of alerts) console.log(`::warning::[停更警示] ${a.kind}: ${a.message}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
