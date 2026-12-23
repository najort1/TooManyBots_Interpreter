import { spawn } from 'node:child_process';

const MAX_TIMER_MS = 2_147_483_647;

export function assertAnalysisActive(deadline, signal) {
  if (signal?.aborted) {
    throw analysisProcessError('sticker-analysis-aborted', signal.reason);
  }
  if (Date.now() >= deadline) {
    throw analysisProcessError('sticker-analysis-deadline');
  }
}

function analysisProcessError(code, cause) {
  return Object.assign(new Error(code, { cause }), { code });
}

/** A canceled analysis waits for the child and its pipes to close. */
export async function runAnalysisProcess(binary, args, {
  deadline,
  signal,
  onStdout,
  onStderr,
}) {
  if (!Number.isFinite(deadline)) throw new TypeError('invalid-analysis-deadline');
  assertAnalysisActive(deadline, signal);

  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let failure;
    let timer;
    let stderr = '';

    function stop(error) {
      if (failure) return;
      failure = error;
      child.kill('SIGKILL');
    }
    function scheduleDeadline() {
      const remaining = deadline - Date.now();
      if (remaining <= 0) stop(analysisProcessError('sticker-analysis-deadline'));
      else timer = setTimeout(scheduleDeadline, Math.min(remaining, MAX_TIMER_MS));
    }
    function abort() {
      stop(analysisProcessError('sticker-analysis-aborted', signal.reason));
    }
    function consumeChunk(callback, chunk) {
      if (failure || !callback) return;
      try {
        assertAnalysisActive(deadline, signal);
        callback(chunk);
      } catch (error) {
        stop(error);
      }
    }

    child.stdout.on('data', (chunk) => consumeChunk(onStdout, chunk));
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-4096);
      consumeChunk(onStderr, chunk);
    });
    child.once('error', (error) => { failure ??= error; });
    child.once('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (failure) {
        reject(failure);
        return;
      }
      try {
        assertAnalysisActive(deadline, signal);
        resolve({ code, stderr });
      } catch (error) {
        reject(error);
      }
    });

    signal?.addEventListener('abort', abort, { once: true });
    scheduleDeadline();
  });
}
