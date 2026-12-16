import http from 'k6/http';
import { check, sleep } from 'k6';

// User-authorized production stress test. Each VU registers once, then sleeps.
const productionRef = 'wchefmqkljsutikeqbxw';
const supabaseUrl = (__ENV.SUPABASE_URL || '').replace(/\/$/, '');
const publishableKey = __ENV.SUPABASE_PUBLISHABLE_KEY || '';
const siteUrl = __ENV.SITE_URL || '';
const runId = __ENV.LOAD_TEST_RUN_ID || '';

if (__ENV.ALLOW_PRODUCTION_LOAD_TEST !== 'YES') {
  throw new Error('Set ALLOW_PRODUCTION_LOAD_TEST=YES only after authorizing a production canary.');
}
if (!supabaseUrl || !publishableKey || !siteUrl || !runId) {
  throw new Error('Set SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, SITE_URL, and LOAD_TEST_RUN_ID.');
}
if (!/^LOAD[A-Z0-9-]{6,24}$/.test(runId)) {
  throw new Error('LOAD_TEST_RUN_ID must start with LOAD and contain 7-25 uppercase letters, numbers, or hyphens.');
}
if (supabaseUrl !== `https://${productionRef}.supabase.co`) {
  throw new Error('This canary is pinned to the event production project.');
}
if (siteUrl.replace(/\/$/, '') !== 'https://utttheluc.pages.dev') {
  throw new Error('This canary is pinned to the event production website.');
}

export const options = {
  scenarios: {
    production_canary: {
      executor: 'ramping-vus',
      stages: [
        { duration: '30s', target: 50 },
        { duration: '30s', target: 100 },
        { duration: '1m', target: 500 },
        { duration: '1m', target: 1000 },
        { duration: '6m', target: 5000 },
        { duration: '8m', target: 10000 },
        { duration: '30s', target: 0 },
      ],
      gracefulRampDown: '10s',
    },
  },
  thresholds: {
    http_req_failed: [{ threshold: 'rate<0.01', abortOnFail: true, delayAbortEval: '20s' }],
    http_req_duration: [{ threshold: 'p(95)<2000', abortOnFail: true, delayAbortEval: '20s' }],
  },
};

export default function () {
  if (__ITER > 0) {
    sleep(3600);
    return;
  }
  const studentCode = `${runId}-${String(__VU).padStart(3, '0')}`;
  const email = `${studentCode.toLowerCase()}@example.invalid`;
  const pageResponse = http.get(siteUrl, { tags: { endpoint: 'pages_html' }, timeout: '30s' });
  check(pageResponse, { 'production page returns 200': (r) => r.status === 200 });

  const signupResponse = http.post(
    `${supabaseUrl}/auth/v1/signup`,
    JSON.stringify({
      email,
      password: `${studentCode}-Only-Test!`,
      data: {
        full_name: `LOAD TEST ${runId} ${__VU}`,
        student_code: studentCode,
        class_name: 'LOADTEST',
        faculty: 'LOADTEST',
        school: 'Trường Đại học Công nghệ Giao thông vận tải',
      },
    }),
    {
      headers: { apikey: publishableKey, 'Content-Type': 'application/json' },
      tags: { endpoint: 'auth_signup' },
      timeout: '30s',
    },
  );
  check(signupResponse, { 'production signup returns 2xx': (r) => r.status >= 200 && r.status < 300 });

}
