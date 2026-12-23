# Figurinha sonora adaptativa — arquitetura revisada (v2)

Data: 2026-12-11
Status: **proposta aprovada em direção, sem código escrito ainda.**
Escopo: `/figaudio` (`fun/commands/handlers/figAudio.js`), conversão WebP
(`fun/utils/stickerConvert.js`) e extração de áudio (`fun/utils/videoAudioTrack.js`).

Substitui a v1 incorporando as decisões de produto: duração adaptativa guiada por
**relevância de conteúdo** (não por FPS), 256 px automático porém condicionado à
perda de detalhe, pesos do score dependentes do conteúdo, VFR como prioridade de
desenvolvimento mas atrás de flag, e a regra de que o sistema não pode virar uma
coleção de constantes.

---

## 1. Decisões de produto (invariantes do projeto)

1. **Duração preserva conteúdo.** Nunca encurtar para ganhar FPS às custas de uma
   fala, piada ou reação. Encurtar só quando o trecho removido é perceptualmente
   descartável (silêncio, espera, repetição visual).
2. **Recorte explícito do usuário é sagrado.** Se ele pede 0–12 s, sai 0–12 s.
3. **Fluidez acima de resolução** em conteúdo movimentado.
4. **320 px é o piso normal; 256 px é saída automática permitida**, desde que o
   ganho perceptual compense e não haja perda significativa de detalhe
   (texto/rosto). Nunca abaixo de 256 nesta fase.
5. **VFR é prioridade de desenvolvimento**, mas só entra em produção depois de
   validação em clientes reais com intervalos irregulares.
6. **Nada de degradação silenciosa**: toda decisão não trivial (recorte, 256 px,
   denoise, queda de q) vai para o log e pode virar aviso ao usuário.
7. **Nunca substituir animação com som por estática ou sem som** por conta
   própria.
8. **Sem coleção de constantes de qualidade.** Números só existem como (a) fatos
   físicos/legais, (b) limites de segurança, (c) priors que se recalibram com
   encodes reais. A configuração final é resolvida por figurinha.

---

## 2. Medições de bancada (base das decisões)

### 2.1 Limites

| Item | Oficial (Meta/WAB) | Validado nesta conta |
|---|---|---|
| Estática | 100 KB | — |
| Animada | 500 KB, 10 s, 512×512 | aceita até ~1 MB |
| WebP com som | não documentado | 675 KB ok; ~952 KB ok; ~983 KB falhou; >1,07 MB em branco |
| Áudio | não documentado | 613 KB (60 s) ok |
| Soma das mídias | — | **não é o limite**: 1.034 e 1.194 KB tocaram |
| Duração | não documentado | 10/30/60 s ok; 30 s é o melhor custo/benefício |

### 2.2 Knobs

| `compression_level` | bytes | tempo |
|---|---|---|
| 0 | 652 KB | 0,77 s |
| 2 | 462 KB | 1,00 s |
| 4 | 429 KB | 1,72 s |
| 5 | 426 KB | 1,80 s |
| 6 | 405 KB | **41,7 s** |

`cl=6` (um dos degraus atuais) custa 24× o tempo por 5,6% de bytes. `preset=photo`
economiza ~5% de graça. `-cr_threshold` rende −4% apenas. `-quality N` ≡ `-q:v N`.

### 2.3 Curvas (doggie, 10 s, 512 px)

| fps | 5 | 8 | 10 | 12 | 15 | 20 |
|---|---|---|---|---|---|---|
| KB | 316 | 510 | 637 | 764 | 956 | 1.256 |

| q | 10 | 15 | 20 | 25 | 30 | 40 |
|---|---|---|---|---|---|---|
| KB | 581 | 676 | 764 | 852 | 944 | 1.121 |

### 2.4 Complexidade domina

| Conteúdo | Bytes/frame |
|---|---|
| quase estático (240 frames) | **~4 KB no total** (3 frames, 1 KB) |
| vídeo normal | 6,3 KB |
| grain sintético | **25 KB** |

### 2.5 Variação intra-vídeo (30 s, 320 px, 12 fps, q12, blocos de 1 s)

15,5 → 73,2 KB/s (4,7×), média 39,8. Amostrar só o início subestima o pior caso
em ~3×.

### 2.6 VFR

