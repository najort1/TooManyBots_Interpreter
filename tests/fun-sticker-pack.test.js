import test from 'node:test';
import { inflateSync } from 'node:zlib';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import sharp from 'sharp';
import { generateWAMessageContent, getAudioDuration } from 'baileys';
import { buildFunSchemaSql } from '../fun/schema.js';
import { createStickerPackRepository, MAX_BYTES } from '../fun/db/funStickerPackRepository.js';
import { handleStickerPackCommand } from '../fun/commands/handlers/stickerPack.js';
import { createInteractionService } from '../fun/services/interactionService.js';
import { rememberStickerAudio } from '../utils/stickerAudioCache.js';

const owner = '1234567890@lid';
const other = '9876543210@lid';
const chat = '1234567890@g.us';

function setup(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec("ATTACH DATABASE ':memory:' AS analytics");
  db.exec(buildFunSchemaSql());
  return db;
}

test('add sem nome oferece escolhas independentes, privadas e temporárias com download tardio', async t => {
  const db = setup(t);
  const repo = createStickerPackRepository(owner, db);
  const red = await sharp({ create: { width: 64, height: 64, channels: 3, background: 'red' } }).webp().toBuffer();
  const blue = await sharp({ create: { width: 64, height: 64, channels: 3, background: 'blue' } }).webp().toBuffer();
  const media = { '/red': red, '/blue': blue };
  const downloads = [];
  let now = 0, reply, menu, menuSequence = 0;
  const service = createInteractionService({ now: () => now });
  const run = async (path, action) => {
    const stickerMessage = { directPath: path, mediaKey: Buffer.alloc(32, 1), pngThumbnail: Buffer.alloc(1024) };
    await handleStickerPackCommand({
      userJid: owner, chatJid: chat, stickerPackDb: db,
      args: action ? action.command.split(' ').slice(1) : ['add'],
      challengeId: action?.challengeId,
      rawMessage: path && { message: { extendedTextMessage: { contextInfo: { quotedMessage: { stickerMessage } } } } },
      reply: async text => { reply = text; },
      replyActions: input => service.send({ ...input, actorJid: owner, chatJid: chat,
        sendMenu: async payload => {
          menu = payload.interactive;
          return { key: { id: `menu-${++menuSequence}` } };
        } }),
      downloadStickerContent: async ref => {
        downloads.push(ref.directPath);
        assert.equal(ref.pngThumbnail, undefined);
        assert.deepEqual(ref.mediaKey, Buffer.alloc(32, 1));
        return [media[ref.directPath]];
      },
    });
    return menu?.nativeFlow.buttons.map(b => b.id);
  };
  const tap = (id, actorJid = owner, chatJid = chat) => service.consume({ id, actorJid, chatJid });
  await run();
  assert.match(reply, /Responda a uma figurinha/);
  await run('/red');
  assert.match(reply, /figpack criar/);
  const names = ['Memes da turma da faculdade', 'Memes da turma da faculdade II', 'A', 'B', 'C'];
  names.forEach(name => repo.create(name));
  const first = await run('/red');
  assert.equal(first.length, 5);
  assert.equal(new Set(menu.nativeFlow.buttons.map(b => b.text)).size, 5);
  assert.ok(menu.nativeFlow.buttons.every(b => b.text.length <= 20));
  assert.ok(menu.body.includes(names[1]));
  assert.doesNotMatch(JSON.stringify(menu), /mediaKey|Thumbnail|\/red/);
  const second = await run('/blue');
  assert.deepEqual(downloads, []);
  assert.equal(tap(first[0], other), null);
  assert.equal(tap(first[0], owner, 'outro'), null);
  await run(null, tap(second[1]));
  await run(null, tap(first[0]));
  assert.equal(tap(first[1]), null);
  assert.deepEqual(downloads, ['/blue', '/red']);
  assert.deepEqual(repo.read(repo.find(names[0]).id)[0].data, red);
  assert.deepEqual(repo.read(repo.find(names[1]).id)[0].data, blue);
  const stale = await run('/blue');
  repo.confirmDelete(repo.requestDelete(repo.find('A').id, chat), chat);
  repo.create('A');
  await run(null, tap(stale[2]));
  assert.match(reply, /não é mais válida/);
  assert.equal(downloads.length, 2);
  const id = repo.find('A').id;
  for (let i = 0; i < 60; i++) repo.add('A', id, Buffer.from([i]));
  const expiring = await run('/blue');
  assert.equal(expiring.length, 4);
  assert.match(menu.body, /A · 60\/60 \(lotado\)/);
  now += 60_000;
  assert.equal(tap(expiring[0]), null);
});

