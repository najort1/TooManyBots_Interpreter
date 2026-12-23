# Fun Bot

Bot de **divertimento** para grupos de WhatsApp — processo **standalone**, independente do interpreter de fluxos `.tmb`.

XP, coins, daily, ranks, casamento, cassino, mercado de rua, bolsa, panelinhas, missões, tarô, fofoca, stickers e um “relógio do mundo” que anuncia eventos sozinho.

---

## O que é / o que não é

| É | Não é |
|---|--------|
| Processo separado (`npm run fun`) | Um bot de atendimento com fluxos `.tmb` |
| Config em `fun/config.user.json` | O `config.user.json` da raiz do TMB |
| Dados em `data/fun/` | O SQLite/auth dos bots de suporte |
| Comandos de jogo no grupo (e DM opcional) | Dashboard de conversas humanas do TMB |

Reusa o core do monorepo (Baileys, SQLite auth, parser, sender), mas **não carrega** fluxos nem bots de atendimento.

---

## Subir

Na raiz do repositório:

```bash
npm install

# primeira vez (ou forçar wizard de grupos)
npm run fun -- --setup

# normal
npm run fun

# com reload em mudanças
npm run fun:dev
```

1. Escaneie o **QR** no terminal (sessão WhatsApp do Fun).
2. No wizard, escolha os **grupos liberados** (whitelist).
3. No grupo: `/ajuda`.

### TUI — painel de auditoria (TTY)

Ao rodar `npm run fun` em um terminal interativo, ao fim do boot (após QR/wizard)
a tela vira um **painel full-screen** com 5 abas. Pino/Baileys foram para o `stderr`
para não corromper o painel.

| Tecla | Ação |
|-------|------|
| `Tab` | alterna entre abas |
| `↑` / `↓` | rola a lista |
| `q` | sai (restaura terminal e libera lock) |

| Aba | O que mostra |
|-----|--------------|
| Auditoria | histórico dos eventos do mundo por categoria (market, news, self-heal, chaos, etc.) |
| Saúde | conexão, filas (cmd/output), reconexão, último tick do mundo |
| Economia | últimos `economy-tick` (changed/stockChanged/scheduledApplied/reason) + total acumulado |
| LLM | contadores por tarefa×provider, taxa `invent` (zen vs template), alerta de `templateRate ≥ 40%` |
| Grupos | grupos whitelist, top comandos por escopo, top players |

> **Fallback plain**: quando o stdout **não é TTY** (redirecionamento, CI, serviço)
> o painel **não inicia** e os eventos caem como `[fun] HH:MM:SS [categoria] ok|falha
> scope? detalhe?` no stdout — mesmo formato_legacy do `runtime.js`.

#### Configuração (`fun/config.user.json`)

```json
{
  "tuiEnabled": true,        // false desliga o painel (fallback plain sempre)
  "tuiRefreshMs": 1000,      // intervalo de refresh (200–10_000)
  "tuiMaxHistory": 200       // histórico em anel (20–2000)
}
```

- `tuiEnabled: false` → só fallback plain (logs no stdout).
- `tuiRefreshMs` baixo ⇒ mais responsivo, mais CPU; baixo demais pode piscar.
- `tuiMaxHistory` alto ⇒ retém mais contexto, mais RAM.

### Dashboard

| Superfície | Como | URL default |
|------------|------|-------------|
| API embutida no bot | sobe com `npm run fun` se `dashboardEnabled` | http://127.0.0.1:8790 |
| UI Next.js | `npm run fun:dashboard` | http://127.0.0.1:3001 |

Detalhes da UI: [`fun_dashboard/README.md`](../fun_dashboard/README.md).

---

## Persona: memória e contexto

A persona preserva os gatilhos e fallback existentes, mas agora observa mensagens de grupo para manter threads por reply, fatos explícitos e uma identidade local. A recuperação é sempre isolada por `scope_key`: fatos confirmados são separados de sinais inferidos, e registros sensíveis, suprimidos ou expirados não entram no prompt. Configure `personaMemoryEnabled` e `personaMemoryMaxContextItems` em `fun/config.user.json` para desativar ou limitar essa camada.

### Áudio da persona: rota remota + contingência local (opcional)

Nota de voz tem **duas camadas distintas**, e a segunda é opt-in. O fluxo **não é 100% offline**: apenas a transcrição roda local; a resposta final continua sendo uma chamada **online** de texto no mesmo alias/endpoint.