`select` + `-fps_mode vfr` → 100 pacotes de 0,100 s, total exato de 10 s nos
ANMF. Estático colapsa para 1 frame de 9,833 s. `mpdecimate` isolado não serve
(239 de 239 frames mantidos em movimento real).

---

## 3. A conta que limita tudo

Âncora real aprovada: 30 s, 320 px, 5 fps, q14 → 675 KB (4,5 KB/frame).

| Duração | 900 KB compram | fps |
|---|---|---|
| 10 s | 143–200 frames | 14–20 |
| 15 s | 200–260 frames | 13–17 |
| 20 s | 200–264 frames | 10–13 |
| 30 s | 200–300 frames | **7–10** |
| 60 s | 200–300 frames | 3–5 |

30 s a 20 fps em 320 px exigiria ~2 KB/frame → q≈4–5. Não existe dentro do
limite. O ganho nos 30 s é **dobrar a fluidez (5 → 10 fps)** com o mesmo
orçamento. Por isso a decisão de duração **não pode ser "maximizar fps"**: ela
tem que vir do mapa de relevância (§6.3).

---

## 4. Três classes de números (para não virar um constantário)

| Classe | Exemplos | Quem define |
|---|---|---|
| **Fatos** | 100 KB/500 KB oficiais, 0,5 s mínimos de áudio, 512×512 de canvas, ~900 KB validados | documentação + bancada |
| **Limites de segurança** | size ∈ [256, 512], q ∈ [6, 40], fps ∈ [4, 30], duração ≤ 30 s | política (`policy`) |
| **Priors recalibráveis** | bytes/frame, slope de q, pesos do score, limiar de ruído | **medidos por clipe**, atualizados a cada encode real |

Nenhum alvo de qualidade é constante global. O planejador resolve o vetor
`(duração, size, framePlan, q, denoise)` para o clipe específico.

---

## 5. Modelo de conteúdo: custo × relevância (separados)

A separação pedida é estrutural: custo diz *quanto pesa*, relevância diz *quanto
importa*. Eles nunca se misturam na mesma estrutura de dados.

### 5.1 Mapa de custo

Fonte: os tamanhos de frame do **próprio arquivo de sonda** (chunks `ANMF`).
`readFrameSizes(buffer)` → `cost[i]` em bytes, no q da sonda.

Escala para outro q com o fator **do clipe**, não global:

```
cost_i(q) = cost_i(q_probe) · s(q; q_probe)
s(q) = (a + b·q) / (a + b·q_probe)      // a, b medidos no clipe
```

`a`/`b` vêm de dois pontos do mesmo clipe (sonda em q_probe e o primeiro encode
final). O slope do doggie é **apenas o prior inicial** — exatamente o ponto 4 do
pedido.

### 5.2 Mapa de relevância

Um passe de análise (decodifica 96×96 em cinza, streaming) produz, por frame:

| Sinal | Como | Para que serve |
|---|---|---|
| `diffPrev[i]` | diferença média vs frame anterior | detectar corte/ruído |
| `diffKept[i]` | diferença vs **último frame preservado** | movimento gradual e localizado |
| `blockMax[i]` | maior diferença em blocos 8×8 | movimento localizado (um rosto se mexendo em fundo parado) |
| `detail[i]` | energia de alta frequência (Laplaciano) | texto, rostos, detalhe fino |
| `noise[i]` | variância temporal em regiões planas | grain |
| `cut[i]` | `diffPrev` acima do percentil local | corte de cena |
| `speech[i]` | envelope RMS de 20 ms do áudio | fala, silêncio, picos |

`diffKept` é o que evita o erro clássico de comparar com o frame anterior: num pan
lento, cada passo é pequeno e o movimento seria descartado para sempre. Comparando
com o último preservado, a diferença acumula e o frame entra quando o desvio
visual é real.

`R[i]` (relevância) combina esses sinais com pesos **do clipe**:

```
R[i] = wm·norm(blockMax[i]) + wd·norm(detail[i])·textBoost + ws·speech[i] + wc·cut[i]
```

`textBoost` sobe quando a densidade de detalhe fino é alta (texto pequeno não pode
ser borrado). `ws`/`wc` são fixos na forma, calibrados no teste cego.

### 5.3 Segmentação e decisão de duração

