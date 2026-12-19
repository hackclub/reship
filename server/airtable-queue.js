// Airtable allows these tokens 1 request a second per base, and locks a base
// out for 30 s after a 429. Every Airtable call goes through airtableFetch:
// one queue per base, one request at a time, spaced out, and a lockout is
// waited out instead of made longer.
const GAP = 1100; // ms between request starts on one base
const lanes = new Map(); // base -> { next: earliest next start, tail: last queued request }

function lane(base) {
  let q = lanes.get(base);
  if (!q) lanes.set(base, (q = { next: 0, tail: Promise.resolve() }));
  return q;
}

export function airtableFetch(base, url, init = {}) {
  const q = lane(base);
  const run = q.tail.then(async () => {
    const wait = q.next - Date.now();
    if (wait > 0) await Bun.sleep(wait);
    q.next = Date.now() + GAP;
    const res = await fetch(url, { signal: AbortSignal.timeout(20e3), ...init });
    if (res.status === 429) q.next = Date.now() + Math.max(30, Number(res.headers.get("retry-after")) || 0) * 1000;
    return res;
  });
  q.tail = run.catch(() => {});
  return run;
}

// True while a base is sitting out a 429, so background work can skip it
// instead of queueing behind the lockout.
export const airtableLockedOut = (base) => (lanes.get(base)?.next ?? 0) - Date.now() > GAP;
