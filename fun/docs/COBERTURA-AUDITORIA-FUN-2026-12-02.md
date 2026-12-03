# Matriz de cobertura da auditoria do fun

**2 de dezembro de 2026 · `6c00c30a5b993ca236d6fd46d9eefed8c7d610f4`**

Os revisores leram os pacotes numerados e anotaram invariantes, contraprovas e defeitos por faixa. A conferência cruzou a identidade de cada arquivo, a ordem das linhas nos pacotes e a presença de uma anotação do revisor. A matriz indica leitura estática. Os testes de comportamento estão documentados no relatório principal.

**Cobertura confirmada** de 332 arquivos versionados e 105.298 linhas em 241 pacotes, mais 7 arquivos locais e 2.369 linhas em 15 pacotes. Os seis módulos locais de desafio e o README local de cartas foram congelados por SHA-256.

[Relatório principal](AUDITORIA-LINHA-A-LINHA-FUN-2026-12-02.md)

## Frentes de revisão

| Área | Revisor GPT-6 Luna | Arquivos | Linhas | Pacotes |
| --- | --- | ---: | ---: | ---: |
| Ativos e colecionáveis | `assets_jobs` | 26 | 4.119 | 01–10 |
| Cassino e apostas | `casino_games` | 14 | 5.222 | 01–11 |
| Dashboard e casas | `dashboard` | 7 | 5.593 | 01–17 |
| Motor econômico, bolsa e esquema | `economy_balance` | 13 | 6.354 | 01–14 |
| Jogos em equipe e caos | `qa_baseline` | 11 | 4.608 | 01–10 |
| Emprego, imóveis e desafio diário | `jobs_props` | 18 | 6.127 | 01–13 |
| Carteiras, XP e ledger | `ledger` | 27 | 7.370 | 01–15 |
| Clientes e infraestrutura LLM | `llm_line` | 12 | 4.979 | 01–12 |
| Mercado e compras | `markets` | 7 | 6.182 | 01–13 |
| Mídia, imagens e áudio | `media` | 18 | 6.931 | 01–16 |
| Memória e self-heal | `memory_line` | 16 | 4.422 | 01–11 |
| Scripts, instalação e TUI | `ops` | 43 | 8.079 | 01–16 |
| Persona e ferramentas | `persona` | 23 | 6.976 | 01–21 |
| Pipeline, comandos e identidade | `pipeline` | 26 | 7.216 | 01–15 |
| Runtime, configuração e composição | `platform` | 7 | 5.711 | 01–14 |
| Relações, facções e recompensas | `social` | 32 | 7.090 | 01–14 |
| Eventos, jornal e QMP | `world_memory` | 32 | 8.319 | 01–19 |
| Módulos locais do desafio e README das cartas | `assets_jobs` | 7 | 2.369 | 01–15 |

## Ativos e colecionáveis