Antes de qualquer escolha de fps, o clipe é segmentado por:
- **fala/silêncio** (envelope RMS, histerese);
- **movimento/ação vs repouso** (`blockMax` suavizado);
- **cortes**.

Regras de recorte (quando o custo excede o orçamento):
1. cortar primeiro **silêncio de borda** e espera;
2. depois **segmentos inteiros de menor relevância** (sem fala, sem movimento);
3. cortes sempre em fronteira de silêncio ou corte de cena, com 150 ms de folga;
4. **nunca** cortar dentro de uma palavra, de uma fala ou de um pico de movimento;
5. o primeiro segmento com fala é sempre preservado;
6. se ainda não couber, aí sim reduz-se fps/q — nunca a duração útil.

Isso substitui "encurtar para ganhar fps": encurtar passa a ser consequência de
remover conteúdo irrelevante, não de perseguir uma meta de fps.

---

## 6. Score perceptual com pesos adaptativos

```
S = wsp·Q_espacial + wtp·Q_temporal + wdu·Q_duracao − P
```

**Q_espacial (comparação em resolução comum).** Todo candidato é decodificado e
**reamostrado para 512×512** com o mesmo filtro antes de comparar com a fonte
também em 512. Sem isso, 256 px seria comparado contra uma fonte degradada a 256
e receberia nota artificialmente alta. Métrica: XPSNR (disponível no ffmpeg
local) ou SSIM, mapeada para 0–1. A suposição do filtro de upscale do cliente é
documentada e revisável.

**Q_temporal.** Judder ponderado por movimento:

```
Q_temp = 1 − Σ (R_i · max(0, Δt_i − 62,5 ms)) / Σ (R_i · Δt_ref)
```

Hold numa cena parada custa ~0; o mesmo hold num pico de ação custa caro. Isso
torna caro "economizar frames" onde importa.

**Q_duracao.** `1` se a duração original (dentro do teto) foi preservada; senão a
fração preservada, ponderada pela relevância removida — remover 5 s de silêncio
custa quase nada, remover 5 s com fala custa muito.

**Pesos por conteúdo** (não fixos):

```
features = { motionCoverage, localizedMotion, textDensity, speechRatio, staticRatio }
w = normalize( base + M · features )
```

- `textDensity` alto → `wsp` sobe (texto borrado destrói o meme);
- `motionCoverage` alto → `wtp` sobe;
- `speechRatio` alto e clipe perto do teto → `wdu` sobe;
- `staticRatio` alto → `wsp`/`wtp` caem (não há o que preservar).

`base` e `M` são priors calibrados no teste cego, ajustáveis por config, e
versionados junto com os resultados do corpus.

**Penalidades duras (P):** violação de qualquer restrição obrigatória (§7) →
candidato inválido, descartado.

---

## 7. Restrições obrigatórias

Um candidato só é válido se **todas** valerem:

1. `webpBytes ≤ stickerSoundMaxWebpBytes` (900 KB) e `audioBytes ≤` limite análogo;
2. duração solicitada explicitamente pelo usuário, se houver (tolerância 0);
3. duração dos ANMF ≈ duração planejada (±100 ms) — via
   `measureWebpAnimationDuration` já existente;
4. `|duraçãoWebp − duraçãoÁudio| ≤ 100 ms` — via `measureOggOpusDuration`;
5. integridade: o WebP decodifica (extrair 1 frame com ffmpeg);
6. cadência compatível com a lista de frames planejada (contagem + intervalos);
7. `size ≥ 256`, `q ≥ 6`, `fps ≥ 4` (limites de segurança);
8. áudio presente quando o pedido é figurinha com som.

Falha em 3–6 é bug de implementação, não "candidato pior": aborta o candidato e
cai para o próximo.

---

## 8. Seleção de frames (VFR) com intervalos irregulares

Greedy com orçamento, não limiar fixo:

1. sempre manter `frame[0]`, frames de corte e frames com fala;
2. ordenar os demais por `R[i] / cost_i(q_alvo)`;
3. selecionar enquanto `Σ cost ≤ budget`, respeitando `minGapMs` (fps mínimo) e
   `maxGapMs` (nunca congelar mais que X numa cena em movimento — X derivado de
   `R[i]`, não constante);
4. ao final, garantir que o último frame cubra até o fim da duração.

