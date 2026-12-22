import {
  canonicalGameId,
  getGameDefinition,
  isGameInputId,
  resolveQueryPort,
  type GameInputId,
  type QueryMode,
  type QueryPortInput,
} from "queryhost";

import type { HostedDetectInput, HostedQueryInput } from "../contracts.js";

const QUERY_FIELDS: ReadonlySet<string> = new Set([
  "game",
  "host",
  "port",
  "queryPort",
  "mode",
  "timeoutMs",
]);
const DETECT_FIELDS: ReadonlySet<string> = new Set(["host", "port", "mode", "timeoutMs"]);
const MAX_HOST_LENGTH = 253;
const MAX_HOSTED_TIMEOUT_MS = 5_000;
const CACHE_SCHEMA = 2;

type JsonPrimitive = boolean | number | string | null;
type JsonValue = JsonPrimitive | JsonObject | JsonValue[];
interface JsonObject {
  readonly [key: string]: JsonValue;
}

export class QueryInputError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "QueryInputError";
  }
}

function parseJson(text: string): JsonValue {
  try {
    return JSON.parse(text) as JsonValue;
  } catch {
    throw new QueryInputError("The request body must be valid JSON.");
  }
}

function jsonObject(value: JsonValue): JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new QueryInputError("The request body must be a JSON object.");
  }
  return value;
}

function rejectExtraFields(value: JsonObject, allowed: ReadonlySet<string>): void {
  const extra = Object.keys(value).find((key) => !allowed.has(key));
  if (extra !== undefined) {
    throw new QueryInputError(`Unsupported request field: ${extra}.`);
  }
}

function gameId(value: JsonValue | undefined): GameInputId {
  if (typeof value !== "string" || !isGameInputId(value)) {
    throw new QueryInputError("game must be a supported game ID or alias.");
  }
  return value;
}

function normalizedHost(value: JsonValue | undefined): string {
  if (typeof value !== "string") {
    throw new QueryInputError("host must be a hostname or IP literal string.");
  }

  const trimmed = value.trim();
  const host = trimmed.endsWith(".") ? trimmed.slice(0, -1) : trimmed;
  if (
    host.length === 0 ||
    host.length > MAX_HOST_LENGTH ||
    /[\s/?#@]/u.test(host) ||
    host.includes("[") ||
    host.includes("]") ||
    host.includes("%")
  ) {
    throw new QueryInputError("host must be a plain hostname or IP literal without URL syntax.");
  }
  return host.toLowerCase();
}

function optionalInteger(
  value: JsonValue | undefined,
  name: string,
  minimum: number,
  maximum: number,
): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (
    !Number.isSafeInteger(value) ||
    typeof value !== "number" ||
    value < minimum ||
    value > maximum
  ) {
    throw new QueryInputError(`${name} must be an integer from ${minimum} through ${maximum}.`);
  }
  return value;
}

function queryMode(value: JsonValue | undefined): QueryMode {
  if (value === undefined) {
    return "full";
  }
  if (value !== "summary" && value !== "full") {
    throw new QueryInputError("mode must be summary or full.");
  }
  return value;
}

/**
 * The caller's ports exactly as supplied. An omitted port stays omitted so the library can apply
 * its own discovery, such as Minecraft Java SRV lookup, which an explicit default port disables.
 */
function suppliedPorts(input: HostedQueryInput): QueryPortInput {
  return {
    ...(input.port === undefined ? {} : { port: input.port }),
    ...(input.queryPort === undefined ? {} : { queryPort: input.queryPort }),
  };
}

/** Parses, validates, and canonicalizes one hosted query request. */
export function parseQueryInput(text: string): HostedQueryInput {
  const body = jsonObject(parseJson(text));
  rejectExtraFields(body, QUERY_FIELDS);

  const game = canonicalGameId(gameId(body["game"]));
  const definition = getGameDefinition(game);
  const suppliedPort = optionalInteger(body["port"], "port", 1, 65_535);
  const explicitQueryPort = optionalInteger(body["queryPort"], "queryPort", 1, 65_535);
  if (definition.defaultPort === undefined && suppliedPort === undefined) {
    throw new QueryInputError("port is required for generic A2S queries.");
  }
  if (game === "a2s" && explicitQueryPort !== undefined) {
    throw new QueryInputError("Use port as the query destination for generic A2S queries.");
  }
  const ports: QueryPortInput = {
    ...(suppliedPort === undefined ? {} : { port: suppliedPort }),
    ...(explicitQueryPort === undefined ? {} : { queryPort: explicitQueryPort }),
  };
  if (resolveQueryPort(game, ports) === undefined) {
    throw new QueryInputError("The derived query port is outside the valid port range.");
  }

  return {
    game,
    host: normalizedHost(body["host"]),
    ...ports,
    mode: queryMode(body["mode"]),
    timeoutMs:
      optionalInteger(body["timeoutMs"], "timeoutMs", 1, MAX_HOSTED_TIMEOUT_MS) ??
      MAX_HOSTED_TIMEOUT_MS,
  };
}

/**
 * Parses and validates one hosted detection request. The caller cannot raise the probe budget;
 * `maxProbes` comes from the server configuration.
 */
export function parseDetectInput(text: string, maxProbes: number): HostedDetectInput {
  const body = jsonObject(parseJson(text));
  rejectExtraFields(body, DETECT_FIELDS);
  const port = optionalInteger(body["port"], "port", 1, 65_535);

  return {
    host: normalizedHost(body["host"]),
    ...(port === undefined ? {} : { port }),
    mode: queryMode(body["mode"]),
    timeoutMs:
      optionalInteger(body["timeoutMs"], "timeoutMs", 1, MAX_HOSTED_TIMEOUT_MS) ??
      MAX_HOSTED_TIMEOUT_MS,
    maxProbes,
  };
}

/**
 * Groups detections of one host. Detection probes several ports, so it is keyed apart from the
 * single-port destinations queries use.
 */
export function detectDestinationKey(input: HostedDetectInput): string {
  return `${input.host}:*`;
}

/**
 * Stable key for the normalized fields that shape a hosted result's content.
 * The deadline is left out so callers with different `timeoutMs` values share
 * cache entries and live work; `QueryService` and `ResultCache` apply the
 * deadline when deciding whether a shared result is usable.
 */
export function queryCacheKey(input: HostedQueryInput): string {
  return JSON.stringify([
    CACHE_SCHEMA,
    input.game,
    input.host,
    // `null` marks an omitted port: the library may resolve it differently from an explicit
    // default (Minecraft Java SRV), so the two never share a result.
    input.port ?? null,
    input.queryPort ?? null,
    input.mode,
  ]);
}

/**
 * Groups protocol work that reaches the same resolved game-query destination. A port-omitted
 * query is charged to the host's conventional query port, so it shares that destination's limit
 * with explicit-port queries even when the library later follows an SRV record.
 */
export function queryDestinationKey(input: HostedQueryInput): string {
  // `parseQueryInput` rejects inputs that resolve to no port; the fallback only keeps the key total.
  const queryPort = resolveQueryPort(input.game, suppliedPorts(input)) ?? "default";
  return `${input.host}:${queryPort}`;
}
