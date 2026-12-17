const rawUrl = process.argv[2] ?? process.env.API_URL;
if (!rawUrl) {
  console.error('Usage: npm run smoke -- <API_URL>');
  process.exit(1);
}

const baseUrl = rawUrl.replace(/\/+$/, '');

function istTodayIso(hhmm: string): string {
  const istNow = new Date(Date.now() + 330 * 60_000);
  const y = istNow.getUTCFullYear();
  const m = String(istNow.getUTCMonth() + 1).padStart(2, '0');
  const d = String(istNow.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}T${hhmm}:00+05:30`;
}

async function timedFetch(label: string, path: string, init?: RequestInit): Promise<{ status: number; data: unknown; ms: number }> {
  const start = performance.now();
  const res = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  const ms = Math.round(performance.now() - start);
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  console.log(`${label.padEnd(24)} ${res.status} (${ms} ms)`);
  return { status: res.status, data, ms };
}

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    console.error(`ASSERTION FAILED: ${msg}`);
    process.exit(1);
  }
}

async function main() {
  console.log(`Running smoke check against ${baseUrl}`);

  const meta = await timedFetch('GET /meta', '/meta');
  assert(meta.status === 200, `Expected 200 from /meta, got ${meta.status}`);
  const metaBody = meta.data as { scenarios?: unknown[]; stations?: unknown[] };
  assert(Array.isArray(metaBody.scenarios) && metaBody.scenarios.length >= 5, 'Expected scenarios in /meta');

  const create = await timedFetch('POST /trips', '/trips', {
    method: 'POST',
    body: JSON.stringify({
      legA: { train: '12420', station: 'CNB', schedArrival: istTodayIso('18:00') },
      legB: { train: '22434', station: 'CNB', schedDeparture: istTodayIso('18:35') },
      transferMin: 10,
      fog: 1.4,
      scenarioId: 'dense-fog',
      simSpeed: 60,
    }),
  });
  assert(create.status === 201, `Expected 201 from POST /trips, got ${create.status}`);
  const { tripId } = create.data as { tripId?: string };
  assert(typeof tripId === 'string' && tripId.length >= 12, 'Invalid tripId returned');

  const evaluate = await timedFetch('POST /trips/:id/eval', `/trips/${tripId}/evaluate`, { method: 'POST' });
  assert(evaluate.status === 200, `Expected 200 from evaluate, got ${evaluate.status}`);

  const fetched = await timedFetch('GET /trips/:id', `/trips/${tripId}`);
  assert(fetched.status === 200, `Expected 200 from GET /trips/:id, got ${fetched.status}`);
  const fetchedBody = fetched.data as { trip?: { tripId?: string }; assessment?: { prob?: number } };
  assert(fetchedBody.trip?.tripId === tripId, 'Fetched tripId mismatch');
  assert(typeof fetchedBody.assessment?.prob === 'number', 'Missing assessment.prob');

  const deleted = await timedFetch('DELETE /trips/:id', `/trips/${tripId}`, { method: 'DELETE' });
  assert(deleted.status === 204, `Expected 204 from DELETE /trips/:id, got ${deleted.status}`);

  console.log('Smoke check passed.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
