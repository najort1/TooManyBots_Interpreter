const LOCAL_MEDIA_FORMATS = 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,gif,mpegts,avi';

export function assertStickerInputFormat(inputFormat) {
  if (inputFormat !== undefined && inputFormat !== 'mov' && inputFormat !== 'mpegts') {
    throw new TypeError('invalid-sticker-input-format');
  }
}

/** FFmpeg and FFprobe input options for local files, before the input path. */
export function stickerInputArgs(inputFormat) {
  assertStickerInputFormat(inputFormat);
  const args = ['-protocol_whitelist', 'file', '-format_whitelist', inputFormat ?? LOCAL_MEDIA_FORMATS];
  if (inputFormat !== undefined) args.push('-f', inputFormat);
  if (inputFormat === 'mov') args.push('-enable_drefs', '0', '-use_absolute_path', '0');
  return args;
}