1. **Rota remota multimodal (padrão, sempre primeiro).** O áudio baixado é convertido para WAV e enviado ao mesmo alias/endpoint do turno (`llmModels.persona` → `zenModel` → `bot-zap`). Se essa rota responde, nada local é executado.
2. **Contingência local (opcional).** Só entra quando o fallback está *armado* e a rota remota **falha, dá timeout, devolve resposta inutilizável** (ou sinaliza que não ouviu o áudio via etiqueta interna) **ou** quando a conversão WAV falha. Aí o áudio **original já baixado** é transcrito localmente (whisper.cpp via filtro `whisper` do ffmpeg, CPU, sem rede) e o turno vira **uma** chamada texto-only **online** no mesmo alias/endpoint.

**Fronteira de provedor**: ASR = **offline** (ffmpeg/whisper.cpp local, sem rede); resposta final = **online** (mesmo `llmModels.persona`/`zenModel`). A restrição de não sair áudio vale para a **segunda solicitação** (contingência): ela **não reenvia o anexo de áudio** — em lugar do anexo, o payload online leva só a transcrição textual como fala do membro (com o contexto normal do turno). Atenção: se o primário chegou a enviar o áudio antes de falhar/dar timeout, esse envio remoto **já aconteceu**; a contingência simplesmente não o repete.

Armar (operador) — o modelo ggml **é pré-provisionado, nunca baixado em runtime**:

```json
{
  "personaTranscribeModelPath": "C:/whisper-models/ggml-base.bin",
  "personaAudioFallbackEnabled": true,
  "personaTranscribeTimeoutMs": 90000,
  "personaAudioFallbackTimeoutMs": 30000
}
```

`TMB_WHISPER_MODEL` (ver `.env.example`) fornece o mesmo caminho por ambiente; a config explícita tem precedência.

**Orçamento de ASR**: `personaTranscribeTimeoutMs` é o **orçamento TOTAL de parede** da chamada (probe + decode + whisper somam dentro dele; cada passo recebe o restante) — não é orçamento por passo. Default 90 s; a faixa mín/máx é validada na config/consumidor (5 s–180 s) e o módulo respeita o valor recebido (o módulo em si não clampa). O timeout primário do turno (`personaTimeoutMs`) não muda e a chamada texto-only mantém o teto próprio (`personaAudioFallbackTimeoutMs`, limitada também por `personaTimeoutMs`): **não há promessa de pior caso mais rápido** — no turno armado o pior caso é primário (até `personaTimeoutMs`) + ASR (até este orçamento) + texto-only (até o menor dos dois tetos).

Tuning medido neste host (CPU, `ggml-base` multilíngue, totalmente offline):

| áudio | orçamento | duração ASR |
| --- | --- | --- |
| 10,49 s | 90 s | 19,7 s |
| 35,02 s | 120 s | 53,7 s |
| 55,47 s | 90 s | 71,7 s |

Custo ≈ **7,5 s fixos + 1,16 × duração** do áudio (+ ~12% de variância com máquina ocupada) ⇒ regra prática `orçamento ≈ 10 s + 1,5 × audio_s`. O teto de duração aceito é do módulo (**60 s**, rejeitado no probe **antes** de decodificar/transcrever, custo ~0,2–0,5 s); para cobrir 60 s com folga use 100–110 s, e em CPU fria/lenta suba até 180 s (máximo da integração). Se quiser pior caso menor, o caminho é reduzir o teto de duração aceito (limite do módulo, não exposto como knob da persona).

Modelo (pré-provisionado **fora do git**; nada é baixado em runtime):

- asset oficial `ggml-base.bin` multilíngue do `ggerganov/whisper.cpp` (147.951.465 bytes), ex. em `%LOCALAPPDATA%\Temp\tmb-whisper-cache\models\ggml-base.bin`;
- URL pinada por commit: `https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base.bin`;
- SHA256 (LFS oid publicado pelo host): `60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe`;
- SHA1 da tabela oficial `models/README.md` do whisper.cpp: `465707469ff3a37a2b9b8d8f89f2f99de7299dac`.

Bootstrap/checagem no host (sem rede, sem chamar LLM) — são checagens **complementares**:

