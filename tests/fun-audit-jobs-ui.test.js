/**
 * Auditoria 2026-12-02 — matcher do dashboard e cobertura do ledger diário.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  describeDailyCoverage,
  dailyFlowExtras,
} from '../fun_dashboard/src/components/economia/coverage.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');

function readRepoFile(relativePath) {
  return fs.readFileSync(path.join(REPO_ROOT, relativePath), 'utf8');
}

// ---------------------------------------------------------------------------
// AR-001 — matcher do middleware cobre /logs e as demais UIs protegidas
// ---------------------------------------------------------------------------

/**
 * Emula o matcher do Next para os padrões usados pelo projeto
 * (`/rota`, `/rota/:path*`). Não é um parser genérico, mas é objetivo:
 * o padrão só é aceito se casar (ou não) o pathname exato.
 */
function matcherEntryToRegex(entry) {
  const parts = String(entry)
    .split('/')
    .filter((part) => part.length > 0);
  if (parts.length === 0) return /^\/$/;
  let rx = '^';
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    const isParam = part.startsWith(':');
    const isWildcard = isParam && part.endsWith('*');
    if (isWildcard) {
      rx += '(?:/.*)?';
    } else if (isParam) {
      rx += '/[^/]+';
    } else {
      rx += `/${part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`;
    }
  }
  return new RegExp(`${rx}$`);
}

function readMiddlewareMatcher() {
  const src = readRepoFile('fun_dashboard/src/middleware.ts');
  const configMatch = src.match(/export const config = \{[\s\S]*?matcher:\s*\[([\s\S]*?)\]/);
  assert.ok(configMatch, 'middleware.ts precisa declarar `export const config = { matcher: [...] }`');
  const entries = configMatch[1]
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('"'))
    .map((line) => {
      const m = line.match(/^"([^"]+)"/);
      return m ? m[1] : null;
    })
    .filter(Boolean);
  assert.ok(entries.length > 0, 'matcher vazio');
  return entries;
}

function matcherCovers(entries, pathname) {
  return entries.some((entry) => matcherEntryToRegex(entry).test(pathname));
}

function collectPageRoutes() {
  const appDir = path.join(REPO_ROOT, 'fun_dashboard/src/app');
  const routes = [];
  const walk = (dir) => {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, item.name);
      if (item.isDirectory()) {
        walk(full);
      } else if (item.name === 'page.tsx') {
        const rel = path.relative(appDir, dir).replace(/\\/g, '/');
        const route = rel ? `/${rel}` : '/';
        routes.push(route);
      }
    }
  };
  walk(appDir);
  return routes;
}

/** Rotas de UI deliberadamente públicas (espelho de `dashboardAuth.ts`). */
const PUBLIC_UI_PREFIXES = ['/bolsa', '/casas', '/carros', '/job', '/jogos'];

function isPublicUiRoute(route) {
  return PUBLIC_UI_PREFIXES.some((prefix) => route === prefix || route.startsWith(`${prefix}/`));
}

