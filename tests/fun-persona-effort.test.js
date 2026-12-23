import test from 'node:test';
import assert from 'node:assert/strict';
import { openaiChatComplete } from '../fun/llm/openaiClient.js';
import { normalizeFunConfig } from '../fun/config.js';
import { patchFunUserConfigAtomic } from '../fun/configStore.js';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('esforço tem padrões por operação e patches atômicos preservam os demais campos', () => {
  const configPath = join(mkdtempSync(join(tmpdir(), 'effort-')), 'config.json');
  writeFileSync(configPath, JSON.stringify({ zenModel: 'local', personaReasoningEffort: { followup: 'low' } }));
  const patch = value => patchFunUserConfigAtomic({ configPath, patch: { personaReasoningEffort: value }, allowAllKnown: true });
  assert.deepEqual(normalizeFunConfig({}).personaReasoningEffort,
    { direct: 'medium', opportunity: 'low', followup: 'medium', reflection: 'high' });
  assert.equal(patch({ direct: 'default' }).ok, true);
  assert.equal(patch({ direct: 'bogus' }).ok, false);
  assert.equal(patch({ wrong: 'low' }).ok, false);
  const saved = normalizeFunConfig(JSON.parse(readFileSync(configPath, 'utf8')));
  assert.equal(saved.zenModel, 'local');
  assert.deepEqual(saved.personaReasoningEffort,
    { direct: 'default', opportunity: 'low', followup: 'low', reflection: 'high' });
});

function client(error, status = 400) {
  const calls = [];
  const send = reasoningEffort => openaiChatComplete({
    prompt: 'teste', model: 'local', reasoningEffort, sendSamplingParams: false,
    jsonMode: true, redactContent: true,
    fetchImpl: async (_, options) => {
      calls.push(JSON.parse(options.body));
      if (error && calls.length === 1) return new Response(error, { status });
      return Response.json({ choices: [{ message: { content: 'Resposta válida para o teste' } }] });
    },
  });
  return { calls, send };
}

test('o JSON envia esforço mesmo com sampling desativado e distingue none de omissão', async () => {
  const { calls, send } = client();
  for (const value of ['low','medium','high','none','default',undefined]) await send(value);
  assert.deepEqual(calls.map(c => c.reasoning_effort), ['low','medium','high','none',undefined,undefined]);
  assert.ok(calls.every(c => !('temperature' in c) && !('max_tokens' in c)));
});

test('só repete sem esforço se a recusa for específica do parâmetro', async () => {
  const proxy = client('Unsupported parameter: reasoning_effort');
  await proxy.send('high');
  const { reasoning_effort, ...original } = proxy.calls[0];
  assert.equal(reasoning_effort, 'high');
  assert.deepEqual(proxy.calls.slice(1), [original]);
  for (const [text, status] of [['unsupported temperature', 400], ['unsupported reasoning_effort', 429]]) {
    const failure = client(text, status);
    await assert.rejects(failure.send('medium'), /openai-http/);
    assert.equal(failure.calls.length, 1);
  }
});
