import assert from "node:assert/strict";
import { test } from "node:test";
import { isPublicAddress, isSafeUrl, safeFetch } from "./safe-fetch.ts";

test("isPublicAddress refuses private, loopback, link-local, shared, mapped and reserved addresses", () => {
  for (const ip of ["8.8.8.8", "1.1.1.1", "104.16.0.1", "2606:4700::1111"]) assert.equal(isPublicAddress(ip), true, ip);
  for (const ip of [
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0",
    "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "64:ff9b::a00:1", "not an ip",
  ]) {
    assert.equal(isPublicAddress(ip), false, ip);
  }
});

test("isSafeUrl takes only https host names on the default port without credentials", () => {
  assert.equal(isSafeUrl("https://www.reuters.com/business/a"), true);
  assert.equal(isSafeUrl("https://example.com:443/a.jpg"), true);
  for (const url of ["http://example.com/", "https://example.com:8443/", "https://user:pw@example.com/", "https://127.0.0.1/", "https://[::1]/", "https://localhost/", "ftp://example.com/", `https://example.com/${"a".repeat(2048)}`, 5]) {
    assert.equal(isSafeUrl(url), false, String(url).slice(0, 40));
  }
});

test("safeFetch refuses an unsafe url before any request", async () => {
  await assert.rejects(safeFetch("https://169.254.169.254/latest/meta-data"), /Refused url/);
  await assert.rejects(safeFetch("http://example.com/"), /Refused url/);
});