test('AR-001: matcher do middleware cobre /logs e subrotas na política de isProtectedPath', () => {
  const entries = readMiddlewareMatcher();

  for (const pathname of ['/logs', '/logs/', '/logs/2026-12-02', '/logs/a/b']) {
    assert.equal(
      matcherCovers(entries, pathname),
      true,
      `matcher precisa entregar ${pathname} ao middleware (hoje: ${JSON.stringify(entries)})`
    );
  }

  // Rotas irmãs com o MESMO defeito (página servida sem auth).
  for (const pathname of ['/economia', '/economia/qualquer', '/desafios', '/changelog']) {
    assert.equal(matcherCovers(entries, pathname), true, `matcher deveria cobrir ${pathname}`);
  }

  // A regra de auth continua num único lugar: `isProtectedPath` (fail-secure).
  const authSrc = readRepoFile('fun_dashboard/src/lib/dashboardAuth.ts');
  assert.equal(
    /['"]\/logs['"]/.test(authSrc),
    false,
    'isProtectedPath não deve ganhar uma exceção nova para /logs (a rota é protegida por padrão)'
  );
  const middlewareSrc = readRepoFile('fun_dashboard/src/middleware.ts');
  assert.equal(
    middlewareSrc.includes('isProtectedPath(pathname)'),
    true,
    'middleware deve delegar a decisão de auth a isProtectedPath'
  );
});

test('AR-001: nenhuma página do dashboard fica fora do matcher (exceto UIs públicas)', () => {
  const entries = readMiddlewareMatcher();
  const routes = collectPageRoutes();
  assert.ok(routes.includes('/logs'), 'sanidade: /logs deve existir em src/app');

  const uncovered = routes
    .filter((route) => !isPublicUiRoute(route))
    // Rotas dinâmicas são validadas pelo prefixo estático (ex: /casas/[token]).
    .map((route) => route.replace(/\/\[[^/]+\]/g, '/exemplo'))
    .filter((route) => !matcherCovers(entries, route));

  assert.deepEqual(
    uncovered,
    [],
    `páginas servidas sem passar pelo middleware: ${uncovered.join(', ')}`
  );
});

// ---------------------------------------------------------------------------
// AR-005 — cobertura do ledger diário na UI (sem inventar dado)
// ---------------------------------------------------------------------------

test('AR-005: descrição da cobertura distingue full/partial/unknown sem inventar data', () => {
  const windowStartAt = Date.UTC(2026, 11, 1, 12, 0, 0);
  const since = windowStartAt + 6 * 60 * 60_000; // ledger começou 6h depois da janela

  const partial = describeDailyCoverage({
    dailyCoverage: 'partial',
    dailyLedgerSince: since,
    windowStartAt,
  });
  assert.equal(partial.coverage, 'partial');
  assert.equal(partial.tone, 'warn');
  assert.equal(partial.sinceAt, since);
  assert.ok(partial.sinceLabel, 'partial com data precisa exibir a data de início');
  assert.match(partial.label, /parcial/i);
  assert.ok(partial.detail.includes(partial.sinceLabel), 'o aviso precisa citar a data real');
  // AR-005 (rev.3): frase inequívoca e SEM descrever corte de outros motivos.
  assert.equal(
    partial.detail,
    `O histórico de lançamentos de /daily cobre apenas parte das últimas 24 horas (primeiro registro em ${partial.sinceLabel}).`
  );
  assert.equal(
    /transfer[êe]ncias|escrow|emiss[õo]es|queimas/i.test(partial.detail),
    false,
    'o aviso não deve descrever corte de outros motivos/fluxos'
  );

  const full = describeDailyCoverage({
    dailyCoverage: 'full',
    dailyLedgerSince: windowStartAt - 60_000,
    windowStartAt,
  });
  assert.equal(full.coverage, 'full');
  assert.equal(full.tone, 'success');

  const unknown = describeDailyCoverage({
    dailyCoverage: 'unknown_historical',
    dailyLedgerSince: null,
    windowStartAt,
  });
  assert.equal(unknown.coverage, 'unknown_historical');
  assert.equal(unknown.tone, 'neutral');
  assert.equal(unknown.sinceAt, null);
  assert.equal(unknown.hasDate, false);
  assert.match(unknown.label, /desconhecida/i);
  assert.equal(
    /\d{2}\/\d{2}\/\d{4}/.test(unknown.detail),
    false,
    'não pode inventar data quando dailyLedgerSince é null'
  );

  // Servidor disse "partial" sem data: não produzir marco fictício.
  const partialNoDate = describeDailyCoverage({ dailyCoverage: 'partial', dailyLedgerSince: null });
  assert.equal(partialNoDate.coverage, 'partial');
  assert.equal(partialNoDate.hasDate, false);
  assert.equal(partialNoDate.sinceAt, null);
  assert.equal(
    partialNoDate.detail,
    'O histórico de lançamentos de /daily cobre apenas parte das últimas 24 horas.'
  );

  // Payload legado (sem `dailyCoverage`): deriva do único dado real disponível.
  assert.equal(
    describeDailyCoverage({ dailyLedgerSince: windowStartAt - 1, windowStartAt }).coverage,
    'full'
  );
  assert.equal(
    describeDailyCoverage({ dailyLedgerSince: since, windowStartAt }).coverage,
    'partial'
  );
  assert.equal(describeDailyCoverage({}).coverage, 'unknown_historical');

  // Extras do fluxo: ausentes => null (não inventar zero).
  assert.deepEqual(dailyFlowExtras({ minted: 10, sunk: 2, net: 8 }), {
    transfers: null,
    escrowLocked: null,
    escrowReleased: null,
    escrowDelta: null,
    dailyTrackedInLedger: null,
  });
  assert.deepEqual(dailyFlowExtras({ transfers: 7, escrowLocked: 9, escrowReleased: 4, escrowDelta: 5, dailyTrackedInLedger: true }), {
    transfers: 7,
    escrowLocked: 9,
    escrowReleased: 4,
    escrowDelta: 5,
    dailyTrackedInLedger: true,
  });
});

test('AR-005: tipos e badge sincronizados com o payload de /api/fun/economy/metrics', () => {
  const typesSrc = readRepoFile('fun_dashboard/src/lib/types.ts');
  for (const field of [
    'dailyLedgerSince',
    'dailyCoverage',
    'windowStartAt',
    'dailyTrackedInLedger',
    'transfers',
    'escrowLocked',
    'escrowReleased',
    'escrowDelta',
  ]) {
    assert.equal(
      typesSrc.includes(field),
      true,
      `EconomyMetrics precisa modelar \`${field}\``
    );
  }
  assert.match(typesSrc, /"full"\s*\|\s*"partial"\s*\|\s*"unknown_historical"/);

  const badgeSrc = readRepoFile('fun_dashboard/src/components/economia/MonetaryHealthBadge.tsx');
  assert.equal(
    badgeSrc.includes('describeDailyCoverage'),
    true,
    'MonetaryHealthBadge deve informar a cobertura via describeDailyCoverage'
  );
  assert.equal(badgeSrc.includes('coverage.label'), true);
  assert.equal(badgeSrc.includes('coverage.detail'), true);
});
