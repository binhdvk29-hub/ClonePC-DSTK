import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('VA transaction safety guards are present in autopilot, patcher, and coordinator', () => {
  const tpl = fs.readFileSync(path.join(ROOT, 'src/inject/autopilot-template.js'), 'utf8');
  assert.match(tpl, /if \(__vaBuff\?\.inVuotAi \|\| __vaBuff\?\.vaPreparing \|\| isBossHkBusyNow\(__vaBuff\)\) return;/);
  assert.match(tpl, /if \(__vaEv\?\.inVuotAi \|\| __vaEv\?\.vaPreparing \|\| isBossHkBusyNow\(__vaEv\)\) return;/);
  assert.match(tpl, /if \(__vaRw\?\.inVuotAi \|\| __vaRw\?\.vaPreparing \|\| isBossHkBusyNow\(__vaRw\)\) return;/);
  assert.match(tpl, /if \(__vaMail\?\.inVuotAi \|\| __vaMail\?\.vaPreparing \|\| isBossHkBusyNow\(__vaMail\)\) return;/);
  assert.match(tpl, /live\.inVuotAi \|\| live\.vaPreparing \|\| live\.inWorldBossArena/);
  assert.match(tpl, /live\?\.inVuotAi \|\| live\?\.vaPreparing \|\| live\?\.inWorldBossArena/);
  assert.match(tpl, /!live\.inVuotAi && !live\.vaPreparing/);
  assert.match(tpl, /!live\?\.inVuotAi && !live\?\.vaPreparing && !live\?\.inWorldBossArena/);

  const gp = fs.readFileSync(path.join(ROOT, 'src/inject/game-patcher.js'), 'utf8');
  assert.match(gp, /\(va && \(va\.inVa \|\| va\.vaPreparing\)\)/);
  assert.match(gp, /window\.localGameStorage\.flush/);
  assert.match(gp, /retryPending\(\)/);
  assert.match(gp, /no_xp_pending/);
  assert.match(gp, /_waitTownAndIdle\(8000, url === "\/api\/vuot-ai\/open" \|\| url === "\/api\/vuot-ai\/join"\)/);
  assert.match(gp, /_waitTownAndIdle\(7000, true\)/);

  const coord = fs.readFileSync(path.join(ROOT, 'src/core/coordinator.js'), 'utf8');
  assert.match(coord, /preparing: false/);
  assert.match(coord, /this\.vuotAiState\?\.running \|\| this\.vuotAiState\?\.preparing/);
  assert.match(coord, /await new Promise\(\(r\) => setTimeout\(r, 2500\)\)/);
});
