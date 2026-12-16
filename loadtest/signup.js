import http from 'k6/http';
import { check } from 'k6';

// Safety: this test intentionally refuses the production Supabase project.
// Set these only for a dedicated staging project with synthetic test data.
const supabaseUrl = (__ENV.SUPABASE_URL || '').replace(/\/$/, '');
const projectRef = __ENV.STAGING_PROJECT_REF || '';
const publishableKey = __ENV.SUPABASE_PUBLISHABLE_KEY || '';
const authorized = __ENV.ALLOW_STAGING_AUTH_LOAD === 'YES';
const vus = Number(__ENV.VUS || 10);

if (!supabaseUrl || !projectRef || !publishableKey || !authorized) {
  throw new Error('Set SUPABASE_URL, STAGING_PROJECT_REF, SUPABASE_PUBLISHABLE_KEY, and ALLOW_STAGING_AUTH_LOAD=YES.');
}

const parsedUrl = new URL(supabaseUrl);
if (parsedUrl.protocol !== 'https:' || parsedUrl.hostname !== `${projectRef}.supabase.co`) {
  throw new Error('SUPABASE_URL must be the HTTPS URL for STAGING_PROJECT_REF.');
}
if (projectRef === 'wchefmqkljsutikeqbxw') {
  throw new Error('Refusing to create test accounts in the production project.');
}
if (!Number.isInteger(vus) || vus < 1 || vus > 10000) {
  throw new Error('VUS must be an integer from 1 to 10000. Start small and ramp up.');
}

export const options = {
  scenarios: {
    registrations: {
      executor: 'per-vu-iterations',
      vus,
      iterations: 1,
      maxDuration: '5m',
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<2000'],
  },
};

export default function () {
  const n = (__VU - 1) * 10000 + __ITER + 1;
  const email = `loadtest-${Date.now()}-${n}@example.invalid`;
  const response = http.post(
    `${supabaseUrl}/auth/v1/signup`,
    JSON.stringify({
      email,
      password: `LoadTest-${Date.now()}-${n}-Only`,
      data: {
        full_name: `Load Test ${n}`,
        student_code: `LOAD-${Date.now()}-${n}`,
        class_name: 'LOADTEST',
        faculty: 'LOADTEST',
        school: 'LOADTEST',
      },
    }),
    {
      headers: {
        apikey: publishableKey,
        'Content-Type': 'application/json',
      },
      tags: { endpoint: 'auth_signup' },
      timeout: '30s',
    },
  );

  check(response, {
    'signup accepted (200 or 201)': (r) => r.status === 200 || r.status === 201,
  });
}