test('limite de cinco nomes normalizados por LID persiste ao reaplicar o schema', t => {
  const db = setup(t);
  const repo = createStickerPackRepository(owner, db);
  assert.equal(repo.create('  Meu   Meme  '), 'created');
  assert.equal(repo.create('ＭEU meme'), 'duplicate');
  for (let i = 0; i < 4; i++) assert.equal(repo.create('Teste ' + i), 'created');
  db.exec(buildFunSchemaSql());
  assert.equal(createStickerPackRepository(owner, db).create('Sexto'), 'full');
  assert.equal(createStickerPackRepository(other, db).create('Meu Meme'), 'created');
  assert.throws(() => createStickerPackRepository('1234567890@s.whatsapp.net', db));
});

test('limite, ordem, isolamento e confirmação contra replay e mudanças concorrentes', t => {
  const db = setup(t);
  db.pragma('foreign_keys = OFF');
  const repo = createStickerPackRepository(owner, db);
  const outsider = createStickerPackRepository(other, db);
  repo.create('A');
  const { id } = repo.find('a');
  assert.equal(repo.add('A', id, Buffer.alloc(MAX_BYTES + 1)), 'invalid');
  for (let i = 0; i < 60; i++) assert.equal(repo.add('A', id, Buffer.from([i])), 'added');
  assert.equal(repo.add('A', id, Buffer.from([60])), 'full');
  assert.deepEqual(outsider.read(id), []);
  assert.equal(outsider.requestDelete(id, chat), null);
  const old = repo.requestDelete(id, chat);
  assert.equal(repo.remove('a', 1), true);
  assert.equal(repo.read(id)[0].data[0], 1);
  assert.equal(repo.confirmDelete(old, chat), null);
  const token = repo.requestDelete(id, chat);
  assert.equal(outsider.confirmDelete(token, chat), null);
  assert.equal(repo.confirmDelete(token, 'outro'), null);
  assert.equal(repo.confirmDelete(token, chat), 'A');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM analytics.fun_pack_stickers').get().n, 0);
  repo.create('A');
  assert.equal(repo.confirmDelete(token, chat), null);
  assert.equal(repo.add('A', id, Buffer.from([0])), 'missing');
});

