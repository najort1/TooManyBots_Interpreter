import fs from 'node:fs';
import path from 'node:path';

const DOWNLOADERS = Object.freeze({
  'yt-dlp': { override: 'FUN_YTDLP_PATH', packageId: 'yt-dlp.yt-dlp' },
  'gallery-dl': { override: 'FUN_GALLERYDL_PATH', packageId: 'mikf.gallery-dl' },
});

function usableFile(file) {
  try {
    if (!fs.statSync(file).isFile()) return false;
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function winGetBinary(root, packageId, executable) {
  const link = path.join(root, 'Links', executable);
  if (usableFile(link)) return link;

  const packages = path.join(root, 'Packages');
  let entries;
  try {
    entries = fs.readdirSync(packages, { withFileTypes: true });
  } catch {
    return null;
  }
  // Portable WinGet installations store the executable directly in their package folder.
  for (const entry of entries) {
    const name = entry.name.toLowerCase();
    if (!entry.isDirectory() || (name !== packageId && !name.startsWith(`${packageId}_`))) continue;
    const installed = path.join(packages, entry.name);
    const candidates = [path.join(installed, executable), path.join(installed, 'bin', executable)];
    const found = candidates.find(usableFile);
    if (found) return found;
  }
  return null;
}

export function resolveSocialDownloaderBinary(name, { env = process.env, platform = process.platform } = {}) {
  const { override, packageId } = DOWNLOADERS[name];
  const configured = env[override]?.trim();
  if (configured) return configured;
  if (platform !== 'win32') return name;

  const executable = `${name}.exe`;
  const pathDirs = (env.PATH || env.Path || '').split(';').map((dir) => dir.trim().replace(/^"|"$/gu, ''));
  const fromPath = pathDirs.filter((dir) => path.isAbsolute(dir))
    .map((dir) => path.join(dir, executable)).find(usableFile);
  if (fromPath) return fromPath;

  // An already-open desktop process may have inherited PATH before WinGet installed the tools.
  const roots = [
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet'),
    env.ProgramFiles && path.join(env.ProgramFiles, 'WinGet'),
  ].filter(Boolean);
  for (const root of roots) {
    const candidate = winGetBinary(root, packageId, executable);
    if (candidate) return candidate;
  }
  return name;
}