Resultado típico: 33, 33, 100, 33, 500, 33… — **intervalos realmente
irregulares**, que é o que o corpus precisa validar (§10), não a seleção uniforme
usada no teste preliminar.

Implementação: lista de frames → `-filter_script:v` com `select` construído em
arquivo temporário (sem limite de linha de comando) → `-fps_mode vfr`
(fallback `-vsync vfr` em ffmpeg < 5.1).

Riscos: holds longos em clientes não testados; player pode arredondar duração;
último frame pode perder a duração. Gates: 3–6 de §7 + validação manual.

---

## 9. Busca com orçamento computacional único

Um único `deadline` para **toda** a busca (padrão 8 s, configurável), checado
antes de cada encode:

```
budget = { deadline, bestValid: null }
```

1. análise (~0,5–1 s);
2. escolha da duração por relevância (§5.3) dentro da duração original;
3. sonda `cl=2`, `q=8` no melhor candidato → bytes totais + `cost[i]`;
4. resolve `q` por interpolação afim **do clipe** (§5.1) → encode final;
5. se estourar, corrige com o erro medido (máx. 2 correções);
6. se houver folga > margem, sobe o próximo degrau de qualidade/fps;
7. **em qualquer saída, `bestValid` é enviado** — nunca falhar com um candidato
   válido na mão.

Custo medido: 10 s a 512 px/12 fps/cl4 = 3,3 s; 320 px é ~2,5× mais rápido →
30 s ≈ 4 s por encode. Com sonda barata, o total fica abaixo do código atual
(que chega a rodar `cl=6`).

**Autocalibração (ponto 4):** cada encode real grava
`{ features, config, bytesReais }` num buffer curto persistido no data dir;
o slope `b` e o custo por frame são refitados periodicamente. O prior do doggie
deixa de ser verdade absoluta no primeiro dia de uso real.

---

## 10. Corpus expandido e protocolo A/B/C

14 categorias (as 8 anteriores + as pedidas):

| # | Categoria | Foco |
|---|---|---|
| 1 | Meme legendado | texto sobre fundo |
| 2 | Reação facial | movimento localizado |
| 3 | Dança | movimento global |
| 4 | Ação / câmera rápida | pior caso de bytes |
| 5 | Animação flat | cores chapadas |
| 6 | Granulado | pior caso absoluto |
| 7 | Estático com áudio | caso "foto com som" |
| 8 | Corte abrupto | transições |
| 9 | **Movimento lento (pan/zoom)** | `diffKept` vs `diffPrev` |
| 10 | **Texto pequeno em movimento** | perda de detalhe em 256 |
| 11 | **Diálogo com desfecho** | não cortar a piada |
| 12 | **Fonte com fps variável** | cadência de entrada irregular |
| 13 | **Alternância estático ↔ ação** | alocação de frames |
| 14 | **Silêncio longo + fala curta** | recorte por VAD |

Protocolo:
- cada clipe em 0–10 s e 0–30 s (e 0–60 s só para o teto explícito);
- três braços: **A** escada atual, **B** adaptativo CBR, **C** adaptativo VFR;
- métricas: bytes, fps efetivo, duração, tempo de encode, Q_espacial (em 512),
  Q_temporal, Q_duracao, nota humana cega 1–5 no celular;
- critérios: C só substitui B se ganhar ≥ 0,3 em ≥ 3 categorias e não piorar
  nenhuma; B substitui A se ganhar em ≥ 5 de 14 com tempo ≤ 1,5× o atual;
- registrar também **onde o recorte caiu** (fala? silêncio?) para validar §5.3.

---

## 11. Estratégias e feature flags

Um único ponto de escolha, para permitir A/B/C lado a lado:

```jsonc
{
  "stickerStrategy": "ladder",        // "ladder" | "adaptive-cbr" | "adaptive-vfr"
  "stickerVfr": false,                // liga só depois da validação em clientes
  "stickerAdaptiveWeights": true,
  "stickerDenoise": "auto",           // "off" | "auto"
  "stickerSoundMaxSeconds": 30,
  "stickerSoundMaxWebpBytes": 921600,
  "stickerSoundMaxAudioBytes": 921600,
  "stickerMinSize": 256,
  "stickerSearchBudgetMs": 8000,
  "stickerEncodeEffort": 4
}
```