test('figpack usa LID, valida mídia e gera mensagem nativa Baileys sem rede', async t => {
  const db = setup(t);
  const data = await sharp({ create: { width: 512, height: 512, channels: 3, background: 'red' } }).webp().toBuffer();
  let reply, menu, content;
  const run = async (args, overrides = {}) => {
    await handleStickerPackCommand({
      userJid: owner, chatJid: chat, args: args.split(' '), stickerPackDb: db,
      funConfig: { prefix: '!' },
      reply: async text => { reply = text; },
      replyActions: async body => { menu = body; reply = body.text; },
      replyStickerPack: async payload => {
        content = await generateWAMessageContent(payload, { upload: async () => ({ directPath: '/fake' }) });
      },
      rawMessage: { message: { extendedTextMessage: { contextInfo: { quotedMessage: { stickerMessage: {} } } } } },
      downloadStickerContent: async () => [data],
      ...overrides,
    });
  };
  const pn = '5512345678901@s.whatsapp.net';
  await run('criar Meu Meme', { userJid: pn });
  assert.match(reply, /LID/);
  await run('criar Meu Meme', { userJid: pn, identityMap: { resolve: () => owner } });
  await run('add meu meme', { downloadStickerContent: async () => [Buffer.alloc(MAX_BYTES), Buffer.alloc(1)] });
  assert.match(reply, /1 MB/);
  await run('add meu meme', { downloadStickerContent: async () => [Buffer.from('fake')] });
  assert.match(reply, /ler/);
  await run('add meu meme');
  assert.equal(menu.buttons[0].command, '!figpack enviar Meu Meme');
  const addRevision = menu.buttons[0].challengeId;
  assert.match(reply, /sem áudio/);
  assert.equal(menu.buttons.length, 1);
  let target;
  const armStickerSound = params => { target = params; return true; };
  await run('add', { rawMessage: null, armStickerSound });
  assert.deepEqual(target, { owner });
  await run('add Meu Meme', { rawMessage: null, armStickerSound });
  assert.equal(target.name, 'Meu Meme');
  assert.match(reply, /2 minutos/);
  const soundChoice = { type: 'sticker-pack-add', ...target, original: true, sticker: {} };
  await run('add Meu Meme', {
    challengeId: { ...soundChoice, audioExpected: true },
    downloadStickerContent: () => assert.fail('áudio faltante em envelope sonoro'),
  });
  assert.match(reply, /Nada foi salvo/);
  await run('add Meu Meme', { challengeId: soundChoice });
  assert.match(reply, /já está neste pacote sem áudio/);
  let cancelled = false;
  await run('add meu meme', { cancelStickerSound: () => { cancelled = true; } });
  assert.equal(cancelled, true);
  assert.match(reply, /!figpack add Meu Meme/);
  assert.ok(addRevision);
  await run('enviar Meu Meme', { challengeId: addRevision });
  assert.equal(content?.stickerPackMessage.name, 'Meu Meme', reply);
  assert.equal(content.stickerPackMessage.publisher, 'chupebot');
  content = null;
  await run('add meu meme');
  assert.match(reply, /já está/);
  await run('enviar Meu Meme', { chatJid: 'outro@g.us' });
  assert.equal(content?.stickerPackMessage.name, 'Meu Meme', reply);
  assert.equal(content.stickerPackMessage.stickers.length, 1);
  content = null;
  await run('listar');
  const listRevision = menu.buttons[0].challengeId;
  assert.equal(listRevision, addRevision);
  const blue = await sharp({ create: { width: 512, height: 512, channels: 3, background: 'blue' } }).webp().toBuffer();
  await run('add Meu Meme', { chatJid: owner, downloadStickerContent: async () => [blue] });
  await run('enviar Meu Meme', { challengeId: addRevision });
  assert.match(reply, /mudou/);
  assert.equal(content, null);
  await run('excluir Meu Meme');
  await run(menu.buttons[0].command.slice('!figpack '.length));
  assert.match(reply, /excluído/);
  await run('criar Meu Meme');
  target = undefined;
  await run('add Meu Meme', { challengeId: soundChoice, armStickerSound });
  assert.equal(target, undefined);
  assert.match(reply, /não é mais válida/);
  await run('add Meu Meme');
  await run('enviar Meu Meme', { challengeId: listRevision });
  assert.match(reply, /mudou/);
  assert.equal(content, null);
});