```powershell
# 1) o build do ffmpeg precisa ter libwhisper (o full_build do Gyan tem; build minimalista não).
#    Linha esperada: " .. whisper  A->A  Transcribe audio using whisper.cpp."
ffmpeg -hide_banner -filters | Select-String whisper

# 2) modelo presente/legível. Isto é só stat (isFile + tamanho > 0):
#    NÃO valida o filtro, NÃO prova que o modelo carrega e NÃO spawna processo.
node -e "import('./fun/utils/localTranscribe.js').then(({ describeLocalTranscriber }) => console.log(describeLocalTranscriber({ modelPath: process.env.TMB_WHISPER_MODEL || '' })))"
```

Nenhuma das duas checagens prova transcrição — só um e2e com áudio real prova (ver `tests/fun-local-transcribe.test.js`, opt-in com `TMB_WHISPER_TEST_AUDIO`). Filtro ausente ⇒ reason contratual `whisper-unsupported` (sem exceção) = contingência indisponível neste host.

Limites do módulo (contrato): buffer original ≤ **16 MiB**; duração real do container ≤ **60 s**; **1 transcrição ativa por processo** (concorrente recebe `busy` fail-fast, sem fila); `timeoutMs` é o wall budget único descrito acima, medido por relógio monotônico (`performance.now()`). Entrada confinada: a mídia é lida só por demuxers autônomos (`-protocol_whitelist file` + `-format_whitelist`; família MOV/MP4 com `-enable_drefs 0`). Containers aceitos: **ogg** (nota de voz/Opus do WhatsApp), **wav**, **mp3**, **aac**, família **mp4/m4a/mov** (3gp, 3g2, mj2), **matroska**, **webm**; o WAV intermediário é lido só como `wav`. Container fora da lista → `audio-unreadable` (a integração trata como falha normal e pede reenvio em texto; **não** é "aceita qualquer container"). `getLocalTranscriberStatus()` devolve `{ active, wedged }`: `wedged === true` é o **único** estado de retenção (filho não confirmou `close`); se o `close` chegar atrasado a vaga volta sozinha, e **só** um filho que nunca fecha exige restart do processo. `busy` em uso normal só indica concorrência e a vaga é liberada ao fim, com sucesso ou falha. Demais reasons (`timeout`, `whisper-failed`, `audio-*`, `model-*`, `ffmpeg-missing`, `whisper-unsupported`, `empty-transcript`) são falhas normais e reutilizáveis.

Comportamento do caminho de contingência:

- **Uma** tentativa primária quando armado (sem retry cego de áudio), **até uma** transcrição e **no máximo uma** chamada inicial texto-only.
- Payload texto-only vai **sem `input_audio` e sem imagens** (mídia dispara roteamento por capability no provedor). A transcrição entra como fala do membro (nível de usuário, nunca system prompt) e o `AUDIO_INPUT_PROMPT` do caminho remoto é omitido — prompt auxiliar nunca vira utterance.
- **Autoria**: áudio citado em reply mantém a distinção — a transcrição é conteúdo **atribuído** a quem enviou o áudio (bloco "Em resposta a"), nunca pedido/fala do autor; reply ao áudio citado **sem texto** usa o marcador neutro `(enviou uma resposta sem texto ao áudio citado)` em vez de inventar fala em primeira pessoa. Áudio próprio com texto/legenda real preserva os **dois** (texto do autor + transcrição).
- Quote/thread/system originais são preservados; envelope, validador, filtro de recusa e tool loop continuam os mesmos.
- **Sem duplicar mutação**: se o primário já tentou uma tool com efeito externo, o fallback é bloqueado (sem ASR, sem replay) e o bot avisa de forma **neutra** que não conseguiu terminar agora (sem afirmar que ouviu o áudio).
- Falhas degradam para mensagem curta e explícita de reenvio em texto (ou aviso de provedor quando a transcrição funcionou mas a resposta não veio); nunca vira resposta inventada. Sem bytes locais (download falhou) a resposta determinística de reenvio só vale com o LLM da persona operante; em modo econômico/master switch desligado/feature off o turno mantém o comportamento antigo (FALLBACK_LINES) **sem** LLM novo e **sem** ASR novo.
- **Lock de turno**: o escopo é adquirido de forma síncrona antes dos awaits de mídia e liberado no `finally` apenas se **este** turno o adquiriu; early returns (in-flight, no-trigger, cooldown) não liberam lock alheio.
- **Privacidade**: a transcrição em si não é gravada como mensagem do usuário nem como diagnóstico de LLM — as métricas da chamada de fallback usam `redactContent` (mantêm model/status/duração/tokens e zeram previews de prompt/resposta e mensagem de erro), o log de debug não ecoa o conteúdo e os bytes originais não são retidos (usados só naquele turno). A resposta do bot, porém, é registrada no histórico/thread como qualquer outra fala e pode refletir o que foi ouvido.

