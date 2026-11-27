/**
 * Mercado utilitário, armas, inventário, bazar e assalto.
 */

import { parseAmountFromArgs, resolveUserTarget } from '../../utils/mentions.js';
import { isCanonicalUserJid } from '../../utils/identity.js';
import { nameOf, displayNameOnly } from '../../utils/userLabel.js';
import { fmt } from '../../messages/index.js';
import { tierLabel } from '../../shop/cards.js';
import { announceAchievements, checkAndAnnounce } from '../helpers/announceAchievements.js';
import { checkPurgaAssaultWin } from '../../services/chaosEventService.js';

function arrow(trend) {
  if (trend === 'up') return '↑';
  if (trend === 'down') return '↓';
  return '→';
}

function findInv(list, token) {
  const t = String(token || '').trim().toLowerCase();
  if (!t) return null;
  let hit = list.find((i) => i.id === t);
  if (hit) return hit;
  hit = list.find((i) => i.id.startsWith(t) || i.id.replace(/-/g, '').startsWith(t));
  if (hit) return hit;
  hit = list.find((i) => i.itemId === t && i.condition === 'ok' && !i.listed);
  if (hit) return hit;
  return list.find((i) => i.itemId === t) || null;
}

function formatRetry(ms) {
  const sec = Math.ceil(Math.max(0, ms) / 1000);
  if (sec < 60) return `${sec}s`;
  return `${Math.floor(sec / 60)}m`;
}

export async function handleGalleryCommand({
  scopeKey,
  marketService,
  funConfig,
  reply,
}) {
  if (!marketService) {
    await reply('Mercado indisponível.');
    return { handled: true };
  }
  await reply(marketService.formatGallery(scopeKey, funConfig));
  return { handled: true };
}

export async function handleWeaponsCommand({
  userJid,
  scopeKey,
  marketService,
  funConfig,
  reply,
}) {
  if (!marketService) {
    await reply('Armas indisponíveis.');
    return { handled: true };
  }
  await reply(marketService.formatWeaponsShop(scopeKey, funConfig, userJid));
  return { handled: true };
}

export async function handleInventoryCommand({
  userJid,
  scopeKey,
  marketService,
  funConfig,
  reply,
}) {
  if (!marketService) {
    await reply('Inventário indisponível.');
    return { handled: true };
  }
  const items = marketService.inventoryOf(userJid, scopeKey, funConfig);
  if (!items.length) {
    await reply(
      [
        '🎒 *Inventário vazio*',
        'Mercado: `/mercado` · Armas: `/armas` (sua chave: `/comprar chave_armas`)',
        'Munição: `/adquirir municao` no `/mercado`',
      ].join('\n')
    );
    return { handled: true };
  }

  const ammoTotal = items
    .filter((i) => i.itemId === 'municao' && i.condition === 'ok' && !i.listed)
    .reduce((sum, i) => sum + (i.usesLeft > 0 ? i.usesLeft : 0), 0);
  const gasReady = items.filter(
    (i) => i.itemId === 'gasolina' && i.condition === 'ok' && !i.listed
  ).length;

  const lines = [
    '🎒 *Seu arsenal / mochila*',
    `🔫 Munição pronta: *${ammoTotal}* tiro(s) · ⛽ Gasolina: *${gasReady}*`,
    '',
  ];
  for (const it of items) {
    const col = it.collectible;
    const status =
      it.condition === 'broken'
        ? '💔 quebrado'
        : it.listed
          ? `📌 bazar ${it.listingPrice}c`
          : 'ok';
    const uses =
      it.usesLeft >= 0 ? ` · ${it.usesLeft} usos` : col?.uses === 1 ? ' · consumível' : '';
    lines.push(
      `${col?.emoji || '▪️'} *${col?.name || it.itemId}* (${status}${uses})`,
      `   id \`${it.id.slice(0, 8)}\` · mercado *${it.marketPrice}* ${arrow(it.trend)}`,
      col?.benefit ? `   ${col.benefit}` : null,
      it.condition === 'broken'
        ? `   \`/consertar ${it.id.slice(0, 8)}\` · *${it.repairCost}*c`
        : `   \`/vender ${it.id.slice(0, 8)} <preço>\``,
      ''
    );
  }
  const arsenal = marketService.factionArsenal?.(scopeKey) || [];
  if (arsenal.length) {
    lines.push('*Arsenal das panelinhas* (troféus)');
    for (const f of arsenal.slice(0, 5)) {
      lines.push(`${f.emoji || '🏴‍☠️'} ${f.name}: ${f.pieces} arma(s) · poder ${f.score}`);
    }
  }
  await reply(lines.filter((l) => l != null).join('\n'));
  return { handled: true };
}

