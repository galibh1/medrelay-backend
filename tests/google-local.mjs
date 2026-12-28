import assert from "node:assert/strict";
const base = "http://localhost:8000/api/v1/auth/google";
const start = async () => {
  const r = await fetch(base, { redirect: "manual" });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get("cache-control"), "no-store");
  const url = new URL(r.headers.get("location"));
  assert.equal(url.origin, "https://accounts.google.com");
  const p = url.searchParams;
  assert.equal(p.get("redirect_uri"), base + "/callback");
  assert.equal(p.get("response_type"), "code");
  assert.equal(p.get("code_challenge_method"), "S256");
  for (const key of ["state", "nonce", "code_challenge"]) assert.match(p.get(key), /^[\w-]{43}$/);
  assert.equal(p.has("client_secret"), false);
  const cookie = r.headers.get("set-cookie");
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Lax/i);
  return { cookie: cookie.split(";")[0], state: p.get("state") };
};
const a = await start(),
  b = await start();
assert.notEqual(a.state, b.state);
for (const [query, cookie] of [
  ["code=x", a.cookie],
  ["state=" + a.state + "&code=x", ""],
  ["state=" + a.state + "&code=x", b.cookie],
  ["state=" + a.state + "&error=access_denied", a.cookie],
  ["state=" + a.state + "&code=x&code=y", a.cookie],
]) {
  const r = await fetch(base + "/callback?" + query, { headers: { cookie }, redirect: "manual" });
  assert.equal(r.status, 400);
  assert.equal((await r.json()).success, false);
}
console.log("Google redirect, cookie, PKCE and callback rejection checks passed.");