`MAX_ANIM_SECONDS` e `MAX_AUDIO_STICKER_SECONDS` (hoje `6`) saem das constantes
de módulo e passam a derivar do plano. O `/fig` sem som fica intocado nesta fase.

---

## 12. Denoise condicional (medido, não presumido)

Quando `noise` é alto:
1. escolhe uma janela de 1 s representativa;
2. codifica com e sem `hqdn3d` leve no mesmo q;
3. compara SSIM contra a fonte **na mesma janela**;
4. usa denoise só se a queda de SSIM for pequena **e** a economia de bytes
   justificar.

Grain custa 25 KB/frame vs 6,3 de conteúdo normal (§2.4), então o potencial é de
3–4×; o gate evita virar borrão em pele/tecido.

---

## 13. Módulos e contratos

| Arquivo | Responsabilidade |
|---|---|
| `fun/utils/stickerLimits.js` | fatos + limites de segurança + tradução de erros. Sem lógica de qualidade. |
| `fun/utils/stickerAnalysis.js` | `analyzeVideo()` → `{ durationSeconds, sourceFps, frames: [{diffPrev, diffKept, blockMax, detail, noise}], cuts[], speech[], noiseScore, features }`. Um passe, streaming, sem encode. |
| `fun/utils/stickerRelevance.js` | `buildRelevance(analysis, profile)` → `R[i]`, segmentação, `chooseWindow()`. Puro. |
| `fun/utils/stickerCost.js` | `readFrameSizes()`, `fitCostCurve()`, `predictBytes()`, `updateCalibration()`. Puro (recebe buffers). |
| `fun/utils/stickerPlan.js` | `planCandidates()` → ordenados; `selectFrames()` (CBR/VFR); `scorePlan()` com pesos adaptativos. Puro. |
| `fun/utils/stickerEncode.js` | `encodeProbe()`, `encodeFinal()`, denoise trial; recebe `runFfmpegImpl` injetado. |
| `fun/utils/stickerConvert.js` | mantém `convertToSticker()`; caminho animado delega ao plano; duração deixa de ser constante. |
| `fun/commands/handlers/figAudio.js` | plano único → mesma duração para vídeo e áudio; log estruturado; recorte explícito do usuário. |

Contrato do plano:

```js
{
  durationSeconds: 27.4,
  window: { from: 0, to: 27.4 },
  trim: { removed: [{ from: 27.4, to: 30, reason: 'tail-silence' }] },
  size: 320,
  framePlan: { mode: 'vfr', keep: [0,1,3,4,9,...], intervalsMs: [33,66,33,166,...] },
  quality: 11,
  effort: 4,
  preset: 'photo',
  denoise: null,
  estimatedBytes: 812000,
  score: 0.78,
  weights: { espacial: 0.38, temporal: 0.47, duracao: 0.15 },
  constraintsOk: true
}
```

---

## 14. Riscos e pontos abertos

1. Holds longos de VFR em clientes reais — bloqueia ativação em produção.
2. Filtro de upscale do cliente é desconhecido; Q_espacial assume bilinear.
3. `img2webp -mixed` pode render 10–20% a mais, mas adiciona dependência
   (`Google.Libwebp`) — experimento isolado, não dependência.
4. Detecção de fala por RMS é frágil com música alta; pode precisar de
   `silencedetect` como segundo sinal.
5. Calibração online precisa ser determinística e testável (buffer + refit
   injetável).
6. Recorte de fonte > 30 s: janela escolhida por relevância, mas o usuário pode
   preferir o início — decidir se o padrão é "início" ou "melhor janela".

---

## 15. Etapas incrementais

1. **Fundação pura** — `stickerLimits`, `stickerPlan` (sem VFR), testes de tabela
   com encoder falso. Nenhum comportamento muda.
2. **Análise** — `stickerAnalysis` + `stickerRelevance` + testes com clipes
   sintéticos (estático, grain, corte, pan lento).
3. **Custo e busca** — `stickerCost` (fit + calibração), `stickerEncode`,
   integração com `runFfmpegImpl` falso; braço B atrás de flag.
4. **Handler** — duração única, recorte explícito, log, erros explícitos.
5. **VFR** — `selectFrames` + `-filter_script:v`, braço C atrás de flag.
6. **Corpus A/B/C** — números, teste cego, calibração de pesos.
7. Só então: ativar `adaptive-cbr`, depois `adaptive-vfr`.