Operação: é **opt-in** por config/env; aplicar exige reiniciar **apenas o seu próprio bot** para reler `fun/config.user.json`/ambiente — não é deploy. **Atenção a pin antigo**: se o seu `fun/config.user.json` já declara `personaTranscribeTimeoutMs` explicitamente (por exemplo o valor antigo `25000`), esse valor explícito **vence** o novo default de 90 s — antes do próximo restart, suba o pin para `90000` (ou remova a chave para herdar o default). Valide sempre em config sintética/teste; esta correção nunca edita a config pessoal. Rollback: `personaAudioFallbackEnabled: false` desliga sem apagar o caminho; remover `personaTranscribeModelPath`/`TMB_WHISPER_MODEL` desarma de vez. Em ambos os casos o turno de áudio volta ao comportamento remoto original (com os retries antigos).

## Auto-aprimoramento de dados

O auto-aprimoramento audita periodicamente dados do grupo. A LLM apenas propõe achados estruturados; ela não recebe escrita no banco. A camada determinística valida schema, escopo e evidência antes de aplicar qualquer correção.

- **Evidência**: mensagens elegíveis são normalizadas, recebem hash e ficam em retenção configurável. Não persiste mídia, comandos ou conteúdo sensível.
- **Autonomia com guardrails**: correções comprovadas de baixo risco (autoria, texto, deduplicação) podem ser aplicadas; exclusões, economia, perfis sensíveis e supressões viram pendência de revisão administrativa.
- **Segurança operacional**: cada ação, rejeição ou simulação fica em auditoria; a varredura respeita `scope_key`, quiet hours, orçamento e falhas de LLM sem bloquear o bot.
- **Admin**: no dashboard, a seção **Auto-aprimoramento** permite habilitar/desabilitar, executar varredura manual, usar dry-run, consultar histórico e decidir pendências de alto risco.

Configuração recomendada em `fun/config.user.json`:

```json
{
  "selfHealEnabled": true,
  "selfHealDryRun": true,
  "selfHealIntervalMs": 600000,
  "selfHealEvidenceRetentionDays": 60,
  "selfHealMaxItemsPerRun": 50,
  "selfHealMaxCallsPerRun": 10
}
```

Comece com `selfHealDryRun: true`. Nesse modo o relatório e a trilha de auditoria são gravados, mas fatos, memórias, economia e perfis não sofrem alterações. Após revisar os achados, desative o dry-run para permitir somente ações de baixo risco comprovadas. A cobertura é incremental: lore do grupo, memórias de conversa, e verificações de economia/perfis.

## Configuração

| Arquivo | Função |
|---------|--------|
| `fun/config.user.json` | Config local (não commitar segredos) |
| `fun/config.user.example.json` | Modelo |
| `fun/config.public.json` | Overrides públicos (ex.: URL base de jobs) |
| `fun/config.js` | Merge + defaults (`DEFAULT_FUN_CONFIG` em `constants.js`) |

Campos úteis (exemplo):

```json
{
  "prefix": "/",
  "requireGroupWhitelist": true,
  "groupWhitelistJids": ["120363...@g.us"],
  "allowDm": true,
  "dataDir": "./data/fun",
  "dashboardEnabled": true,
  "dashboardPort": 8790,
  "worldAutonomous": true,
  "marketEnabled": true,
  "economyEnabled": true,
  "zenEnabled": true,
  "ollamaEnabled": true
}
```

### LLM (opcional)

Cascata de sabor / eventos / zoeira:

1. **Zen** (`zenBaseUrl`, default `http://127.0.0.1:3000`)
2. **Templates** locais se o Zen estiver indisponível ou se chamadas reais estiverem desabilitadas

O fallback Ollama está descontinuado no runtime. Testes setam `FUN_DISABLE_LIVE_LLM=1` para não bater rede.

### Narração do The Group Times

