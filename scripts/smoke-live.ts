/**
 * npm run smoke:live -- <API_URL>
 * Checks GET /live/{train} on a deployed API. Uses at most one RailRadar call (the second lookup must be cached).
 */
const base = (process.argv[2] ?? process.env.API_URL ?? '').replace(/\/+$/, '');
if (!base.startsWith('http')) {
  console.error('Usage: npm run smoke:live -- <API_URL>');
  process.exit(1);
}

interface Envelope {
  ok: boolean;
  source: string | null;
  live: boolean;
  data: { observation?: unknown; readable?: Record<string, string>; warnings?: string[] } | null;
  attempts: { source: string; outcome: string; status?: number; error?: string }[];
  error?: { code: string; message: string };
}

async function get(label: string, path: string): Promise<{ status: number; body: Envelope }> {
  const t0 = performance.now();
  const res = await fetch(`${base}${path}`);
  const body = (await res.json()) as Envelope;
  console.log(`${label.padEnd(30)} ${res.status} (${Math.round(performance.now() - t0)} ms) source=${body.source} attempts=${JSON.stringify(body.attempts?.map((a) => `${a.source}:${a.outcome}${a.status ? `:${a.status}` : ''}`))}`);
  return { status: res.status, body };
}

function check(cond: unknown, msg: string): void {
  if (!cond) {
    console.error(`FAILED: ${msg}`);
    process.exit(1);
  }
}

async function main() {
  const keys = ['ok', 'query', 'source', 'live', 'data', 'attempts'];

  const first = await get('GET /live/12004 (CNB arrival)', '/live/12004?station=CNB&side=arrival');
  check(keys.every((k) => k in first.body), `envelope keys missing: ${JSON.stringify(Object.keys(first.body))}`);
  check(first.status === 200 && first.body.ok, `expected 200 ok, got ${first.status}: ${JSON.stringify(first.body.error)} attempts=${JSON.stringify(first.body.attempts)}`);
  console.log(`  answer: ${JSON.stringify({ observation: first.body.data?.observation, readable: first.body.data?.readable, warnings: first.body.data?.warnings })}`);
  if (first.body.source === 'datameet') console.warn('  WARNING: only the timetable answered. Read the attempts above (key secret? cap? cooldown?).');

  const second = await get('GET /live/12004 again (cache)', '/live/12004?station=CNB&side=departure');
  check(second.status === 200, `expected 200 on the second lookup, got ${second.status}`);
  check(second.body.source === 'datameet' || second.body.attempts.some((a) => a.outcome === 'cached'), 'second lookup should come from the shared cache');

  const bad = await get('GET /live/12004 (bad station)', '/live/12004?station=C4B');
  check(bad.status === 400 && bad.body.error?.code === 'BAD_REQUEST', `expected 400 BAD_REQUEST, got ${bad.status}`);
  check(keys.every((k) => k in bad.body), 'error envelope must have the same keys');

  console.log('smoke:live passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