export async function handleBazaarCommand({
  userJid,
  scopeKey,
  marketService,
  cardService = null,
  achievementService = null,
  funConfig = {},
  getContactDisplayName,
  reply,
  args = [],
}) {
  if (!marketService && !cardService) {
    await reply('Bazar indisponível.');
    return { handled: true };
  }

  const sub = String(args[0] || '').trim().toLowerCase();
  if (sub === 'comprar' || sub === 'buy') {
    const listingId = String(args[1] || '').trim();
    if (!listingId) {
      await reply('Uso: `/bazar comprar <id>`');
      return { handled: true };
    }

    // tenta carta primeiro (anúncios de fun_card_listings)
    if (cardService) {
      const cardListings = cardService.listOpenCardListings(scopeKey);
      const cardHit =
        cardListings.find((l) => l.id === listingId) ||
        cardListings.find((l) => l.id.startsWith(listingId));
      if (cardHit) {
        const result = cardService.buyFromBazaar({
          userJid,
          scopeKey,
          listingId: cardHit.id,
        });
        if (!result.ok) {
          if (result.reason === 'insufficient-funds') {
            await reply(
              fmt.insufficientBalance({ required: result.price, current: result.coins })
            );
            return { handled: true };
          }
          if (result.reason === 'self-buy') {
            await reply('Não compra o próprio anúncio. `/cartas cancelar <id>`');
            return { handled: true };
          }
          await reply('Compra da carta falhou.');
          return { handled: true };
        }
        await reply(
          [
            '🛍️ *Carta comprada no bazar*',
            `🃏 *${result.card?.displayName || result.card?.cardName}* ${tierLabel(result.card?.tier)} · *${result.price}*c`,
            `de ${nameOf(getContactDisplayName, result.sellerJid)} · saldo *${result.coins}*`,
          ].join('\n')
        );
        if (achievementService) {
          await checkAndAnnounce({
            achievementService,
            userJid,
            scopeKey,
            event: 'bazaar_trade',
            ctx: {
              price: result.price,
              sellerJid: result.sellerJid,
              buyerJid: userJid,
              tier: result.card?.tier,
            },
            funConfig,
            getContactDisplayName,
            reply,
          });
          if (result.sellerJid) {
            await checkAndAnnounce({
              achievementService,
              userJid: result.sellerJid,
              scopeKey,
              event: 'bazaar_trade',
              ctx: {
                price: result.price,
                sellerJid: result.sellerJid,
                buyerJid: userJid,
                recheckCoins: true,
              },
              funConfig,
              getContactDisplayName,
              reply,
            });
          }
        }
        return { handled: true, result };
      }
    }

    if (!marketService) {
      await reply('Anúncio não encontrado.');
      return { handled: true };
    }
    const open = marketService.listOpenListings(scopeKey);
    const listing =
      open.find((l) => l.id === listingId) ||
      open.find((l) => l.id.startsWith(listingId));
    if (!listing) {
      await reply('Anúncio não encontrado.');
      return { handled: true };
    }
    const result = marketService.buyFromBazaar({
      userJid,
      scopeKey,
      listingId: listing.id,
    });
    if (!result.ok) {
      if (result.reason === 'insufficient-funds') {
        await reply(fmt.insufficientBalance({ required: result.price, current: result.coins }));
        return { handled: true };
      }
      if (result.reason === 'self-buy') {
        await reply('Não compra o próprio anúncio. `/vender cancelar <id>`');
        return { handled: true };
      }
      await reply('Compra no bazar falhou.');
      return { handled: true };
    }
    await reply(
      [
        '🛍️ *Comprou no bazar*',
        `${result.collectible?.emoji || ''} *${result.collectible?.name}* por *${result.price}*`,
        `de ${nameOf(getContactDisplayName, result.sellerJid)} · saldo *${result.coins}*`,
      ].join('\n')
    );
    if (achievementService) {
      await checkAndAnnounce({
        achievementService,
        userJid,
        scopeKey,
        event: 'bazaar_trade',
        ctx: {
          price: result.price,
          sellerJid: result.sellerJid,
          buyerJid: userJid,
        },
        funConfig,
        getContactDisplayName,
        reply,
      });
      if (result.sellerJid) {
        await checkAndAnnounce({
          achievementService,
          userJid: result.sellerJid,
          scopeKey,
          event: 'bazaar_trade',
          ctx: {
            price: result.price,
            sellerJid: result.sellerJid,
            buyerJid: userJid,
            recheckCoins: true,
          },
          funConfig,
          getContactDisplayName,
          reply,
        });
      }
    }
    return { handled: true, result };
  }

  const itemListings = marketService?.listOpenListings?.(scopeKey) || [];
  const cardListings = cardService?.listOpenCardListings?.(scopeKey) || [];

  if (!itemListings.length && !cardListings.length) {
    await reply(
      [
        '🏪 *Bazar de jogadores*',
        'Nada à venda.',
        'Itens: `/vender <id> <preço>` (ids em `/inventario`)',
        'Cartas: `/cartas vender <id> <preço>`',
        '_Aqui o dono da gasolina dita o preço pra quem tem carro sem combustível._',
      ].join('\n')
    );
    return { handled: true };
  }

  const lines = [
    '🏪 *Bazar de jogadores*',
    '_Não é a /loja de buffs nem o estoque do bot._',
    '',
  ];
  for (const l of itemListings) {
    const col = marketService.getCollectible(l.itemId);
    lines.push(
      `${col?.emoji || '▪️'} *${col?.name || l.itemId}* — *${l.price}*c`,
      `   ${nameOf(getContactDisplayName, l.sellerJid)} · \`${l.id.slice(0, 8)}\``,
      `   \`/bazar comprar ${l.id.slice(0, 8)}\``,
      ''
    );
  }
  if (cardListings.length) {
    lines.push('*Cartas*');
    for (const l of cardListings) {
      const c = l.card;
      lines.push(
        `🃏 *${c?.displayName || c?.cardName || 'Carta'}* ${tierLabel(c?.tier)} — *${l.price}*c`,
        `   ${nameOf(getContactDisplayName, l.sellerJid)} · \`${l.id.slice(0, 8)}\``,
        `   \`/bazar comprar ${l.id.slice(0, 8)}\``,
        ''
      );
    }
  }
  await reply(lines.join('\n'));
  return { handled: true };
}

