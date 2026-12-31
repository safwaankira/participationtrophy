#!/usr/bin/env bash
# Runs inside a visit fork: /home/sprite/judge/run.sh URL
# stdout is exactly one JSON line (visit.mjs prints it). Step logs go to /tmp/visit/steps.log.
set -u
cd /home/sprite/judge || { printf '{"url":null,"ok":false,"errors":["judge error: no judge folder"],"couldNotTell":[]}\n'; exit 1; }
mkdir -p /tmp/visit
export HOME="${HOME:-/home/sprite}"
CA=/.fly/run/egress/egress-ca.pem
# The egress proxy re-signs HTTPS with a per-fork CA. Trust it in Node (fetch, Playwright's
# route.fetch) as well; visit.mjs imports it into Chromium's NSS store. Checks stay on.
if [ -r "$CA" ]; then export NODE_EXTRA_CA_CERTS="$CA"; fi
exec node visit.mjs "$1" --out /tmp/visit 2>/tmp/visit/steps.log
