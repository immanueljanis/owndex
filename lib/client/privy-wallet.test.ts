import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Keypair, SystemProgram, TransactionMessage, VersionedTransaction, type PublicKey } from "@solana/web3.js";
import { privyAppId, privyOriginAllowed } from "./privy-start.ts";
import {
  SIGN_ERROR,
  embeddedWallet,
  needsWallet,
  toWalletState,
  type LinkedAccount,
  type PrivyActions,
  type PrivySnapshot,
} from "./privy-wallet.ts";

type FakeWallet = { address: string; standardWallet: { name: string }; disconnect(): Promise<void> };

const APP_ID = "cm0000000000000000000fake";

const SPONSOR_KEY = Keypair.generate();
const EMBEDDED_KEY = Keypair.generate();
const PHANTOM_KEY = Keypair.generate();
const OTHER_KEY = Keypair.generate();
const KEYS = new Map([EMBEDDED_KEY, PHANTOM_KEY, OTHER_KEY].map((k) => [k.publicKey.toBase58(), k]));
const EMBEDDED = EMBEDDED_KEY.publicKey.toBase58();
const PHANTOM = PHANTOM_KEY.publicKey.toBase58();
const OTHER = OTHER_KEY.publicKey.toBase58();

const google: LinkedAccount = { type: "google_oauth" };
const embedded: LinkedAccount = { type: "wallet", chainType: "solana", walletClientType: "privy", address: EMBEDDED };
const phantom: LinkedAccount = { type: "wallet", chainType: "solana", walletClientType: "phantom", address: PHANTOM };
const otherPhantom: LinkedAccount = { ...phantom, address: OTHER };
const ethereum: LinkedAccount = { type: "wallet", chainType: "ethereum", walletClientType: "privy", address: "0x0000000000000000000000000000000000000001" };

/** A v0 transfer from `from` with the fee paid by the sponsor. The sponsor has signed, and the slot of `from` is still empty. */
function partlySigned(from: PublicKey): Uint8Array {
  const instructions = [SystemProgram.transfer({ fromPubkey: from, toPubkey: SPONSOR_KEY.publicKey, lamports: 1 })];
  const message = new TransactionMessage({ payerKey: SPONSOR_KEY.publicKey, recentBlockhash: SPONSOR_KEY.publicKey.toBase58(), instructions }).compileToV0Message();
  const tx = new VersionedTransaction(message);
  tx.sign([SPONSOR_KEY]);
  return tx.serialize();
}

/** Signs `tx` with the key of `address`, as a wallet does. */
function signedBy(address: string, tx: Uint8Array): Uint8Array {
  const out = VersionedTransaction.deserialize(tx);
  out.sign([KEYS.get(address)!]);
  return out.serialize();
}

function snap(over: Partial<PrivySnapshot<FakeWallet>>): PrivySnapshot<FakeWallet> {
  return { ready: true, failed: false, authenticated: false, accounts: [], wallets: [], walletFailed: false, error: null, ...over };
}

/**
 * A fake of the Privy SDK. Each call is written to `calls`, and each `report` to `reports`. `show` maps a snapshot to a state and makes it the current one.
 * `change` makes a newer snapshot current without a new state, as when a caller keeps a state across an await.
 */