test('figpack rejeita visualização única antes do menu e do download direto', async t => {
  const db = setup(t);
  const repo = createStickerPackRepository(owner, db);
  repo.create('Teste');
  const media = { mediaKey: Buffer.alloc(32), directPath: '/image' };
  const soundSticker = { audioStickerMessage: { message: { stickerMessage: media } } };
  const quotes = ['viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension'].map(key =>
    ({ ephemeralMessage: { message: { [key]: { message: soundSticker } } } }));
  quotes.push({ stickerMessage: { ...media, audioMessage: { ...media, viewOnce: true } } });
  for (const quotedMessage of quotes) {
    for (const args of [['add'], ['add', 'Teste']]) {
      let downloads = 0, menus = 0, reply;
      await handleStickerPackCommand({
        args, userJid: owner, chatJid: chat, stickerPackDb: db,
        rawMessage: { message: { extendedTextMessage: { contextInfo: { quotedMessage } } } },
        reply: async text => { reply = text; },
        replyActions: async () => { menus++; },
        downloadStickerContent: async () => { downloads++; return []; },
      });
      assert.equal(downloads, 0);
      assert.equal(menus, 0);
      assert.ok(reply);
    }
  }
  assert.equal(repo.find('Teste').size, 0);
});

test('figpack preserva áudio da citação e do cache, restaura som e recusa downloads inválidos', async t => {
  const db = setup(t);
  const repo = createStickerPackRepository(owner, db);
  for (const name of ['Som', 'Menu', 'Vazio']) repo.create(name);
  const webp = await sharp({ create: { width: 64, height: 64, channels: 3, background: 'green' } }).webp().toBuffer();
  // 100 ms de silêncio Ogg Opus gerados com ffmpeg e anullsrc.
  const opus = Buffer.from('T2dnUwACAAAAAAAAAAA5jI4OAAAAAIcr1AEBE09wdXNIZWFkAQE4AYC7AAAAAABPZ2dTAAAAAAAAAAAAADmMjg4BAAAAY06XGgE8T3B1c1RhZ3MMAAAATGF2ZjYzLjEuMTAyAQAAABwAAABlbmNvZGVyPUxhdmM2My4xLjEwMiBsaWJvcHVzT2dnUwAE+BMAAAAAAAA5jI4OAgAAALgVYbwGAwMDAwMD+P/++P/++P/++P/++P/++P/+', 'base64');
  const image = { mediaKey: Buffer.alloc(32, 1), directPath: '/image' };
  const audioMessage = { mediaKey: Buffer.alloc(32, 2), directPath: '/audio', waveform: Buffer.from([5, 4]), junk: 'omit' };
  const sticker = { ...image, audioMessage };
  const quotedMessage = { audioStickerMessage: { message: { stickerMessage: sticker } } };
  const contextInfo = { stanzaId: 'pack-sound', quotedMessage };
  const quote = info => ({ message: { extendedTextMessage: { contextInfo: info } } });
  let reply, buttons, payload;
  const run = async (args, extra = {}) => handleStickerPackCommand({
    args: args.split(' '), userJid: owner, chatJid: chat, stickerPackDb: db,
    rawMessage: quote(contextInfo),
    downloadStickerContent: async (_, type) => [type === 'audio' ? opus : webp],
    reply: async text => { reply = text; },
    replyActions: async body => { reply = body.text; buttons = body.buttons; },
    replyStickerPack: async body => { payload = body.stickerPack; },
    ...extra,
  });
  const id = repo.find('Som').id;
  repo.add('Som', id, webp);
  for (let i = 1; i < 60; i++) repo.add('Som', id, Buffer.from([i]));
  await run('add Som');
  assert.match(reply, /restaurado/);
  await run('enviar Som', { challengeId: buttons[0].challengeId });
  assert.equal(payload.publisher, 'chupebot');
  assert.equal(payload.stickers.length, 60);
  assert.deepEqual(payload.stickers[0].audio, { data: opus, mimetype: 'audio/ogg; codecs=opus', waveform: audioMessage.waveform });
  await run('listar');
  assert.match(reply, /Som · 60\/60 · 🔊 1 com som \(itens 1\)/);
  let individual;
  const replyAudioSticker = async item => { individual = item; };
  await run('tocar 2 Som', { replyAudioSticker });
  assert.match(reply, /não tem som/);
  assert.equal(individual, undefined);
  await run('tocar 1 Som', { replyAudioSticker });
  assert.deepEqual(individual.audio.buffer, opus);
  assert.deepEqual(individual.stickerBuffer, webp);

  rememberStickerAudio(chat, contextInfo.stanzaId, sticker);
  const partial = { ...image, audioMessage: { seconds: 1 } };
  await run('add', { rawMessage: quote({ ...contextInfo, quotedMessage: { stickerMessage: partial } }) });
  assert.equal(buttons[0].challengeId.audio.directPath, '/audio');
  await run('add', { allowStickerAudio: false });
  assert.match(reply, /desativadas/);
  const stripped = { ...contextInfo, quotedMessage: { stickerMessage: image } };
  await run('add', { rawMessage: quote(stripped) });
  const choice = buttons.find(button => button.command.endsWith('add Menu')).challengeId;
  assert.equal(choice.audio.directPath, '/audio');
  assert.equal(choice.audio.junk, undefined);
  await run('add Menu', { rawMessage: null, challengeId: choice });
  assert.deepEqual(repo.read(repo.find('Menu').id)[0].audio.data, opus);
  await run('add Vazio', { rawMessage: quote({ ...stripped, remoteJid: 'outro@g.us' }) });
  assert.match(reply, /Responda/);
  // 31 segundos de silêncio Opus gerados com ffmpeg e compactados para o teste.
  const tooLong = inflateSync(Buffer.from('eJzd2UtIVFEcx/HvnRlndNRxnBnNLKcR2ijhYwQZLLEIQkqYhbVp1eiMIklK44Mi9CC0KIogepAEUUKPRRQ9wGhXEFqLFhIUDIELN0FJLsqktDk6ndu2XfwPF+7i/jj3fA4c7v+cG+/t7cRBrn1vmp/X9wPjs6tWMD44nG5PJZKWFbPU8/VAXMf5O24ByTH3UWuXjh9M9KaLgI7ESE9zU11jXWNDVCe2Aqlj3QPJ1PHWjsRI959nkf6+roHB4fRGv7mXrPerx7T3pDMQdf5zW15b/Q+v3NSNWoboBIoqzp4RRlRRhyG6gJmXl7uEEfliE/MAR2T/IWFEdc9piG69ek+wXRiRlMsQPcBQ+8RjYUQVyTPEfODOzb64MCIZm1gAVF7MRIQR1VW3IXqB8Qv1NcKIdHoMsRDYHT63IIyofPmGqGukuyMri8KIvLaJxcCSOlwtjKhOFxiiL/sNWaht8QgjssdriCWAf/jGW2FE9dMm+oGxnTFxNep0oSGWArXfvr4RRlTre80NYgB4WJt6IIxIfbEhBnWNujS3JoyoPtnEkCZmpkaFEbntM8SybI06uWPfeWFElSgxxHLgSk3PNWFEqvyGuAlwtl2/L4yo3tvECuDj53CzMCKXSg1xM7Ay92tGGFHFA4ZYmRWHhhq9wogUBg1xi94vPlueEkZUr2yiPj9vSN46JYzIRMgQq4CWlSMfhBFVa5khhoG2SZURRuSHTdymj1X7I9J+26gn5YYYAV48mn0ni+iafmoTqwFPrHTR0iP+DRtuCmU=', 'base64'));
  assert.ok(await getAudioDuration(tooLong) > 30);
  for (const track of [Buffer.from('OggSOpusHead'), Buffer.alloc(MAX_BYTES + 1), tooLong, null]) {
    await run('add Vazio', { downloadStickerContent: async (_, type) => {
      if (type === 'sticker') return [webp];
      if (!track) throw new Error('offline');
      return [track];
    } });
    assert.match(reply, /Nada foi salvo/);
    assert.equal(repo.find('Vazio').size, 0);
  }
});
