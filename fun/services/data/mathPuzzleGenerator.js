/**
 * Gerador algorítmico determinístico de Enigmas Matemáticos com Emojis (math_puzzle).
 * 100% autônomo e offline: garante equações consistentes com números inteiros positivos.
 */

const EMOJI_SETS = [
  ['🍕', '🍔', '🍟'],
  ['🍎', '🍌', '🍇'],
  ['⚽', '🏀', '🎾'],
  ['🚀', '🛸', '🛰️'],
  ['🐶', '🐱', '🐰'],
  ['☕', '🍩', '🥐'],
  ['🎸', '🥁', '🎺'],
  ['🎮', '🕹️', '🎲'],
  ['🚗', '🚕', '🚙'],
  ['🍓', '🍉', '🍍'],
];

function pickRandom(arr, randomFn) {
  const r = typeof randomFn === 'function' ? randomFn() : Math.random();
  return arr[Math.floor(r * arr.length)];
}

function randInt(min, max, randomFn) {
  const r = typeof randomFn === 'function' ? randomFn() : Math.random();
  return min + Math.floor(r * (max - min + 1));
}

/**
 * Gera um enigma de sistema linear com 3 equações e 1 expressão final:
 *   A + A + A = 3A
 *   A + B + B = A + 2B
 *   B + C + C = B + 2C
 *   A + B × C = A + (B * C)
 */
export function generateMathPuzzle(randomFn = Math.random) {
  const emojis = pickRandom(EMOJI_SETS, randomFn);
  const [eA, eB, eC] = emojis;

  // Valores inteiros agradáveis e não óbvios
  const valA = randInt(4, 15, randomFn); // ex: 10
  const valB = randInt(2, 10, randomFn); // ex: 5
  const valC = randInt(1, 8, randomFn);  // ex: 2

  const line1Result = valA * 3;
  const line2Result = valA + valB * 2;
  const line3Result = valB + valC * 2;
  const finalAnswer = valA + (valB * valC); // Precedência: multiplicação antes de soma!

  const problemText = [
    `${eA} + ${eA} + ${eA} = ${line1Result}`,
    `${eA} + ${eB} + ${eB} = ${line2Result}`,
    `${eB} + ${eC} + ${eC} = ${line3Result}`,
    '',
    `Quanto vale:`,
    `${eA} + ${eB} × ${eC} = ?`,
  ].join('\n');

  const hints = [
    `Lembre-se da regra de matemática: a multiplicação (${eB} × ${eC}) deve ser calculada ANTES da soma!`,
    `Dica intermediária: cada ${eA} vale ${valA} e cada ${eB} vale ${valB}.`,
    `Dica final: cada ${eC} vale ${valC}. O cálculo é: ${valA} + (${valB} × ${valC}).`,
  ];

  return {
    problemText,
    answer: String(finalAnswer),
    hints,
    values: {
      [eA]: valA,
      [eB]: valB,
      [eC]: valC,
    },
  };
}
