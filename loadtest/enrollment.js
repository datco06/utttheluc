import http from 'k6/http';
import { check, sleep } from 'k6';
import { scenario } from 'k6/execution';
import { Counter, Rate, Trend } from 'k6/metrics';

const mode = __ENV.ENROLLMENT_TEST_MODE;
const app = (__ENV.ENROLLMENT_APP_URL || '').replace(/\/$/, '');
const auth = (__ENV.ENROLLMENT_AUTH_URL || '').replace(/\/$/, '');
const key = __ENV.SUPABASE_PUBLISHABLE_KEY || '';
const rate = Number(__ENV.ENROLLMENT_TEST_RATE || '30');
const duration = __ENV.ENROLLMENT_TEST_DURATION || '20s';
const workers = Number(__ENV.ENROLLMENT_TEST_VUS || '200');
const run = __ENV.ENROLLMENT_TEST_RUN || String(Date.now());
const localhost = /^http:\/\/127\.0\.0\.1:\d{1,5}$/;

if (mode === 'local-mock') {
  if (!localhost.test(app) || !localhost.test(auth)) throw new Error('Local mock accepts loopback addresses only.');
} else if (mode === 'staging') {
  const ref = __ENV.STAGING_PROJECT_REF;
  if (__ENV.ALLOW_STAGING_AUTH_LOAD !== 'YES' || !key || !ref
    || ref === 'wchefmqkljsutikeqbxw'
    || auth !== `https://${ref}.supabase.co`
    || !/^https:\/\/[a-z0-9.-]*staging[a-z0-9.-]*\.pages\.dev$/.test(app)) {
    throw new Error('Use explicit staging consent, a staging Pages URL and a separate Supabase staging project.');
  }
} else {
  throw new Error('Set ENROLLMENT_TEST_MODE to local-mock or staging.');
}
if (!Number.isInteger(rate) || rate < 1 || rate > 200
  || !Number.isInteger(workers) || workers < 1 || workers > 2500
  || !/^[a-zA-Z0-9-]{1,30}$/.test(run)) throw new Error('Invalid test parameters.');

const intended = new Counter('enrollment_started');
const ok = new Rate('enrollment_success');
const queue = new Trend('enrollment_wait_ms', true);
const authTime = new Trend('enrollment_auth_ms', true);
const totalTime = new Trend('enrollment_total_ms', true);
const limited = new Counter('enrollment_429');
const serverErrors = new Counter('enrollment_5xx');
const queued = new Counter('enrollment_queued');

export const options = {
  scenarios: {
    enroll: {
      executor: 'constant-arrival-rate',
      rate,
      timeUnit: '1s',
      duration,
      preAllocatedVUs: workers,
      gracefulStop: '2m'
    }
  },
  thresholds: {
    enrollment_success: ['rate>=0.999'],
    enrollment_auth_ms: ['p(95)<3000'],
    dropped_iterations: ['count==0']
  }
};

function reportStatus(response) {
  if (response.status === 429) limited.add(1);
  if (response.status >= 500) serverErrors.add(1);
}

export default function () {
  const began = Date.now();
  intended.add(1);
  const id = globalThis.crypto.randomUUID();
  const ticket = http.post(`${app}/api/enrollment`, JSON.stringify({ id }), {
    headers: { 'Content-Type': 'application/json' },
    tags: { endpoint: 'wait_ticket' },
    timeout: '8s'
  });
  reportStatus(ticket);
  let reserved;
  try { reserved = ticket.json(); } catch { /* Report malformed tickets as a failure. */ }
  const valid = check(ticket, {
    'queue active and batch size is 100': () => ticket.status === 200 && reserved?.mode === 'scheduled'
      && reserved.batchSize === 100 && Number.isFinite(reserved.waitMs) && reserved.waitMs >= 0
      && reserved.expiresInMs > reserved.waitMs
  });
  if (!valid) {
    ok.add(false);
    totalTime.add(Date.now() - began);
    return;
  }

  queue.add(reserved.waitMs);
  if (reserved.waitMs > 0) {
    queued.add(1);
    sleep(reserved.waitMs / 1000);
  }

  const code = `LOAD-${run}-${scenario.iterationInTest}`;
  const response = http.post(`${auth}/auth/v1/signup`, JSON.stringify({
    email: `${code.toLowerCase()}@example.invalid`,
    password: `${code}-Only-Test!`,
    data: {
      full_name: 'Dữ liệu kiểm thử hàng đợi',
      student_code: code,
      class_name: 'LOADTEST',
      faculty: 'LOADTEST',
      school: 'Trường Đại học Công nghệ Giao thông vận tải'
    }
  }), {
    headers: { 'Content-Type': 'application/json', ...(key ? { apikey: key } : {}) },
    tags: { endpoint: 'auth_signup' },
    timeout: '15s'
  });
  reportStatus(response);
  authTime.add(response.timings.duration);
  let session;
  try { session = response.json(); } catch { /* A response without a session fails the check. */ }
  ok.add(check(response, {
    'signup returns a usable session': () => response.status >= 200 && response.status < 300
      && typeof (session?.access_token ?? session?.session?.access_token) === 'string'
  }));
  totalTime.add(Date.now() - began);
}