`groupNewsAudioModel` define o primeiro modelo a tentar (padrão: `gemini-3.8-flash-tts`). A ordem padrão de fallback é **3.8 Flash TTS → 3.8 Flash-Lite TTS → 3.1 Flash TTS Preview → 2.5 Pro Preview TTS → 2.5 Flash Preview TTS**. Se você escolher outro modelo da lista, ele vem primeiro e não é repetido. IDs fora da lista não são enviados ao Gemini.

Em caso de cota (`429`) ou indisponibilidade, o jornal tenta o próximo modelo da lista, mantendo as duas vozes. Se a síntese falhar, a edição ainda é publicada em texto.

As notas de voz da persona (incluindo `send_voice`) usam a mesma cascata, mas com configuração independente: `personaTtsModel` (padrão: `gemini-3.8-flash-tts`) e `personaTtsVoice` (padrão: `Puck`). TTS narra a letra; não produz música com instrumental.

### Dados e isolamento

- Default: `data/fun/` (via `TMB_DATA_DIR` definido em `start.js` **antes** de carregar o DB).
- Auth Baileys e SQLite do Fun ficam aí — não misturam com o interpreter principal.
- Economia, inventário e ranks são por **`scope_key`** (JID do grupo).

---

## Comandos (resumo)

Ajuda no zap: `/ajuda` · `/ajuda economia` · `/ajuda mundo` · `/ajuda cassino` · …

| Tema | Exemplos |
|------|----------|
| **Básico** | `/xp` `/perfil` `/rank` `/rankcoins` `/topmsg` `/daily` `/saldo` `/pay 50 @user` |
| **Economia** | `/loja` `/mercado` `/armas` `/adquirir gasolina` `/inventario` `/bazar` `/assaltar` |
| **Mundo & auto** | `/ajuda mundo` — relógio, quiet hours, notícias de mercado, negócios, jornal 23:59, conquistas |
| **Negócios** | `/negocio` `/negocio comprar barraca` `/coletar` `/negocio consertar barraca` |
| **Bolsa** | `/bolsa` `/carteira` `/bolsa comprar bombatech 3` `/bolsa vender pato 1` · web read-only `/bolsa/<id-grupo>` |
| **Conquistas** | `/conquistas` |
| **Social** | `/marry @user` `/aceitar` `/recusar` `/divorce` `/ship @a @b` |
| **Emprego** | `/emprego` `/emprego bombeiro` `/demitir sim` `/trabalhar` |
| **Jogos** | `/cf 20 cara` `/sorte` `/aposta @user 20 cara` `/dados @user 30` `/roletarussa` `/puxar` |
| **Cassino** | `/roleta` `/slot` `/crash` `/bj` `/bingo` `/torneio` `/rankcassino` |
| **Zoeira** | `/tarot` `/cancelar` `/fofoca` `/oraculo` `/illuminati` `/roast` `/lore` |
| **Persona** | Cite `bot` ou marque o bot com `@` para ele responder como um membro do grupo. Respeita quiet hours, cooldown e toggle por grupo no dashboard. |
| **Panelinhas** | `/panelinha` `/ponte` `/missao` `/squad` `/evento` |
| **Mídia** | `/fig` (legenda na mídia ou reply) `/figaudio` (vídeo → figurinha com o áudio do vídeo; foto respondendo um áudio também vale) |
| **Pacotes pessoais** | `/figpack listar` `/figpack criar Memes` `/figpack add` `/figpack enviar Memes` |
| **Mídia pública por link** | `/tok <link>` `/insta <link>` `/x <link>` `/yt <link>` |
| **Figurinhas por link** | `/figtok <link>` `/figinsta <link>` `/figx <link>` `/figyt <link>` |
| **Privado** | `/grupo` (escopo do DM, se `allowDm`) |

Os comandos por link funcionam no privado se `allowDm` estiver habilitado e o usuário estiver em pelo menos um grupo com o bot. A mídia volta no chat de onde veio o comando.

Em TikTok, Instagram e X, fotos avulsas chegam direto e álbuns de até 20 imagens abrem um seletor. Toque nas fotos para marcá-las e escolha *Enviar seleção* ou *Enviar todas*. Se os controles não estiverem disponíveis, cite o menu e responda `foto 1`, `foto enviar` ou `foto todas`. O seletor expira em dois minutos.

Em álbuns do Instagram com fotos e vídeo, o seletor também oferece *Vídeo da publicação* ou *Figurinha do vídeo*, conforme o comando usado. Para escolher essa opção por texto, cite o menu e responda `foto vídeo`.