export async function handleSellItemCommand({
  userJid,
  scopeKey,
  marketService,
  funConfig,
  reply,
  args = [],
}) {
  if (!marketService) {
    await reply('Venda indisponível.');
    return { handled: true };
  }

  const head = String(args[0] || '').trim().toLowerCase();
  if (head === 'cancelar' || head === 'cancel') {
    const token = String(args[1] || '').trim();
    const open = marketService
      .listOpenListings(scopeKey)
      .filter((l) => l.sellerJid === userJid);
    const listing =
      open.find((l) => l.id === token) || open.find((l) => l.id.startsWith(token));
    if (!listing) {
      await reply('Anúncio não encontrado.');
      return { handled: true };
    }
    marketService.cancelListing({ userJid, scopeKey, listingId: listing.id });
    await reply('Anúncio cancelado.');
    return { handled: true };
  }

  const invToken = String(args[0] || '').trim();
  const price = parseAmountFromArgs(args.slice(1));
  if (!invToken || !price) {
    await reply(
      [
        'Uso: `/vender <id> <preço>`',
        'Ex.: quem tem *gasolina* pode cobrar caro de quem tem *carro*.',
        '`/inventario` lista ids · `/vender cancelar <id>`',
      ].join('\n')
    );
    return { handled: true };
  }

  const bag = marketService.inventoryOf(userJid, scopeKey, funConfig);
  const inv = findInv(bag, invToken);
  if (!inv) {
    await reply('Item não encontrado. `/inventario`');
    return { handled: true };
  }

  const result = marketService.listOnBazaar({
    userJid,
    scopeKey,
    inventoryId: inv.id,
    price,
  });
  if (!result.ok) {
    if (result.reason === 'broken') {
      await reply('Quebrado não vende. `/consertar`');
      return { handled: true };
    }
    if (result.reason === 'already-listed') {
      await reply('Já está no bazar.');
      return { handled: true };
    }
    await reply('Não listou.');
    return { handled: true };
  }

  await reply(
    [
      '📌 *No bazar*',
      `${result.collectible?.emoji || ''} *${result.collectible?.name}* · *${price}*c`,
      `id \`${result.listing.id.slice(0, 8)}\``,
    ].join('\n')
  );
  return { handled: true, result };
}

export async function handleBuyCollectibleCommand({
  userJid,
  scopeKey,
  marketService,
  funConfig,
  reply,
  args = [],
}) {
  if (!marketService) {
    await reply('Loja indisponível.');
    return { handled: true };
  }
  const itemId = String(args[0] || '').trim();
  if (!itemId) {
    await reply('Uso: `/adquirir gasolina` ou `/adquirir pistola`');
    return { handled: true };
  }

  const col = marketService.getCollectible(itemId);
  const shop = col?.weaponShop ? 'weapons' : 'utility';

  const result = marketService.buyFromShop({
    userJid,
    scopeKey,
    itemId,
    funConfig,
    shop,
  });

  if (!result.ok) {
    if (result.reason === 'unknown-item') {
      await reply('Item desconhecido. `/mercado` ou `/armas`.');
      return { handled: true };
    }
    if (result.reason === 'no-license') {
      await reply(
        [
          'Armas trancadas *pra você*.',
          'A chave é *individual* — quem compra não libera o grupo.',
          'Compre a sua: `/comprar chave_armas` na `/loja`.',
        ].join('\n')
      );
      return { handled: true };
    }
    if (result.reason === 'out-of-stock') {
      await reply('Esgotado neste grupo. Espere reposição ou compre no `/bazar`.');
      return { handled: true };
    }
    if (result.reason === 'insufficient-funds') {
      await reply(fmt.insufficientBalance({ required: result.price, current: result.coins }));
      return { handled: true };
    }
    if (result.reason === 'wrong-shop') {
      await reply(
        col?.weaponShop
          ? 'Isso é arma — use `/armas` (com chave) e `/adquirir`.'
          : 'Isso é do mercado de rua — `/mercado`.'
      );
      return { handled: true };
    }
    await reply('Compra falhou.');
    return { handled: true };
  }

  const bag = marketService.inventoryOf(userJid, scopeKey, funConfig);
  const ammoReady = bag
    .filter((i) => i.itemId === 'municao' && i.condition === 'ok' && !i.listed)
    .reduce((sum, i) => sum + (i.usesLeft > 0 ? i.usesLeft : 0), 0);
  const needsAmmo = result.item.requires === 'municao';

  await reply(
    [
      '✅ *Comprou*',
      `${result.item.emoji} *${result.item.name}* — *${result.price}*c ${arrow(result.trend)}`,
      `Estoque do grupo: *${result.stockLeft}* · id \`${result.inventory.id.slice(0, 8)}\``,
      needsAmmo
        ? `_Sua munição agora: *${ammoReady}* tiro(s)_ · veja em \`/inventario\` · compre: \`/adquirir municao\``
        : result.item.requires
          ? `_Lembre: precisa de *${result.item.requires}* · \`/inventario\``
          : null,
      result.item.id === 'municao'
        ? `_Munição pronta: *${ammoReady}* tiro(s)_ · \`/inventario\``
        : null,
      `Saldo *${result.coins}* · ${result.item.benefit}`,
    ]
      .filter(Boolean)
      .join('\n')
  );
  return { handled: true, result };
}

