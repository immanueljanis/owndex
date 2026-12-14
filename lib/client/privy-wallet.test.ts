import assert from "node:assert/strict";
import { test } from "node:test";
import { NOT_CONNECTED, activeWallet, privyAppId, privyOriginAllowed, toWalletState, type LinkedAccount, type PrivyActions, type PrivySnapshot } from "./privy-wallet.ts";

type FakeWallet = { address: string; name: string };

const APP_ID = "cm0000000000000000000fake";
const EMBEDDED = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const PHANTOM = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";

const google: LinkedAccount = { type: "google_oauth" };
const embedded: LinkedAccount = { type: "wallet", chainType: "solana", walletClientType: "privy", address: EMBEDDED };
const phantom: LinkedAccount = { type: "wallet", chainType: "solana", walletClientType: "phantom", address: PHANTOM };
const ethereum: LinkedAccount = { type: "wallet", chainType: "ethereum", walletClientType: "privy", address: "0x0000000000000000000000000000000000000001" };

/** A fake of the Privy SDK calls. Each call is written to `calls`. `sign` puts the wallet name in front of the bytes. */
function fakeActions(over: Partial<PrivyActions<FakeWallet>> = {}) {
  const calls: string[] = [];
  const actions: PrivyActions<FakeWallet> = {
    login: () => void calls.push("login"),
    logout: async () => void calls.push("logout"),
    sign: async (wallet, tx) => {
      calls.push(`sign ${wallet.address}`);
      return new Uint8Array([wallet.name.length, ...tx]);
    },
    fund: async (address) => void calls.push(`fund ${address}`),
    exportKey: async (address) => void calls.push(`export ${address}`),
    reload: () => void calls.push("reload"),
    ...over,
  };
  return { calls, actions };
}

function snap(over: Partial<PrivySnapshot<FakeWallet>>): PrivySnapshot<FakeWallet> {
  return { ready: true, failed: false, authenticated: false, accounts: [], wallets: [], ...over };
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
  const { calls, actions } = fakeActions();
  const state = toWalletState(snap({ failed: true, ready: false }), actions);
  assert.equal(state.ready, true);
  assert.equal(state.issue, "unavailable");
  assert.equal(state.canSignIn, false);
  assert.equal(state.address, null);
  state.signIn();
  assert.deepEqual(calls, []);
  state.retry();
  assert.deepEqual(calls, ["reload"]);
  await assert.rejects(state.signTransaction(new Uint8Array([1])), /not signed in/);
});

test("while Privy loads the wallet is not ready, and sign-in waits", () => {
  const { calls, actions } = fakeActions();
  const state = toWalletState(snap({ ready: false }), actions);
  assert.equal(state.ready, false);
  assert.equal(state.canSignIn, false);
  assert.equal(state.issue, null);
  assert.equal(state.address, null);
  state.signIn();
  assert.deepEqual(calls, []);
});

test("signed out: ready, no address, and signIn opens the Privy login", async () => {
  const { calls, actions } = fakeActions();
  const state = toWalletState(snap({}), actions);
  assert.equal(state.ready, true);
  assert.equal(state.canSignIn, true);
  assert.equal(state.address, null);
  assert.equal(state.via, null);
  state.signIn();
  assert.deepEqual(calls, ["login"]);
  await assert.rejects(state.signTransaction(new Uint8Array([1])), /not signed in/);
});

test("Google: the embedded Solana wallet is the address, and export, fund and sign use it", async () => {
  const { calls, actions } = fakeActions();
  const wallets = [{ address: EMBEDDED, name: "Privy" }];
  const state = toWalletState(snap({ authenticated: true, accounts: [google, ethereum, embedded], wallets }), actions);
  assert.equal(state.ready, true);
  assert.equal(state.address, EMBEDDED);
  assert.equal(state.via, "google");
  assert.deepEqual(await state.signTransaction(new Uint8Array([7, 8])), new Uint8Array([5, 7, 8]));
  state.fund();
  state.exportWallet();
  state.signOut();
  await tick();
  assert.deepEqual(calls, [`sign ${EMBEDDED}`, `fund ${EMBEDDED}`, `export ${EMBEDDED}`, "logout"]);
});

test("Phantom: the external Solana wallet is the address, and export does nothing", async () => {
  const { calls, actions } = fakeActions();
  const wallets = [{ address: PHANTOM, name: "Phantom" }];
  const state = toWalletState(snap({ authenticated: true, accounts: [phantom], wallets }), actions);
  assert.equal(state.address, PHANTOM);
  assert.equal(state.via, "phantom");
  assert.deepEqual(await state.signTransaction(new Uint8Array([1])), new Uint8Array([7, 1]));
  state.exportWallet();
  state.fund();
  await tick();
  assert.deepEqual(calls, [`sign ${PHANTOM}`, `fund ${PHANTOM}`]);
});

test("Phantom locked or on another account: signTransaction refuses and signs nothing", async () => {
  const { calls, actions } = fakeActions();
  const wallets = [{ address: EMBEDDED, name: "Other" }];
  const state = toWalletState(snap({ authenticated: true, accounts: [phantom], wallets }), actions);
  assert.equal(state.address, PHANTOM);
  await assert.rejects(state.signTransaction(new Uint8Array([1])), { message: NOT_CONNECTED });
  assert.deepEqual(calls, []);
});

test("signed in while Privy still makes the embedded wallet: not ready, and sign-out works", async () => {
  const { calls, actions } = fakeActions();
  const state = toWalletState(snap({ authenticated: true, accounts: [google] }), actions);
  assert.equal(state.ready, false);
  assert.equal(state.address, null);
  state.signOut();
  await tick();
  assert.deepEqual(calls, ["logout"]);
});

test("a closed funding or export modal and a failed sign-out are not unhandled errors", async () => {
  const fail = () => Promise.reject(new Error("closed"));
  const { actions } = fakeActions({ fund: fail, exportKey: fail, logout: fail });
  const state = toWalletState(snap({ authenticated: true, accounts: [embedded] }), actions);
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
