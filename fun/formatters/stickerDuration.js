export function formatStickerSizeLimitNotice(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  const duration = seconds.toLocaleString('pt-BR', { maximumFractionDigits: 3 });
  return `A figurinha ficou com ${duration} s de áudio para caber no limite de tamanho do WhatsApp.`;
}
