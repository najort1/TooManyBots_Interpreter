import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_MISSING_OWNER_GRACE_MS = 5_000;

function isPidAlive(pid) {
  const safePid = Number(pid);
  if (!Number.isInteger(safePid) || safePid <= 0) return false;
  try {
    process.kill(safePid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function sleepSync(ms) {
  if (!ms || ms <= 0) return;
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // fallback curto caso SharedArrayBuffer esteja indisponível
    }
  }
}

function tryCleanupOrphanedClaimFiles(lockDir, missingOwnerGraceMs) {
  let entries;
  try {
    entries = fs.readdirSync(lockDir);
  } catch {
    return;
  }
  if (entries.includes('owner.json')) {
    return;
  }
  const now = Date.now();
  for (const name of entries) {
    if (!name.startsWith('owner.claimed.')) continue;
    const entryPath = path.join(lockDir, name);
    try {
      const st = fs.statSync(entryPath);
      if (now - Number(st.mtimeMs || 0) >= missingOwnerGraceMs) {
        fs.unlinkSync(entryPath);
      }
    } catch {
      // ignore
    }
  }
}

function claimAndRemoveOwner(lockDir, ownerPath) {
  const claimedPath = path.join(
    lockDir,
    `owner.claimed.${process.pid}.${crypto.randomBytes(4).toString('hex')}.json`
  );
  try {
    fs.renameSync(ownerPath, claimedPath);
  } catch {
    return false;
  }

  let claimedAlive = false;
  try {
    const claimedRaw = fs.readFileSync(claimedPath, 'utf-8');
    const claimedParsed = JSON.parse(claimedRaw);
    const claimedPid = Number(claimedParsed?.pid);
    if (Number.isInteger(claimedPid) && claimedPid > 0 && isPidAlive(claimedPid)) {
      claimedAlive = true;
    }
  } catch {
    // owner reivindicado inválido/corrompido pode ser descartado com segurança
  }

  if (claimedAlive) {
    try {
      fs.renameSync(claimedPath, ownerPath);
    } catch {
      // ignore restore failure
    }
    return false;
  }

  try {
    fs.unlinkSync(claimedPath);
  } catch {
    // ignore
  }

  try {
    fs.rmdirSync(lockDir);
    return true;
  } catch {
    return false;
  }
}

function tryRecoverAbandonedLockDir(lockDir, ownerPath, missingOwnerGraceMs) {
  let dirStat;
  try {
    dirStat = fs.statSync(lockDir);
  } catch {
    return false;
  }

  let raw;
  try {
    raw = fs.readFileSync(ownerPath, 'utf-8');
  } catch (err) {
    if (err?.code === 'ENOENT') {
      const ageMs = Math.max(0, Date.now() - Number(dirStat.mtimeMs || 0));
      if (ageMs < missingOwnerGraceMs) {
        return false;
      }
      try {
        fs.rmdirSync(lockDir);
        return true;
      } catch (rmdirErr) {
        if (rmdirErr?.code === 'ENOTEMPTY' || rmdirErr?.code === 'EEXIST') {
          tryCleanupOrphanedClaimFiles(lockDir, missingOwnerGraceMs);
          try {
            fs.rmdirSync(lockDir);
            return true;
          } catch {
            return false;
          }
        }
        return false;
      }
    }
    return false;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    const ownerAgeMs = (() => {
      try {
        return Math.max(0, Date.now() - Number(fs.statSync(ownerPath).mtimeMs || 0));
      } catch {
        return Math.max(0, Date.now() - Number(dirStat.mtimeMs || 0));
      }
    })();
    if (ownerAgeMs < missingOwnerGraceMs) {
      return false;
    }
    return claimAndRemoveOwner(lockDir, ownerPath);
  }

  const pid = Number(parsed?.pid);
  if (Number.isInteger(pid) && pid > 0) {
    // NUNCA considerar owner.json válido como stale enquanto o PID dono estiver vivo.
    if (isPidAlive(pid)) {
      return false;
    }
    return claimAndRemoveOwner(lockDir, ownerPath);
  }

  const ageMs = Math.max(0, Date.now() - Number(dirStat.mtimeMs || 0));
  if (ageMs < missingOwnerGraceMs) {
    return false;
  }
  return claimAndRemoveOwner(lockDir, ownerPath);
}

/**
 * Serializa acesso ao arquivo de configuração usando diretório atômico (`<configPath>.lockdir`).
 *
 * @template T
 * @param {string} configPath
 * @param {() => T} fn
 * @param {{ timeoutMs?: number, missingOwnerGraceMs?: number }} [options]
 * @returns {T}
 */
export function withConfigFileLock(
  configPath,
  fn,
  { timeoutMs = 2000, missingOwnerGraceMs = DEFAULT_MISSING_OWNER_GRACE_MS } = {}
) {
  if (typeof configPath !== 'string' || !configPath.trim()) {
    throw new TypeError('configPath é obrigatório para withConfigFileLock');
  }
  const resolved = path.resolve(configPath);
  const lockDir = `${resolved}.lockdir`;
  const ownerPath = path.join(lockDir, 'owner.json');
  const token = crypto.randomBytes(10).toString('hex');
  fs.mkdirSync(path.dirname(lockDir), { recursive: true });

  const effectiveGraceMs = Number.isFinite(Number(missingOwnerGraceMs)) && Number(missingOwnerGraceMs) >= 0
    ? Number(missingOwnerGraceMs)
    : DEFAULT_MISSING_OWNER_GRACE_MS;
  const deadline = Date.now() + timeoutMs;
  let acquired = false;

  while (true) {
    try {
      fs.mkdirSync(lockDir);
      try {
        fs.writeFileSync(
          ownerPath,
          JSON.stringify({ pid: process.pid, token, createdAt: Date.now() }),
          'utf-8'
        );
      } catch (writeErr) {
        try {
          fs.unlinkSync(ownerPath);
        } catch {
          // ignore
        }
        try {
          fs.rmdirSync(lockDir);
        } catch {
          // ignore
        }
        throw writeErr;
      }
      acquired = true;
      break;
    } catch (err) {
      if (
        err?.code !== 'EEXIST' &&
        err?.code !== 'EPERM' &&
        err?.code !== 'EACCES' &&
        err?.code !== 'EBUSY'
      ) {
        throw err;
      }

      if (err?.code === 'EEXIST') {
        if (tryRecoverAbandonedLockDir(lockDir, ownerPath, effectiveGraceMs)) {
          continue;
        }
      }

      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        const busyError = new Error(`Timeout ao adquirir lock de configuração (${resolved})`);
        busyError.code = 'CONFIG_LOCK_BUSY';
        busyError.configPath = resolved;
        throw busyError;
      }
      const jitter = 10 + Math.floor(Math.random() * 15);
      sleepSync(Math.min(jitter, remaining));
    }
  }

  const release = () => {
    if (!acquired) return;
    acquired = false;
    try {
      const raw = fs.readFileSync(ownerPath, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed?.token !== token || Number(parsed?.pid) !== process.pid) return;
      fs.unlinkSync(ownerPath);
      fs.rmdirSync(lockDir);
    } catch {
      // ignore cleanup error
    }
  };

  let isAsync = false;
  try {
    const result = fn();
    if (result && typeof result.then === 'function') {
      isAsync = true;
      return result.finally(() => release());
    }
    return result;
  } finally {
    if (!isAsync) {
      release();
    }
  }
}

export default {
  withConfigFileLock,
};
