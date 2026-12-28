# Operations

The deployment is one private Railway Node.js service. It has no public domain; the public QueryHost web service calls it over Railway private networking with the shared origin token.

## Private deployment baseline

1. Verify that `package.json` and `package-lock.json` pin `queryhost` to the intended exact public version, then run `npm ci` and `npm run verify`.
2. Create a private Railway service, attach the public API source repository, and do not generate a public domain.
3. Create a random shared `QUERYHOST_ORIGIN_TOKEN` of at least 32 characters.
4. Set `HOST=0.0.0.0` and `PORT=3000`. Configure the web service's server-only base URL as `http://${{api.RAILWAY_PRIVATE_DOMAIN}}:3000`.
5. Review `.railway/railway.ts` with `railway config plan` before applying it.
6. Set one replica with Railway's current minimum 0.5 vCPU and 0.5 GB replica limits. Raise a limit only when measured usage proves it is too small.
7. Configure a Railway compute email alert at $5 and the minimum $10 hard limit. The hard limit intentionally takes workloads offline instead of allowing an open-ended bill:

   ```bash
   railway usage limit set --target workspace --soft 5 --hard 10
   railway usage limit status --target workspace
   ```

Railway usage limits are workspace-wide. Revisit those dollar thresholds before another project shares the workspace.

The limits above apply to compute usage. Do not use Railway Agent as part of the API runtime or deployment workflow; its spending limit is separate from compute.

The first private production deployment completed successfully on August 21, 2026. Railway's `/health` check returned `200`, the process used about 0.04 GB of memory at idle, and the service had no Railway-generated or custom public domain. The workspace compute limits were verified at a $5 email alert and a $10 hard shutdown limit. Treat these values as the initial ceiling, not a capacity promise.

## Runtime cost ceilings

The default process permits at most eight active library queries, 16 queued unique queries, one active query per destination, and one new start per destination every two seconds. A rolling 60-second admission window permits at most 120 unique live-query admissions globally and six per destination while tracking no more than 1,000 destinations. Identical requests share one in-flight execution and do not consume extra queue positions or admission slots. A query the library rejects with `TARGET_BLOCKED` returns its admission slot, so requests for private or otherwise blocked hosts do not spend the window for other callers. Refunds have their own rolling limit equal to the global admission limit; past it, blocked queries spend admission slots like any other query, which keeps executor calls bounded. A `POST /detect` request is charged one admission per probe plus one for its final query, five by default (`QUERYHOST_DETECT_MAX_PROBES=4`), and is refused unless the whole charge fits both windows. The default probe budget shrinks to fit when the per-destination limit is lower; a budget that cannot fit, including any per-destination limit below 2, fails startup. Queued work moves its admission to the moment it starts; an admission that expired while queued is taken again, and the work is refused with `429` if the window is full. A full queue or admission window returns `429` before sockets open.

The LRU stores at most 1,000 entries or 16 MiB of serialized results. Successful results live for 10 seconds, partial results for 5 seconds, and timeout/offline failures for 2 seconds. Invalid, blocked, malformed, aborted, and internal failures are not cached.

Cache keys and in-flight sharing ignore `timeoutMs`, so callers with different deadlines share results. A cached failure serves only callers whose deadline is no longer than the one that produced it, and a request joins in-flight work only when that run has at least the caller's budget and should finish before the caller's deadline; otherwise it starts its own run.

After a private load test, verify both the configured replica ceiling and observed usage:

```bash
railway usage projects --project queryhost
railway usage limit status --target workspace
```

Record the measured CPU and memory peaks before changing the initial replica limits. Replica limits bound worst-case service consumption; they do not reduce billing below actual usage.

## Library releases

This service pins an exact `queryhost` version. The `QueryHost release` workflow opens the pull request that moves the pin. The library's publish workflow starts it with the released version as soon as npm publishes, using the library repository's `QUERYHOST_CONSUMER_DISPATCH_TOKEN` secret; it also checks npm every 15 minutes as the fallback, and running it by hand from the Actions tab, optionally with a version, starts it at once. The same change runs locally with `node scripts/bump-queryhost.mjs [version]`.

`.github/workflows/queryhost-release.yml` only holds the triggers, the `queryhost-release` concurrency group, the commit title, and the permissions it grants. The steps live in the reusable `.github/workflows/consumer-bump.yml` beside it, which this repository calls locally and the web repository calls as `xIGBClutchIx/queryhost-api/.github/workflows/consumer-bump.yml@main`. A change merged to it here therefore changes the web repository's bump and merge policy on its next run, so review it as web CI too. Because this repository is public, the web repository can call it without any change under Settings, Actions, General, Access; if this repository ever becomes private, that setting must allow access from repositories owned by the same user. The job that installs and imports the new release holds only a read token, and the job that commits, opens, and merges runs no package code and rebuilds every file from the base commit. Each run checks out the calling repository and runs that repository's `scripts/bump-queryhost.mjs`.

The pull request carries the pin, the lockfile, prose that names the old pin, the library changelog entries, and any new game IDs. GitHub does not start pull-request workflows for pull requests opened by `GITHUB_TOKEN`, so the workflow dispatches CI on the branch itself. It needs **Allow GitHub Actions to create and approve pull requests** enabled under Settings, Actions, General.

Merging deploys, and the workflow merges the pull request itself. Each later run re-checks it and merges once all of these hold: it moves the pin within the same major version (a new major version, such as 1.x to 2.0.0, still gets its pull request and CI run but is always left for a person); it is open, not a draft, and opened by `github-actions[bot]` from `queryhost/v<version>` with the title `chore: update queryhost to <version>`; it still holds only the bot's single commit; it modifies only `package.json`, `package-lock.json`, and the allowed prose files, with no renames, and both pin exactly that version; it is current with `main`, mergeable, and `main` has not moved since the run read it; every `verify` run on its head commit passed; and no Codex review of that head reports unresolved findings. Codex is not required, so a pull request it never reviews still merges. A merge made with `GITHUB_TOKEN` does not start push workflows, so once GitHub reports the pull request merged, the workflow dispatches CI on `main`, which Railway waits for before deploying.

To stop a merge, close the pull request, mark it as a draft, or push a commit to its branch. Any of these leaves it for a person to review and merge by hand, as does `main` moving ahead of it.

## Logs and health

Logs are newline-delimited JSON containing event names, request IDs, a fixed route name, method, status, duration, canonical game ID, and cache status where applicable. Unknown paths are recorded only as `unmatched`. Logs intentionally omit target hosts, request bodies, player data, secrets, and exception contents.

Railway should check `GET /health`. Track active, queued, in-flight, rolling-start, and tracked-destination counts together with cache bytes and entries. `GET /stats` (origin token required) returns aggregate counters since process start: responses by status, cache hit/miss/coalesced, per-game query counts, live outcomes by error code, detections by game or error code, and a fixed-bucket live latency histogram. Every key comes from a closed set, so it never records targets or callers. A service that repeatedly reaches its admission, queue, or replica limits should reject traffic; do not add replicas or external cache infrastructure until measurements justify the cost.

## Shutdown

`SIGTERM` and `SIGINT` stop queue admission immediately, reject queued work, stop accepting connections, and give active requests 10 seconds to finish before connections are forced closed.