| Arquivo | Linhas | Identidade | Faixas e pacotes |
| --- | ---: | --- | --- |
| [fun/commands/handlers/achievements.js](../commands/handlers/achievements.js#L1) | 272 | blob `b17cc9e3fafaaf81d1ddd00c85d9c54beac17cf6` | L1–L240 (`01`) · L241–L272 (`01`) |
| [fun/commands/handlers/avatar.js](../commands/handlers/avatar.js#L1) | 13 | blob `ec72f9d1d63fb1ad473d66fa0e131cf9b957cd23` | L1–L13 (`01`) |
| [fun/commands/handlers/car.js](../commands/handlers/car.js#L1) | 248 | blob `be6b0807acd69658b314a4118293eae7ff5e0489` | L1–L240 (`01`) · L241–L248 (`01`) |
| [fun/commands/handlers/cartas.js](../commands/handlers/cartas.js#L1) | 435 | blob `e38e780a60fb59c454c75b7fd23deb2c12fc0ad5` | L1–L240 (`02`) · L241–L435 (`02`) |
| [fun/commands/handlers/house.js](../commands/handlers/house.js#L1) | 20 | blob `937ea8d45a06cad1ae6a98169136f505d072aa5b` | L1–L20 (`02`) |
| [fun/db/funAvatarRepository.js](../db/funAvatarRepository.js#L1) | 17 | blob `998653501708a06d48f49d17573b9751a03a5b7b` | L1–L17 (`02`) |
| [fun/db/funAvatarV2Repository.js](../db/funAvatarV2Repository.js#L1) | 110 | blob `07e8e37ebc833fde82646d5d4cbaa93379e21c5c` | L1–L110 (`03`) |
| [fun/db/funCarRepository.js](../db/funCarRepository.js#L1) | 250 | blob `aef92632d93eddaae6caf88d8a049ee22c31f5d4` | L1–L240 (`03`) · L241–L250 (`03`) |
| [fun/db/funCardRepository.js](../db/funCardRepository.js#L1) | 401 | blob `e5451b26e9df34b529e2033ad2476aebef8b9bb9` | L1–L240 (`04`) · L241–L401 (`04`) |
| [fun/db/funHouseRepository.js](../db/funHouseRepository.js#L1) | 76 | blob `787278914582202f4d6587ba12dbc4df4babe0a1` | L1–L76 (`05`) |
| [fun/formatters/car.js](../formatters/car.js#L1) | 32 | blob `fe9143fe7e3e24e504a740094e5a8e619a6b34da` | L1–L32 (`05`) |
| [fun/formatters/festivePalette.js](../formatters/festivePalette.js#L1) | 342 | blob `57b409ef087ee4e45363ba1081da9a9cb62c858b` | L1–L240 (`05`) · L241–L342 (`06`) |
| [fun/formatters/house.js](../formatters/house.js#L1) | 7 | blob `afcb500d19b6490aa8cfd3a8edb468d55ef1fbd8` | L1–L7 (`06`) |
| [fun/formatters/rankCard.js](../formatters/rankCard.js#L1) | 483 | blob `fb0b77f7b0a5be9ef34252ec0d8fe2393f584685` | L1–L240 (`06`) · L241–L480 (`06`) · L481–L483 (`06`) |
| [fun/messages/car.js](../messages/car.js#L1) | 6 | blob `efeb21d343ff37ffcf429d5de51d0d40b1ebe963` | L1–L6 (`07`) |
| [fun/messages/house.js](../messages/house.js#L1) | 5 | blob `0138ceb7b76b821a4cdf7095e30229ee0f974a83` | L1–L5 (`07`) |
| [fun/services/avatarService.js](../services/avatarService.js#L1) | 197 | blob `3cd272ede3965f4a9dfc69e3dad583f40f597879` | L1–L197 (`07`) |
| [fun/services/carLinkService.js](../services/carLinkService.js#L1) | 41 | blob `ed8081f99111d5ae71b7c2a3e855d01413805d57` | L1–L41 (`07`) |
| [fun/services/carService.js](../services/carService.js#L1) | 323 | blob `feefc912cade57718f4709d4362555345140c859` | L1–L240 (`07`) · L241–L323 (`08`) |
| [fun/services/giftService.js](../services/giftService.js#L1) | 30 | blob `3efb61761c19c68a05dc9d76c9d9844b3f8a4cbb` | L1–L30 (`08`) |
| [fun/services/houseLinkService.js](../services/houseLinkService.js#L1) | 29 | blob `abfce5c007797310207a1f1ddcf36ca77f7586e7` | L1–L29 (`08`) |
| [fun/services/visitService.js](../services/visitService.js#L1) | 17 | blob `1e9ee7ec926513ef06b3ae2398fe0b2563aef68b` | L1–L17 (`08`) |
| [fun/shop/avatars.js](../shop/avatars.js#L1) | 27 | blob `3d2b761ced08cd64950928bbab61e017c901b0f1` | L1–L27 (`08`) |
| [fun/shop/cards.js](../shop/cards.js#L1) | 197 | blob `fbd2712404f020b428255dd6387bf7d814e1cdee` | L1–L197 (`08`) |
| [fun/shop/collectibles.js](../shop/collectibles.js#L1) | 428 | blob `9a1ef42a735bbf0d28d4e82377feb6efc570b5af` | L1–L240 (`09`) · L241–L428 (`09`) |
| [fun/shop/houses.js](../shop/houses.js#L1) | 113 | blob `124867187899219b0d9596c8c5114edd23e213ff` | L1–L113 (`10`) |

## Cassino e apostas

| Arquivo | Linhas | Identidade | Faixas e pacotes |
| --- | ---: | --- | --- |
| [fun/casino/rouletteDealer.js](../casino/rouletteDealer.js#L1) | 302 | blob `d1b6e72e9b95beca023d007055dbbc3bd0bac38c` | L1–L240 (`01`) · L241–L302 (`01`) |
| [fun/casino/rouletteEngine.js](../casino/rouletteEngine.js#L1) | 83 | blob `e93c9879e54d61d545ff6af1250bb430a0ac1233` | L1–L83 (`01`) |
| [fun/casino/rouletteEvents.js](../casino/rouletteEvents.js#L1) | 44 | blob `664878f438aadae1adabd7f15225093bb05274f3` | L1–L44 (`01`) |
| [fun/casino/rouletteHistory.js](../casino/rouletteHistory.js#L1) | 132 | blob `02a906c6cda8a2ff29a33b031f114d5d06136ec6` | L1–L132 (`01`) |
| [fun/casino/rouletteMessages.js](../casino/rouletteMessages.js#L1) | 111 | blob `ffe46c727df996da14fbf5a163e09e69d357e14a` | L1–L111 (`02`) |
| [fun/casino/rouletteParser.js](../casino/rouletteParser.js#L1) | 115 | blob `21ad454425e24125bdf01a80f2ae342337f1d325` | L1–L115 (`02`) |
| [fun/casino/rouletteRanking.js](../casino/rouletteRanking.js#L1) | 41 | blob `7f24f950a25155f625035a04b278735c8491e298` | L1–L41 (`02`) |
| [fun/casino/rouletteStats.js](../casino/rouletteStats.js#L1) | 81 | blob `c4b63a279470725f40bf6c1d9e75264355531ad4` | L1–L81 (`02`) |
| [fun/commands/handlers/casino.js](../commands/handlers/casino.js#L1) | 1368 | blob `c0d3fa0a4877be6a1e044aa79bc477b6fe7f6b6e` | L1–L240 (`02`) · L241–L480 (`03`) · L481–L720 (`03`) · L721–L960 (`04`) · L961–L1200 (`04`) · L1201–L1368 (`05`) |
| [fun/commands/handlers/games.js](../commands/handlers/games.js#L1) | 313 | blob `31208a56d0c5d34bfcaa8cd41bc9f8e857d71b15` | L1–L240 (`05`) · L241–L313 (`05`) |
| [fun/db/funCasinoRepository.js](../db/funCasinoRepository.js#L1) | 416 | blob `4e331cadbbb18512984efa2f4928f3f3a6e609e0` | L1–L240 (`06`) · L241–L416 (`06`) |
| [fun/services/bingoLogic.js](../services/bingoLogic.js#L1) | 263 | blob `8a54d99548433fa216f7a2e9579d081da8fa334c` | L1–L240 (`07`) · L241–L263 (`07`) |
| [fun/services/casinoService.js](../services/casinoService.js#L1) | 1552 | blob `1d283dddc57bcfee6bb4d3894387ae9389a01a5d` | L1–L240 (`07`) · L241–L480 (`08`) · L481–L720 (`08`) · L721–L960 (`09`) · L961–L1200 (`09`) · L1201–L1440 (`10`) · L1441–L1552 (`10`) |
| [fun/services/gameService.js](../services/gameService.js#L1) | 401 | blob `097fbef132143f41a72e7b40461a00d04fd46b57` | L1–L240 (`10`) · L241–L401 (`11`) |

## Dashboard e casas

| Arquivo | Linhas | Identidade | Faixas e pacotes |
| --- | ---: | --- | --- |
| [fun/config.js](../config.js#L1) | 1785 | blob `80303cfa3556cb50d2a65a63605cba527c314f99` | L1–L240 (`01`) · L241–L480 (`02`) · L481–L720 (`03`) · L721–L960 (`04`) · L961–L1200 (`04`) · L1201–L1440 (`05`) · L1441–L1680 (`06`) · L1681–L1785 (`06`) |
| [fun/dashboard/logBuffer.js](../dashboard/logBuffer.js#L1) | 111 | blob `a60dd880e61d94ef45b0fab6317a6f18a627bcf9` | L1–L111 (`06`) |
| [fun/dashboard/server.js](../dashboard/server.js#L1) | 2899 | blob `c540f90763fe329996eb47d6dd81be391b21e0bf` | L1–L240 (`07`) · L241–L480 (`07`) · L481–L720 (`08`) · L721–L960 (`09`) · L961–L1200 (`10`) · L1201–L1440 (`11`) · L1441–L1680 (`11`) · L1681–L1920 (`12`) · L1921–L2160 (`12`) · L2161–L2400 (`13`) · L2401–L2640 (`13`) · L2641–L2880 (`14`) · L2881–L2899 (`14`) |
| [fun/games/routes.js](../games/routes.js#L1) | 262 | blob `b4b73abc23e978f0c152e125cc0ec9a6ed439efd` | L1–L240 (`15`) · L241–L262 (`15`) |
| [fun/services/houseMultiplayerService.js](../services/houseMultiplayerService.js#L1) | 29 | blob `c59da4c64572d340d09aadc3e7241c8a3dd985ea` | L1–L29 (`15`) |
| [fun/services/houseRealtimeService.js](../services/houseRealtimeService.js#L1) | 329 | blob `2d8067c69905962509277bce07bb451350e58a79` | L1–L240 (`16`) · L241–L329 (`16`) |
| [fun/services/houseService.js](../services/houseService.js#L1) | 178 | blob `d30dc138b1025265b18a5b213b0c94d4dfea526d` | L1–L178 (`17`) |

## Motor econômico, bolsa e esquema

| Arquivo | Linhas | Identidade | Faixas e pacotes |
| --- | ---: | --- | --- |
| [fun/commands/handlers/stock.js](../commands/handlers/stock.js#L1) | 252 | blob `66512e1544fbb58a12fb75362b6e82d248633d86` | L1–L240 (`01`) · L241–L252 (`01`) |
| [fun/db/funStockRepository.js](../db/funStockRepository.js#L1) | 427 | blob `ecd885494807497e3d82117898bce3d257e9ac9a` | L1–L240 (`01`) · L241–L427 (`02`) |
| [fun/economy/archetypes.js](../economy/archetypes.js#L1) | 437 | blob `78a6e8c156a5d1a23ecf43fba60f60d541981fdf` | L1–L240 (`02`) · L241–L437 (`03`) |
| [fun/economy/companies.js](../economy/companies.js#L1) | 247 | blob `94e86578dd80e3493d7527c0b65aa3a0134ae09a` | L1–L240 (`03`) · L241–L247 (`03`) |
| [fun/economy/deception.js](../economy/deception.js#L1) | 134 | blob `d0b7358841c56ef04c4ef0cfc6c2b59368c9aa36` | L1–L134 (`03`) |
| [fun/economy/dividends.js](../economy/dividends.js#L1) | 223 | blob `e03aeef0a1fd288cab8fabdda71496beaf2fe6c9` | L1–L223 (`04`) |
| [fun/economy/engine.js](../economy/engine.js#L1) | 344 | blob `a068425bc1a1b98fc61cdbe7f198ce4d6c14ba01` | L1–L240 (`04`) · L241–L344 (`04`) |
| [fun/economy/eventPipeline.js](../economy/eventPipeline.js#L1) | 1067 | blob `561c8c967cba1a3731d9764a11f79f39658718b8` | L1–L240 (`05`) · L241–L480 (`05`) · L481–L720 (`06`) · L721–L960 (`06`) · L961–L1067 (`06`) |
| [fun/economy/index.js](../economy/index.js#L1) | 13 | blob `ae6ee4831ba47f213db8cd852678484339ea7d45` | L1–L13 (`07`) |
| [fun/economy/math.js](../economy/math.js#L1) | 69 | blob `7d0e8092d5284a775909d4f41460d259d73eac4e` | L1–L69 (`07`) |
| [fun/economy/regulator.js](../economy/regulator.js#L1) | 211 | blob `adc7aa0e12f78bb2dfd50dc1d0453c6db3fde399` | L1–L211 (`07`) |
| [fun/schema.js](../schema.js#L1) | 1992 | blob `2732359bb61b0dcbe483b2125cfc1edb8ca9acf0` | L1–L240 (`07`) · L241–L480 (`08`) · L481–L720 (`08`) · L721–L960 (`09`) · L961–L1200 (`10`) · L1201–L1440 (`11`) · L1441–L1680 (`11`) · L1681–L1920 (`12`) · L1921–L1992 (`12`) |
| [fun/services/stockService.js](../services/stockService.js#L1) | 938 | blob `d2821203b52f38d165c8cda85d09f16f270679ad` | L1–L240 (`12`) · L241–L480 (`13`) · L481–L720 (`13`) · L721–L938 (`14`) |

## Jogos em equipe e caos

| Arquivo | Linhas | Identidade | Faixas e pacotes |
| --- | ---: | --- | --- |
| [fun/commands/handlers/gameEvent.js](../commands/handlers/gameEvent.js#L1) | 80 | blob `9ae67353643ec5b4b284c486e00d91ca2aded437` | L1–L80 (`01`) |
| [fun/games/auth.js](../games/auth.js#L1) | 202 | blob `e0a155592853c7fa1171ca75bd1355b2f8a1e35e` | L1–L202 (`01`) |
| [fun/games/engines/gridCtfEngine.js](../games/engines/gridCtfEngine.js#L1) | 44 | blob `bd81dc68d49dd553da1115a940a45fe2f4d33eba` | L1–L44 (`01`) |
| [fun/games/engines/kingOfTheHillEngine.js](../games/engines/kingOfTheHillEngine.js#L1) | 54 | blob `eb47d71f6f9c41b30ba3b729ee316be1e790235c` | L1–L54 (`01`) |
| [fun/games/engines/quizRoyaleEngine.js](../games/engines/quizRoyaleEngine.js#L1) | 978 | blob `a137eff82a42b2bc16a876d60973c10064617fdb` | L1–L240 (`02`) · L241–L480 (`02`) · L481–L720 (`03`) · L721–L960 (`03`) · L961–L978 (`03`) |
| [fun/games/engines/roundBasedGameEngine.js](../games/engines/roundBasedGameEngine.js#L1) | 657 | blob `bf68853b0bbe4d2c029b22ad531dcc776c1f5084` | L1–L240 (`04`) · L241–L480 (`04`) · L481–L657 (`05`) |
| [fun/games/engines/tacticalResolution.js](../games/engines/tacticalResolution.js#L1) | 311 | blob `4c4c061e0d964a89cb85454f0b487c872782df2c` | L1–L240 (`05`) · L241–L311 (`05`) |
| [fun/games/gameManager.js](../games/gameManager.js#L1) | 687 | blob `788946853a7be2f73466976995a34ad805d710af` | L1–L240 (`06`) · L241–L480 (`06`) · L481–L687 (`07`) |
| [fun/games/index.js](../games/index.js#L1) | 11 | blob `996c48fef54df7c391799b908067be0ccfe4f421` | L1–L11 (`07`) |
| [fun/services/chaosEventService.js](../services/chaosEventService.js#L1) | 1258 | blob `c010be1593c168becd24c50801a374fd70d6ba90` | L1–L240 (`07`) · L241–L480 (`08`) · L481–L720 (`08`) · L721–L960 (`09`) · L961–L1200 (`09`) · L1201–L1258 (`09`) |
| [fun/services/chaosService.js](../services/chaosService.js#L1) | 326 | blob `6578cfa85662e0f86025d1c31341a5df435eb47b` | L1–L240 (`10`) · L241–L326 (`10`) |

## Emprego, imóveis e desafio diário

| Arquivo | Linhas | Identidade | Faixas e pacotes |
| --- | ---: | --- | --- |
| [fun/commands/handlers/dailyChallenge.js](../commands/handlers/dailyChallenge.js#L1) | 317 | blob `59ffacdbbb8369cc1c74234428e3caeaf5f91110` | L1–L240 (`01`) · L241–L317 (`01`) |
| [fun/commands/handlers/employment.js](../commands/handlers/employment.js#L1) | 148 | blob `9924cf3eff6a2ee1cbe78c1d88b51ebe9c04d5c4` | L1–L148 (`01`) |
| [fun/commands/handlers/property.js](../commands/handlers/property.js#L1) | 246 | blob `7a790824dfe04f9d71c15b97e6aa4fbac11210fd` | L1–L240 (`02`) · L241–L246 (`02`) |
| [fun/db/funDailyChallengeRepository.js](../db/funDailyChallengeRepository.js#L1) | 520 | blob `3ddeac1571250f01b611f1c0cefdfd4f7f911819` | L1–L240 (`02`) · L241–L480 (`03`) · L481–L520 (`03`) |
| [fun/db/funJobRepository.js](../db/funJobRepository.js#L1) | 331 | blob `1161487db9940fbf1b43329e98255902fc06da7f` | L1–L240 (`03`) · L241–L331 (`04`) |
| [fun/db/funPropertyRepository.js](../db/funPropertyRepository.js#L1) | 214 | blob `4e60d828175f2181aa02d13c90b26659fd06c4fa` | L1–L214 (`04`) |
| [fun/firefighters/constants.js](../firefighters/constants.js#L1) | 174 | blob `abfa3e027a290d53ea5ca76c058082465739a023` | L1–L174 (`04`) |
| [fun/firefighters/engine.js](../firefighters/engine.js#L1) | 379 | blob `d807ab28ece059d11285c9b3533dd2191fac26d1` | L1–L240 (`05`) · L241–L379 (`05`) |
| [fun/firefighters/index.js](../firefighters/index.js#L1) | 9 | blob `79d7154d3cb4d7e30055773ddf67ae863cbee609` | L1–L9 (`05`) |
| [fun/firefighters/progression.js](../firefighters/progression.js#L1) | 64 | blob `811f82c73cd7c71d0dc66fc5ba1edec13c2ea645` | L1–L64 (`05`) |
| [fun/firefighters/rewards.js](../firefighters/rewards.js#L1) | 84 | blob `9e54ee4552b7c150e58ce0f99ebecce4747d68fe` | L1–L84 (`05`) |
| [fun/firefighters/scoring.js](../firefighters/scoring.js#L1) | 90 | blob `e6623965b841a34eb87043b34ca7895f4940d886` | L1–L90 (`05`) |
| [fun/jobs/catalog.js](../jobs/catalog.js#L1) | 110 | blob `25b78fa3f2e41c3050478fef2f1f33b86c23ac45` | L1–L110 (`06`) |
| [fun/jobs/token.js](../jobs/token.js#L1) | 74 | blob `1c772d4aa188101fef0abde9cc8436044826096d` | L1–L74 (`06`) |
| [fun/services/dailyChallengeService.js](../services/dailyChallengeService.js#L1) | 2220 | blob `cfa7925817900325c2a8c162f52fdf9b279a7dc7` | L1–L240 (`06`) · L241–L480 (`07`) · L481–L720 (`07`) · L721–L960 (`08`) · L961–L1200 (`09`) · L1201–L1440 (`09`) · L1441–L1680 (`10`) · L1681–L1920 (`10`) · L1921–L2160 (`11`) · L2161–L2220 (`11`) |
| [fun/services/jobService.js](../services/jobService.js#L1) | 630 | blob `28128ed088bf699e70ea0a9a460c9b2c82012dfa` | L1–L240 (`11`) · L241–L480 (`12`) · L481–L630 (`12`) |
| [fun/services/propertyService.js](../services/propertyService.js#L1) | 365 | blob `3da988a6e7bf6dcd376b2fc9dc07b56ca8728247` | L1–L240 (`13`) · L241–L365 (`13`) |
| [fun/shop/properties.js](../shop/properties.js#L1) | 152 | blob `ddab42c28da25919a936dc03b68d70d3691541ee` | L1–L152 (`13`) |

## Carteiras, XP e ledger

| Arquivo | Linhas | Identidade | Faixas e pacotes |
| --- | ---: | --- | --- |
| [fun/achievements/catalog.js](../achievements/catalog.js#L1) | 948 | blob `36877d643cd827df48996f76c26f000e0c30a43c` | L1–L240 (`01`) · L241–L480 (`01`) · L481–L720 (`02`) · L721–L948 (`02`) |
| [fun/commands/handlers/cadastrar.js](../commands/handlers/cadastrar.js#L1) | 29 | blob `9a125b5f4882dcb047e09b1991a6e11d34854b49` | L1–L29 (`02`) |
| [fun/commands/handlers/coins.js](../commands/handlers/coins.js#L1) | 10 | blob `6cf293dfd4598eb42c4bc9086e3a0fe02eac9015` | L1–L10 (`02`) |
| [fun/commands/handlers/daily.js](../commands/handlers/daily.js#L1) | 176 | blob `7fa88964f8035efa6fc831adca9a4587fc6fd848` | L1–L176 (`03`) |
| [fun/commands/handlers/despedidaRank.js](../commands/handlers/despedidaRank.js#L1) | 59 | blob `53302491252f8f38d8776663166d3894b5de4bd4` | L1–L59 (`03`) |
| [fun/commands/handlers/pay.js](../commands/handlers/pay.js#L1) | 162 | blob `b1a769ab9c192149d4d940cd0994fbbca408385e` | L1–L162 (`03`) |
| [fun/commands/handlers/rank.js](../commands/handlers/rank.js#L1) | 79 | blob `4424e936bce7b0467c57cb4e3531976254353091` | L1–L79 (`03`) |
| [fun/commands/handlers/rankCoins.js](../commands/handlers/rankCoins.js#L1) | 93 | blob `b9504e56e50fd33814b9ba34401cbb057106ee76` | L1–L93 (`03`) |
| [fun/commands/handlers/rankMessages.js](../commands/handlers/rankMessages.js#L1) | 67 | blob `249162f3f6a02fd66394b1a8038b8c2f6cd87651` | L1–L67 (`04`) |
| [fun/commands/handlers/xp.js](../commands/handlers/xp.js#L1) | 604 | blob `ef59452f4056b6e43c6f19961256dbd7945f70bb` | L1–L240 (`04`) · L241–L480 (`04`) · L481–L604 (`05`) |
| [fun/commands/helpers/announceAchievements.js](../commands/helpers/announceAchievements.js#L1) | 83 | blob `fab20ece362ad823aeccf611161819e92c3dcbe9` | L1–L83 (`05`) |
| [fun/db/funAccountRepository.js](../db/funAccountRepository.js#L1) | 243 | blob `0469bb62c90aaeddd26249036b3f6db80ba8e224` | L1–L240 (`05`) · L241–L243 (`05`) |
| [fun/db/funAchievementRepository.js](../db/funAchievementRepository.js#L1) | 364 | blob `e02630dad95e5265fb3e8fc424ff9e57457e88b6` | L1–L240 (`06`) · L241–L364 (`06`) |
| [fun/db/funProfileRepository.js](../db/funProfileRepository.js#L1) | 232 | blob `e67f5d2fde6f28bf906edbc0360a5603ef3a056a` | L1–L232 (`06`) |
| [fun/db/funStatsRepository.js](../db/funStatsRepository.js#L1) | 1215 | blob `4d4a81ed7de019a6b62e7f39ef069293b403d6d5` | L1–L240 (`07`) · L241–L480 (`07`) · L481–L720 (`08`) · L721–L960 (`08`) · L961–L1200 (`09`) · L1201–L1215 (`09`) |
| [fun/messages/cooldown.js](../messages/cooldown.js#L1) | 27 | blob `c74f1bc627f1dd73e1b3e3afe9a144fbce9dd6a0` | L1–L27 (`09`) |
| [fun/messages/economy.js](../messages/economy.js#L1) | 51 | blob `5f3efc1c0d620b942ed846335519ce6521c79aa8` | L1–L51 (`09`) |
| [fun/messages/errors.js](../messages/errors.js#L1) | 69 | blob `3c2c05899ac267ad5c4bcc2a21a0a2d802f9ef48` | L1–L69 (`09`) |
| [fun/messages/index.js](../messages/index.js#L1) | 58 | blob `a3a80e744568a3e683049857b9bfddbfc5fc5041` | L1–L58 (`09`) |
| [fun/services/achievementService.js](../services/achievementService.js#L1) | 1125 | blob `ffc75cc5837bfa5289ac578dbd92c69ac856ae1f` | L1–L240 (`10`) · L241–L480 (`10`) · L481–L720 (`11`) · L721–L960 (`11`) · L961–L1125 (`12`) |
| [fun/services/coinsService.js](../services/coinsService.js#L1) | 25 | blob `6eb29d1c6da4100dcf9d7fa9cbc4e3671400629a` | L1–L25 (`12`) |
| [fun/services/dailyService.js](../services/dailyService.js#L1) | 27 | blob `b91be216f3884fc506195d134033a36938f67730` | L1–L27 (`12`) |
| [fun/services/levelCurve.js](../services/levelCurve.js#L1) | 57 | blob `9d2bf00e037b37b0e524d627d268cfbac7d787b1` | L1–L57 (`12`) |
| [fun/services/profileService.js](../services/profileService.js#L1) | 924 | blob `98775708e399403af9ccd57c565f178f1f8ffddd` | L1–L240 (`12`) · L241–L480 (`13`) · L481–L720 (`13`) · L721–L924 (`14`) |
| [fun/services/rankService.js](../services/rankService.js#L1) | 67 | blob `23e8b3f0bc6eed59d15ceb74642f6baaabd551a6` | L1–L67 (`14`) |
| [fun/services/registrationService.js](../services/registrationService.js#L1) | 506 | blob `8ee0f7596303abe1cd1aa7d13e29584c2647b45b` | L1–L240 (`14`) · L241–L480 (`15`) · L481–L506 (`15`) |
| [fun/services/xpService.js](../services/xpService.js#L1) | 70 | blob `2ece1d13575b5e2858b5ac1e92fc272d1b92dfdb` | L1–L70 (`15`) |

## Clientes e infraestrutura LLM

| Arquivo | Linhas | Identidade | Faixas e pacotes |
| --- | ---: | --- | --- |
| [fun/db/funLlmRepository.js](../db/funLlmRepository.js#L1) | 476 | blob `3cf84d42a05a44be303ecee02ecd21c917cd9970` | L1–L240 (`01`) · L241–L476 (`01`) |
| [fun/llm/flavorService.js](../llm/flavorService.js#L1) | 1822 | blob `574d1b6a70b77a716334d07d6877905de11d4bbb` | L1–L240 (`02`) · L241–L480 (`03`) · L481–L720 (`04`) · L721–L960 (`05`) · L961–L1200 (`05`) · L1201–L1440 (`06`) · L1441–L1680 (`06`) · L1681–L1822 (`07`) |
| [fun/llm/llmGovernance.js](../llm/llmGovernance.js#L1) | 277 | blob `dcd5b8c9a42f6cf5f99b9bd13bd6be92f6fad5eb` | L1–L240 (`07`) · L241–L277 (`07`) |
| [fun/llm/llmLogger.js](../llm/llmLogger.js#L1) | 217 | blob `d4c1e0d3b714e9cc3443b0cb2706f98cc66f9ca2` | L1–L217 (`08`) |
| [fun/llm/llmMetrics.js](../llm/llmMetrics.js#L1) | 192 | blob `4c328154c61ef6f50037953c157af24fb7f43719` | L1–L192 (`08`) |
| [fun/llm/ollamaClient.js](../llm/ollamaClient.js#L1) | 334 | blob `05eb7fce6c005e62fe2b564d34069e2b3ce0f431` | L1–L240 (`08`) · L241–L334 (`09`) |
| [fun/llm/openaiClient.js](../llm/openaiClient.js#L1) | 646 | blob `6f45a09eb7df61983222e4d14d8de1fd0a12a449` | L1–L240 (`09`) · L241–L480 (`10`) · L481–L646 (`10`) |
| [fun/llm/providers.js](../llm/providers.js#L1) | 261 | blob `20ff0546891ad090537ed5f6ece00b94882d114f` | L1–L240 (`11`) · L241–L261 (`11`) |
| [fun/llm/smokeTest.js](../llm/smokeTest.js#L1) | 301 | blob `df526b9a2cdfdf1330479eb3f11e7e66ac1de41c` | L1–L240 (`11`) · L241–L301 (`11`) |
| [fun/llm/zenEndpoint.js](../llm/zenEndpoint.js#L1) | 61 | blob `3c5c8210f2f59865460e46f9893cfe8b5f9821ca` | L1–L61 (`12`) |
| [fun/llm/zenHealthCheck.js](../llm/zenHealthCheck.js#L1) | 84 | blob `6b73260e5059fa7a97ad2325105a9dfb97a418e6` | L1–L84 (`12`) |
| [fun/llm/zenTaskParams.js](../llm/zenTaskParams.js#L1) | 308 | blob `492b4adb16210904db77c9b8c28b14c0aa0f203d` | L1–L240 (`12`) · L241–L308 (`12`) |

## Mercado e compras

| Arquivo | Linhas | Identidade | Faixas e pacotes |
| --- | ---: | --- | --- |
| [fun/commands/handlers/market.js](../commands/handlers/market.js#L1) | 1312 | blob `b957da4a23bd219c1128b75ddc961eb08f48fee7` | L1–L240 (`01`) · L241–L480 (`01`) · L481–L720 (`02`) · L721–L960 (`02`) · L961–L1200 (`03`) · L1201–L1312 (`03`) |
| [fun/commands/handlers/shop.js](../commands/handlers/shop.js#L1) | 220 | blob `2080f3bcc303dacb98d6d6c683d7b9243b3b95e5` | L1–L220 (`03`) |
| [fun/db/funMarketRepository.js](../db/funMarketRepository.js#L1) | 799 | blob `6870092ffc51114d895138e7807c03369ecee5f6` | L1–L240 (`04`) · L241–L480 (`04`) · L481–L720 (`05`) · L721–L799 (`05`) |
| [fun/services/cardService.js](../services/cardService.js#L1) | 444 | blob `ce371686e8144f602905dae85eeaf1fd84442756` | L1–L240 (`05`) · L241–L444 (`06`) |
| [fun/services/marketService.js](../services/marketService.js#L1) | 3040 | blob `a6aca83bd08e1a44c14a49091e3b926b12b0482e` | L1–L240 (`06`) · L241–L480 (`07`) · L481–L720 (`07`) · L721–L960 (`08`) · L961–L1200 (`08`) · L1201–L1440 (`09`) · L1441–L1680 (`09`) · L1681–L1920 (`10`) · L1921–L2160 (`10`) · L2161–L2400 (`11`) · L2401–L2640 (`11`) · L2641–L2880 (`12`) · L2881–L3040 (`12`) |
| [fun/services/shopService.js](../services/shopService.js#L1) | 227 | blob `b1f12c3832c64e5137c5bb732567fff8c594ccf8` | L1–L227 (`13`) |
| [fun/shop/catalog.js](../shop/catalog.js#L1) | 140 | blob `fd83f463c4c87e359b60ee3d7fe86dc357f1f33b` | L1–L140 (`13`) |

## Mídia, imagens e áudio

| Arquivo | Linhas | Identidade | Faixas e pacotes |
| --- | ---: | --- | --- |
| [fun/commands/handlers/figAudio.js](../commands/handlers/figAudio.js#L1) | 326 | blob `0963ab0f9d568333f8885ec196d67414bfcbc78e` | L1–L240 (`01`) · L241–L326 (`01`) |
| [fun/commands/handlers/image.js](../commands/handlers/image.js#L1) | 166 | blob `4580d532fe1b6969f3f700fd8844cff982e6e3e6` | L1–L166 (`01`) |
| [fun/commands/handlers/reaction.js](../commands/handlers/reaction.js#L1) | 309 | blob `6cb13b332dc6718d8e4b86ca5375974ff09849ec` | L1–L240 (`02`) · L241–L309 (`02`) |
| [fun/commands/handlers/sticker.js](../commands/handlers/sticker.js#L1) | 136 | blob `41e7c3a20302df8683a02b57ad85a519a2c79c9d` | L1–L136 (`02`) |
| [fun/db/funImageGenerationRepository.js](../db/funImageGenerationRepository.js#L1) | 106 | blob `0c2e595cb3ae9f0c39d8ce52057824cc4dfcfb95` | L1–L106 (`02`) |
| [fun/db/funSoundSystemRepository.js](../db/funSoundSystemRepository.js#L1) | 128 | blob `4e2c02a842c37ef8cbced9454f121231a24d2ecf` | L1–L128 (`03`) |
| [fun/formatters/rankCardImage.js](../formatters/rankCardImage.js#L1) | 1512 | blob `d32bfed9df2b465281f01553e5433667ba8ebd46` | L1–L240 (`03`) · L241–L480 (`04`) · L481–L720 (`04`) · L721–L960 (`05`) · L961–L1200 (`05`) · L1201–L1440 (`06`) · L1441–L1512 (`06`) |
| [fun/services/carRenderer.js](../services/carRenderer.js#L1) | 462 | blob `1ffd55b1926a9ea5c8349fb4fa18431835e8c348` | L1–L240 (`07`) · L241–L462 (`08`) |
| [fun/services/geminiTtsService.js](../services/geminiTtsService.js#L1) | 431 | blob `47ae90c766f9257950d52fa735f2ddfbe027a554` | L1–L240 (`08`) · L241–L431 (`09`) |
| [fun/services/imageGenerationService.js](../services/imageGenerationService.js#L1) | 581 | blob `aebbf1e3565377b335ca888d01ed8b18a88ffc72` | L1–L240 (`09`) · L241–L480 (`10`) · L481–L581 (`10`) |
| [fun/services/personaStickerCatalog.js](../services/personaStickerCatalog.js#L1) | 106 | blob `aee59c6eac3f55f6321a11e36af85a259aee1c04` | L1–L106 (`10`) |
| [fun/services/reactionMediaService.js](../services/reactionMediaService.js#L1) | 464 | blob `b8ad6d6675ea7d4c03c9b46d0e70b28d5445dd0b` | L1–L240 (`11`) · L241–L464 (`11`) |
| [fun/services/soundSystemService.js](../services/soundSystemService.js#L1) | 171 | blob `889053d0880c3dd00e8240bb88ebd8d28677564e` | L1–L171 (`11`) |
| [fun/utils/audioTranscode.js](../utils/audioTranscode.js#L1) | 144 | blob `423e8f311335670e672ca658bca423b15e45e49b` | L1–L144 (`12`) |
| [fun/utils/localTranscribe.js](../utils/localTranscribe.js#L1) | 700 | blob `9f670b619797804b95c20f93a74b4d3de1c3bfcd` | L1–L240 (`12`) · L241–L480 (`13`) · L481–L700 (`13`) |
| [fun/utils/mediaDownload.js](../utils/mediaDownload.js#L1) | 501 | blob `1362f1c9b27f061083e37b7bf5adbc018d97cdea` | L1–L240 (`14`) · L241–L480 (`14`) · L481–L501 (`14`) |
| [fun/utils/stickerConvert.js](../utils/stickerConvert.js#L1) | 358 | blob `ae751d321cae89c571117b9c6a302b9f07d3b581` | L1–L240 (`15`) · L241–L358 (`15`) |
| [fun/utils/videoAudioTrack.js](../utils/videoAudioTrack.js#L1) | 330 | blob `0601c7fff2ca4e1a73ee019ac43be5856eff831a` | L1–L240 (`15`) · L241–L330 (`16`) |

## Memória e self-heal

| Arquivo | Linhas | Identidade | Faixas e pacotes |
| --- | ---: | --- | --- |
| [fun/commands/handlers/memory.js](../commands/handlers/memory.js#L1) | 138 | blob `1be8824ec59b78b00835ea66a8019ce0e063419e` | L1–L138 (`01`) |
| [fun/db/funConversationMemoryRepository.js](../db/funConversationMemoryRepository.js#L1) | 32 | blob `429116091b2e3afccce364f29406d18dbbe1758e` | L1–L32 (`01`) |
| [fun/db/funEvidenceRepository.js](../db/funEvidenceRepository.js#L1) | 75 | blob `9cd692acf2cedcee4ec46014eb15a80d2aa16382` | L1–L75 (`01`) |
| [fun/db/funMemoryRepository.js](../db/funMemoryRepository.js#L1) | 454 | blob `3bc22a0ec21dab0563cb4b4fc22787c9d339027e` | L1–L240 (`02`) · L241–L454 (`02`) |
| [fun/services/groupMemoryService.js](../services/groupMemoryService.js#L1) | 1925 | blob `7c88e6562fc69a54229cef384b9d24fe38f013e0` | L1–L240 (`03`) · L241–L480 (`03`) · L481–L720 (`04`) · L721–L960 (`04`) · L961–L1200 (`05`) · L1201–L1440 (`05`) · L1441–L1680 (`06`) · L1681–L1920 (`06`) · L1921–L1925 (`06`) |
| [fun/services/loreReconciliationService.js](../services/loreReconciliationService.js#L1) | 300 | blob `0c97be977c9a0ade0f98d554b981c7d42e0e4f14` | L1–L240 (`07`) · L241–L300 (`07`) |
| [fun/services/memoryDecayService.js](../services/memoryDecayService.js#L1) | 26 | blob `db0d0b7782456b71b854e162f4d3b120584263ad` | L1–L26 (`07`) |
| [fun/services/memoryIngestionService.js](../services/memoryIngestionService.js#L1) | 90 | blob `02d2227be41c882d34f85143172a3397c888f536` | L1–L90 (`07`) |
| [fun/services/memoryRetrievalService.js](../services/memoryRetrievalService.js#L1) | 37 | blob `893cad25863238605eb3a3c2b26eb8d102b9d4ba` | L1–L37 (`08`) |
| [fun/services/newsService.js](../services/newsService.js#L1) | 897 | blob `2161df18079f4f89ecfc6248019953c3be0af5cc` | L1–L240 (`08`) · L241–L480 (`09`) · L481–L720 (`09`) · L721–L897 (`10`) |
| [fun/services/selfHealingService.js](../services/selfHealingService.js#L1) | 112 | blob `c1af85e5784dee240f37b6de47080ba113a5d281` | L1–L112 (`10`) |
| [fun/services/selfHealingValidators.js](../services/selfHealingValidators.js#L1) | 30 | blob `2712de3811e788dc8cd1d0de92cc7ab153c29c41` | L1–L30 (`10`) |
| [fun/services/socialMemoryService.js](../services/socialMemoryService.js#L1) | 96 | blob `fd245a0a63fb80a6f4f4b4421b79e45841188c8d` | L1–L96 (`11`) |
| [fun/utils/factTemporalContext.js](../utils/factTemporalContext.js#L1) | 48 | blob `f6d7fdbd4fc436fef0fbc93d299ce15e1b0d68dd` | L1–L48 (`11`) |
| [fun/utils/retractionIntent.js](../utils/retractionIntent.js#L1) | 83 | blob `02f51fe5e98d43d073aee8d0e2ab9d365193b221` | L1–L83 (`11`) |
| [fun/utils/textSimilarity.js](../utils/textSimilarity.js#L1) | 79 | blob `b496d03b55b4fe6d2f8048cbec645194cd3edb47` | L1–L79 (`11`) |

## Scripts, instalação e TUI

| Arquivo | Linhas | Identidade | Faixas e pacotes |
| --- | ---: | --- | --- |
| [fun/db/funActionRepository.js](../db/funActionRepository.js#L1) | 173 | blob `a251398afef3f9373b1b83f0d825b6c784644fbe` | L1–L173 (`01`) |
| [fun/db/funEffectsRepository.js](../db/funEffectsRepository.js#L1) | 299 | blob `f935cee7220c86b179e7b6028c7859984f8c0291` | L1–L240 (`01`) · L241–L299 (`01`) |
| [fun/db/funSelfHealRepository.js](../db/funSelfHealRepository.js#L1) | 23 | blob `5d0587b8d557d9f61d372b718ad511c98faa019e` | L1–L23 (`01`) |
| [fun/db/funSnapshotRepository.js](../db/funSnapshotRepository.js#L1) | 144 | blob `f54cbf834080ad5e57f72a0a844eac26f851e1ce` | L1–L144 (`02`) |
| [fun/db/funUserPrefsRepository.js](../db/funUserPrefsRepository.js#L1) | 86 | blob `6eba3a0e71139169dc981c8a3c36570c6e9c1991` | L1–L86 (`02`) |
| [fun/docs/FUN-P1-P2-ROADMAP.md](FUN-P1-P2-ROADMAP.md#L1) | 222 | blob `43062add5a6bea28f77fff9fa09ccb2f0f574f5b` | L1–L222 (`02`) |
| [fun/docs/LLM-SUBUTILIZACAO.md](LLM-SUBUTILIZACAO.md#L1) | 180 | blob `056a47e9315485c106398ea733d8b2efcc654455` | L1–L180 (`03`) |
| [fun/env.js](../env.js#L1) | 266 | blob `66b65ff854ad67cfeaf3bc9d6c6bc7f5595b7946` | L1–L240 (`03`) · L241–L266 (`03`) |
| [fun/scripts/cleanup-job-test-data.mjs](../scripts/cleanup-job-test-data.mjs#L1) | 116 | blob `d812034de77cc0210e77773f08e6106dae7620d2` | L1–L116 (`04`) |
| [fun/scripts/cleanup-test-coins.mjs](../scripts/cleanup-test-coins.mjs#L1) | 135 | blob `f578357714607f89b11842d1d30fddde6916911a` | L1–L135 (`04`) |
| [fun/scripts/force-restock.mjs](../scripts/force-restock.mjs#L1) | 100 | blob `d3d6bf39a7c634f9aaf4701bd21bbed53d2d7d0f` | L1–L100 (`04`) |
| [fun/scripts/gen-job-test-links.mjs](../scripts/gen-job-test-links.mjs#L1) | 127 | blob `2d3175f4313592b5670b1ad9915eebc998bf892e` | L1–L127 (`04`) |
| [fun/scripts/inspect-group-coins.mjs](../scripts/inspect-group-coins.mjs#L1) | 98 | blob `f319419ef600750a7e736f075ea662e195b373ca` | L1–L98 (`04`) |
| [fun/scripts/live-market-coherence.mjs](../scripts/live-market-coherence.mjs#L1) | 256 | blob `f544c69acc8f239048706a6db88b7ab474c86743` | L1–L240 (`05`) · L241–L256 (`05`) |
| [fun/scripts/probe-flip-bias.mjs](../scripts/probe-flip-bias.mjs#L1) | 61 | blob `6a69676251b4ac98ca2b658004c1276a2401e616` | L1–L61 (`05`) |
| [fun/scripts/probe-glm-live-botpath.mjs](../scripts/probe-glm-live-botpath.mjs#L1) | 92 | blob `85fc2b8f7aebcf4a256016a1de244df5da3b683c` | L1–L92 (`05`) |
| [fun/scripts/probe-glm-params.mjs](../scripts/probe-glm-params.mjs#L1) | 47 | blob `c5ba5950555b354c52d6182fcdb511f0e68f4346` | L1–L47 (`05`) |
| [fun/scripts/probe-glm52-eval.mjs](../scripts/probe-glm52-eval.mjs#L1) | 259 | blob `1d5c7a7e9c4964fa294166bd009feab3af2995a0` | L1–L240 (`06`) · L241–L259 (`06`) |
| [fun/scripts/probe-group-times.mjs](../scripts/probe-group-times.mjs#L1) | 173 | blob `90b4a6be29d4895df0e66bd1b73bc763a75c8fee` | L1–L173 (`06`) |
| [fun/scripts/probe-live-real-data.mjs](../scripts/probe-live-real-data.mjs#L1) | 414 | blob `ad28573f7d8c7cc894fa51aa306b686184f54f12` | L1–L240 (`07`) · L241–L414 (`07`) |
| [fun/scripts/probe-marry-live.mjs](../scripts/probe-marry-live.mjs#L1) | 271 | blob `fffa97bb59e20eacf0dadde3d8358ab0cb0604df` | L1–L240 (`07`) · L241–L271 (`08`) |
| [fun/scripts/probe-model-compare.mjs](../scripts/probe-model-compare.mjs#L1) | 639 | blob `7b6c5199961bd205184d490c8e6e8905d5b4b80e` | L1–L240 (`08`) · L241–L480 (`08`) · L481–L639 (`09`) |
| [fun/scripts/probe-qmp-zen-live.mjs](../scripts/probe-qmp-zen-live.mjs#L1) | 439 | blob `d05f0c897e87e7dd21a493a8b5f21d02508b38af` | L1–L240 (`09`) · L241–L439 (`09`) |
| [fun/scripts/probe-roulette-dealer.mjs](../scripts/probe-roulette-dealer.mjs#L1) | 92 | blob `633c991d708dca8e3f9ed649d8463cfa4e927cc2` | L1–L92 (`10`) |
| [fun/scripts/probe-zen-invent.mjs](../scripts/probe-zen-invent.mjs#L1) | 157 | blob `703625848b89bfdc3279233ddee56fd4f6f30d3b` | L1–L157 (`10`) |
| [fun/scripts/reset-market-prices.mjs](../scripts/reset-market-prices.mjs#L1) | 162 | blob `50b113c60bd476102fba0ad2f8592fb0d7f39414` | L1–L162 (`10`) |
| [fun/scripts/setupWizard.js](../scripts/setupWizard.js#L1) | 714 | blob `35af8ba5d093e1c62e69dbaf6aaaea63493d7e69` | L1–L240 (`11`) · L241–L480 (`11`) · L481–L714 (`12`) |
| [fun/scripts/test-game.mjs](../scripts/test-game.mjs#L1) | 240 | blob `1fd82e681cb654836260c53beea0acb05073035a` | L1–L240 (`12`) |
| [fun/services/changelogService.js](../services/changelogService.js#L1) | 405 | blob `3bd7ce1df9efc8fb072082866dba5590cf582aa3` | L1–L240 (`13`) · L241–L405 (`13`) |
| [fun/start.js](../start.js#L1) | 61 | blob `a121c5f00b4ba5350544a339c7faa46d998af052` | L1–L61 (`13`) |
| [fun/tui/ansi.js](../tui/ansi.js#L1) | 116 | blob `a216b09dcd8936aff119475d658cec025264256a` | L1–L116 (`13`) |
| [fun/tui/auditBus.js](../tui/auditBus.js#L1) | 295 | blob `8d688b10ca03537ecdff4e2132d2fb599a9f19b5` | L1–L240 (`14`) · L241–L295 (`14`) |
| [fun/tui/index.js](../tui/index.js#L1) | 159 | blob `009989e8deeb6e5777763b9e4e6b5af0f15f6ff5` | L1–L159 (`14`) |
| [fun/tui/panels/auditPanel.js](../tui/panels/auditPanel.js#L1) | 138 | blob `69345ad01ecb6bd6b03cee6280567e476d11bb24` | L1–L138 (`14`) |
| [fun/tui/panels/economyPanel.js](../tui/panels/economyPanel.js#L1) | 88 | blob `717498e4af1616c0f1bd0e5609721b4c59654296` | L1–L88 (`15`) |
| [fun/tui/panels/groupsPanel.js](../tui/panels/groupsPanel.js#L1) | 74 | blob `18f3cb3e10cebc374aeae2f4a9442835061192c2` | L1–L74 (`15`) |
| [fun/tui/panels/healthPanel.js](../tui/panels/healthPanel.js#L1) | 113 | blob `878cdbb197cc90fad80f07eb912b892051611c06` | L1–L113 (`15`) |
| [fun/tui/panels/llmPanel.js](../tui/panels/llmPanel.js#L1) | 85 | blob `b0e290e3590af5ef4cefff51a96e787097709aba` | L1–L85 (`15`) |
| [fun/tui/plainLogger.js](../tui/plainLogger.js#L1) | 42 | blob `9f36e8a45764c47aee88ead9d89ab9eaa1eb1ecf` | L1–L42 (`15`) |
| [fun/tui/renderer.js](../tui/renderer.js#L1) | 171 | blob `13c18889511ff83ab44180d27dafbb931f3b8b24` | L1–L171 (`16`) |
| [fun/utils/retry.js](../utils/retry.js#L1) | 46 | blob `88e75a3aa17b3d92e1f31cbafe86f282119402b7` | L1–L46 (`16`) |
| [fun/utils/worldQuietHours.js](../utils/worldQuietHours.js#L1) | 53 | blob `cc80aee5e55981bd57d28e950b5b4fc412054c86` | L1–L53 (`16`) |
| [fun/wizard.js](../wizard.js#L1) | 248 | blob `56f5d8b9902c06781edc88f340369a998358e64d` | L1–L240 (`16`) · L241–L248 (`16`) |

## Persona e ferramentas

| Arquivo | Linhas | Identidade | Faixas e pacotes |
| --- | ---: | --- | --- |
| [fun/db/funPersonaAutonomyRepository.js](../db/funPersonaAutonomyRepository.js#L1) | 144 | blob `8f040862dfcf709f6395888045752f6795087c75` | L1–L144 (`01`) |
| [fun/db/funPersonaFollowupRepository.js](../db/funPersonaFollowupRepository.js#L1) | 149 | blob `5fa13f44ee8c867660fa8be8103a0f474fa3808b` | L1–L149 (`01`) |
| [fun/db/funPersonaIdentityRepository.js](../db/funPersonaIdentityRepository.js#L1) | 109 | blob `8ad762caf643e4601b3cede2703e0df95da4b0dd` | L1–L109 (`01`) |
| [fun/db/funPersonaRecentMessageRepository.js](../db/funPersonaRecentMessageRepository.js#L1) | 164 | blob `548598f7859635cc87d269290cc9efd615fc7148` | L1–L164 (`02`) |
| [fun/db/funPersonaRepository.js](../db/funPersonaRepository.js#L1) | 263 | blob `89f4cef80a1ca136348121e6cf9c0277e602040e` | L1–L240 (`02`) · L241–L263 (`02`) |
| [fun/db/funPersonaSocialHintRepository.js](../db/funPersonaSocialHintRepository.js#L1) | 78 | blob `c116714dcf3c66667d525a0c87c01577ddffa258` | L1–L78 (`02`) |
| [fun/services/personaAutonomyPolicy.js](../services/personaAutonomyPolicy.js#L1) | 181 | blob `3e982dbf81c8b2133afbc2b61581101c31808c16` | L1–L181 (`03`) |
| [fun/services/personaChemistryService.js](../services/personaChemistryService.js#L1) | 238 | blob `2c1a87199de6f26ed57d739e244a89ba726f6b65` | L1–L238 (`03`) |
| [fun/services/personaContextService.js](../services/personaContextService.js#L1) | 115 | blob `9c42b3e926a1011a3f141eb8480320e3ac65ec8c` | L1–L115 (`04`) |
| [fun/services/personaFollowupService.js](../services/personaFollowupService.js#L1) | 168 | blob `aa19fd5f25fa35c3a8f4cd2aac1c614142054d9c` | L1–L168 (`04`) |
| [fun/services/personaIdentityService.js](../services/personaIdentityService.js#L1) | 58 | blob `cdfb0cf517a878619ad1c23ab5e5f23235fba03a` | L1–L58 (`04`) |
| [fun/services/personaOpportunityDetector.js](../services/personaOpportunityDetector.js#L1) | 733 | blob `5db4115d5bd20f4b95c9f5a9c7f55abbcdad6f5e` | L1–L240 (`05`) · L241–L480 (`06`) · L481–L720 (`07`) · L721–L733 (`07`) |
| [fun/services/personaPromptBuilder.js](../services/personaPromptBuilder.js#L1) | 290 | blob `5ad62fc6c835ba45203df348f208d8d24f3047be` | L1–L240 (`08`) · L241–L290 (`08`) |
| [fun/services/personaService.js](../services/personaService.js#L1) | 2261 | blob `b1511c3e979340c3d471ad456963b347452b85c5` | L1–L240 (`09`) · L241–L480 (`09`) · L481–L720 (`10`) · L721–L960 (`11`) · L961–L1200 (`12`) · L1201–L1440 (`13`) · L1441–L1680 (`14`) · L1681–L1920 (`15`) · L1921–L2160 (`16`) · L2161–L2261 (`16`) |
| [fun/services/personaSocialHintService.js](../services/personaSocialHintService.js#L1) | 242 | blob `68f7744fe4bab647dc11d70c10f44d77d1d7c04c` | L1–L240 (`17`) · L241–L242 (`17`) |
| [fun/services/personaStyleDeriver.js](../services/personaStyleDeriver.js#L1) | 189 | blob `1c8922a1432adff4b74046e975d3b0fa4fb1bff8` | L1–L189 (`17`) |
| [fun/services/personaToolExecutor.js](../services/personaToolExecutor.js#L1) | 776 | blob `fb1a69fdc7f0469a4e47a03669ee0a27cddcaf31` | L1–L240 (`18`) · L241–L480 (`18`) · L481–L720 (`19`) · L721–L776 (`19`) |
| [fun/services/personaToolProtocol.js](../services/personaToolProtocol.js#L1) | 263 | blob `000c0ccf3568b7985108d6e12c44cd91cf9e5f6f` | L1–L240 (`20`) · L241–L263 (`20`) |
| [fun/services/personaTriggerDetector.js](../services/personaTriggerDetector.js#L1) | 172 | blob `5a6bdce5a14fa4a6fbc0a7e8051d71a47879389a` | L1–L172 (`21`) |
| [fun/services/roastService.js](../services/roastService.js#L1) | 219 | blob `6bcfbea608297e98ef693494cb97f924a541dde1` | L1–L219 (`21`) |
| [fun/utils/flavorLore.js](../utils/flavorLore.js#L1) | 84 | blob `4a6a831302ea5f91bc86243b154512f0828c1503` | L1–L84 (`21`) |
| [fun/utils/llmPayloadSanitizer.js](../utils/llmPayloadSanitizer.js#L1) | 57 | blob `13cb35706aa9c05f3e304b80c797a5979832d2b2` | L1–L57 (`21`) |
| [fun/utils/promptFactSanitizer.js](../utils/promptFactSanitizer.js#L1) | 23 | blob `a18267a021e2200d903b4aba121ac94e9e7ed2a7` | L1–L23 (`21`) |

## Pipeline, comandos e identidade

| Arquivo | Linhas | Identidade | Faixas e pacotes |
| --- | ---: | --- | --- |
| [fun/commandQueueRouting.js](../commandQueueRouting.js#L1) | 21 | blob `c6bd1f5826187183e8fc10a22d79e2c4360e82f4` | L1–L21 (`01`) |
| [fun/commands/catalog.js](../commands/catalog.js#L1) | 1137 | blob `3f11de4747b1e949343cfdcbbe9c8cd3e5001967` | L1–L240 (`01`) · L241–L480 (`01`) · L481–L720 (`02`) · L721–L960 (`02`) · L961–L1137 (`03`) |
| [fun/commands/handlers/atualizacao.js](../commands/handlers/atualizacao.js#L1) | 51 | blob `de3ba4254752887fc617d7f239ecff2df8c60a10` | L1–L51 (`03`) |
| [fun/commands/handlers/groupAdmin.js](../commands/handlers/groupAdmin.js#L1) | 357 | blob `fa602f51cca5bb53cb0d0015ab1b51dbcdad06e4` | L1–L240 (`03`) · L241–L357 (`03`) |
| [fun/commands/handlers/groupScope.js](../commands/handlers/groupScope.js#L1) | 99 | blob `15d33c9f62fc8994f0390e41e6e31124e47c5d55` | L1–L99 (`04`) |
| [fun/commands/handlers/help.js](../commands/handlers/help.js#L1) | 13 | blob `36d5ca2a5c3d0e2f831f8afb5bcfeda78f0c3321` | L1–L13 (`04`) |
| [fun/commands/handlers/inativos.js](../commands/handlers/inativos.js#L1) | 97 | blob `124b9047fdd97c5d2bd691979698c0f4fde88354` | L1–L97 (`04`) |
| [fun/commands/handlers/nsfwForce.js](../commands/handlers/nsfwForce.js#L1) | 53 | blob `73b5c54e8e1e37a3d2d03388d9d68d923fe782f6` | L1–L53 (`04`) |
| [fun/commands/handlers/nsfwVote.js](../commands/handlers/nsfwVote.js#L1) | 195 | blob `2edf5c0a0bc7cf233ecb599a983e0c3922e8437d` | L1–L195 (`04`) |
| [fun/commands/handlers/roles.js](../commands/handlers/roles.js#L1) | 116 | blob `55d2d97e3dc29fd5208820537fe9a83976df950a` | L1–L116 (`04`) |
| [fun/commands/router.js](../commands/router.js#L1) | 638 | blob `6f98963d512814145a97823b151ebae301064ccc` | L1–L240 (`05`) · L241–L480 (`05`) · L481–L638 (`06`) |
| [fun/db/funGroupRepository.js](../db/funGroupRepository.js#L1) | 409 | blob `54b252903499d00010fe8e494e764d2fe75550cd` | L1–L240 (`06`) · L241–L409 (`07`) |
| [fun/db/funNsfwVoteRepository.js](../db/funNsfwVoteRepository.js#L1) | 197 | blob `ea6bc1021e3428994b9fdf24fd728100a4d4577d` | L1–L197 (`07`) |
| [fun/formatters/helpGuide.js](../formatters/helpGuide.js#L1) | 485 | blob `8725060b9d6f8eb030fe4fc9472599763cb12023` | L1–L240 (`08`) · L241–L480 (`08`) · L481–L485 (`08`) |
| [fun/formatters/panelinhaGuide.js](../formatters/panelinhaGuide.js#L1) | 69 | blob `9f10d4ae7ccb8b8752d1c467fa3078167040079c` | L1–L69 (`08`) |
| [fun/pipeline/onIncomingMessage.js](../pipeline/onIncomingMessage.js#L1) | 1435 | blob `1b7129d3614f2b8f11c4222cf7563f8109a14d22` | L1–L240 (`09`) · L241–L480 (`09`) · L481–L720 (`10`) · L721–L960 (`10`) · L961–L1200 (`11`) · L1201–L1435 (`11`) |
| [fun/services/funNsfwService.js](../services/funNsfwService.js#L1) | 95 | blob `f82f2c19fa88ff6837fc48bf09a4c89ee668252a` | L1–L95 (`11`) |
| [fun/services/groupAdminService.js](../services/groupAdminService.js#L1) | 186 | blob `9fe653282c8cac538320a326bef125753dfdac0b` | L1–L186 (`12`) |
| [fun/utils/commandGuards.js](../utils/commandGuards.js#L1) | 34 | blob `8fcdc211542b8ef0beb99936feaa313472a56a3e` | L1–L34 (`12`) |
| [fun/utils/groupMembership.js](../utils/groupMembership.js#L1) | 239 | blob `535419119509bdcfabb7f0ae5d32bc2d6defa78e` | L1–L239 (`12`) |
| [fun/utils/groupNameSync.js](../utils/groupNameSync.js#L1) | 210 | blob `da1b7b709fad99e8faa3f998539c7c32aec5ad18` | L1–L210 (`13`) |
| [fun/utils/identity.js](../utils/identity.js#L1) | 410 | blob `3653bbea5608a58eaac8916717068bb9baf19467` | L1–L240 (`13`) · L241–L410 (`13`) |
| [fun/utils/mentionResolver.js](../utils/mentionResolver.js#L1) | 204 | blob `a3ae368242da793d51bfe87ee3f27015fac6cb3f` | L1–L204 (`14`) |
| [fun/utils/mentions.js](../utils/mentions.js#L1) | 136 | blob `4e732fd0e34ffc98c9b0f9ee209c8ac4b9e03ac8` | L1–L136 (`14`) |
| [fun/utils/publicUrl.js](../utils/publicUrl.js#L1) | 112 | blob `8d55f3e73e3dbf2bed545494c9eabf1b330e1026` | L1–L112 (`14`) |
| [fun/utils/userLabel.js](../utils/userLabel.js#L1) | 218 | blob `c271b9d9a0daa683a88fa81396e5bd64bfe91d7c` | L1–L218 (`15`) |

## Runtime, configuração e composição

| Arquivo | Linhas | Identidade | Faixas e pacotes |
| --- | ---: | --- | --- |
| [fun/README.md](../README.md#L1) | 422 | blob `3564d6626f2de3987d1311d2021d337d4e5af433` | L1–L240 (`01`) · L241–L422 (`02`) |
| [fun/config.public.json](../config.public.json#L1) | 4 | blob `468273c86328a267a9ed96618055037cb71a2468` | L1–L4 (`02`) |
| [fun/config.user.example.json](../config.user.example.json#L1) | 81 | blob `f67ca89da04779775f84f81ba8a24af859781313` | L1–L81 (`02`) |
| [fun/constants.js](../constants.js#L1) | 1456 | blob `56ab86f6e7e1e1d67ac25c24ba113f339af48aad` | L1–L240 (`02`) · L241–L480 (`03`) · L481–L720 (`03`) · L721–L960 (`04`) · L961–L1200 (`04`) · L1201–L1440 (`05`) · L1441–L1456 (`05`) |
| [fun/index.js](../index.js#L1) | 1995 | blob `737963d028fde51da15d077fc64e17d5d781a73d` | L1–L240 (`06`) · L241–L480 (`07`) · L481–L720 (`07`) · L721–L960 (`08`) · L961–L1200 (`08`) · L1201–L1440 (`09`) · L1441–L1680 (`09`) · L1681–L1920 (`10`) · L1921–L1995 (`10`) |
| [fun/presets.js](../presets.js#L1) | 337 | blob `ab3e7e73ca88f2fe8220cf642600c48d5fa343c2` | L1–L240 (`10`) · L241–L337 (`11`) |
| [fun/runtime.js](../runtime.js#L1) | 1416 | blob `8a23ca71dea00eb35be7e8c66796ef85e797ed0f` | L1–L240 (`11`) · L241–L480 (`12`) · L481–L720 (`12`) · L721–L960 (`13`) · L961–L1200 (`13`) · L1201–L1416 (`14`) |

## Relações, facções e recompensas

| Arquivo | Linhas | Identidade | Faixas e pacotes |
| --- | ---: | --- | --- |
| [fun/commands/handlers/accept.js](../commands/handlers/accept.js#L1) | 340 | blob `3e25e4c81b0dca3a693534379a68217a1d6d7e75` | L1–L240 (`01`) · L241–L340 (`01`) |
| [fun/commands/handlers/bounty.js](../commands/handlers/bounty.js#L1) | 198 | blob `6dae91767617347ce3355084630dc5dcc3c3907c` | L1–L198 (`01`) |
| [fun/commands/handlers/chaos.js](../commands/handlers/chaos.js#L1) | 569 | blob `73fb8ac79abdaeac7be9a576113b49637a038940` | L1–L240 (`02`) · L241–L480 (`02`) · L481–L569 (`02`) |
| [fun/commands/handlers/despedir.js](../commands/handlers/despedir.js#L1) | 107 | blob `35b6a5d20e8b0f4ce255c57d4343efed9fc09697` | L1–L107 (`02`) |
| [fun/commands/handlers/faction.js](../commands/handlers/faction.js#L1) | 481 | blob `8ba69911cb214ac8c7289f7c0e217848fdb7c02e` | L1–L240 (`03`) · L241–L480 (`03`) · L481–L481 (`03`) |
| [fun/commands/handlers/marry.js](../commands/handlers/marry.js#L1) | 286 | blob `64f4135d59a03ba60f0094e86c94eb013086e2b6` | L1–L240 (`04`) · L241–L286 (`04`) |
| [fun/commands/handlers/mission.js](../commands/handlers/mission.js#L1) | 154 | blob `10179f2c43bf232f9de00f2eb2625c6f1e7ff590` | L1–L154 (`04`) |
| [fun/commands/handlers/relacao.js](../commands/handlers/relacao.js#L1) | 128 | blob `3d54b8c5a7a0ee5f06fdd82b70f839643b0195ad` | L1–L128 (`04`) |
| [fun/commands/handlers/ship.js](../commands/handlers/ship.js#L1) | 183 | blob `1ec2962e6728bc059c675a08601f36c934533016` | L1–L183 (`05`) |
| [fun/commands/handlers/tarot.js](../commands/handlers/tarot.js#L1) | 100 | blob `3b6cd3aea291a4307a2b2539b5254f44fe4c80e5` | L1–L100 (`05`) |
| [fun/commands/handlers/trial.js](../commands/handlers/trial.js#L1) | 314 | blob `6bad7cf72004f59fc10342a6272c4b5f45041880` | L1–L240 (`05`) · L241–L314 (`05`) |
| [fun/db/funBondRepository.js](../db/funBondRepository.js#L1) | 220 | blob `8431b490cc71dd0e3518479ac2c198d210aae7d8` | L1–L220 (`06`) |
| [fun/db/funBountyRepository.js](../db/funBountyRepository.js#L1) | 182 | blob `722938770dbc494bd76fcd653191ac282b0d259c` | L1–L182 (`06`) |
| [fun/db/funFactionRepository.js](../db/funFactionRepository.js#L1) | 273 | blob `b1e1d833be3407b9c2e83ae098cb3f34f12891cb` | L1–L240 (`07`) · L241–L273 (`07`) |
| [fun/db/funFarewellRepository.js](../db/funFarewellRepository.js#L1) | 90 | blob `47187400c885056bfad239c46ef6ff4f5368f8de` | L1–L90 (`07`) |
| [fun/db/funMissionRepository.js](../db/funMissionRepository.js#L1) | 152 | blob `663ba7b0d6c3cf35ac45a16d2d1910160d6eccc7` | L1–L152 (`07`) |
| [fun/db/funRelationshipRepository.js](../db/funRelationshipRepository.js#L1) | 125 | blob `4288028d17d06e4805ddafc234937de9f4b7c50c` | L1–L125 (`08`) |
| [fun/db/funSocialRepository.js](../db/funSocialRepository.js#L1) | 75 | blob `0768f068a749482576fc4aacb63b39e5bd1e9443` | L1–L75 (`08`) |
| [fun/db/funTrialRepository.js](../db/funTrialRepository.js#L1) | 185 | blob `85cebced1fa7406808107447ef47ae7f89265930` | L1–L185 (`08`) |
| [fun/services/bondService.js](../services/bondService.js#L1) | 414 | blob `93e86fbb643c2200118f4e63685066ddb86ac972` | L1–L240 (`09`) · L241–L414 (`09`) |
| [fun/services/bountyService.js](../services/bountyService.js#L1) | 216 | blob `dd4cdd52bc1a15093038947cc84c2b06ac44c2d5` | L1–L216 (`10`) |
| [fun/services/bridgeService.js](../services/bridgeService.js#L1) | 130 | blob `b2dc2c4d877c6a19a9ff54afc7fad02c261ebcc5` | L1–L130 (`10`) |
| [fun/services/factionService.js](../services/factionService.js#L1) | 194 | blob `763117d68e17cf796dfb1de18ce859cdd47462d9` | L1–L194 (`10`) |
| [fun/services/farewellService.js](../services/farewellService.js#L1) | 67 | blob `182ea57d8459bd28647681684d5326101130888c` | L1–L67 (`10`) |
| [fun/services/missionService.js](../services/missionService.js#L1) | 228 | blob `25faa3d3515e815b23a55ba9543b41b069b769c6` | L1–L228 (`11`) |
| [fun/services/policeService.js](../services/policeService.js#L1) | 535 | blob `399dad6871e249e77427afcda1f26ab8c9ee06ba` | L1–L240 (`11`) · L241–L480 (`12`) · L481–L535 (`12`) |
| [fun/services/relationshipService.js](../services/relationshipService.js#L1) | 179 | blob `3ab4b60005809b0c1f4d5955b3af964dae3d0a4d` | L1–L179 (`12`) |
| [fun/services/robberyService.js](../services/robberyService.js#L1) | 38 | blob `ed6e587164922d41cfd496e6f084f0d2f59bc28e` | L1–L38 (`12`) |
| [fun/services/socialHooks.js](../services/socialHooks.js#L1) | 82 | blob `87102414bf919a0ba97b27f42936941cf82c48c9` | L1–L82 (`12`) |
| [fun/services/tarotDeck.js](../services/tarotDeck.js#L1) | 226 | blob `ac5aa051044c8a06fec51527010cb0e836ce61cf` | L1–L226 (`13`) |
| [fun/services/tarotService.js](../services/tarotService.js#L1) | 316 | blob `2aca183c8de00ba00706a276f3e6ca5654ac9764` | L1–L240 (`13`) · L241–L316 (`13`) |
| [fun/services/trialService.js](../services/trialService.js#L1) | 303 | blob `e3cbb9de58379ce00a29d0c83acab486eee5f1aa` | L1–L240 (`14`) · L241–L303 (`14`) |

## Eventos, jornal e QMP

| Arquivo | Linhas | Identidade | Faixas e pacotes |
| --- | ---: | --- | --- |
| [fun/commands/handlers/letter.js](../commands/handlers/letter.js#L1) | 84 | blob `f68a69663b7769c7feac903380d97ddceb47cf38` | L1–L84 (`01`) |
| [fun/commands/handlers/qmp.js](../commands/handlers/qmp.js#L1) | 467 | blob `8c6ad6e338a5197ea31b09f8bd806f8ed5b677bf` | L1–L240 (`01`) · L241–L467 (`01`) |
| [fun/db/eventRepository.js](../db/eventRepository.js#L1) | 445 | blob `8eecfce02ba551cc6effc475ed5ab3b5d2619e49` | L1–L240 (`02`) · L241–L445 (`02`) |
| [fun/db/funEventRepository.js](../db/funEventRepository.js#L1) | 92 | blob `8e145eb44727d8e385c262b6f0022be0dbfc3e5b` | L1–L92 (`02`) |
| [fun/db/funJournalMessageRepository.js](../db/funJournalMessageRepository.js#L1) | 188 | blob `fe2abbcd5e22864b7feb873964cfd0788c6df769` | L1–L188 (`03`) |
| [fun/db/funNewsLettersRepository.js](../db/funNewsLettersRepository.js#L1) | 124 | blob `ca90d6cc26943913ba6cfc498292520cb32dbed0` | L1–L124 (`03`) |
| [fun/db/funNewsQuoteQuizRepository.js](../db/funNewsQuoteQuizRepository.js#L1) | 104 | blob `d1077ad19906598d6c49ef362a609aec68b16c1a` | L1–L104 (`03`) |
| [fun/db/funNewsRepository.js](../db/funNewsRepository.js#L1) | 180 | blob `ca2b18755b180ef776a348b36b52691ece3496ad` | L1–L180 (`03`) |
| [fun/db/funQmpRepository.js](../db/funQmpRepository.js#L1) | 419 | blob `d9e4181cb9a52d95e18850e2f80b7532ca49b8d7` | L1–L240 (`04`) · L241–L419 (`04`) |
| [fun/db/funThreadContextRepository.js](../db/funThreadContextRepository.js#L1) | 6 | blob `5bb5df09d0a866d8f09596dd626951e7092bdca1` | L1–L6 (`04`) |
| [fun/events/eventAggregationService.js](../events/eventAggregationService.js#L1) | 339 | blob `d918186a2748fa56c046d765228ccd78fd6a44a0` | L1–L240 (`05`) · L241–L339 (`05`) |
| [fun/events/eventBatchExtractor.js](../events/eventBatchExtractor.js#L1) | 277 | blob `c439c4da2d7f244906f2a4fbdebf5af10a5fb795` | L1–L240 (`06`) · L241–L277 (`06`) |
| [fun/events/eventExtractorService.js](../events/eventExtractorService.js#L1) | 197 | blob `751ae24aaaa0772188e27eb482f05a9d3db7485b` | L1–L197 (`06`) |
| [fun/events/eventReminderService.js](../events/eventReminderService.js#L1) | 120 | blob `35a69bbdc7a4d360f7cbfe45075680930ba2cecb` | L1–L120 (`07`) |
| [fun/events/eventTime.js](../events/eventTime.js#L1) | 122 | blob `e8697bfde2512d8c389bcf3f57bac4d0f655913a` | L1–L122 (`07`) |
| [fun/services/eventService.js](../services/eventService.js#L1) | 177 | blob `c4a88340911c26fc371fdfa092b3562e0c487c2c` | L1–L177 (`07`) |
| [fun/services/extractionAdapters/batchDedup.js](../services/extractionAdapters/batchDedup.js#L1) | 90 | blob `f83fba6c9a480a75b0b1f92ce6b47699906e63d8` | L1–L90 (`07`) |
| [fun/services/extractionAdapters/bufferLock.js](../services/extractionAdapters/bufferLock.js#L1) | 58 | blob `809918badcf119343b66fe8c4b9310ffaaffcff1` | L1–L58 (`07`) |
| [fun/services/extractionAdapters/evidenceEnricher.js](../services/extractionAdapters/evidenceEnricher.js#L1) | 112 | blob `b1ca8df6203c1ec6d83ad9906fe417d33fc81338` | L1–L112 (`08`) |
| [fun/services/extractionAdapters/index.js](../services/extractionAdapters/index.js#L1) | 83 | blob `f9627c910e9463f2a6a3ece262f8552479b19273` | L1–L83 (`08`) |
| [fun/services/extractionAdapters/metricsRecorder.js](../services/extractionAdapters/metricsRecorder.js#L1) | 48 | blob `e052508eb0d7fb3576e21e5da06cd415054cab02` | L1–L48 (`08`) |
| [fun/services/extractionAdapters/parseGuard.js](../services/extractionAdapters/parseGuard.js#L1) | 155 | blob `7ee235e6323a5452a466fce879c5b35a3925b5b5` | L1–L155 (`08`) |
| [fun/services/extractionAdapters/promptContextBuilder.js](../services/extractionAdapters/promptContextBuilder.js#L1) | 107 | blob `b8f4aa4c8c396738f645e4cc75031f4d20f41b07` | L1–L107 (`08`) |
| [fun/services/news/journalMessagePolicy.js](../services/news/journalMessagePolicy.js#L1) | 39 | blob `9ff5c2201ab8051f9dfddc4329fea772a53f2658` | L1–L39 (`08`) |
| [fun/services/news/newsAudio.js](../services/news/newsAudio.js#L1) | 527 | blob `e8393b570e179924cfd0c02a74c3cbed173334c6` | L1–L240 (`09`) · L241–L480 (`09`) · L481–L527 (`09`) |
| [fun/services/news/newsCommentatorService.js](../services/news/newsCommentatorService.js#L1) | 368 | blob `5a1ba47ad4ed0f26a99d7505570ca00ba342506d` | L1–L240 (`10`) · L241–L368 (`10`) |
| [fun/services/news/newsCover.js](../services/news/newsCover.js#L1) | 525 | blob `bc06843db3fb0449f10853e74f7fa30401d74350` | L1–L240 (`11`) · L241–L480 (`11`) · L481–L525 (`11`) |
| [fun/services/news/newsFacts.js](../services/news/newsFacts.js#L1) | 932 | blob `1796b19685a5c11100738ba8e5e1737bce3549bf` | L1–L240 (`12`) · L241–L480 (`12`) · L481–L720 (`13`) · L721–L932 (`13`) |
| [fun/services/news/newsLlm.js](../services/news/newsLlm.js#L1) | 285 | blob `2f1018c51465e85ad82ab127925c9335e41eeec9` | L1–L240 (`14`) · L241–L285 (`14`) |
| [fun/services/news/newsRender.js](../services/news/newsRender.js#L1) | 498 | blob `7f8562b889ae2c30e467d3df27e44b5a3c4ac760` | L1–L240 (`15`) · L241–L480 (`16`) · L481–L498 (`16`) |
| [fun/services/qmpService.js](../services/qmpService.js#L1) | 1105 | blob `cce071ddac8774bceb3ce4618599508523f0ce4c` | L1–L240 (`17`) · L241–L480 (`18`) · L481–L720 (`18`) · L721–L960 (`19`) · L961–L1105 (`19`) |
| [fun/services/threadContextService.js](../services/threadContextService.js#L1) | 46 | blob `588a401fd1ba15ccadaeb3dcb660bd838ef6fc71` | L1–L46 (`19`) |

## Módulos locais do desafio e README das cartas

| Arquivo | Linhas | Identidade | Faixas e pacotes |
| --- | ---: | --- | --- |
| [fun/assets/cards/README.md](../assets/cards/README.md#L1) | 32 | sha256 `7d637bbf5e5c57fff001d515a0363a35914e84cacfe4f5787433d12d0279986f` | L1–L32 (`15`) |
| [fun/services/data/guessGameFallback.js](../services/data/guessGameFallback.js#L1) | 731 | sha256 `dea9bea61b9a2bdb2789f118911a84c022d6661557a28d069212889ec17bd854` | L1–L220 (`01`) · L221–L440 (`02`) · L441–L660 (`03`) · L661–L731 (`04`) |
| [fun/services/data/mathPuzzleGenerator.js](../services/data/mathPuzzleGenerator.js#L1) | 75 | sha256 `210ac5673d56c7d338f86cfc3e7ddbf69bfa153ec15dee0fa6b81341a3073110` | L1–L75 (`05`) |
| [fun/services/data/moviesFallback.js](../services/data/moviesFallback.js#L1) | 182 | sha256 `7386b80fbde7be9d480081b026e273546c783839b0e8d82d0668bb2b4e0aed8c` | L1–L182 (`06`) |
| [fun/services/data/riddles.js](../services/data/riddles.js#L1) | 322 | sha256 `14a83a6963a35d8960adae4c0a54e1b92857d19dc71bac08807c6cacda851236` | L1–L220 (`07`) · L221–L322 (`08`) |
| [fun/services/data/whoAmIFallback.js](../services/data/whoAmIFallback.js#L1) | 477 | sha256 `cfd3bf692fa214c857b56bdffc003d3cf50a568002d0a7b2750056881e939e7b` | L1–L220 (`09`) · L221–L440 (`10`) · L441–L477 (`11`) |
| [fun/services/data/wordsFallback.js](../services/data/wordsFallback.js#L1) | 550 | sha256 `1ce06b3d3a89a2b361f96acbd375fd3f575858ab652ea2ee42b4a9d7797e9158` | L1–L220 (`12`) · L221–L440 (`13`) · L441–L550 (`14`) |