export async function handleRepairItemCommand({
  userJid,
  scopeKey,
  marketService,
  funConfig,
  reply,
  args = [],
}) {
  if (!marketService) {
    await reply('Conserto indisponível.');
    return { handled: true };
  }
  const token = String(args[0] || '').trim();
  if (!token) {
    await reply('Uso: `/consertar <id>`');
    return { handled: true };
  }
  const bag = marketService.inventoryOf(userJid, scopeKey, funConfig);
  const inv = findInv(bag, token);
  if (!inv) {
    await reply('Item não encontrado.');
    return { handled: true };
  }
  const result = marketService.repairItem({
    userJid,
    scopeKey,
    inventoryId: inv.id,
    funConfig,
  });
  if (!result.ok) {
    if (result.reason === 'not-broken') {
      await reply('Não está quebrado.');
      return { handled: true };
    }
    if (result.reason === 'insufficient-funds') {
      await reply(fmt.insufficientBalance({ required: result.price, current: result.coins }));
      return { handled: true };
    }
    await reply(fmt.genericError({ command: 'consertar' }));
    return { handled: true };
  }
  await reply(
    `🔧 *${result.collectible?.name}* consertado por *${result.cost}*c · saldo *${result.coins}*`
  );
  return { handled: true, result };
}

/** Roteiro besteirol longo (não frase curta). */
async function assaultFlavor(flavorService, scenario, vars) {
  try {
    if (typeof flavorService?.assaultStory === 'function') {
      return await flavorService.assaultStory(scenario, vars);
    }
    if (typeof flavorService?.line === 'function') {
      return await flavorService.line(scenario, vars);
    }
    if (typeof flavorService?.italicLine === 'function') {
      return await flavorService.italicLine(scenario, vars);
    }
  } catch {
    return null;
  }
  return null;
}

function assaultScenario(result) {
  const ok = Boolean(result?.success);
  if (result?.mode === 'bank') return ok ? 'assault_bank_win' : 'assault_bank_fail';
  if (result?.mode === 'shop') return ok ? 'assault_shop_win' : 'assault_shop_fail';
  return ok ? 'assault_player_win' : 'assault_player_fail';
}

function resolveTop1AssaultMeta({ rankService, repository, scopeKey, targetJid }) {
  let targetIsTop1Coins = false;
  let scopeUsersCount = 0;
  try {
    const top =
      rankService?.getCoinsLeaderboard?.(scopeKey, 1) ||
      repository?.getCoinsLeaderboard?.(scopeKey, 1) ||
      [];
    const top1Jid = top[0]?.userJid || '';
    targetIsTop1Coins = Boolean(top1Jid && top1Jid === targetJid);
    scopeUsersCount = Number(repository?.countUsersInScope?.(scopeKey)) || 0;
  } catch {
    targetIsTop1Coins = false;
    scopeUsersCount = 0;
  }
  return { targetIsTop1Coins, scopeUsersCount };
}

