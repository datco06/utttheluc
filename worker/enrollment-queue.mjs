import { DurableObject } from 'cloudflare:workers';

const BATCH_SIZE = 100;
const MAX_WAIT_MS = 10 * 60_000;
const SLOT_GRACE_MS = 4_000;
const TICKET_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function reply(body, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

export class EnrollmentQueue extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS queue_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        next_at REAL NOT NULL,
        batch INTEGER NOT NULL,
        used INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS tickets (
        id TEXT PRIMARY KEY,
        slot_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        batch INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS tickets_expiry ON tickets(expires_at);
    `);
  }

  async fetch(request) {
    if (request.method !== 'POST') return reply({ error: 'method_not_allowed' }, 405);

    let id;
    try {
      ({ id } = await request.json());
    } catch {
      return reply({ error: 'invalid_ticket' }, 400);
    }
    if (typeof id !== 'string' || !TICKET_ID.test(id)) return reply({ error: 'invalid_ticket' }, 400);

    const rate = Number(this.env.SIGNUPS_PER_SECOND);
    if (!Number.isInteger(rate) || rate < 1 || rate > 200) return reply({ error: 'queue_misconfigured' }, 503);
    const now = Date.now();

    const ticket = this.ctx.storage.transactionSync(() => {
      const existing = this.sql.exec('SELECT * FROM tickets WHERE id = ?', id).toArray()[0];
      if (existing && existing.expires_at > now) return existing;

      const state = this.sql.exec('SELECT * FROM queue_state WHERE id = 1').toArray()[0];
      const nextAt = Math.max(now, state?.next_at ?? now);
      if (nextAt - now > MAX_WAIT_MS) return null;

      const newBatch = !state || state.used >= BATCH_SIZE || state.next_at < now - 1_000;
      const batch = newBatch ? (state?.batch ?? 0) + 1 : state.batch;
      const used = newBatch ? 1 : state.used + 1;
      const slotAt = Math.ceil(nextAt);
      const expiresAt = slotAt + SLOT_GRACE_MS;
      this.sql.exec(`
        INSERT INTO queue_state (id, next_at, batch, used) VALUES (1, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET next_at=excluded.next_at, batch=excluded.batch, used=excluded.used
      `, nextAt + 1000 / rate, batch, used);
      this.sql.exec(`
        INSERT INTO tickets (id, slot_at, expires_at, batch) VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET slot_at=excluded.slot_at, expires_at=excluded.expires_at, batch=excluded.batch
      `, id, slotAt, expiresAt, batch);

      if (newBatch) {
        this.sql.exec(`
          DELETE FROM tickets WHERE id IN (
            SELECT id FROM tickets WHERE expires_at <= ? ORDER BY expires_at LIMIT 500
          )
        `, now);
      }
      return { slot_at: slotAt, expires_at: expiresAt, batch };
    });

    if (!ticket) return reply({ error: 'queue_full' }, 503);
    const sentAt = Date.now();
    return reply({
      mode: 'scheduled',
      waitMs: Math.max(0, ticket.slot_at - sentAt),
      expiresInMs: Math.max(0, ticket.expires_at - sentAt),
      batch: ticket.batch,
      batchSize: BATCH_SIZE,
      rate
    });
  }
}

export default {
  // Also used by local Wrangler to exercise the same queue as the Pages binding.
  fetch(request, env) {
    if (new URL(request.url).pathname !== '/api/enrollment') {
      return reply({ error: 'not_found' }, 404);
    }
    return env.ENROLLMENT_QUEUE.getByName('utt-event').fetch(request);
  }
};