Quando o vídeo tem som, os comandos `/figtok`, `/figinsta`, `/figx` e `/figyt` oferecem *Com áudio* e *Sem áudio*. Se os botões estiverem indisponíveis, cite o menu e responda `com áudio` ou `sem áudio`.

Lista viva e completa: `fun/formatters/helpGuide.js` + `fun/constants.js` (aliases).

### Botões, duelos e menções

Os novos menus do Fun são de uso único. Só o destinatário pode escolher uma ação no chat onde o menu apareceu. Os botões expiram e deixam de funcionar quando o bot reinicia. Se o WhatsApp não mostrar os botões, use o comando de texto correspondente.

- **Duelos.** No grupo, envie `/aposta @user 20 cara` para apostar 20 moedas em cara ou coroa, ou `/dados @user 30` para disputar 30 moedas nos dados. O adversário pode tocar em **Aceitar** ou **Recusar** no próprio desafio. Por texto, `/aceitar` e `/recusar` respondem à proposta pendente mais recente. Se houver mais de uma, use os botões da proposta desejada.
- **Persona.** Pergunte ao bot “quem são os mais ricos?” ou “como vejo meu perfil?”. A resposta pode oferecer atalhos para `/rank`, `/rankcoins`, `/rankmessages`, `/perfil` ou `/ajuda`, conforme o pedido. O comando só roda quando você o escolhe.
- **Menções.** Quando o WhatsApp disponibiliza o nome de usuário, você pode digitar `@username` nos duelos. Uma marcação nativa ou uma resposta citada tem prioridade. A persona também pode marcar um participante pelo nome quando encontra uma correspondência única no grupo. Em caso de dúvida, marque a pessoa pelo seletor do WhatsApp.

### Pacotes pessoais de figurinhas

Cada usuário pode manter até cinco pacotes no total. Use nomes distintos com até 40 caracteres. `Memes` e `memes` identificam o mesmo pacote.

1. Crie um pacote com `/figpack criar Meus memes`.
2. Responda a uma figurinha com `/figpack add` e toque no pacote desejado em até 60 segundos. Só você pode escolher. Pacotes lotados aparecem na lista sem botão. Para adicionar diretamente ou se os botões não aparecerem, responda à figurinha original com `/figpack add Meus memes`. Cada pacote comporta até 60 figurinhas de até 1 MiB cada.
3. Consulte seus pacotes com `/figpack listar`. Para remover a primeira figurinha, use `/figpack remover 1 Meus memes`.
4. Envie `/figpack enviar Meus memes` no chat onde deseja compartilhar o pacote. Os participantes podem abri-lo e salvá-lo no WhatsApp.

Os pacotes usam o autor **chupebot**. Para incluir som, responda à figurinha sonora no próprio chat. O bot aceita uma faixa Ogg Opus ou MP4/M4A de até 1 MiB e 30 segundos por figurinha, além da imagem. A reprodução depende do cliente do WhatsApp.

Também dá para digitar `/figpack add` sem citar mensagem e enviar a figurinha no mesmo chat em até 2 minutos. O bot aguarda a próxima figurinha enviada por você, detecta o som automaticamente e mostra os pacotes. Para escolher o destino antes do envio, use `/figpack add Meus memes`. Use `/figpack cancelar` para encerrar a espera.

O WhatsApp pode omitir o som ao citar uma figurinha. Nesse caso, `/figpack add` tenta recuperar o áudio da mensagem original no cache deste chat. Se faltou áudio, digite `/figpack add Meus memes` sem citar mensagem e envie a original. O bot restaura o som da mesma imagem sem ocupar outra vaga, mesmo no pacote cheio. Se o bot detectar áudio mas não conseguir lê-lo, cancela a inclusão. Para trocar uma faixa que já existe, remova a figurinha antes de adicionar a nova versão.

Confira o total e as posições dos itens com som em `/figpack listar`. Para receber a figurinha da posição 1 com áudio separadamente, use `/figpack tocar 1 Meus memes`.

Para apagar o pacote, digite `/figpack excluir Meus memes`. Confirme pelo botão ou com `/figpack confirmar <código>` em até 60 segundos. A exclusão não remove cópias que outras pessoas já salvaram.

### Piloto de figurinha com áudio

