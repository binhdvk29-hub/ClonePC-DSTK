import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const ENC_PREFIX = 'enc:v1:';

function runPsDpapi(script, inputB64 = '') {
  const full = [
    "$ProgressPreference = 'SilentlyContinue'",
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Security',
    script
  ].join('; ');
  const enc = Buffer.from(full, 'utf16le').toString('base64');
  const out = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', enc],
    {
      input: inputB64 || undefined,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
      timeout: 15000
    }
  );
  return String(out || '').trim();
}

function dpapiProtect(keyBuf) {
  const b64 = keyBuf.toString('base64');
  return runPsDpapi(
    '$raw = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); $prot = [Security.Cryptography.ProtectedData]::Protect($raw, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser); [Convert]::ToBase64String($prot)',
    b64
  );
}

function dpapiUnprotect(protectedB64) {
  const out = runPsDpapi(
    '$prot = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); $raw = [Security.Cryptography.ProtectedData]::Unprotect($prot, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser); [Convert]::ToBase64String($raw)',
    protectedB64
  );
  return Buffer.from(out, 'base64');
}

function loadOrCreateMasterKey(dataDir, { useDpapi = process.platform === 'win32' } = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  const dpapiPath = path.join(dataDir, '.master.key.dpapi');
  const plainPath = path.join(dataDir, '.master.key');

  if (useDpapi && fs.existsSync(dpapiPath)) {
    try {
      const key = dpapiUnprotect(fs.readFileSync(dpapiPath, 'utf8').trim());
      if (key.length === 32) return key;
    } catch {}
  }

  if (fs.existsSync(plainPath)) {
    try {
      const key = Buffer.from(fs.readFileSync(plainPath, 'utf8').trim(), 'base64');
      if (key.length === 32) return key;
    } catch {}
  }

  const key = crypto.randomBytes(32);
  if (useDpapi) {
    try {
      const protectedB64 = dpapiProtect(key);
      if (protectedB64) {
        fs.writeFileSync(dpapiPath, protectedB64, { encoding: 'utf8', mode: 0o600 });
        return key;
      }
    } catch {}
  }
  fs.writeFileSync(plainPath, key.toString('base64'), { encoding: 'utf8', mode: 0o600 });
  return key;
}

export function isEncryptedSecret(value) {
  return typeof value === 'string' && value.startsWith(ENC_PREFIX);
}

export function createSecretBox(dataDir, options = {}) {
  const key = loadOrCreateMasterKey(dataDir, options);

  function encrypt(plain) {
    if (plain === null || plain === undefined || plain === '') return '';
    const str = String(plain);
    if (isEncryptedSecret(str)) return str;
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const ct = Buffer.concat([cipher.update(str, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${ENC_PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`;
  }

  function decrypt(value) {
    if (value === null || value === undefined || value === '') return '';
    const str = String(value);
    if (!isEncryptedSecret(str)) return str;
    try {
      const parts = str.slice(ENC_PREFIX.length).split(':');
      if (parts.length !== 3) return '';
      const iv = Buffer.from(parts[0], 'base64');
      const tag = Buffer.from(parts[1], 'base64');
      const ct = Buffer.from(parts[2], 'base64');
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
    } catch {
      return '';
    }
  }

  return { encrypt, decrypt, isEncrypted: isEncryptedSecret };
}
