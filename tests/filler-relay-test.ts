import assert from "node:assert/strict";
import {
  buildRelayIssue,
  handleFillerRelayRequest,
  parseAllowedOrigins,
  validateRelayItem,
  validateRelayPayload,
} from "../lib/fillerRelay";

const good = {
  expression: "mhanje",
  language: "marathish",
  script: "Latin",
  category: "hesitation-marker",
};

// Item validation: letters only, strict allowlists.
assert.ok(validateRelayItem(good));
assert.ok(validateRelayItem({ ...good, expression: "मतलब", language: "hi", script: "Devanagari" }));
for (const expression of [
  "@itshotfix",
  "`x`",
  "a](http://x)",
  "abc123",
  "x.com",
  "**bold**",
  "a b c d",
  "",
]) {
  assert.equal(validateRelayItem({ ...good, expression }), null, `rejects ${expression}`);
}
assert.equal(validateRelayItem({ ...good, language: "<b>" }), null);
assert.equal(validateRelayItem({ ...good, script: "Latin | @x" }), null);
assert.equal(validateRelayItem({ ...good, category: "x" }), null);

// Payload: app/version can't inject, duplicates collapse.
const p = validateRelayPayload({
  app: "**@x**",
  version: "1.0 @x",
  entries: [good, good, { ...good, expression: "MHANJE" }],
});
assert.ok(p);
assert.equal(p.app, "Web app");
assert.equal(p.version, "unknown");
assert.equal(p.items.length, 1);
const issue = buildRelayIssue(p.items, p.app, p.version);
assert.ok(!issue.body.includes("@"));

const origins = parseAllowedOrigins("https://hotscript.example/ , https://other.example");
assert.ok(origins.includes("app://localhost"));
assert.ok(origins.includes("https://hotscript.example"));

function req(method: string, origin: string | null, body?: unknown) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (origin) headers.Origin = origin;
  return new Request("https://relay.example/", {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

(async () => {
  let ghCalls = 0;
  let sent: { labels?: string[]; body?: string } = {};
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    ghCalls++;
    sent = JSON.parse(String(init.body));
    return new Response(
      JSON.stringify({ html_url: "https://github.com/itshotfix/HotScript/issues/9" }),
      { status: 201 }
    );
  }) as unknown as typeof fetch;
  const env = { token: "t", allowedOrigins: parseAllowedOrigins(undefined), fetchImpl };

  const pre = await handleFillerRelayRequest(req("OPTIONS", "app://localhost"), env);
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("Access-Control-Allow-Origin"), "app://localhost");

  assert.equal(
    (await handleFillerRelayRequest(req("POST", "https://evil.example", { entries: [good] }), env))
      .status,
    403
  );
  assert.equal(
    (await handleFillerRelayRequest(req("POST", null, { entries: [good] }), env)).status,
    403
  );
  assert.equal(
    (
      await handleFillerRelayRequest(req("POST", "app://localhost", { entries: [good] }), {
        ...env,
        token: "",
      })
    ).status,
    503
  );
  assert.equal(
    (
      await handleFillerRelayRequest(
        req("POST", "app://localhost", { entries: [{ ...good, expression: "@x" }] }),
        env
      )
    ).status,
    400
  );
  assert.equal(
    (
      await handleFillerRelayRequest(req("POST", "app://localhost", { entries: [good] }), {
        ...env,
        allow: async () => false,
      })
    ).status,
    429
  );
  assert.equal(ghCalls, 0, "nothing reaches GitHub until every check passes");

  const ok = await handleFillerRelayRequest(
    req("POST", "app://localhost", { app: "Desktop app", version: "0.2.0", entries: [good] }),
    env
  );
  assert.equal(ok.status, 200);
  const data = (await ok.json()) as { issueUrl?: string; count?: number };
  assert.equal(data.count, 1);
  assert.equal(data.issueUrl, "https://github.com/itshotfix/HotScript/issues/9");
  assert.deepEqual(sent.labels, ["filler-submission", "needs-review"]);
  assert.ok(sent.body?.includes("Desktop app (v0.2.0)"));

  console.log("ALL FILLER RELAY TESTS PASSED");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
