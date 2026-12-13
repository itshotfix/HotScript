/**
 * The local API routes run programs on this computer, so only pages served
 * from this computer may call them. Run: npx tsx tests/local-request-test.ts
 */
import { isLocalRequest } from "../lib/localRequest";

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

function req(headers: Record<string, string>) {
  return { headers: new Headers(headers) };
}

const cases: Array<[string, Record<string, string>, boolean]> = [
  [
    "same-origin page on localhost",
    { host: "localhost:3000", origin: "http://localhost:3000" },
    true,
  ],
  [
    "same-origin page on 127.0.0.1",
    { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000" },
    true,
  ],
  ["IPv6 loopback", { host: "[::1]:3000", origin: "http://[::1]:3000" }, true],
  ["local tool without Origin (curl)", { host: "localhost:3000" }, true],
  [
    "another website calling localhost",
    { host: "localhost:3000", origin: "https://evil.example" },
    false,
  ],
  [
    "DNS-rebinding host name",
    { host: "evil.example:3000", origin: "http://evil.example:3000" },
    false,
  ],
  ["LAN address as host", { host: "192.168.1.20:3000" }, false],
  ["missing Host header", {}, false],
  ["malformed Origin", { host: "localhost:3000", origin: "not a url" }, false],
  ["look-alike host", { host: "localhost.evil.example:3000" }, false],
];

for (const [name, headers, expected] of cases) {
  const got = isLocalRequest(req(headers));
  assert(got === expected, `${name}: expected ${expected}, got ${got}`);
  console.log(`PASS: ${name}`);
}

console.log("\nAll local-request tests passed!");
