# Working in QueryHost API

This repository contains the portable hosted API. It consumes `queryhost` only through the library's package-root exports and contains no game protocol implementations.

## Boundaries

- Keep the runtime portable Node.js with no Cloudflare-specific APIs.
- Keep caching process-local and bounded; do not add Redis, databases, queues, accounts, billing, or persistent query history.
- Require origin authentication outside explicitly enabled loopback development.
- Reject excess work before calling the query executor.
- Never log target hosts, player data, secrets, request bodies, or arbitrary exceptions.
- Keep TypeScript strict and do not use explicit `any` or `unknown`.

## Related repositories

Sibling repositories live beside this one. Use these absolute paths; relative paths break inside worktrees.

- `C:\Users\camer\repos\queryhost\query` — the `queryhost` library. Read it to understand the public contract; library changes are made, released, and then picked up here with a version bump.
- `C:\Users\camer\repos\queryhost\web` — public site at `query.host`, which calls this API server-side.

Cross-project decisions and their rationale live in `C:\Users\camer\repos\queryhost\query\docs\Decisions.md`. Read it before changing project shape or scope.

## Finish gate

Run `npm run verify`. Add focused tests for contract, cache, coalescing, capacity, and lifecycle changes. Push, deploy, publish, or expose domains only when the current request authorizes that action. Prepare and verify the requested work first; ask once if authorization or the destination remains unresolved.

Do not add AI attribution to commits or pull requests: no `Co-Authored-By: Claude` trailer, no "Generated with Claude Code" text, and no claude.ai session link.

In cloud sessions, author commits as the repository owner with `git commit --author="Cameron Weaver (Clutch) <975065+xIGBClutchIx@users.noreply.github.com>"`. Leave the committer unchanged so the session's commit signature stays verified. A Claude-authored commit makes GitHub add a `Co-authored-by: Claude` line on squash merge.

Keep this file operational. Put API contracts in `docs/API.md` and deployment procedures in `docs/Operations.md`.
