import { createEl } from '../state.js';

/**
 * Desenha a matriz { size, modules } em <canvas> nítido com quiet zone branca de 4 módulos.
 * Nunca exibe botão de copiar ou exportar o QR.
 */
export function renderQrPairingCard(qr) {
  if (!qr || !qr.available || !qr.matrix) return null;
  const { size, modules } = qr.matrix;
  if (!Number.isInteger(size) || size <= 0 || typeof modules !== 'string' || modules.length !== size * size) {
    return null;
  }

  const quietModules = 4;
  const totalModules = size + quietModules * 2;
  const targetPx = 228;
  const modulePx = Math.max(3, Math.floor(targetPx / totalModules));
  const canvasPx = totalModules * modulePx;

  const canvas = document.createElement('canvas');
  canvas.width = canvasPx;
  canvas.height = canvasPx;
  canvas.className = 'qr-canvas';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute(
    'aria-label',
    qr.demo
      ? 'Código visual ilustrativo de pareamento do modo demonstração'
      : 'QR Code para pareamento do WhatsApp'
  );

  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvasPx, canvasPx);
  ctx.fillStyle = '#0b0f15';

  for (let row = 0; row < size; row += 1) {
    const rowOffset = row * size;
    for (let col = 0; col < size; col += 1) {
      if (modules.charCodeAt(rowOffset + col) === 49) {
        ctx.fillRect(
          (col + quietModules) * modulePx,
          (row + quietModules) * modulePx,
          modulePx,
          modulePx
        );
      }
    }
  }

  const frame = createEl('div', { className: 'qr-frame' }, [canvas]);

  const steps = createEl('ol', { className: 'qr-steps' }, [
    createEl('li', { text: 'Abra o WhatsApp no seu celular.' }),
    createEl('li', { text: 'Toque em Aparelhos conectados.' }),
    createEl('li', { text: 'Toque em Conectar um aparelho e aponte a câmera para o código ao lado.' }),
  ]);

  const genBadge = createEl('span', {
    className: 'badge badge-info monospace',
    text: `Geração #${qr.generation ?? 1}`,
  });

  const modeBadge = qr.demo
    ? createEl('span', {
        className: 'badge badge-amber',
        text: 'Ilustrativo (Modo Demo)',
      })
    : createEl('span', {
        className: 'badge badge-ok',
        text: 'Aguardando leitura',
      });

  const info = createEl('div', { className: 'qr-instructions' }, [
    createEl('h3', {
      className: 'qr-title',
      text: qr.demo ? 'Pareamento WhatsApp (Simulação Demo)' : 'Conectar WhatsApp ao Central Fun',
    }),
    createEl('p', {
      className: 'view-subtitle',
      text: qr.demo
        ? 'Matriz geométrica ilustrativa para validar rotação QR A / QR B sem expor sessão real.'
        : 'O QR Code atualiza automaticamente se expirar e desaparece assim que o celular conectar.',
    }),
    steps,
    createEl('div', { className: 'qr-meta-row' }, [genBadge, modeBadge]),
  ]);

  return createEl('section', {
    className: 'qr-card',
    attrs: { 'aria-label': 'Pareamento WhatsApp por QR Code' },
  }, [frame, info]);
}
