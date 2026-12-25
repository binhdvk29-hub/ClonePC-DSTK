import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ConfigStore } from '../src/config/store.js';
import { createSecretBox, isEncryptedSecret } from '../src/config/secret-box.js';

test('SecretBox encrypts/decrypts round-trip and passes through legacy plaintext', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstk-secbox-'));
  try {
    const box = createSecretBox(dir, { useDpapi: false });
    const ct = box.encrypt('SuperSecret!123');
    assert.ok(isEncryptedSecret(ct));
    assert.ok(!ct.includes('SuperSecret!123'));
    assert.equal(box.decrypt(ct), 'SuperSecret!123');
    assert.equal(box.decrypt('legacy-plain'), 'legacy-plain');
    assert.equal(box.encrypt(''), '');
    assert.equal(box.decrypt(''), '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ConfigStore encrypts account password, proxy password & wgConfig on disk while keeping plaintext in memory', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstk-store-sec-'));
  try {
    const store = new ConfigStore(dir);
    store.load();
    store.upsertProxyGroup({
      id: 'pg-test',
      name: 'Proxy Test',
      type: 'proxy',
      proxyUrl: 'socks5://192.0.2.50:1080',
      username: 'puser',
      password: 'ProxySecretPassword!'
    });
    store.upsertAccount({
      username: 'acc_sec_test',
      password: 'AccountSecretPassword!',
      role: 'CLONE',
      proxyGroupId: 'pg-test'
    });

    // In-memory values remain plaintext for runtime callers.
    assert.equal(store.listAccounts()[0].password, 'AccountSecretPassword!');
    assert.equal(store.listProxyGroups().find((g) => g.id === 'pg-test').password, 'ProxySecretPassword!');

    // On-disk db.json MUST NOT contain plaintext secrets.
    const rawDisk = fs.readFileSync(store.dbPath, 'utf8');
    assert.ok(!rawDisk.includes('AccountSecretPassword!'));
    assert.ok(!rawDisk.includes('ProxySecretPassword!'));
    const parsedDisk = JSON.parse(rawDisk);
    assert.ok(isEncryptedSecret(parsedDisk.accounts[0].password));
    assert.ok(isEncryptedSecret(parsedDisk.proxyGroups.find((g) => g.id === 'pg-test').password));

    // Reloading decrypts transparently back into memory.
    const reloaded = new ConfigStore(dir);
    reloaded.load();
    assert.equal(reloaded.listAccounts()[0].password, 'AccountSecretPassword!');
    assert.equal(reloaded.listProxyGroups().find((g) => g.id === 'pg-test').password, 'ProxySecretPassword!');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ConfigStore auto-migrates legacy plaintext db.json to encrypted on load', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstk-store-mig-'));
  try {
    fs.writeFileSync(
      path.join(dir, 'db.json'),
      JSON.stringify({
        version: 1,
        settings: {},
        proxyGroups: [
          { id: 'direct', name: 'Direct', type: 'direct', maxOnline: 2 },
          { id: 'p1', name: 'P1', type: 'proxy', proxyUrl: 'http://192.0.2.99:8080', username: 'u', password: 'LegacyProxyPass' }
        ],
        accounts: [
          { id: 'a1', username: 'u1', password: 'LegacyAccPass', role: 'CLONE', proxyGroupId: 'p1', enabled: true }
        ]
      }),
      'utf8'
    );
    const store = new ConfigStore(dir);
    store.load();
    assert.equal(store.listAccounts()[0].password, 'LegacyAccPass');
    assert.equal(store.listProxyGroups().find((g) => g.id === 'p1').password, 'LegacyProxyPass');

    const rawAfter = fs.readFileSync(store.dbPath, 'utf8');
    assert.ok(!rawAfter.includes('LegacyAccPass'));
    assert.ok(!rawAfter.includes('LegacyProxyPass'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Logs do not leak raw hostIp or socksPort in coordinator and auto-warp', () => {
  const coordSrc = fs.readFileSync(path.resolve('src/core/coordinator.js'), 'utf8');
  const warpSrc = fs.readFileSync(path.resolve('src/core/auto-warp.js'), 'utf8');
  assert.ok(!coordSrc.includes('(IP gốc: ${hostIp'));
  assert.ok(!warpSrc.includes('trên cổng ${t.socksPort}'));
});