Para testar a conversão adaptativa de vídeo com áudio, acrescente `"stickerStrategy": "adaptive-cbr"` ao `fun/config.user.json` (ou ao caminho em `FUN_USER_CONFIG_PATH`) e reinicie o Fun. O FFmpeg precisa de `libwebp`, `libopus` e suporte a WebP animado. Use `"stickerStrategy": "ladder"` para voltar ao conversor padrão. `/fig` e fotos com áudio citado continuam no fluxo existente.

Com essa configuração, a opção *Com áudio* dos comandos `/figtok`, `/figinsta`, `/figx` e `/figyt` usa o CBR adaptativo, inclusive ao escolher o vídeo de um álbum. A opção *Sem áudio* usa o conversor atual.

No piloto, use `/figaudio 0-12` ou `/figaudio 0:03-0:14,5` para recortar um vídeo pela posição inicial e final. Sem trecho explícito, a estratégia usa até os 30 segundos iniciais. A busca adaptativa tem orçamento de 8 segundos. Em uma janela automática de até 6 segundos, o conversor padrão pode gerar o WebP se a busca já comprovou o alinhamento do áudio. A duração e a sincronia são verificadas antes do envio. O log registra a estratégia usada, a janela, o tamanho das mídias e o motivo de encerramento da busca.

No painel administrativo, abra **Logs** e selecione **Figurinhas CBR** (`adaptive-cbr`). A preparação e o envio são eventos separados. As métricas de preparação incluem tempo, motivo de encerramento, cadência, tamanhos e durações quando medidos. O envio indica apenas o retorno do transporte do bot. O histórico operacional fica no buffer em memória e guarda apenas métricas técnicas.

---

## Economia de 4 camadas

Mercado de rua + bolsa usam o pacote `fun/economy/`:

| Camada | Papel | Onde |
|--------|--------|------|
| **C1** Motor | tick de preço, supply/demand, clamp | `engine.js` |
| **C2** Jornalista | narrativa alinhada aos números reais | `eventPipeline.js` |
| **C3** Arquétipos | choques versionados (sem % inventado pela IA) | `archetypes.js` |
| **C4** Regulador | overheat, frequência, decepção com follow-up | `regulator.js`, `deception.js` |

Fluxo típico de evento:

1. IA (ou template) sugere **arquétipo + história** (não manda `impactPct`).
2. Catálogo resolve impacto; overheat pode forçar correção de queda.
3. Preços aplicam tick + caps (±12% por evento, floors/ceils por empresa).
4. **Copy pública** é alinhada à direção real do ticker (manchete e `%` não se contradizem).
5. Relógio do mundo (`worldAutonomous`) anuncia no grupo sem mensagem humana.

Empresas (bolsa / personalidade): BurgerZap, Uno Motors, BombaTech, Peixaria do João, Satélite BR, PatoCoin — ver `economy/companies.js`.

### Corretora web (somente leitura · isolada do admin)

Cada grupo tem a sua bolsa. O **bot manda o link já com o id do grupo** — não há seletor de grupos na web (privacidade).

| URL | Auth | O que faz |
|-----|------|-----------|
| `/bolsa/<id-grupo>` | **Público** | Só corretora: cotações, ATH, gráfico, datas, notícias |
| `/bolsa` | Público | “Use o link do zap” — **sem listar grupos** |

- **Fora** do dashboard admin (sem sidebar / groups / settings).
- APIs GET only: `/api/fun/bolsa`, `/history`, `/events` — sem compra/venda, sem eco de JID no JSON.
- Ordens **somente no WhatsApp**.
- Histórico: `fun_stock_price_history` (schema v18).
- Link no `/bolsa` do zap: `config.public.json` → `publicBaseUrl`.

Itens de rua: `shop/collectibles.js` (gasolina, armas, veículos, etc.).

---

## Mapa do código

```
fun/
  start.js              # entry: isola TMB_DATA_DIR → runtime
  runtime.js            # Baileys + reconnect + dashboard API
  index.js              # createFunModule (services + world tick)
  wizard.js             # setup de whitelist de grupos
  config.js             # load/merge config
  constants.js          # comandos, defaults, action types
  schema.js             # DDL fun_* no SQLite
  pipeline/             # onIncomingMessage
  commands/             # router + handlers por domínio
  services/             # regras de jogo (xp, market, casino…)
  economy/              # motor econômico 4 camadas
  db/                   # repositórios fun_*
  llm/                  # Zen → Ollama → template
  shop/                 # catálogo loja + collectibles
  jobs/                 # cargos CLT + tokens de teste
  formatters/           # help, cards de rank (PNG)
  utils/                # labels, stickers, quiet hours, membership
  dashboard/server.js   # API HTTP local do bot
  docs/                 # roadmap P1/P2
  scripts/              # reset mercado, limpeza de jobs de teste
```

