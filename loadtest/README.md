# Supabase registration load test

This k6 script creates one synthetic Auth user per virtual user. It refuses the live event project and requires an explicitly named staging project. Do not point it at production or a project containing real student data.

## Before running

1. Create a separate Supabase staging project and a staging copy of the app/schema.
2. In staging, configure Auth so the test will not send real email: disable email confirmation for the isolated test project, or use a dedicated test SMTP sink that can accept the test volume. The script uses the reserved `.invalid` domain, which cannot receive mail, but Auth may still attempt to send confirmation messages.
3. Check staging Auth rate limits. Supabase's default signup IP limit and built-in email limit can stop the test early; record any 429 responses rather than treating them as capacity results. Only adjust signup rate limits in staging, and restore intended settings after the run.
4. Install k6 from its official instructions: https://grafana.com/docs/k6/latest/get-started/installation/
5. Start with 10, then 100 and 500 VUs. Use a distributed k6 load generator for 10,000 VUs; a laptop may become the bottleneck before the service does.

## Run

```sh
SUPABASE_URL="https://YOUR_STAGING_REF.supabase.co" \
STAGING_PROJECT_REF="YOUR_STAGING_REF" \
SUPABASE_PUBLISHABLE_KEY="YOUR_STAGING_PUBLISHABLE_KEY" \
ALLOW_STAGING_AUTH_LOAD=YES \
VUS=10 \
k6 run loadtest/signup.js
```

For a burst of 10,000 signup attempts, change `VUS=10` to `VUS=10000` only after the smaller runs pass and the staging project's Auth email/rate-limit setup is ready. This creates 10,000 Auth users and any profile rows created by database triggers. It does not clean them up automatically. A laptop is likely to become the bottleneck at 10,000 VUs; use a distributed load generator and monitor it as well as Supabase.

## Read the result

Record request rate, success/error rate, p95 latency, HTTP 429s, Supabase Auth and database health, and the exact VU count. The thresholds in the script are starter targets, not a guarantee of production readiness. Run a separate browser/page test for Cloudflare Pages; this script measures Supabase signup only.