export async function handleAssaultCommand({
  userJid,
  scopeKey,
  marketService,
  rankService = null,
  repository = null,
  funConfig,
  getContactDisplayName,
  listContacts,
  reply,
  flavorService,
  groupMemoryService = null,
  profileService = null,
  achievementService = null,
  newsService = null,
  args = [],
  mentionedJids = [],
  quotedParticipant = '',
  sock,
  identityMap,
  chaosEventService,
  bountyService = null,
  bondService = null,
  msgTimeMs,
}) {
  // Purga ativa: rota alternativa sem arma/heat
  if (chaosEventService?.isEventActive?.(scopeKey)) {
    const contacts = typeof listContacts === 'function' ? listContacts() : [];
    const resolved = await resolveUserTarget({
      args, mentionedJids, quotedParticipant,
      excludeJid: userJid, identityMap, sock,
      groupJid: scopeKey, contacts,
    });
    const target = resolved?.jid;
    if (!target || !isCanonicalUserJid(target)) {
      await reply('Marque quem quer assaltar: `/crime @alvo quantia`');
      return { handled: true };
    }
    // Não pode assaltar o próprio bot
    const botJid = sock?.user?.id?.split(':')[0] || null;
    if (botJid && botJid === target) {
      await reply('Não pode assaltar o bot.');
      return { handled: true };
    }
    const amount = parseAmountFromArgs(args) || 50;

    // Processamento do bot (Date.now): o desafio só existe quando respondemos.
    // msgTimeMs NÃO entra aqui — se Baileys atrasar o /crime, o alvo ainda ganha os N s cheios.
    // A defesa (resposta numérica) sim usa msgTimeMs no pipeline.
    const crimeNow = Date.now();
    const prePurgaTop1 = resolveTop1AssaultMeta({
      rankService,
      repository,
      scopeKey,
      targetJid: target,
    });
    let result;
    try {
      result = chaosEventService.doCrimeAssault({
        attackerJid: userJid, targetJid: target,
        scopeKey, amount, funConfig, now: crimeNow,
      });
    } catch {
      await reply('Falha ao processar o crime. Tente de novo em instantes.');
      return { handled: true };
    }

    const announceOpportunisticPurga = async () => {
      if (!achievementService || !result?.expiredAttackerJid) return;
      try {
        const exp = result.expiredResolution;
        const expUnlocked = Array.isArray(result.expiredUnlockedAchievements)
          ? result.expiredUnlockedAchievements
          : exp &&
              exp.unlockedAchievements === undefined &&
              !exp.error &&
              Number(exp.stolen) > 0
            ? checkPurgaAssaultWin({
                achievementService,
                attackerJid: result.expiredAttackerJid,
                scopeKey: exp.scopeKey || scopeKey,
                stolen: exp.stolen,
                targetIsTop1Coins: Boolean(exp.targetIsTop1Coins),
                scopeUsersCount: Number(exp.scopeUsersCount) || 0,
                coins: exp.attackerCoins,
                funConfig,
                now: crimeNow,
              })
            : [];
        if (expUnlocked.length) {
          await announceAchievements({
            achievementService,
            unlocked: expUnlocked,
            userJid: result.expiredAttackerJid,
            getContactDisplayName,
            reply,
            funConfig,
          });
        }
      } catch {
        /* ignore hooks */
      }
    };

    if (!result?.ok) {
      if (result?.reason === 'invalid-target') {
        await reply('Alvo inválido.');
      } else if (result?.reason === 'inactive-target') {
        await reply(
          'Este jogador está inativo. Só é possível atacar quem mandou mensagem nos *últimos 3 minutos*.'
        );
      } else if (result?.reason === 'victim-silent-after-rob') {
        await reply(
          '🔇 Esse alvo *já foi roubado* e ainda não falou no chat. Espere ele mandar uma mensagem.'
        );
        await announceOpportunisticPurga();
      } else if (result?.reason === 'cooldown') {
        const sec = Math.max(1, Math.ceil((result.remainingMs || 0) / 1000));
        await reply(`⏳ Aguarde *${sec}s* para assaltar de novo.`);
      } else if (result?.reason === 'target-busy') {
        await reply('🛡️ Esse alvo já está se defendendo de outro crime. Espere a conta acabar.');
      } else if (result?.reason === 'event-inactive') {
        await reply('A PURGA não está ativa agora.');
      } else {
        await reply(`Assalto falhou: ${result?.reason || 'erro'}`);
      }
      return { handled: true };
    }

    const tName = nameOf(getContactDisplayName, target);
    if (result.success === 'pending') {
      const timeoutSec = Math.round((result.challenge?.defenseTimeoutMs || 8000) / 1000);
      await reply(
        `🔪 *Tentativa de crime contra ${tName}*\n\n` +
        `🧮 Defenda-se! Resolva: *${result.challenge.expression}*\n` +
        `⏱️ Você tem ${timeoutSec}s para digitar o número.`
      );
      await announceOpportunisticPurga();
      return { handled: true };
    }

    const loadout = result.fists
      ? '👊 punhos'
      : result.weapon
        ? `${result.weapon.emoji || '🔫'} ${result.weapon.name || result.weapon.id}`
        : '👊 punhos';

    if (!result.success) {
      await reply(
        `🔪 *Crime falhou contra ${tName}* (chance ~${Math.round((result.chance || 0) * 100)}%)\n` +
        `Arma: ${loadout}\n` +
        `💨 O alvo escapou.\n` +
        `Saldo: *${result.coins}*`
      );
      await announceOpportunisticPurga();
      if (achievementService) {
        await checkAndAnnounce({
          achievementService,
          userJid,
          scopeKey,
          event: 'assault_fail',
          ctx: { wantedLevel: 0, waivedByLawyer: false },
          funConfig,
          getContactDisplayName,
          reply,
        });
      }
      return { handled: true };
    }

    await reply(
      `💀 *Crime bem-sucedido contra ${tName}*\n` +
      `Arma: ${loadout}\n` +
      `💰 Levou *${result.stolen}* coins` +
      (result.stolenFromDebt > 0 ? ` (${result.stolenFromDebt} em dívida)` : '') +
      `\nSaldo: *${result.coins}*`
    );
    await announceOpportunisticPurga();
    if (achievementService) {
      try {
        const unlocked = Array.isArray(result.unlockedAchievements)
          ? result.unlockedAchievements
          : result.unlockedAchievements === undefined &&
              !result.error &&
              Number(result.stolen) > 0
            ? checkPurgaAssaultWin({
                achievementService,
                attackerJid: userJid,
                scopeKey,
                stolen: result.stolen,
                targetIsTop1Coins:
                  result.targetIsTop1Coins != null
                    ? Boolean(result.targetIsTop1Coins)
                    : prePurgaTop1.targetIsTop1Coins,
                scopeUsersCount:
                  result.scopeUsersCount != null
                    ? Number(result.scopeUsersCount) || 0
                    : prePurgaTop1.scopeUsersCount,
                coins: result.coins,
                funConfig,
                now: crimeNow,
              })
            : [];
        if (unlocked.length) {
          await announceAchievements({
            achievementService,
            unlocked,
            userJid,
            getContactDisplayName,
            reply,
            funConfig,
          });
        }
      } catch {
        /* ignore hooks */
      }
    }
    return { handled: true };
  }

  if (!marketService?.assault) {
    await reply('Assalto indisponível.');
    return { handled: true };
  }

  const first = String(args[0] || '').trim();
  const heist =
    typeof marketService.resolveHeistTarget === 'function'
      ? marketService.resolveHeistTarget(first)
      : null;

  // sem args (ou “help” / “ev”): help + tabela de EV
  if (
    !first ||
    ['help', 'ajuda', 'ev', 'info', 'tabela'].includes(first.toLowerCase())
  ) {
    const text =
      typeof marketService.formatAssaultHelp === 'function'
        ? marketService.formatAssaultHelp(scopeKey, funConfig, userJid)
        : 'Uso: `/assaltar banco` · `/assaltar lojinha` · `/assaltar @pessoa`';
    await reply(text);
    return { handled: true };
  }

  let result;
  let pvpName = '';
  let pvpTargetJid = '';
  let prePvpTop1 = null;

  // Extrai token de arma (opcional): último arg que referencia uma arma do catálogo.
  // Ex: `/assaltar banco faca` · `/assaltar @alvo pistola` · `/assaltar 5511... rifle`
  const isWeapon = typeof marketService.isWeaponToken === 'function'
    ? (t) => marketService.isWeaponToken(t)
    : () => false;
  function extractWeaponToken(argList) {
    const mentioned = new Set(
      (mentionedJids || []).map((m) => String(m || '').trim()).filter(Boolean)
    );
    for (const raw of argList) {
      const t = String(raw || '').trim();
      if (!t) continue;
      const cleaned = t.replace(/^@/, '');
      if (mentioned.has(t) || mentioned.has(cleaned)) continue;
      if (/^\d{8,15}$/.test(cleaned)) continue;
      if (cleaned.includes('@s.whatsapp.net') || cleaned.includes('@lid')) continue;
      if (isWeapon(cleaned)) return cleaned;
    }
    return '';
  }

  if (heist) {
    const weaponToken = extractWeaponToken(args.slice(1));
    result = marketService.assault({
      attackerJid: userJid,
      heistToken: first,
      scopeKey,
      funConfig,
      weaponToken,
    });
  } else {
    const contacts = typeof listContacts === 'function' ? listContacts() : [];
    const resolved = await resolveUserTarget({
      args,
      mentionedJids,
      quotedParticipant,
      excludeJid: userJid,
      identityMap,
      sock,
      groupJid: scopeKey,
      contacts,
    });
    const target = resolved?.jid;
    if (!target || !isCanonicalUserJid(target)) {
      await reply(
        typeof marketService.formatAssaultHelp === 'function'
          ? marketService.formatAssaultHelp(scopeKey, funConfig, userJid)
          : 'Uso: `/assaltar banco` · `/assaltar lojinha` · `/assaltar @pessoa`'
      );
      return { handled: true };
    }
    pvpTargetJid = target;
    pvpName = nameOf(getContactDisplayName, target);
    prePvpTop1 = resolveTop1AssaultMeta({
      rankService,
      repository,
      scopeKey,
      targetJid: target,
    });
    const weaponToken = extractWeaponToken(args);
    result = marketService.assault({
      attackerJid: userJid,
      targetJid: target,
      scopeKey,
      funConfig,
      weaponToken,
    });
  }

  if (!result.ok) {
    if (result.reason === 'no-weapon') {
      await reply('Sem arma pronta. `/armas` (com chave) ou `/bazar`.');
      return { handled: true };
    }
    if (result.reason === 'unknown-weapon') {
      await reply(
        'Arma *desconhecida*. Use `/armas` para ver as opções (faca, pistola, rifle, bazuca, drone_kamikaze, ogiva_nuclear).'
      );
      return { handled: true };
    }
    if (result.reason === 'weapon-not-owned') {
      await reply(
        'Você *não tem* essa arma pronta no inventário. `/armas` para ver o que pode usar.'
      );
      return { handled: true };
    }
    if (result.reason === 'no-ammo') {
      const need = result.need || 'munição';
      await reply(`Arma sem insumo (*${need}*). Compre no \`/mercado\` (\`/adquirir ${need}\`) ou no \`/bazar\`.`);
      return { handled: true };
    }
    if (result.reason === 'nuclear-embargo') {
      await reply('☢️ *Ataque Nuclear Embargado!* A ONU e a Vigilância Sanitária embargaram o ataque: proibido usar ogiva nuclear contra quem almoça pastel de vento ou tem patrimônio menor que 15.000c.');
      return { handled: true };
    }
    if (result.reason === 'no-lockpick') {
      await reply('Sem *lockpick* pra arrombar o cofre. Compre no `/mercado` (`/adquirir lockpick`) — 50c cada, 1 uso.');
      return { handled: true };
    }
    if (result.reason === 'target-poor') {
      await reply(
        'Alvo sem grana o bastante. Prefira `/assaltar banco` ou `/assaltar lojinha` pra farmar.'
      );
      return { handled: true };
    }
    if (result.reason === 'cooldown') {
      await reply(fmt.cooldown('assaltar', result.retryInMs));
      return { handled: true };
    }
    await reply(fmt.genericError({ command: 'assaltar' }));
    return { handled: true };
  }

  const chancePct = Math.round((result.chance || 0) * 100);
  const isNpc = result.mode === 'bank' || result.mode === 'shop';
  const heistLabel =
    result.heistLabel || (result.mode === 'bank' ? 'Banco central' : 'Lojinha da esquina');
  // Roteiro LLM precisa de NOME legível (não @JID) — senão inventa "Marlison"
  const targetJid = result.targetJid || pvpTargetJid;
  const attackerStoryName = displayNameOnly(getContactDisplayName, userJid);
  const targetStoryName = isNpc
    ? heistLabel
    : (pvpName || displayNameOnly(getContactDisplayName, targetJid || ''));
  const weaponLabel = [result.weapon?.emoji, result.weapon?.name].filter(Boolean).join(' ').trim();

  let attackerVehicle = '';
  let attackerInventorySummary = '';
  try {
    const bag = marketService?.inventoryOf?.(userJid, scopeKey, funConfig) || [];
    const vItem = bag.find((i) => i.collectible?.category === 'veiculo' && i.condition === 'ok');
    if (vItem) {
      attackerVehicle = [vItem.collectible?.emoji, vItem.collectible?.name || vItem.itemId].filter(Boolean).join(' ');
    }
    const tools = bag
      .filter((i) => i.condition === 'ok' && !i.listed && ['arma', 'utilidade', 'veiculo', 'defesa'].includes(i.collectible?.category))
      .map((i) => i.collectible?.name || i.itemId)
      .slice(0, 5);
    attackerInventorySummary = tools.join(', ');
  } catch {
    attackerVehicle = '';
    attackerInventorySummary = '';
  }

  const inventoryDetails = [
    result.weapon?.name ? `arma usada: ${result.weapon.name}` : '',
    attackerVehicle ? `veículo: ${attackerVehicle}` : '',
    attackerInventorySummary ? `itens no bolso: ${attackerInventorySummary}` : '',
    result.weapon?.requires === 'municao' ? 'munição usada: sim' : '',
    result.mode === 'bank' ? 'lockpick usado: sim' : '',
    result.usedGas ? 'veículo usado: sim; gasolina usada: sim' : '',
  ].filter(Boolean).join(' · ');
  let groupLore = '';
  try {
    groupLore = groupMemoryService?.buildLoreContext?.(scopeKey, {
      userJids: [userJid, targetJid].filter(Boolean),
      limit: Infinity,
      funConfig,
    }) || '';
    const identityBlock = profileService?.buildIdentityBlock?.(
      scopeKey,
      [userJid, targetJid].filter(Boolean),
      funConfig
    ) || '';
    if (identityBlock) groupLore = groupLore ? `${groupLore}\n${identityBlock}` : identityBlock;
  } catch {
    groupLore = '';
  }
  const story = await assaultFlavor(flavorService, assaultScenario(result), {
    attacker: attackerStoryName,
    target: targetStoryName,
    weapon: weaponLabel || result.weapon?.id || '',
    vehicle: attackerVehicle,
    inventory: attackerInventorySummary,
    mode: result.mode || 'player',
    success: result.success ? 'sim' : 'nao',
    gas: result.usedGas ? 'sim' : 'nao',
    inventoryDetails,
    groupLore,
    scopeKey,
  });

  const wantedStars =
    result.wantedLevel > 0
      ? `Wanted ${'⭐'.repeat(Math.min(5, result.wantedLevel))}`
      : null;
  const immuneNote = result.immune
    ? `🕶️ Imunidade ativa${result.immunityUsesLeft != null ? ` (${result.immunityUsesLeft} usos)` : ''}`
    : null;

  const header = result.interceptedByCupula
    ? '🛡️ *OGIVA NUCLEAR ABATIDA PELA CÚPULA DE FERRO!*'
    : result.deflectedByCupula
      ? '🛡️ *DISPARO DA BAZUCA DEFLETIDO!*'
      : result.isNuclear
        ? '☢️ *COGUMELO NUCLEAR NO GRUPO!*'
        : result.policeBust
          ? '🚔 *Polícia interceptou*'
          : !result.success
            ? isNpc
              ? '🚨 *Heist falhou*'
              : '🚨 *Assalto falhou*'
            : result.mode === 'bank'
              ? '🏦 *Banco arrombado*'
              : result.mode === 'shop'
                ? '🏪 *Lojinha arrombada*'
                : '💀 *Assalto em player*';

  const stats = result.interceptedByCupula
    ? [
        `A Cúpula de Ferro de *${pvpName}* detectou a ogiva nuclear nos radares e abateu o míssil no ar!`,
        `A ogiva de 35.000c virou fumaça e a cúpula do alvo gastou 1 uso.`,
        `O negócio de *${pvpName}* saiu 100% ileso!`,
        `Seu saldo: *${result.coins}* · alvo: *${result.targetCoins}*`,
      ]
    : result.deflectedByCupula
      ? [
          `A Cúpula de Ferro de *${pvpName}* interceptou o foguete da Bazuca antes de atingir as paredes!`,
          `Seu saldo: *${result.coins}* · alvo: *${result.targetCoins}*`,
        ]
      : result.policeBust
        ? [
            `A polícia te pegou em *${isNpc ? heistLabel : pvpName}*.`,
            result.lawyerSaved ? '⚖️ *Doutor Habeas Corpus VIP:* Seu advogado achou uma brecha processual e anulou 100% da multa!' : (result.fine > 0 ? `Multa policial: *${result.fine}*c` : null),
            result.heat != null ? `Heat: *${result.heat}*` : null,
            wantedStars,
            result.suspicion != null
              ? `Suspicion: ~*${Math.round(result.suspicion * 100)}%*`
              : null,
            `Saldo: *${result.coins}*`,
          ]
        : !result.success
          ? [
              `Alvo: *${isNpc ? heistLabel : pvpName}* · chance ~*${chancePct}%*`,
              `Arma: ${result.weapon?.emoji || ''} ${result.weapon?.name || '?'}`,
              result.usedGas ? 'Usou gasolina na fuga (mesmo assim deu ruim).' : null,
              result.fine > 0
                ? `Multa: *${result.fine}*c de prejuízo (${Math.round((result.finePct ?? 0.05) * 100)}% do bolso).`
                : null,
              immuneNote,
              wantedStars,
              `Saldo: *${result.coins}*`,
            ]
          : isNpc
            ? [
                `Levou *${result.stolen}* coins de *${heistLabel}*`,
                `Chance ~*${chancePct}%* · ${result.weapon?.emoji || ''} ${result.weapon?.name}`,
                result.usedGas ? 'Fuga com combustível ajudou.' : null,
                result.heat >= 3 ? '🚔 A cidade tá quente — a polícia já desconfia de você.' : null,
                wantedStars,
                immuneNote,
                result.effectiveDecay < 1
                  ? `💸 O loot rendeu menos que o esperado — os cofres tão vazios de tanto assalto hoje (${Math.round(result.effectiveDecay * 100)}% do normal).`
                  : null,
                `Saldo: *${result.coins}*`,
              ]
            : [
                result.isNuclear ? '💣 *DETONAÇÃO NUCLEAR CONFIRMADA:* 100% de precisão atômica!' : null,
                `Tirou *${result.stolen}* coins de *${pvpName}*`,
                result.stolenBuffer > 0
                  ? `· Caixa do negócio (*${result.propertyName || 'propriedade'}*): *${result.stolenBuffer}*c${result.propertyDamage ? ` · dano ${result.propertyDamage}` : ''}`
                  : null,
                result.isNuclear ? `· Estrutura de *${result.propertyName || 'Negócio'}* foi para 0% (destruição total, conserto caro)!` : null,
                result.insurancePayout > 0 ? `📑 *Seguro Acionado:* A seguradora devolveu *${result.insurancePayout}*c do caixa para ${pvpName}!` : null,
                result.stolenWallet > 0 ? `· Bolso: *${result.stolenWallet}*c` : null,
                `Chance ~*${chancePct}%* · ${result.weapon?.emoji || ''} ${result.weapon?.name}`,
                result.usedGas ? 'Fuga com combustível ajudou.' : null,
                wantedStars,
                immuneNote,
                `Seu saldo: *${result.coins}* · alvo: *${result.targetCoins}*`,
                '_Quer grana de verdade?_ `/assaltar banco`',
              ];

  await reply(
    [header, '', story || null, story ? '────────' : null, ...stats]
      .filter((l) => l != null && l !== false)
      .join('\n')
  );

  // hooks: conquistas + jornal + recompensas + vínculos
  try {
    if (result.success) {
      const unlocked = [];
      let claim = null;
      if (!isNpc && targetJid) {
        if (bondService?.recordAction) {
          const bondRes = bondService.recordAction({
            scopeKey,
            actorJid: userJid,
            targetJid,
            action: 'assault',
          });
          const archetypeKey = bondRes?.archetype?.key || bondRes?.bond?.archetype || '';
          if (archetypeKey === 'archnemesis' && achievementService) {
            unlocked.push(
              ...(achievementService.check(
                userJid,
                scopeKey,
                'bond_archetype',
                { archetypeKey },
                funConfig
              ) || [])
            );
            if (targetJid !== userJid) {
              await checkAndAnnounce({
                achievementService,
                userJid: targetJid,
                scopeKey,
                event: 'bond_archetype',
                ctx: { archetypeKey },
                funConfig,
                getContactDisplayName,
                reply,
              });
            }
          }
        }
        if (bountyService?.claimOnAssault) {
          claim = bountyService.claimOnAssault({
            scopeKey,
            hunterJid: userJid,
            targetJid,
            stolenCoins: result.stolen || 0,
          });
          if (claim?.claimed) {
            await reply(`🎯 *CONTRATO DE CAÇA RESGATADO!* Recompensa de *+${claim.rewardAmount}* coins embolsada pela captura do procurado!`);
            if (achievementService) {
              unlocked.push(
                ...(achievementService.check(
                  userJid,
                  scopeKey,
                  'bounty_claimed',
                  { claimed: true },
                  funConfig
                ) || [])
              );
            }
          }
        }
      }
      if (achievementService) {
        const topMeta =
          !isNpc && Number(result.stolen) >= 20 && targetJid
            ? (prePvpTop1 || resolveTop1AssaultMeta({ rankService, repository, scopeKey, targetJid }))
            : { targetIsTop1Coins: false, scopeUsersCount: 0 };
        const effectiveCoins =
          claim?.claimed && result.coins != null
            ? Number(result.coins) + (Number(claim.rewardAmount) || 0)
            : result.coins;
        unlocked.push(
          ...(achievementService.check(
            userJid,
            scopeKey,
            'assault_win',
            {
              wantedLevel: result.wantedLevel,
              isNuclear: Boolean(result.isNuclear),
              mode: result.mode,
              isNpc,
              stolen: result.stolen,
              targetIsTop1Coins: topMeta.targetIsTop1Coins,
              scopeUsersCount: topMeta.scopeUsersCount,
              coins: effectiveCoins,
              recheckCoins: true,
            },
            funConfig
          ) || [])
        );
        if (unlocked.length) {
          await announceAchievements({
            achievementService,
            unlocked,
            userJid,
            getContactDisplayName,
            reply,
            funConfig,
          });
        }
      }
      newsService?.log?.(scopeKey, 'assault_win', {
        userJid,
        payload: {
          amount: result.stolen,
          buffer: result.stolenBuffer || 0,
          target: pvpName,
        },
      });
      if (result.stolenBuffer > 0) {
        newsService?.log?.(scopeKey, 'property_rob', {
          userJid,
          payload: {
            amount: result.stolenBuffer,
            name: result.propertyName,
          },
        });
      }
    } else if (achievementService) {
      await checkAndAnnounce({
        achievementService,
        userJid,
        scopeKey,
        event: 'assault_fail',
        ctx: {
          wantedLevel: result.wantedLevel,
          waivedByLawyer: Boolean(result.lawyerSaved || result.waivedByLawyer),
        },
        funConfig,
        getContactDisplayName,
        reply,
      });
    }
  } catch {
    /* ignore hooks */
  }

  return { handled: true, result };
}

export async function handleMarketEventCommand({
  scopeKey,
  marketService,
  funConfig,
  getContactDisplayName,
  reply,
  replyToChat,
  isGroup,
  args = [],
}) {
  if (!marketService) {
    await reply('Mercado indisponível.');
    return { handled: true };
  }
  const force = ['agora', 'force', 'forcar', 'forçar'].includes(
    String(args[0] || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
  );

  const result = await marketService.runMarketEvent({
    scopeKey,
    funConfig,
    force,
  });

  if (!result.ok) {
    if (result.reason === 'too-soon') {
      const m = Math.ceil((result.retryInMs || 0) / 60000);
      await reply(`Próximo evento de mercado em ~*${m}m*.`);
      return { handled: true };
    }
    await reply('Sem evento agora.');
    return { handled: true };
  }

  const text = marketService.formatEventAnnouncement(result, getContactDisplayName);
  if (isGroup && typeof replyToChat === 'function') await replyToChat(text);
  else await reply(text);
  return { handled: true, result };
}