UI administrativa: `fun_dashboard/` (Next.js, consome a API do bot).

---

## Relógio do mundo

Com `worldAutonomous: true` (default):

- Tick periódico: mercado, happy hour, eventos de escopo.
- **Quiet hours** ~1h–6h (sem spam na madrugada) — `utils/worldQuietHours.js`.
- Eventos de mercado **autônomos** não dependem de alguém mandar mensagem.

Desligar: `"worldAutonomous": false` no `config.user.json`.

---

## Testes

Na raiz:

```bash
# suite geral (inclui fun-*)
npm run test

# só economia / mercado / cassino (exemplos)
node --test --import ./tests/test-env-setup.js tests/fun-economy.test.js
node --test --import ./tests/test-env-setup.js tests/fun-market.test.js
node --test --import ./tests/test-env-setup.js tests/fun-casino.test.js
```

Arquivos relevantes: `tests/fun-*.test.js`.

---

## Scripts utilitários

```bash
# resetar preços do mercado (cuidado: estado do jogo)
node fun/scripts/reset-market-prices.mjs

# links / limpeza de dados de teste de emprego
node fun/scripts/gen-job-test-links.mjs
node fun/scripts/cleanup-job-test-data.mjs
```

---

## Princípios de produto

1. Punição **só in-game** (coins, título, rank) — nunca kick/ban por meta.
2. Drama **público e de zoeira** no grupo, não doxxing.
3. Caps de stake, cooldown e impacto de mercado.
4. Escopo por grupo (`scope_key`); identidade canônica `@s.whatsapp.net` (LID resolvido).
5. Opt-out de panelinha sempre possível.

Roadmap P1/P2 (alianças, guerra, tribunal…): [`docs/FUN-P1-P2-ROADMAP.md`](./docs/FUN-P1-P2-ROADMAP.md).

---

## Troubleshooting rápido

| Sintoma | Checagem |
|---------|----------|
| Bot não responde no grupo | JID na `groupWhitelistJids`? `requireGroupWhitelist`? |
| QR de novo toda hora | `data/fun` apagado ou outro processo no mesmo auth? |
| Mercado sem notícia | `marketEnabled` / `worldAutonomous` / quiet hours |
| Textos de IA genéricos | Zen/Ollama no ar? senão cai em template |
| Dashboard 3001 sem dados | Bot na 8790? `FUN_API_URL` apontando certo? |

---

## Licença / monorepo

Parte do repositório **TooManyBots_Interpreter**. Ver `CONTRIBUTING.md` e `Agents.md` na raiz para mapa geral e convenções de PR.


## Casas e avatares

`/casa` cria a casa padrão no escopo do grupo e, no DM, entrega um link pessoal para `/casas/{token}`. `/avatar` abre o editor do avatar no mesmo link. Em grupos, ambos os comandos apenas instruem a chamar o bot no privado.

- A casa começa com sofá e planta, permite comprar, mover e vender decoração, limpar e coletar a recompensa diária.
- Itens de avatar são liberados por nível ou comprados com coins; as compras e vendas sempre passam pelo ledger existente.
- Visitas, presentes e roubos são isolados por `scope_key`. Item roubado recebe posse plena e pode ser vendido ou presenteado pelo novo dono.
- Os links usam token aleatório de 24 bytes com hash `scrypt` e salt no banco. O token é enviado somente em DM; nunca entra em respostas da API.

Configurações novas em `fun/config.user.json`: `housesEnabled`, `avatarEnabled`, `visitsEnabled`, `giftsEnabled`, `robberyEnabled`, `houseDailyCollectMax`, `houseMaxItems`, `houseSecurityMaxLevel`, `houseRobberyCooldownMs` e `houseRobberyDailyMax`.

Tabelas: `fun_houses`, `fun_house_items`, `fun_house_visits`, `fun_house_gifts`, `fun_house_tokens`, `fun_avatar_state` e `fun_house_robberies`.
