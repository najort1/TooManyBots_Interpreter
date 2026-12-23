import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { resolveSocialDownloaderBinary } from '../fun/utils/socialDownloaderBinary.js';

test('encontra ambos os executáveis instalados pelo WinGet mesmo com PATH antigo', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fun-social-bin-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const packageRoot = path.join(dir, 'Microsoft', 'WinGet', 'Packages');
  const bins = {
    'gallery-dl': path.join(packageRoot, 'mikf.gallery-dl_Microsoft.Winget.Source_8wekyb3d8bbwe', 'gallery-dl.exe'),
    'yt-dlp': path.join(packageRoot, 'yt-dlp.yt-dlp_Microsoft.Winget.Source_8wekyb3d8bbwe', 'yt-dlp.exe'),
  };
  for (const executable of Object.values(bins)) {
    await mkdir(path.dirname(executable), { recursive: true });
    await writeFile(executable, 'test', { mode: 0o755 });
  }
  const oldPath = path.join(dir, 'old-app-path');
  const options = { platform: 'win32', env: { Path: oldPath, LOCALAPPDATA: dir } };
  for (const [name, executable] of Object.entries(bins)) {
    assert.equal(resolveSocialDownloaderBinary(name, options), executable);
  }

  const pathExe = path.join(oldPath, 'yt-dlp.exe');
  await mkdir(oldPath);
  await writeFile(pathExe, 'test', { mode: 0o755 });
  assert.equal(resolveSocialDownloaderBinary('yt-dlp', options), pathExe);

  const custom = path.join(dir, 'my gallery-dl.exe');
  const configured = { ...options, env: { ...options.env, FUN_GALLERYDL_PATH: ` ${custom} ` } };
  assert.equal(resolveSocialDownloaderBinary('gallery-dl', configured), custom);
  assert.equal(resolveSocialDownloaderBinary('gallery-dl', { ...options, platform: 'linux' }), 'gallery-dl');
});
