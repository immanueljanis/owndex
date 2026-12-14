import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair, SystemProgram, TransactionMessage, VersionedTransaction, type PublicKey } from "@solana/web3.js";
import {
  NOT_CONNECTED,
  SIGN_ERROR,
  activeWallet,
  privyAppId,
  privyOriginAllowed,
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
  return { ready: true, failed: false, authenticated: false, accounts: [], wallets: [], ...over };
}

/**
 * A fake of the Privy SDK. Each call is written to `calls`. `show` maps a snapshot to a state and makes it the current one.
 * `change` makes a newer snapshot current without a new state, as when a caller keeps a state across an await.
 */
function setup(over: Partial<PrivyActions<FakeWallet>> = {}) {
  const calls: string[] = [];
  let current = snap({});
  const wallet = (address: string, name = "Phantom"): FakeWallet => ({ address, standardWallet: { name }, disconnect: async () => void calls.push(`disconnect ${address}`) });
  const actions: PrivyActions<FakeWallet> = {
    current: () => current,
    login: () => void calls.push("login"),
    logout: async () => void calls.push("logout"),
    sign: async (w, tx) => {
      calls.push(`sign ${w.address}`);
      return signedBy(w.address, tx);
    },
    fund: async (address) => void calls.push(`fund ${address}`),
    exportKey: async (address) => void calls.push(`export ${address}`),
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
  return { calls, wallet, show, change };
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

test("a Privy SDK that failed or timed out is unavailable: no sign-in, and retry reloads the page", async () => {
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

test("Phantom locked: signTransaction refuses and signs nothing", async () => {
  const { calls, show } = setup();
  const state = show(snap({ authenticated: true, accounts: [phantom] }));
  assert.equal(state.address, PHANTOM);
  await assert.rejects(state.signTransaction(partlySigned(PHANTOM_KEY.publicKey)), { message: NOT_CONNECTED });
  assert.deepEqual(calls, []);
});

test("a state kept across an await refuses to sign after the wallet changed or the user signed out", async () => {
  const { calls, wallet, show, change } = setup();
  const kept = show(snap({ authenticated: true, accounts: [phantom], wallets: [wallet(PHANTOM)] }));
  const tx = partlySigned(PHANTOM_KEY.publicKey);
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

test("signed in while Privy still makes the embedded wallet: not ready, and sign-out works", async () => {
  const { calls, show } = setup();
  const state = show(snap({ authenticated: true, accounts: [google] }));
  assert.equal(state.ready, false);
  assert.equal(state.address, null);
  state.signOut();
  await tick();
  assert.deepEqual(calls, ["logout"]);
});

test("a closed funding or export modal and a failed sign-out are not unhandled errors", async () => {
  const fail = () => Promise.reject(new Error("closed"));
  const { show } = setup({ fund: fail, exportKey: fail, logout: fail });
  const state = show(snap({ authenticated: true, accounts: [embedded] }));
  state.fund();
  state.exportWallet();
  state.signOut();
  await tick();
});

test("the embedded wallet wins over a linked Phantom, and Ethereum wallets are ignored", () => {
  assert.deepEqual(activeWallet([phantom, embedded]), { address: EMBEDDED, via: "google" });
  assert.deepEqual(activeWallet([{ ...embedded, walletClientType: "privy-v2" }]), { address: EMBEDDED, via: "google" });
  assert.equal(activeWallet([ethereum, google]), null);
  assert.equal(activeWallet([{ type: "wallet", chainType: "solana" }]), null);
});
