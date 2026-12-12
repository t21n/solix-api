# solix-api

npm package `@t21n/solix-api` — TypeScript wrapper for the Anker Solix API.

## Commands

```bash
npm run clean      # npm install (resets node_modules)
npm run build      # tsc — compiles to dist/
npm run test       # lint only (tsc --noEmit + eslint)
npm run lint       # tsc --noEmit && eslint src test
npm run lint:fix   # eslint --fix src test
npm run e2e        # jest (all tests including unit and e2e)
```

Run unit tests only (no Anker credentials needed):
```bash
npm run e2e -- test/unit   # jest 30: positional path, --testPathPattern was removed
```

## Test structure

- `test/unit/` — unit tests, fully mocked, no network calls
  - `api.unit.spec.ts` — SolixApi class (login, withLogin, crypto, request shaping)
  - `logger.unit.spec.ts` — consoleLogger verbose/silent behavior
  - `scenInfo.unit.spec.ts` — scenInfo fixture-based tests (offline vs online-no-pv)
  - `endpoints.unit.spec.ts` — request shaping (path/body/headers) of every authenticated endpoint, error paths (non-JSON, network error, API `code != 0`), login edge cases (rate limit `data: null`, fresh key pair), `energyAnalysis` date formatting, connection-state edge cases
- `test/fixtures/` — real API response snapshots
  - `scene_info_offline.json` — device offline (`status="0"`, `is_display_data=false`, epoch `updated_time`)
  - `scene_info_online_no_pv.json` — device online, no solar (`status="1"`, `is_display_data=true`, `charging_status="7"`)
  - `scene_info_online_pv_charging.json`, `scene_info_online_low_battery.json` — **synthetic**: the real online fixture's structure with sunny-day (257 W PV, 8 %) and drained (7 %, 100 W feed-in, no PV) values. Replace them with real captures when available; don't read `charging_status` meaning into them.
- `test/login.e2e.spec.ts` — real Anker API login test; needs `ANKER_USERNAME`, `ANKER_PASSWORD`, `ANKER_COUNTRY` exported into the shell

## Anker API constraints

**Do not run e2e tests in parallel.** The Anker API rate-limits concurrent logins from the same account — a second simultaneous login returns `{ data: null }` (HTTP 200, no error thrown). This is why CI e2e only runs on a single Node version (24). If the account gets rate-limited, wait ~15–60 min before retrying.

To run e2e locally, export the env vars first:
```bash
export $(cat .env | xargs)
npm run e2e -- test/login
```

## energyAnalysis date formatting (fixed 2026-12-12)

`energyAnalysis()` used the 0-indexed `getUTCMonth()` unadjusted, so January produced `"2024-00-15"`, and `end_time` was not zero-padded at all. Both are now 1-based and padded; `endpoints.unit.spec.ts` / `api.unit.spec.ts` cover Jan/Mar/Dec and `end_time`. The server's reaction to the old wrong dates was never verified, so check the real endpoint (e2e) before relying on `week`/`year` ranges. Needs a release before `solix-exporter` can use it (the exporter no longer calls it).

## Other behaviour pinned by tests

- Authenticated calls don't check the HTTP status: a non-JSON body (HTML 5xx) rejects with a `SyntaxError`, an API-level error (`code != 0`, e.g. expired token) is returned as is, not thrown.
- The API host is hard-coded to the EU server; `country` only sets the `Country` header and `ab` in the login body.

## Key interface notes

- `ScenInfo.solarbank_info.is_display_data: boolean` — primary signal for whether the device has live data. `false` = offline/system issue, `true` = online.
- `Solarbank.is_display: boolean` — per-device equivalent of `is_display_data`.
- `Solarbank.main_version: string` — typed as `string` (not `` `${number}` ``) because the API returns `""` for newer devices (Solarbank 2 E1600 Pro).
- `ScenInfo.solarbank_info.output_power` — optional; absent from newer API responses.

## Publishing

Scoped package requires `publishConfig: { access: "public" }` in `package.json` (already set). The `package` CI job uses `actions/setup-node` with `registry-url: 'https://registry.npmjs.org'` so that `NODE_AUTH_TOKEN` is wired automatically — do not remove that option or npm auth will break.

Releases are triggered via the `release.yml` workflow dispatch (`Create release`). The `build.yml` `package` job also publishes on tag push as a fallback.
