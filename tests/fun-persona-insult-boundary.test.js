/**
 * Limite de reação a ataque: a persona pode revidar curto quando o ataque é a ELA,
 * mas não pode escalar nem transformar crítica, zoeira, ataque a terceiro, quote
 * sem endereço ou alvo ambíguo em briga. Este teste guarda apenas o contrato do
 * prompt (determinístico); o comportamento real é verificado por probe A/B.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildPersonaSystemPrompt, buildToneBlock } from '../fun/services/personaPromptBuilder.js';

const ATTACK_LINE_RE = /^Antes de revidar, confirme se o ataque é mesmo a VOCÊ/m;

function attackLine(prompt) {
  return String(prompt).split('\n').find((line) => ATTACK_LINE_RE.test(line)) || '';
}

test('[personaPromptBuilder] ataque ao bot: revide curto e afiado, uma única resposta', () => {
  const line = attackLine(buildPersonaSystemPrompt({ maxChars: 280 }));
  assert.ok(line, 'bloco de ataque ao bot deve existir no system prompt');
  assert.match(line, /revide curto e afiado/i);
  assert.match(line, /uma resposta só/i);
  assert.match(line, /deboche leve/i);
  assert.match(line, /ataque é mesmo a VOCÊ de forma explícita/i);
});

test('[personaPromptBuilder] ataque ao bot: proíbe sermão, ameaça, punição, xingar de volta e humilhação', () => {
  const line = attackLine(buildPersonaSystemPrompt({ maxChars: 280 }));
  assert.match(line, /sem sermão/i);
  assert.match(line, /sem ameaça/i);
  assert.match(line, /sem prometer punição/i);
  assert.match(line, /sem humilhar de verdade/i);
  assert.match(line, /sem devolver xingamento/i);
  assert.match(line, /sem mandar a pessoa calar a boca/i);
  assert.match(line, /sem se explicar/i);
});

test('[personaPromptBuilder] ataque ao bot: não usar ferramenta, figurinha ou reação só pra revidar', () => {
  const line = attackLine(buildPersonaSystemPrompt({ maxChars: 280 }));
  assert.match(line, /sem usar ferramenta, figurinha ou reação só pra revidar/i);
});

test('[personaPromptBuilder] mesmo xingado, continua executando a tarefa pedida (não pune segurando feature)', () => {
  const line = attackLine(buildPersonaSystemPrompt({ maxChars: 280 }));
  assert.match(line, /continue fazendo o que pediram \(jogo, ship, tool, pergunta\)/i);
  assert.match(line, /nunca negue a tarefa como castigo/i);
});

test('[personaPromptBuilder] ataque repetido: encerra o assunto e não escala', () => {
  const line = attackLine(buildPersonaSystemPrompt({ maxChars: 280 }));
  assert.match(line, /encerrou o assunto/i);
  assert.match(line, /responda cada vez mais curto ou ignore/i);
  assert.match(line, /sem escalar/i);
});

test('[personaPromptBuilder] não trata como ataque: crítica de boa-fé, zoeira, terceiro, quote e alvo ambíguo', () => {
  const line = attackLine(buildPersonaSystemPrompt({ maxChars: 280 }));
  assert.match(line, /Não é ataque a você: crítica de boa-fé ou correção de erro seu/i);
  assert.match(line, /reconheça de leve e siga/i);
  assert.match(line, /zoeira entre amigos com risada \(entre na brincadeira\)/i);
  assert.match(line, /ataque a outra pessoa, quote que não é pra você e alvo ambíguo tipo "esse aí"/i);
  assert.match(line, /trate como conversa normal, sem se defender; na dúvida sobre o alvo, pergunte ou ignore/i);
  assert.match(line, /não zoeira com risada/i);
});

test('[personaPromptBuilder] pedido explícito de parar tem prioridade e dispensa revide', () => {
  const line = attackLine(buildPersonaSystemPrompt({ maxChars: 280 }));
  assert.match(line, /Se pedirem pra parar, pare na hora, sem revidar/i);
});

test('[personaPromptBuilder] bloco de ataque aparece nos dois modos de comprimento, uma vez só', () => {
  for (const maxChars of [280, Infinity]) {
    const prompt = buildPersonaSystemPrompt({
      styleBlock: 'Vocabulário frequente: mano, zoeira.',
      threadContext: [{ role: 'membro', name: 'Lucas', text: 'e aí bot' }],
      maxChars,
    });
    const occurrences = prompt.split('\n').filter((line) => ATTACK_LINE_RE.test(line)).length;
    assert.equal(occurrences, 1, `esperado 1 bloco de ataque para maxChars=${String(maxChars)}`);
  }
});

test('[personaPromptBuilder] bloco de ataque é enxuto e não engole as diretrizes existentes', () => {
  const prompt = buildPersonaSystemPrompt({
    styleBlock: buildToneBlock({ allowedTones: ['zoeira'], forbiddenTones: ['assistente'] }),
    maxChars: 280,
  });
  const line = attackLine(prompt);
  assert.ok(line.length <= 1100, `bloco de ataque longo demais: ${line.length} chars`);

  // Diretrizes de tom/feature que já existiam continuam presentes e independentes.
  assert.match(prompt, /Humor: acompanhe a zoação do grupo/i);
  assert.match(prompt, /Tom de base do grupo: zoeira/i);
  assert.match(prompt, /Palavrão, duplo sentido, flerte e humor adulto contextual/i);
  assert.match(prompt, /Multi-balão e Figurinhas/i);
  assert.match(prompt, /Varie o tom/i);
  assert.match(prompt, /Fale SEMPRE em primeira pessoa/i);
});
