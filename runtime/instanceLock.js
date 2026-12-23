import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

/**
 * runtime/instanceLock.js
 *
 * PID-based single-instance lock backed by a JSON file.
 *
 * The lock file stores the owning PID and creation timestamp so that
 * post-crash orphaned locks (e.g. after kill -9 or OOM) are automatically
 * detected and overridden on the next startup with a diagnostic warning
 * logged so operators can see post-crash recovery in production logs.
 *
 * Extracted from index.js to reduce the size of the entry point and to make
 * the lock lifecycle independently testable.
 */

/**
 * Checks whether a process with the given PID is currently alive.
 *
 * Returns `true` if the process exists OR if we lack permission to signal it (EPERM).
 * Returns `false` if the process does not exist (ESRCH).
 *
 * @param {number} pid
 * @returns {boolean}
 */
export function isPidAlive(pid) {
  const safePid = Number(pid);
  if (!Number.isInteger(safePid) || safePid <= 0) return false;
  try {
    process.kill(safePid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function createLockHeldError(pid) {
  const safePid = Number.isInteger(Number(pid)) && Number(pid) > 0 ? Number(pid) : null;
  const err = new Error(
    safePid
      ? `Outra instancia do runtime esta ativa (pid=${safePid}).`
      : 'Outra instancia do runtime esta ativa.'
  );
  err.code = 'INSTANCE_LOCK_HELD';
  err.pid = safePid;
  return err;
}

function sleepSync(ms) {
  if (!ms || ms <= 0) return;
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // fallback curto
    }
  }
}

function writeLockFileFallbackExclusive(lockFilePath, payload) {
  const fd = fs.openSync(lockFilePath, 'wx');
  try {
    fs.writeSync(fd, payload, null, 'utf-8');
  } finally {
    fs.closeSync(fd);
  }
}

function publishLockFileAtomic(lockFilePath, token) {
  const payload = JSON.stringify({
    pid: process.pid,
    startedAt: Date.now(),
    cwd: process.cwd(),
    token,
  });
  const tmpPath = `${lockFilePath}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, payload, 'utf-8');
    try {
      fs.linkSync(tmpPath, lockFilePath);
    } catch (linkErr) {
      if (linkErr?.code === 'EXDEV' || linkErr?.code === 'EPERM' || linkErr?.code === 'ENOSYS') {
        writeLockFileFallbackExclusive(lockFilePath, payload);
      } else {
        throw linkErr;
      }
    }
  } finally {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore temp cleanup failure
    }
  }
}

function verifyLockOwnership(lockFilePath, expectedToken) {
  try {
    const raw = fs.readFileSync(lockFilePath, 'utf-8');
    const written = JSON.parse(raw);
    if (Number(written?.pid) !== process.pid || written?.token !== expectedToken) {
      return { ok: false, pid: Number(written?.pid) || null };
    }
    return { ok: true, pid: process.pid };
  } catch {
    return { ok: false, pid: null };
  }
}

const CORRUPT_GRACE_MS = 2000;

function inspectExistingLock(lockFilePath) {
  let stat;
  try {
    stat = fs.statSync(lockFilePath);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return { status: 'missing', pid: null, startedAt: 0, token: null, ageMs: 0 };
    }
    return { status: 'pending-publish', pid: null, startedAt: 0, token: null, ageMs: 0 };
  }

  const ageMs = Math.max(0, Date.now() - Number(stat.mtimeMs || 0));

  let raw;
  try {
    raw = fs.readFileSync(lockFilePath, 'utf-8');
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return { status: 'missing', pid: null, startedAt: 0, token: null, ageMs: 0 };
    }
    return {
      status: ageMs < CORRUPT_GRACE_MS ? 'pending-publish' : 'corrupted',
      pid: null,
      startedAt: 0,
      token: null,
      ageMs,
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      status: ageMs < CORRUPT_GRACE_MS ? 'pending-publish' : 'corrupted',
      pid: null,
      startedAt: 0,
      token: null,
      ageMs,
    };
  }

  const previousPid = Number(parsed?.pid);
  if (!Number.isInteger(previousPid) || previousPid <= 0) {
    return {
      status: ageMs < CORRUPT_GRACE_MS ? 'pending-publish' : 'corrupted',
      pid: null,
      startedAt: 0,
      token: null,
      ageMs,
    };
  }

  const startedAt = Number(parsed?.startedAt) || 0;
  const token = typeof parsed?.token === 'string' ? parsed.token : null;
  if (previousPid !== process.pid && isPidAlive(previousPid)) {
    return { status: 'held', pid: previousPid, startedAt, token, ageMs };
  }

  return { status: 'stale', pid: previousPid, startedAt, token, ageMs };
}

function waitPendingLockResolution(lockFilePath, maxWaitMs = CORRUPT_GRACE_MS + 300) {
  const deadline = Date.now() + maxWaitMs;
  while (true) {
    const inspection = inspectExistingLock(lockFilePath);
    if (inspection.status !== 'pending-publish') {
      return inspection;
    }
    const remainingToGrace = Math.max(50, CORRUPT_GRACE_MS - inspection.ageMs);
    const remainingBudget = deadline - Date.now();
    if (remainingBudget <= 0) {
      return inspection;
    }
    const waitMs = Math.min(100, remainingToGrace, remainingBudget);
    sleepSync(waitMs);
  }
}

const RECOVER_DIR_MISSING_OWNER_GRACE_MS = 5000;

function tryCleanupOrphanedRecoveryClaims(recoverDir, missingOwnerGraceMs) {
  let entries;
  try {
    entries = fs.readdirSync(recoverDir);
  } catch {
    return;
  }
  if (entries.includes('owner.json')) {
    return;
  }
  const now = Date.now();
  for (const name of entries) {
    if (!name.startsWith('owner.claimed.')) continue;
    const entryPath = path.join(recoverDir, name);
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

function claimAndRemoveRecoveryOwner(recoverDir, ownerPath) {
  const claimedPath = path.join(
    recoverDir,
    `owner.claimed.${process.pid}.${crypto.randomBytes(4).toString('hex')}.json`
  );
  try {
    fs.renameSync(ownerPath, claimedPath);
  } catch {
    // ENOENT: outro recuperador já assumiu; retenta o loop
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
    // owner reivindicado inválido/corrompido pode ser descartado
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
    fs.rmdirSync(recoverDir);
    return true;
  } catch {
    return false;
  }
}

function tryRecoverAbandonedRecoverDir(recoverDir, ownerPath, missingOwnerGraceMs) {
  let dirStat;
  try {
    dirStat = fs.statSync(recoverDir);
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
        fs.rmdirSync(recoverDir);
        return true;
      } catch (rmdirErr) {
        if (rmdirErr?.code === 'ENOTEMPTY' || rmdirErr?.code === 'EEXIST') {
          tryCleanupOrphanedRecoveryClaims(recoverDir, missingOwnerGraceMs);
          try {
            fs.rmdirSync(recoverDir);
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
    return claimAndRemoveRecoveryOwner(recoverDir, ownerPath);
  }

  const pid = Number(parsed?.pid);
  if (Number.isInteger(pid) && pid > 0) {
    // NUNCA considerar recoverDir stale enquanto owner.json tiver PID vivo.
    if (isPidAlive(pid)) {
      return false;
    }
    return claimAndRemoveRecoveryOwner(recoverDir, ownerPath);
  }

  const ageMs = Math.max(0, Date.now() - Number(dirStat.mtimeMs || 0));
  if (ageMs < missingOwnerGraceMs) {
    return false;
  }
  return claimAndRemoveRecoveryOwner(recoverDir, ownerPath);
}

function acquireRecoveryLock(
  recoverDir,
  lockFilePath,
  { timeoutMs = 2000, missingOwnerGraceMs = RECOVER_DIR_MISSING_OWNER_GRACE_MS } = {}
) {
  const recoverToken = crypto.randomBytes(8).toString('hex');
  const ownerPath = path.join(recoverDir, 'owner.json');
  const deadline = Date.now() + timeoutMs;

  while (true) {
    try {
      fs.mkdirSync(recoverDir);
      try {
        fs.writeFileSync(
          ownerPath,
          JSON.stringify({ pid: process.pid, token: recoverToken, createdAt: Date.now() }),
          'utf-8'
        );
      } catch (writeErr) {
        try {
          fs.unlinkSync(ownerPath);
        } catch {
          // ignore
        }
        try {
          fs.rmdirSync(recoverDir);
        } catch {
          // ignore
        }
        throw writeErr;
      }
      return { acquired: true, recoverDir, ownerPath, recoverToken };
    } catch (err) {
      if (
        err?.code !== 'EEXIST' &&
        err?.code !== 'EPERM' &&
        err?.code !== 'EACCES' &&
        err?.code !== 'EBUSY'
      ) {
        throw err;
      }
    }

    // Se outro processo já concluiu a recuperação e assumiu o lock principal, aborta imediatamente.
    const mainInspection = inspectExistingLock(lockFilePath);
    if (mainInspection.status === 'held') {
      throw createLockHeldError(mainInspection.pid);
    }

    // Recupera recoverDir órfão sem renameSync de diretório ou rmSync recursivo cego.
    if (tryRecoverAbandonedRecoverDir(recoverDir, ownerPath, missingOwnerGraceMs)) {
      continue;
    }

    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      const finalCheck = inspectExistingLock(lockFilePath);
      throw createLockHeldError(finalCheck.pid);
    }
    sleepSync(Math.min(25, remaining));
  }
}

function releaseRecoveryLock(recoverDir, ownerPath, recoverToken) {
  try {
    const raw = fs.readFileSync(ownerPath, 'utf-8');
    const parsed = JSON.parse(raw);
    if (parsed?.token !== recoverToken || Number(parsed?.pid) !== process.pid) return;
    fs.unlinkSync(ownerPath);
    fs.rmdirSync(recoverDir);
  } catch {
    // ignore cleanup error
  }
}

/**
 * Creates a PID-based single-instance lock factory.
 *
 * @param {string} lockFilePath - Absolute path for the JSON lock file.
 * @returns {{ acquire(): void, release(): void, isHeld(): boolean }}
 *
 * @example
 * const lock = createInstanceLock('/data/runtime.lock');
 * lock.acquire(); // throws if another live instance holds it
 * // ... startup logic ...
 * lock.release(); // called on SIGINT / SIGTERM / exit
 */
export function createInstanceLock(lockFilePath) {
  let held = false;
  let lockToken = null;

  /**
   * Acquires the lock atomically via temp file + hard-link (`linkSync`, with `wx` fallback).
   * Throws `{ code: 'INSTANCE_LOCK_HELD', pid }` if another live process holds it.
   * Recovers dead or aged-corrupted (>= 2000ms) locks atomically under a directory
   * recovery lock (`mkdirSync`) with `owner.json` metadata.
   *
   * @throws {Error} When another live process holds the lock.
   */
  function acquire() {
    fs.mkdirSync(path.dirname(lockFilePath), { recursive: true });
    const candidateToken = crypto.randomBytes(12).toString('hex');

    let fastPathPublished = false;
    try {
      publishLockFileAtomic(lockFilePath, candidateToken);
      fastPathPublished = true;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }

    if (fastPathPublished) {
      const verify = verifyLockOwnership(lockFilePath, candidateToken);
      if (!verify.ok) {
        throw createLockHeldError(verify.pid);
      }
      held = true;
      lockToken = candidateToken;
      return;
    }

    let inspection = inspectExistingLock(lockFilePath);
    if (inspection.status === 'pending-publish') {
      inspection = waitPendingLockResolution(lockFilePath);
    }
    if (inspection.status === 'held') {
      throw createLockHeldError(inspection.pid);
    }
    if (inspection.status === 'pending-publish') {
      throw createLockHeldError(null);
    }

    const recoverDir = `${lockFilePath}.recover.dir`;
    const recovery = acquireRecoveryLock(recoverDir, lockFilePath);

    try {
      let current = inspectExistingLock(lockFilePath);
      if (current.status === 'pending-publish') {
        current = waitPendingLockResolution(lockFilePath);
      }
      if (current.status === 'held') {
        throw createLockHeldError(current.pid);
      }
      if (current.status === 'pending-publish') {
        throw createLockHeldError(null);
      }

      if (current.status === 'stale' && current.pid && current.pid !== process.pid) {
        const staleSinceMs = Date.now() - current.startedAt;
        console.warn(
          `[runtime] Lock file orfao detectado: pid=${current.pid} nao esta mais ativo` +
          ` (ha ${Math.round(staleSinceMs / 1000)}s). Sobrescrevendo.`
        );
      }

      if (current.status !== 'missing') {
        try {
          fs.unlinkSync(lockFilePath);
        } catch (unlinkError) {
          if (unlinkError?.code === 'ENOENT') {
            // Já removido
          } else if (unlinkError?.code === 'EPERM' || unlinkError?.code === 'EACCES' || unlinkError?.code === 'EBUSY') {
            const raced = inspectExistingLock(lockFilePath);
            throw createLockHeldError(raced.pid);
          } else {
            throw unlinkError;
          }
        }
      }

      // Publicação atômica imediatamente após remover lock stale/corrompido antigo
      try {
        publishLockFileAtomic(lockFilePath, candidateToken);
      } catch (retryError) {
        if (retryError?.code === 'EEXIST') {
          const raced = inspectExistingLock(lockFilePath);
          throw createLockHeldError(raced.pid);
        }
        throw retryError;
      }

      // Verificação pós-criação para confirmar posse real do arquivo antes de marcar held = true
      const verify = verifyLockOwnership(lockFilePath, candidateToken);
      if (!verify.ok) {
        throw createLockHeldError(verify.pid);
      }

      held = true;
      lockToken = candidateToken;
    } finally {
      releaseRecoveryLock(recovery.recoverDir, recovery.ownerPath, recovery.recoverToken);
    }
  }

  /**
   * Releases the lock by deleting the file only if it still belongs to this process.
   * Safe to call multiple times or when the lock was never acquired.
   */
  function release() {
    if (!held) return;
    const activeToken = lockToken;
    held = false;
    lockToken = null;
    try {
      if (!fs.existsSync(lockFilePath)) return;
      const raw = fs.readFileSync(lockFilePath, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Number(parsed?.pid) !== process.pid) return;
      if (parsed?.token && activeToken && parsed.token !== activeToken) return;
      fs.unlinkSync(lockFilePath);
    } catch {
      // Transient FS error during shutdown: safe to ignore.
    }
  }

  /** Returns `true` if this process currently holds the lock. */
  function isHeld() {
    return held;
  }

  return { acquire, release, isHeld };
}
