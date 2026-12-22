import { listGames } from "queryhost";
import { describe, expect, it } from "vitest";

import {
  QueryInputError,
  detectDestinationKey,
  parseDetectInput,
  parseQueryInput,
  queryCacheKey,
  queryDestinationKey,
} from "../../src/validation/query-input.js";

describe("hosted query input", () => {
  it("requires and preserves the generic A2S query port", () => {
    const input = parseQueryInput('{"game":"a2s","host":"play.example.com","port":27016}');
    expect(input).toMatchObject({ game: "a2s", port: 27_016 });
    expect(input).not.toHaveProperty("queryPort");
    expect(queryDestinationKey(input)).toBe("play.example.com:27016");
    expect(() => parseQueryInput('{"game":"a2s","host":"play.example.com"}')).toThrow(
      "port is required for generic A2S",
    );
    expect(() =>
      parseQueryInput('{"game":"a2s","host":"play.example.com","port":27016,"queryPort":27017}'),
    ).toThrow("Use port as the query destination");
  });

  it("canonicalizes aliases and hostnames and leaves omitted ports to the library", () => {
    const input = parseQueryInput(
      JSON.stringify({ game: "zomboid", host: " PZ.Example.COM. ", mode: "summary" }),
    );

    expect(input).toEqual({
      game: "project-zomboid",
      host: "pz.example.com",
      mode: "summary",
      timeoutMs: 5_000,
    });
    expect(queryDestinationKey(input)).toBe("pz.example.com:16261");
  });

  it("omits Minecraft Java ports so the library can follow SRV records", () => {
    const omitted = parseQueryInput('{"game":"minecraft-java","host":"mc.example.com"}');
    expect(omitted).not.toHaveProperty("port");
    expect(omitted).not.toHaveProperty("queryPort");

    const explicit = parseQueryInput(
      '{"game":"minecraft-java","host":"mc.example.com","port":25565}',
    );
    expect(explicit).toMatchObject({ port: 25_565 });
    expect(explicit).not.toHaveProperty("queryPort");

    // SRV may resolve an omitted port elsewhere, so the results are never shared.
    expect(queryCacheKey(omitted)).not.toBe(queryCacheKey(explicit));
    // Both still reach the same host and share its destination limit.
    expect(queryDestinationKey(omitted)).toBe("mc.example.com:25565");
    expect(queryDestinationKey(explicit)).toBe("mc.example.com:25565");
  });

  it("preserves a supplied query port without inventing a game port", () => {
    const input = parseQueryInput(
      '{"game":"minecraft-java","host":"mc.example.com","queryPort":25575}',
    );
    expect(input).toMatchObject({ queryPort: 25_575 });
    expect(input).not.toHaveProperty("port");
    expect(queryDestinationKey(input)).toBe("mc.example.com:25575");
  });

  it("preserves the Rust query-port offset for a custom game port", () => {
    const input = parseQueryInput('{"game":"rust","host":"203.0.113.10","port":29000}');
    expect(input).toMatchObject({ port: 29_000 });
    expect(queryDestinationKey(input)).toBe("203.0.113.10:29002");
  });

  it.each([
    ["ark-survival-evolved", 27_015],
    ["dst", 27_016],
  ])("keeps %s's independent query port when the game port changes", (game, queryPort) => {
    const input = parseQueryInput(JSON.stringify({ game, host: "play.example.com", port: 65_535 }));
    expect(queryDestinationKey(input)).toBe(`play.example.com:${queryPort}`);
    const custom = parseQueryInput(
      JSON.stringify({ game, host: "play.example.com", port: 9000, queryPort: 29000 }),
    );
    expect(custom.queryPort).toBe(29_000);
    expect(queryDestinationKey(custom)).toBe("play.example.com:29000");
  });

  it.each([
    ["dayz", 3],
    ["valheim", 1],
  ])("preserves %s's query-port offset", (game, offset) => {
    expect(
      queryDestinationKey(
        parseQueryInput(JSON.stringify({ game, host: "play.example.com", port: 9000 })),
      ),
    ).toBe(`play.example.com:${9000 + Number(offset)}`);
    expect(() =>
      parseQueryInput(JSON.stringify({ game, host: "play.example.com", port: 65_535 })),
    ).toThrow("derived query port");
  });

  it.each([
    ["reforger", "arma-reforger", 2001, 17_777],
    ["starbound", "starbound", 21_025, 21_025],
    ["spaceengineers", "space-engineers", 27_016, 27_016],
    ["humanitz", "humanitz", 7777, 27_015],
    ["vrising", "v-rising", 9876, 9877],
  ])("resolves %s to the 1.5.0 %s defaults", (alias, game, _port, queryPort) => {
    const input = parseQueryInput(JSON.stringify({ game: alias, host: "play.example.com" }));
    expect(input).toMatchObject({ game });
    expect(queryDestinationKey(input)).toBe(`play.example.com:${queryPort}`);
  });

  it.each([
    ["eco", 3000, 3001],
    ["vein", 7777, 7778],
    ["avorion", 27_000, 27_020],
  ])("resolves %s to the 1.6.0 defaults", (game, _port, queryPort) => {
    const input = parseQueryInput(JSON.stringify({ game, host: "play.example.com" }));
    expect(input).toMatchObject({ game });
    expect(queryDestinationKey(input)).toBe(`play.example.com:${queryPort}`);
  });

  // Covers every game a new pinned release adds without a hand-written case per game.
  it.each(listGames().filter((game) => game.defaultPort !== undefined))(
    "resolves $id to its registry defaults",
    ({ id, defaultPort, defaultQueryPort }) => {
      const input = parseQueryInput(JSON.stringify({ game: id, host: "play.example.com" }));
      expect(input).toMatchObject({ game: id });
      expect(queryDestinationKey(input)).toBe(
        `play.example.com:${defaultQueryPort ?? defaultPort}`,
      );
    },
  );

  it("keys the cache by result-shaping fields but not the deadline", () => {
    const base = parseQueryInput('{"game":"rust","host":"play.example.com"}');
    const equivalent = parseQueryInput(
      '{"game":"rust","host":" PLAY.EXAMPLE.COM. ","mode":"full","timeoutMs":5000}',
    );
    const explicitDefaults = parseQueryInput(
      '{"game":"rust","host":"play.example.com","port":28015,"queryPort":28017}',
    );
    const minecraftAlias = parseQueryInput('{"game":"mc","host":"mc.example.com"}');
    const minecraftCanonical = parseQueryInput('{"game":"minecraft-java","host":"mc.example.com"}');
    const summary = parseQueryInput('{"game":"rust","host":"play.example.com","mode":"summary"}');
    const shorter = parseQueryInput('{"game":"rust","host":"play.example.com","timeoutMs":1000}');

    expect(queryCacheKey(base)).toBe(queryCacheKey(equivalent));
    expect(queryCacheKey(minecraftAlias)).toBe(queryCacheKey(minecraftCanonical));
    expect(queryCacheKey(base)).not.toBe(queryCacheKey(summary));
    expect(queryCacheKey(base)).toBe(queryCacheKey(shorter));
    expect(queryCacheKey(base)).not.toBe(queryCacheKey(explicitDefaults));
    expect(queryDestinationKey(base)).toBe("play.example.com:28017");
    expect(queryDestinationKey(explicitDefaults)).toBe("play.example.com:28017");
  });

  it("rejects malformed JSON, arrays, extra fields, and URL syntax", () => {
    expect(() => parseQueryInput("{")).toThrow(QueryInputError);
    expect(() => parseQueryInput("[]")).toThrow("JSON object");
    expect(() =>
      parseQueryInput('{"game":"rust","host":"play.example.com","url":"https://bad"}'),
    ).toThrow("Unsupported request field");
    expect(() => parseQueryInput('{"game":"rust","host":"https://play.example.com"}')).toThrow(
      "without URL syntax",
    );
  });

  it("rejects unsupported games and values outside hosted budgets", () => {
    expect(() => parseQueryInput('{"game":"quake","host":"play.example.com"}')).toThrow(
      "supported game ID",
    );
    expect(() =>
      parseQueryInput('{"game":"rust","host":"play.example.com","timeoutMs":5001}'),
    ).toThrow("timeoutMs");
    expect(() => parseQueryInput('{"game":"rust","host":"play.example.com","port":0}')).toThrow(
      "port",
    );
  });

  it("parses detections with the server's probe budget and no game", () => {
    const input = parseDetectInput('{"host":"Play.Example.com.","port":2456}', 4);
    expect(input).toEqual({
      host: "play.example.com",
      port: 2_456,
      mode: "full",
      timeoutMs: 5_000,
      maxProbes: 4,
    });
    expect(detectDestinationKey(input)).toBe("play.example.com:*");
    expect(parseDetectInput('{"host":"play.example.com","mode":"summary"}', 2)).toEqual({
      host: "play.example.com",
      mode: "summary",
      timeoutMs: 5_000,
      maxProbes: 2,
    });
    for (const body of [
      '{"host":"play.example.com","game":"rust"}',
      '{"host":"play.example.com","maxProbes":16}',
      '{"host":"play.example.com","queryPort":27015}',
      '{"host":"play.example.com","timeoutMs":5001}',
      '{"host":"https://play.example.com"}',
      "{}",
    ]) {
      expect(() => parseDetectInput(body, 4)).toThrow(QueryInputError);
    }
  });
});
