/**
 * Blocks the network for a test: stubs fetch, net, http, https and dns to throw, and counts attempts.
 * The determinism test asserts the count is 0. (Native code, such as DuckDB's own HTTP client, is
 * outside what a JavaScript stub can see; DuckDB runs with extension autoinstall and autoload off.)
 */
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";

export interface NetworkBlock {
  attempts: () => number;
  restore: () => void;
}

export function blockNetwork(): NetworkBlock {
  let attempts = 0;
  const saved: [object, string, unknown][] = [];
  const stub = (obj: object, key: string): void => {
    const o = obj as Record<string, unknown>;
    if (typeof o[key] !== "function") return;
    saved.push([obj, key, o[key]]);
    o[key] = (..._args: unknown[]) => {
      attempts++;
      throw new Error(`network blocked in tests: ${key}`);
    };
  };
  stub(globalThis, "fetch");
  for (const k of ["connect", "createConnection"]) stub(net, k);
  stub(net.Socket.prototype, "connect");
  stub(tls, "connect");
  for (const k of ["request", "get"]) {
    stub(http, k);
    stub(https, k);
  }
  for (const k of ["lookup", "resolve", "resolve4", "resolve6", "resolveAny", "resolveMx", "resolveTxt", "resolveSrv", "resolveNs", "resolveCname", "reverse"]) stub(dns, k);
  if (dns.promises) for (const k of ["lookup", "resolve", "resolve4", "resolve6", "resolveAny", "reverse"]) stub(dns.promises, k);
  return {
    attempts: () => attempts,
    restore: () => {
      for (const [obj, key, fn] of saved.reverse()) (obj as Record<string, unknown>)[key] = fn;
    },
  };
}
