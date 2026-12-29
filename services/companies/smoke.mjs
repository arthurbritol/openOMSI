// Exercise the real Worker and Durable Object in a local Wrangler process.
import assert from "node:assert/strict";
import { subtle, randomBytes } from "node:crypto";
import { hex, framed, registerMessage, unlistMessage } from "./logic.js";

const base = "http://127.0.0.1:8787/v1/";
const pair = await subtle.generateKey("Ed25519", true, ["sign", "verify"]);
const key = hex(new Uint8Array(await subtle.exportKey("raw", pair.publicKey)));
const hash = randomBytes(32).toString("hex");
const address = "https://example.trycloudflare.com";
const ts = Math.floor(Date.now() / 1000);

async function post(operation, message, fields) {
  const bytes = framed(operation + ".v1", message);
  const sig = hex(new Uint8Array(await subtle.sign("Ed25519", pair.privateKey, bytes)));
  return fetch(base + operation, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ hash, key, sig, ...fields }),
  });
}

const resolve = () => fetch(base + "resolve/" + hash);
const register = () => post("register", registerMessage(hash, address, ts), { address, ts });
assert.equal((await resolve()).status, 404);
assert.equal((await register()).status, 200);
assert.equal((await (await resolve()).json()).address, address);
assert.equal((await post("unlist", unlistMessage(hash, ts + 1), { ts: ts + 1 })).status, 204);
assert.equal((await resolve()).status, 404);
assert.equal((await register()).status, 409);
assert.equal((await resolve()).status, 404);
console.log("Local Worker registration, lookup, removal and replay checks passed.");