function setup(over: Partial<PrivyActions<FakeWallet>> = {}) {
  const calls: string[] = [];
  const reports: (string | null)[] = [];
  let current = snap({});
  const wallet = (address: string, name = "Phantom"): FakeWallet => ({ address, standardWallet: { name }, disconnect: async () => void calls.push(`disconnect ${address}`) });
  const actions: PrivyActions<FakeWallet> = {
    current: () => current,
    login: () => void calls.push("login"),
    logout: async () => void calls.push("logout"),
    createWallet: () => void calls.push("create wallet"),
    sign: async (w, tx) => {
      calls.push(`sign ${w.address}`);
      return signedBy(w.address, tx);
    },
    fund: async (address) => {
      calls.push(`fund ${address}`);
      return { status: "submitted" };
    },
    exportKey: async (address) => void calls.push(`export ${address}`),
    report: (message) => void reports.push(message),
    reload: () => void calls.push("reload"),
    ...over,
  };
  const show = (s: PrivySnapshot<FakeWallet>) => {
    current = s;
    return toWalletState(s, actions);
  };
  const change = (s: PrivySnapshot<FakeWallet>) => {
    current = s;
  };
  return { calls, reports, wallet, show, change };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("an app id counts only when it has the 25 characters that PrivyProvider accepts", () => {
  assert.equal(privyAppId(APP_ID), APP_ID);
  assert.equal(privyAppId(`  ${APP_ID}\n`), APP_ID);
  assert.equal(privyAppId(APP_ID.slice(1)), null);
  assert.equal(privyAppId(`${APP_ID}x`), null);
  assert.equal(privyAppId(""), null);
  assert.equal(privyAppId(undefined), null);
});

test("Privy starts on https and on localhost, not on an http address of the local network", () => {
  const at = (href: string) => privyOriginAllowed(new URL(href));
  assert.equal(at("http://192.168.1.20:3000/app"), false);
  assert.equal(at("http://owndex.example/app"), false);
  assert.equal(at("http://localhost:3000/app"), true);
  assert.equal(at("http://127.0.0.1:3000/app"), true);
  assert.equal(at("https://owndex.example/app"), true);
});

test("a Privy SDK that failed is unavailable: no sign-in, and retry reloads the page", async () => {
  const { calls, show } = setup();
  const state = show(snap({ failed: true, ready: false }));
  assert.equal(state.ready, true);
  assert.equal(state.issue, "unavailable");
  assert.equal(state.canSignIn, false);
  assert.equal(state.address, null);
  state.signIn();
  assert.deepEqual(calls, []);
  state.retry();
  assert.deepEqual(calls, ["reload"]);
  await assert.rejects(state.signTransaction(partlySigned(EMBEDDED_KEY.publicKey)), { message: SIGN_ERROR.signedOut });
});

test("while Privy loads the wallet is not ready, and sign-in waits", () => {
  const { calls, show } = setup();
  const state = show(snap({ ready: false }));
  assert.equal(state.ready, false);
  assert.equal(state.canSignIn, false);
  assert.equal(state.issue, null);
  assert.equal(state.address, null);
  state.signIn();
  assert.deepEqual(calls, []);
});

test("signed out: ready, no address, and signIn opens the Privy login", async () => {
  const { calls, show } = setup();
  const state = show(snap({}));
  assert.equal(state.ready, true);
  assert.equal(state.canSignIn, true);
  assert.equal(state.address, null);
  assert.equal(state.via, null);
  state.signIn();
  assert.deepEqual(calls, ["login"]);
  await assert.rejects(state.signTransaction(partlySigned(EMBEDDED_KEY.publicKey)), { message: SIGN_ERROR.signedOut });
});

test("Google: the embedded Solana wallet is the address, and export, fund and sign use it", async () => {
  const { calls, wallet, show } = setup();
  const state = show(snap({ authenticated: true, accounts: [google, ethereum, embedded], wallets: [wallet(EMBEDDED, "Privy")] }));
  assert.equal(state.ready, true);
  assert.equal(state.address, EMBEDDED);
  assert.equal(state.via, "google");
  await state.signTransaction(partlySigned(EMBEDDED_KEY.publicKey));
  state.fund();
  state.exportWallet();
  state.signOut();
  await tick();
  assert.deepEqual(calls, [`sign ${EMBEDDED}`, `fund ${EMBEDDED}`, `export ${EMBEDDED}`, "logout"]);
});

test("Phantom: the external Solana wallet is the address, and export does nothing", async () => {
  const { calls, wallet, show } = setup();
  const state = show(snap({ authenticated: true, accounts: [phantom], wallets: [wallet(PHANTOM)] }));
  assert.equal(state.address, PHANTOM);
  assert.equal(state.via, "phantom");
  await state.signTransaction(partlySigned(PHANTOM_KEY.publicKey));
  state.exportWallet();
  state.fund();
  await tick();
  assert.deepEqual(calls, [`sign ${PHANTOM}`, `fund ${PHANTOM}`]);
});

test("Phantom on another account: no address, the issue says so, and retry signs out and opens the sign-in", async () => {
  const { calls, wallet, show } = setup();
  const state = show(snap({ authenticated: true, accounts: [phantom], wallets: [wallet(OTHER)] }));
  assert.equal(state.ready, true);
  assert.equal(state.issue, "phantom-other");
  assert.equal(state.address, null);
  state.retry();
  await tick();
  assert.deepEqual(calls, ["logout", `disconnect ${OTHER}`, "login"]);
});

test("Phantom not connected: the issue is phantom-off, and nothing can sign", async () => {
  const { calls, wallet, show } = setup();
  const state = show(snap({ authenticated: true, accounts: [phantom], wallets: [wallet(EMBEDDED, "Privy")] }));
  assert.equal(state.issue, "phantom-off");
  assert.equal(state.address, null);
  await assert.rejects(state.signTransaction(partlySigned(PHANTOM_KEY.publicKey)));
  assert.deepEqual(calls, []);
});

test("an embedded wallet that is linked but not loaded yet is its own issue, and retry reloads the page", () => {
  const { calls, show } = setup();
  const state = show(snap({ authenticated: true, accounts: [google, embedded] }));
  assert.equal(state.issue, "wallet-loading");
  assert.equal(state.address, null);
  state.retry();
  assert.deepEqual(calls, ["reload"]);
});

test("a user with both wallets gets the wallet of the newest sign-in", () => {
  const { wallet, show } = setup();
  const wallets = [wallet(EMBEDDED, "Privy"), wallet(PHANTOM)];
  const at = (iso: string) => new Date(iso);
  const viaPhantom = show(snap({ authenticated: true, accounts: [{ ...google, latestVerifiedAt: at("2026-12-01") }, embedded, { ...phantom, latestVerifiedAt: at("2026-12-14") }], wallets }));
  assert.equal(viaPhantom.address, PHANTOM);
  assert.equal(viaPhantom.via, "phantom");
  const viaGoogle = show(snap({ authenticated: true, accounts: [{ ...google, latestVerifiedAt: at("2026-12-14") }, embedded, { ...phantom, latestVerifiedAt: at("2026-12-01") }], wallets }));
  assert.equal(viaGoogle.address, EMBEDDED);
  assert.equal(viaGoogle.via, "google");
  const phantomOnly = show(snap({ authenticated: true, accounts: [embedded, { ...phantom, latestVerifiedAt: at("2026-12-14") }], wallets }));
  assert.equal(phantomOnly.address, PHANTOM);
});

test("without sign-in dates, a connected Phantom wins over the embedded wallet, and an absent one does not", () => {
  const { wallet, show } = setup();
  const connected = show(snap({ authenticated: true, accounts: [google, embedded, phantom], wallets: [wallet(EMBEDDED, "Privy"), wallet(PHANTOM)] }));
  assert.equal(connected.via, "phantom");
  const absent = show(snap({ authenticated: true, accounts: [google, embedded, phantom], wallets: [wallet(EMBEDDED, "Privy")] }));
  assert.equal(absent.via, "google");
  assert.equal(absent.address, EMBEDDED);
});

test("only a linked wallet of client type phantom counts as Phantom", () => {
  const { wallet, show } = setup();
  const solflare: LinkedAccount = { ...phantom, walletClientType: "solflare" };
  const state = show(snap({ authenticated: true, accounts: [solflare], wallets: [wallet(PHANTOM, "Solflare")] }));
  assert.equal(state.address, null);
  assert.equal(state.via, null);
});

test("a state kept across an await refuses to sign after the wallet changed or the user signed out", async () => {
  const { calls, wallet, show, change } = setup();
  const kept = show(snap({ authenticated: true, accounts: [phantom], wallets: [wallet(PHANTOM)] }));
  const tx = partlySigned(PHANTOM_KEY.publicKey);
  change(snap({ authenticated: true, accounts: [phantom], wallets: [wallet(OTHER)] }));
  await assert.rejects(kept.signTransaction(tx), { message: SIGN_ERROR.changed });
  change(snap({ authenticated: true, accounts: [otherPhantom], wallets: [wallet(OTHER)] }));
  await assert.rejects(kept.signTransaction(tx), { message: SIGN_ERROR.changed });
  change(snap({ wallets: [wallet(PHANTOM)] }));
  await assert.rejects(kept.signTransaction(tx), { message: SIGN_ERROR.signedOut });
  change(snap({ failed: true }));
  await assert.rejects(kept.signTransaction(tx), { message: SIGN_ERROR.signedOut });
  assert.deepEqual(calls, []);
});

test("signTransaction adds the user signature to a partly signed v0 transaction and keeps the fee payer signature", async () => {
  const { wallet, show } = setup();
  const state = show(snap({ authenticated: true, accounts: [google, embedded], wallets: [wallet(EMBEDDED, "Privy")] }));
  const tx = partlySigned(EMBEDDED_KEY.publicKey);
  const before = VersionedTransaction.deserialize(tx);
  assert.ok(before.signatures[1].every((b) => b === 0));
  const after = VersionedTransaction.deserialize(await state.signTransaction(tx));
  assert.deepEqual(after.signatures[0], before.signatures[0]);
  assert.deepEqual(after.serialize(), signedBy(EMBEDDED, tx));
});

test("an embedded wallet that returns the transaction unsigned is an error, not a success", async () => {
  const { wallet, show } = setup({ sign: async (_wallet, tx) => tx });
  const state = show(snap({ authenticated: true, accounts: [google, embedded], wallets: [wallet(EMBEDDED, "Privy")] }));
  await assert.rejects(state.signTransaction(partlySigned(EMBEDDED_KEY.publicKey)), { message: SIGN_ERROR.unsigned });
});

test("a transaction that the user does not sign, or that does not decode, never reaches the wallet", async () => {
  const { calls, wallet, show } = setup();
  const state = show(snap({ authenticated: true, accounts: [google, embedded], wallets: [wallet(EMBEDDED, "Privy")] }));
  await assert.rejects(state.signTransaction(partlySigned(OTHER_KEY.publicKey)), { message: SIGN_ERROR.notSigner });
  await assert.rejects(state.signTransaction(new Uint8Array([1, 2, 3])), { message: SIGN_ERROR.unreadable });
  assert.deepEqual(calls, []);
});

test("signed in without a Solana wallet: the app must make one, the state waits, and sign-out works", async () => {
  const { calls, show } = setup();
  const s = snap({ authenticated: true, accounts: [google, ethereum] });
  assert.equal(needsWallet(s), true);
  const state = show(s);
  assert.equal(state.ready, false);
  assert.equal(state.issue, null);
  assert.equal(state.address, null);
  state.signOut();
  await tick();
  assert.deepEqual(calls, ["logout"]);
});

test("a wallet that could not be made gives a ready state with the no-wallet issue, sign-out and a retry", async () => {
  const { calls, show } = setup();
  const state = show(snap({ authenticated: true, accounts: [google], walletFailed: true }));
  assert.equal(state.ready, true);
  assert.equal(state.issue, "no-wallet");
  assert.equal(state.address, null);
  state.retry();
  state.signOut();
  await tick();
  assert.deepEqual(calls, ["create wallet", "logout"]);
});

test("no wallet is made while signed out, while Privy loads, or when the sign-in has a wallet", () => {
  const { wallet } = setup();
  assert.equal(needsWallet(snap({})), false);
  assert.equal(needsWallet(snap({ ready: false, authenticated: true, accounts: [google] })), false);
  assert.equal(needsWallet(snap({ failed: true, authenticated: true, accounts: [google] })), false);
  assert.equal(needsWallet(snap({ authenticated: true, accounts: [google, embedded] })), false);
  assert.equal(needsWallet(snap({ authenticated: true, accounts: [phantom], wallets: [wallet(PHANTOM)] })), false);
});

test("sign-out ends the session, then disconnects the connected external wallets, not the embedded one", async () => {
  const { calls, wallet, show } = setup();
  const state = show(snap({ authenticated: true, accounts: [phantom], wallets: [wallet(EMBEDDED, "Privy"), wallet(PHANTOM)] }));
  state.signOut();
  await tick();
  assert.deepEqual(calls, ["logout", `disconnect ${PHANTOM}`]);
});

test("a failed sign-out is shown and disconnects nothing", async () => {
  const { calls, reports, wallet, show } = setup({ logout: () => Promise.reject(new Error("network down")) });
  const state = show(snap({ authenticated: true, accounts: [phantom], wallets: [wallet(PHANTOM)] }));
  state.signOut();
  await tick();
  assert.deepEqual(calls, []);
  assert.deepEqual(reports, [null, "Sign-out did not work: network down"]);
});

test("fund is true only for a sent or confirmed deposit, hides a closed screen and shows other errors", async () => {
  const googleUser = (fund: PrivyActions<FakeWallet>["fund"]) => {
    const { reports, wallet, show } = setup({ fund });
    return { reports, state: show(snap({ authenticated: true, accounts: [embedded], wallets: [wallet(EMBEDDED, "Privy")] })) };
  };
  for (const status of ["submitted", "confirmed", "completed"]) assert.equal(await googleUser(async () => ({ status })).state.fund(), true);
  assert.equal(await googleUser(async () => ({ status: "address_shown" })).state.fund(), false);
  for (const exit of ["User cancelled funding", "User exited flow", "USER_EXITED"]) {
    const { reports, state } = googleUser(() => Promise.reject(new Error(exit)));
    assert.equal(await state.fund(), false);
    assert.deepEqual(reports, [null]);
  }
  const { reports, state } = googleUser(() => Promise.reject(new Error("Card declined")));
  assert.equal(await state.fund(), false);
  assert.deepEqual(reports, [null, "Add USDC did not work: Card declined"]);
});

test("an export error is shown and a closed export screen is not", async () => {
  const exported = async (error: string) => {
    const { reports, wallet, show } = setup({ exportKey: () => Promise.reject(new Error(error)) });
    show(snap({ authenticated: true, accounts: [embedded], wallets: [wallet(EMBEDDED, "Privy")] })).exportWallet();
    await tick();
    return reports;
  };
  assert.deepEqual(await exported("USER_EXITED"), [null]);
  assert.deepEqual(await exported("Export failed"), [null, "Export did not work: Export failed"]);
});

test("the last action error is part of every state until the next action clears it", () => {
  const { wallet, show } = setup();
  assert.equal(show(snap({ error: "Export did not work: x" })).error, "Export did not work: x");
  assert.equal(show(snap({ authenticated: true, accounts: [embedded], wallets: [wallet(EMBEDDED, "Privy")], error: "Sign-out did not work: x" })).error, "Sign-out did not work: x");
  assert.equal(show(snap({ authenticated: true, accounts: [phantom], wallets: [], error: "Sign-out did not work: x" })).error, "Sign-out did not work: x");
});

test("the embedded wallet follows the SDK rule: client type privy, userCanSign not false, lowest walletIndex", () => {
  assert.equal(embeddedWallet([phantom, embedded])?.address, EMBEDDED);
  assert.equal(embeddedWallet([{ ...embedded, walletClientType: "privy-v2" }]), null);
  assert.equal(embeddedWallet([{ ...embedded, userCanSign: false }]), null);
  assert.equal(embeddedWallet([{ ...embedded, userCanSign: true }])?.address, EMBEDDED);
  assert.equal(embeddedWallet([{ ...embedded, address: OTHER, walletIndex: 2 }, { ...embedded, walletIndex: 0 }])?.address, EMBEDDED);
  assert.equal(embeddedWallet([ethereum, google]), null);
  assert.equal(embeddedWallet([{ type: "wallet", chainType: "solana", walletClientType: "privy" }]), null);
});

test("AppWallet loads the Privy and Solana code only through the dynamic import of PrivyWallet", () => {
  const imports = (file: string) => {
    const source = readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
    return [...source.matchAll(/^import (?!type )[^;]*?["']([^"']+)["'];$/gm)].map((m) => m[1]);
  };
  const seen = [...imports("components/app/AppWallet.tsx"), ...imports("lib/client/privy-start.ts"), ...imports("lib/client/wallet.tsx")];
  assert.ok(seen.includes("next/dynamic"));
  assert.deepEqual(seen.filter((name) => /@privy-io|@solana|privy-wallet|PrivyWallet/.test(name)), []);
});
