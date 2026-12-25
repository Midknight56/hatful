import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Flows, isNear, kindsOf } from '../../server/mixnet.mjs';

test('only this computer and private addresses count as near', () => {
  for (const host of ['localhost', '127.0.0.1', '::1', '10.1.2.3', '192.168.0.9', '172.16.0.1', '172.31.215.76']) assert.equal(isNear(host), true, host);
  for (const host of ['172.32.0.1', '172.15.0.1', '192.169.1.1', '8.8.8.8', '1.1.1.1', '110.1.2.3', '10.example.com', '127.0.0.1.example.com', 'bsc-testnet-rpc.publicnode.com']) assert.equal(isNear(host), false, host);
});

test('a call is written down in the words of its own protocol', () => {
  assert.deepEqual(kindsOf('https://rpc.example/', '{"jsonrpc":"2.0","id":1,"method":"eth_call"}'), ['eth_call']);
  assert.deepEqual(kindsOf('https://rpc.example/', '[{"jsonrpc":"2.0","method":"eth_call"},{"jsonrpc":"2.0","method":"eth_getLogs"},{"jsonrpc":"2.0","method":"eth_call"}]'), ['eth_call', 'eth_getLogs']);
  assert.deepEqual(kindsOf('https://zcash.example/cash.z.wallet.sdk.rpc.CompactTxStreamer/GetBlockRange', new Uint8Array([0, 0])), ['GetBlockRange']);
  assert.deepEqual(kindsOf('https://page.example/keeper', '{"view":null}'), ['/keeper']);
});

test('the list of calls around the mixnet lives through a new start, and belongs to one round', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hatful-flows-')), 'flows.json');
  const first = new Flows(file, '0xround');
  first.note('https://rpc.example/', ['eth_call'], 700, 90, true);
  first.note('https://rpc.example/', ['eth_call'], 0, 0, false);
  first.sawAround(['rpc.example']);
  first.save();
  const again = new Flows(file, '0xround');
  again.sawAround([]); // a new start sees none, and the old one stays
  assert.deepEqual(again.data.around, ['rpc.example']);
  assert.deepEqual([again.data.flows['rpc.example eth_call'].calls, again.data.flows['rpc.example eth_call'].failed], [2, 1]);
  assert.deepEqual(new Flows(file, '0xother').data.around, []);
  fs.rmSync(path.dirname(file), { recursive: true });
});
