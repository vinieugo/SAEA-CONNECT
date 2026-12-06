# Plano de Upgrade Profissional — SAEA-CONNECT (Portal Escolar Vivo)

> Roteiro técnico incremental para evoluir o **SAEA-CONNECT** (telas interativas **Horion A** + mini PCs **Windows** + **Cloudflare Pages Functions** + **LiveKit Cloud**) em segurança, custo/desempenho e experiência interativa escolar — estruturado para execução fase a fase por IA **sem quebrar a arquitetura, contratos ou fluxos existentes**.

---

## Contexto Atual (Baseline Verificado)

- **Ciclo 1 (Fases 0 a 5) concluído e publicado:** lazy-loading dos transportes (`livekit`, `cloudflare`, `local`), `adaptiveStream` via `attachPeerMedia`/`detachPeerMedia`, codec `h264` + backup `vp8`, presets 30 fps, first-frame gate, anti-*burn-in*, foco de áudio em grade, botão "Acenar", watchdog com cooldown progressivo, `?activeHours=`, proteção da `key` em `sessionStorage`, scripts Kiosk Windows e deploy ativo em `https://saea-school-portal.pages.dev` conectado ao nó **LiveKit São Paulo (Brasil)**.
- **Ciclo 2 (Fases 6 a 11 — abaixo):** correções arquiteturais críticas para produção escolar, otimizações de banda/custo e recursos interativos pensados para telas touch de 65"–86".

---

## Tabela de Status e Progresso (Ciclo 2)

A IA executora deve atualizar esta tabela ao concluir cada fase:

| Fase | Escopo | Prioridade | Status | Observações / Data |
| --- | --- | --- | --- | --- |
| Fase 6 | Segurança do `/api/token`, identidade única por sessão e remoção da renovação forçada | Crítica (P1) | `[x] Concluída` | 2026-12-06 — CORS estrito, `PORTAL_ACCESS_KEY` ativa, rate-limit, identidade `unit#<8hex>`, sem timer forçado de 5h45 (pendente apenas rotação manual do `LIVEKIT_API_SECRET`) |
| Fase 7 | Não transmitir canvas simulado, pausa em sala vazia, cache imutável, menos re-renders e privacidade LGPD | Alta (P2) | `[x] Concluída` | 2026-12-06 — Canvas simulado não é publicado no LiveKit (placeholder local), cache de `MediaStream` por peer, pausa em sala vazia, cache imutável `/assets/*`, CSP/HSTS/XFO e botão Privacidade LGPD (`X`) |
| Fase 8 | Qualidade adaptativa por detecção de presença + indicador de presença da outra escola | Alta (P3) | `[x] Concluída` | 2026-12-06 — `PresenceDetector` 64×36 a 1Hz com histerese (2 amostras / 25s idle), modo ambiente 5 fps / 250 kbps em `LiveKitTransport`, sinal `presence`, indicador visual e linha no painel `D` |
| Fase 9 | Reações flutuantes, "Segure para Falar" (PTT) e Janela Local (clima/hora/cidade) | Média (P4) | `[x] Concluída` | 2026-12-06 — Barra de reações `👋 ❤️ ⭐ 😂` com animação sem vazamento DOM, modo `?ptt=1` + botão touch "Segure para falar" (com cauda de 300ms) e clima/cidade/fuso via Open-Meteo com cache de 30 min |
| Fase 10 | Desenho compartilhado efêmero sobre o vídeo, encontros marcados e mini-jogos entre escolas | Média (P5) | `[ ] Pendente` | — |
| Fase 11 | Painel central `/admin` (Cloudflare KV/D1 + pareamento `/tela` pronto para APK) | Evolução (P6) | `[x] Concluída` | 2026-12-06 — `PORTAL_KV` criado e vinculado, pareamento estilo Smart TV (`/tela`), tokens SHA-256 por aparelho, gesto oculto 4s + senha admin e gestão centralizada em `/admin` |
| Fase 12 | Modo Único "Mural SAEA Connect" (Layout Institucional + Emojis na Janela de Origem + Toque para Expandir) | Prioritária (UX) | `[x] Concluída` | 2026-12-06 — Sala unificada `portal-rede-saea`, barra superior SAEA CONNECT + `● Conectado`, cards arredondados com slot marca d'água, emojis saindo da janela de origem, toque para expandir (auto-retorno 90s) e dock circular institucional |

---

## 1. Regras de Ouro & Contratos Invioláveis (Guardrails para a IA)

Antes de alterar qualquer linha de código, a IA **deve** obedecer a todas as regras abaixo:

1. **Uma fase por vez:** nunca misturar alterações de fases diferentes no mesmo ciclo. Finalize, valide, atualize a tabela acima e pare para revisão.
2. **Validação obrigatória em toda fase:**
   - Executar `npm run typecheck` (`tsc --noEmit && tsc -p tsconfig.functions.json --noEmit`) — código de saída `0`.
   - Executar `npm run build` (`vite build`) — código de saída `0`, preservando o code-splitting do chunk `livekit`.
   - Confirmar que nenhum segredo foi escrito em `wrangler.toml`, `.env` versionado ou código frontend.
3. **Contratos retrocompatíveis (proibido quebrar):**
   - **Parâmetros de URL (`src/config/url-params.ts`):** preservar todos os existentes (`unit`, `name`, `peer`, `channel`, `mode`, `rotate`, `quality`, `transport`, `codec`, `activeHours`, `camera`, `autoMute`, `fit`, `mirrorSelf`, `kiosk`, `key`, `demo`). Novos parâmetros devem ser estritamente opcionais com fallback seguro.
   - **Atalhos de teclado (`src/ui/portal-view.ts`):** preservar `M`, `F`, `D`, `C`, `P`, `H`, `R`, `Esc` (novos atalhos nunca devem colidir com esses).
   - **Endpoints da API (`functions/api/`):** preservar `GET /api/health`, `GET /api/config`, `GET /api/channels`, `POST /api/token`, `POST /api/sfu/session`, `POST /api/sfu/tracks`, `PUT /api/sfu/renegotiate`.
   - **Interface `PortalTransport` (`src/transport/types.ts`):** qualquer nova capacidade (`setPresence`, `setPrivacyPaused`, etc.) deve ser **método opcional (`?`)** ou extensão retrocompatível de `PortalSignal`, mantendo os 3 transportes (`livekit`, `cloudflare`, `local`) compilando e funcionando.
   - **Arquitetura leve:** manter TypeScript vanilla + Vite (sem adicionar React/Vue/Angular ou bibliotecas pesadas).
   - **Versionamento limpo:** sempre revisar `git status` e fazer commit isolado ao final de cada fase validada antes de publicar.
4. **PROIBIDO "Padrão IA" (Diretriz Rígida de Design & Interface):**
   - **É estritamente proibido** gerar interface com cara de template genérico de IA:
     - Nada de gradientes roxo/violeta/magenta neon, brilhos exagerados (`glow` artificial), excesso de *glassmorphism* empilhado, bordas arco-íris ou animações decorativas sem função.
     - Nada de emojis decorativos em títulos, botões de sistema ou rótulos administrativos (emojis são permitidos **exclusivamente** no recurso de reações do usuário).
     - Nada de poluição visual com dezenas de badges/pílulas coloridas, textos prolixos/robóticos ou micro-interações chamativas.
   - **É obrigatório** manter estética **institucional, sóbria, moderna e arquitetônica** (padrão *broadcast* / produto corporativo de alto nível, fiel à referência visual **SAEA CONNECT**):
     - Paleta limpa em azul-escuro corporativo e neutros de alto contraste, legível a 3 metros de distância em telas de 65"–86".
     - Hierarquia tipográfica precisa, bordas finas bem definidas, espaçamento generoso e controles mínimos, objetivos e intuitivos no toque.
     - Código e UX escritos como engenharia de produto real, nunca como protótipo genérico.

---

## 2. Fase 6 — Segurança do Token, Identidade Única e Correções Críticas de LiveKit

**Objetivo:** Fechar brechas de custo/acesso público no `/api/token`, eliminar definitivamente desconexões por `DUPLICATE_IDENTITY` (`reason: 2`) e remover o reconectar forçado desnecessário de 5h45.

### 6.1 Endurecer `POST /api/token` (Chave, CORS e Lista de Salas Permitidas)
- **Arquivos:** `functions/api/token.ts`, `functions/_lib/env.ts`, `functions/api/channels.ts`, `wrangler.toml`
- **Mudança:**
  - Extrair o catálogo de unidades/canais permitidos para um helper compartilhado em `functions/_lib/channels.ts` (usado por `GET /api/channels` e `POST /api/token`).
  - Adicionar validação opcional por variável de ambiente `PORTAL_STRICT_ROOMS=1` (ou lista permitida derivada do catálogo): quando ativa, `POST /api/token` só emite JWT para salas válidas (`portal-<unitA>--<unitB>` entre unidades conhecidas ou canais declarados no catálogo), rejeitando salas arbitrárias com `403`.
  - Documentar e aplicar no deploy:
    - Definir `PORTAL_ACCESS_KEY` forte via `wrangler pages secret put PORTAL_ACCESS_KEY`.
    - Restringir `PORTAL_ALLOWED_ORIGIN` para `https://saea-school-portal.pages.dev` (ou domínio customizado escolar).
    - **Ação operacional obrigatória:** rotacionar o `LIVEKIT_API_SECRET` no painel do LiveKit Cloud e atualizar via `wrangler pages secret put LIVEKIT_API_SECRET`.

### 6.2 Identidade Única por Sessão no LiveKit (Fim definitivo do `DUPLICATE_IDENTITY`)
- **Arquivos:** `functions/api/token.ts`, `functions/_lib/livekit-jwt.ts`, `src/transport/livekit-transport.ts`, `src/types/portal.ts`
- **Mudança:**
  - Em `functions/api/token.ts`:
    - Manter `unit` sanitizado (`sp-norte`), mas gerar identidade única por sessão no JWT: `const sessionIdentity = `${unit}#${crypto.randomUUID().slice(0, 8)}`` (aceitando opcionalmente `sessionId` curto do cliente).
    - Gravar `{ unit, cameraState: 'live' }` no campo `metadata` (JSON) ou `attributes` do JWT em `functions/_lib/livekit-jwt.ts` (preservando `name: displayName`).
  - Em `src/transport/livekit-transport.ts`:
    - Criar helper `extractUnitSlug(participant)` lendo `participant.attributes?.unit` / `JSON.parse(participant.metadata).unit` / prefixo antes de `#` em `participant.identity`.
    - No filtro `mode === 'mirror'` em `getPeers()`, comparar `extractUnitSlug(participant)` com `this.config.peer` (em vez de comparar `participant.identity` inteiro), e ignorar qualquer participante cuja `unit` seja igual à unidade local (`this.config.unit`) se não quiser espelhar outra aba da mesma escola.
    - Manter o tratamento seguro de `DisconnectReason.DUPLICATE_IDENTITY` como proteção extra.

### 6.3 Remover Renovação Forçada de Token no `LiveKitTransport`
- **Arquivos:** `src/transport/livekit-transport.ts`
- **Mudança:**
  - Remover `tokenRefreshTimer`, `scheduleTokenRefresh()` e `clearTokenRefreshTimer()`.
  - **Motivo:** o servidor LiveKit renova automaticamente o token de participantes conectados durante sessões longas, e qualquer queda real já dispara `connect()` buscando um JWT novo em `POST /api/token`. Remover o timer elimina a piscada artificial a cada ~5h45.

### 6.4 Checkpoint de Versionamento
- Conferir `git status` e criar commit limpo das alterações acumuladas antes de seguir para a Fase 7.

**Critérios de aceite da Fase 6:**
- `npm run typecheck && npm run build` passam.
- Abrir duas abas com `unit=sp-norte` não derruba nenhuma delas (`reason: 2` não ocorre mais).
- `mode=mirror` entre `sp-norte` e `rj-sul` continua exibindo apenas o par correto.
- `POST /api/token` rejeita requisições sem chave quando `PORTAL_ACCESS_KEY` está configurada e rejeita salas fora do catálogo quando `PORTAL_STRICT_ROOMS=1`.

---

## 3. Fase 7 — Economia de Banda/Custo, Cache Imutável, Menos Re-renders e Privacidade LGPD

**Objetivo:** Reduzir drasticamente consumo de minutos/banda no LiveKit, acelerar carregamento dos kiosks e atender requisitos básicos de privacidade escolar (LGPD com menores).

### 7.1 Não Transmitir Vídeo Simulado no LiveKit quando Não Houver Câmera
- **Arquivos:** `src/media/local-media.ts`, `src/transport/types.ts`, `src/transport/livekit-transport.ts`, `src/ui/portal-view.ts`, `src/styles/portal.css`
- **Mudança:**
  - Em `TransportConnectInput` (`src/transport/types.ts`), permitir `videoTrack: MediaStreamTrack | null` e flag opcional `isSimulatedCamera?: boolean`.
  - Em `LiveKitTransport`: quando `isSimulatedCamera === true` e `!config.demoCamera` (câmera física ausente/desconectada), **não publicar** o `<canvas>` no SFU; em vez disso, sinalizar estado `{ type: 'camera-state', fromUnit, status: 'offline' }` (ou `localParticipant.setAttributes({ camera: 'offline' })`). Quando uma câmera real reconectar, publicar o track e atualizar para `camera: 'live'`.
  - Em `PortalView`: quando um peer remoto estiver conectado porém sem vídeo (`!peer.hasVideo`), renderizar um placeholder visual sereno **localmente** no tile ("Unidade X conectada · Câmera indisponível") sem gastar banda de vídeo.
  - Preservar o comportamento atual quando `?demo=1` estiver explícito (para testes sem webcam).

### 7.2 Pausa de Upstream em Sala Vazia (`pauseUpstream` / `resumeUpstream`)
- **Arquivos:** `src/transport/livekit-transport.ts`
- **Mudança:**
  - Monitorar `this.room.remoteParticipants.size`:
    - Quando `size === 0` por mais de 10 segundos contínuos, chamar `await localVideoTrack.pauseUpstream()` (economizando upload e CPU de encoding no mini PC enquanto a outra escola está offline).
    - Assim que `ParticipantConnected` disparar (`size > 0`), chamar imediatamente `await localVideoTrack.resumeUpstream()` para retomar o envio em milissegundos.

### 7.3 Cache Imutável de Assets Estáticos
- **Arquivos:** `public/_headers`
- **Mudança:**
  - Manter cabeçalhos de segurança globais (`/*`) e adicionar bloco específico para bundles versionados pelo Vite:
    ```text
    /assets/*
      Cache-Control: public, max-age=31536000, immutable
    ```
  - Garante que o chunk `livekit` (~610 kB) seja baixado apenas uma vez por kiosk.

### 7.4 Reduzir Re-renderizações e Alocações em `LiveKitTransport` e `PortalView`
- **Arquivos:** `src/transport/livekit-transport.ts`, `src/ui/portal-view.ts`
- **Mudança:**
  - Em `LiveKitTransport.mapParticipant()`, evitar alocar `new MediaStream(tracks)` a cada evento (`ConnectionQualityChanged`, `ActiveSpeakersChanged`) — manter cache de `RemotePeerFeed` por `participant.sid` ou enviar `stream: null` quando gerenciado por `attachPeerMedia` (reconstruindo apenas se track IDs mudarem).
  - Em `PortalView`, criar `updatePeerIndicators()` leve para atualizar apenas classes `.is-speaking` / `.has-remote-audio` sem reprocessar o layout completo da grade quando a lista de peers não mudou.

### 7.5 Privacidade Escolar (LGPD): Aviso "Ao Vivo" + Botão "Pausar Privacidade"
- **Arquivos:** `src/ui/controls-hud.ts`, `src/ui/portal-view.ts`, `src/ui/icons.ts`, `src/styles/portal.css`
- **Mudança:**
  - Exibir na `.portal-identity-badge` (sempre visível fora do modo cinema ou com opção fixa em escolas) um rótulo discreto e transparente: **"Câmera ao vivo · Sem gravação"**.
  - Adicionar botão dedicado **"Privacidade / Pausar"** na HUD (atalho `X`), permitindo a qualquer professor pausar instantaneamente câmera e microfone locais:
    - Pausa/remove tracks publicados (`pauseUpstream()` / `setAudioTrack(null)`), desliga áudio e envia sinal de privacidade.
    - Exibe overlay calmo na tela ("Portal pausado por privacidade · Toque para retomar").
    - Um toque (ou tecla `X`) retoma normalmente sem precisar recarregar a página.

**Critérios de aceite da Fase 7:**
- `npm run typecheck && npm run build` passam.
- Sem webcam (sem `?demo=1`), o cliente conecta no LiveKit sem publicar faixa de vídeo simulada, economizando banda.
- Ao clicar em **Privacidade / Pausar** (`X`), câmera e microfone param imediatamente e retomam limpos ao clicar novamente.
- `dist/_headers` contém `Cache-Control: public, max-age=31536000, immutable` para `/assets/*`.

---

## 4. Fase 8 — Qualidade Adaptativa por Presença & Indicador "Alguém no Portal"

**Objetivo:** Cortar ainda mais o consumo de banda nos horários vazios do corredor e aumentar o engajamento indicando quando há alguém em frente à tela da outra escola.

### 8.1 Detector Leve de Presença/Movimento Local
- **Arquivos:** `src/media/presence-detector.ts` *(novo)*
- **Mudança:**
  - Criar classe `PresenceDetector` que amostra o vídeo local em um `<canvas>` minúsculo (`64×36`) a cada `1000 ms`, calculando a diferença média de luminância entre frames consecutivos.
  - Histerese configurável:
    - **Ativo (`present = true`):** dispara imediatamente ao detectar movimento acima do limiar por 2 amostras consecutivas.
    - **Ambiente (`present = false`):** retorna ao estado calmo após `25 segundos` sem movimento.
  - Consumo de CPU desprezível (<1%) e limpeza total em `destroy()` (nunca roda durante modo sono/privacidade ou câmera simulada).

### 8.2 Escalonamento Automático de Qualidade (Modo Ambiente vs. Modo Presença)
- **Arquivos:** `src/types/portal.ts`, `src/config/url-params.ts`, `src/transport/livekit-transport.ts`, `src/ui/portal-view.ts`
- **Mudança:**
  - Adicionar parâmetro opcional `?presence=1` (ou padrão configurável, desligável com `?presence=0`).
  - Quando `present === false`: reduzir encoding do sender local para modo ambiente (`maxFramerate: 5`, `maxBitrate: 250_000`, `scaleResolutionDownBy: 2`).
  - Quando `present === true`: restaurar imediatamente o preset configurado (`balanced` 720p@30 ou `hd` 1080p@30) em <1s sem derrubar a faixa.

### 8.3 Indicador Sutil de Presença da Outra Escola
- **Arquivos:** `src/types/portal.ts`, `src/ui/portal-view.ts`, `src/styles/portal.css`
- **Mudança:**
  - Estender `PortalSignal` com `{ type: 'presence'; fromUnit: string; fromName: string; present: boolean; sentAt: number }`.
  - Ao receber `present: true` da outra escola, exibir brilho suave na badge/borda ou pílula discreta (`"Alguém está no portal de RJ Sul agora"`), convidando alunos próximos a interagir.

**Critérios de aceite da Fase 8:**
- `npm run typecheck && npm run build` passam.
- Com `?presence=1`, o bitrate/FPS cai automaticamente após ~25s sem movimento e sobe imediatamente ao detectar movimento na câmera.
- A outra tela recebe o indicador discreto de presença via `PortalSignal` nos 3 transportes.

---

## 5. Fase 9 — Interatividade Touch Horion A: Reações, "Segure para Falar" e Clima/Hora

**Objetivo:** Aproveitar a tela touch grande (65"–86") para tornar o portal vivo, acolhedor e intuitivo para crianças.

### 9.1 Reações Flutuantes (Evolução do "Acenar")
- **Arquivos:** `src/types/portal.ts`, `src/ui/controls-hud.ts`, `src/ui/portal-view.ts`, `src/styles/portal.css`
- **Mudança:**
  - Estender `PortalSignal` com `{ type: 'reaction'; emoji: '👋' | '❤️' | '⭐' | '😂'; fromUnit: string; fromName: string; sentAt: number }`, mantendo `type: 'wave'` totalmente retrocompatível.
  - Na HUD touch, permitir disparar reações rápidas (barra compacta de 4 emojis com cooldown de 3s).
  - Na escola receptora, animar emojis grandes subindo suavemente com *fade-out* (CSS puro, `pointer-events: none`, removendo o elemento do DOM ao fim da animação para nunca vazar memória).

### 9.2 Modo "Segure para Falar" (*Push-to-Talk* Touch)
- **Arquivos:** `src/types/portal.ts`, `src/config/url-params.ts`, `src/ui/controls-hud.ts`, `src/ui/portal-view.ts`, `src/styles/portal.css`
- **Mudança:**
  - Adicionar suporte opcional a `?ptt=1` (e alternável no drawer `C`):
    - Exibe botão touch grande **"Segure para falar"** usando `pointerdown` / `pointerup` / `pointercancel` / `pointerleave`.
    - Enquanto pressionado, ativa microfone e áudio remoto; ao soltar, muta imediatamente após 300ms de cauda suave — eliminando eco em pátios.
  - Preservar tecla `M` e `autoMute` intactos quando `ptt` estiver desativado.

### 9.3 "Janela para o Outro Lugar" (Clima, Cidade e Hora Local)
- **Arquivos:** `src/config/channels.ts`, `functions/api/channels.ts`, `src/ui/portal-view.ts`, `src/styles/portal.css`
- **Mudança:**
  - Adicionar campos opcionais em `SchoolUnit`: `city?: string`, `lat?: number`, `lon?: number`, `timezone?: string`.
  - Criar helper leve `src/ui/weather-badge.ts` consultando a API gratuita **Open-Meteo** (`https://api.open-meteo.com/v1/forecast?...&current=temperature_2m,weather_code`) com cache de 30 minutos e falha silenciosa (se offline/bloqueada na escola, simplesmente omite o clima).
  - Exibir na `.portal-identity-badge` da escola remota: ex. `☀️ 28°C · Rio de Janeiro · 14:37`.

**Critérios de aceite da Fase 9:**
- `npm run typecheck && npm run build` passam.
- Reações flutuam suavemente na outra tela sem vazar nós DOM.
- Modo `?ptt=1` ativa microfone apenas enquanto o botão está pressionado e muta ao soltar.
- Badge exibe temperatura/cidade quando coordenadas estiverem configuradas, degradando silenciosamente caso a API esteja indisponível.

---

## 6. Fase 10 — Experiências Colaborativas (Desenho sobre o Vídeo, Agenda de Encontros & Mini-Jogos)

**Objetivo:** Transformar o portal em um espaço de convivência criativa entre escolas usando exclusivamente o canal de dados já existente (custo quase zero).

### 10.1 Desenho Compartilhado Efêmero sobre o Vídeo
- **Arquivos:** `src/ui/shared-canvas.ts` *(novo)*, `src/types/portal.ts`, `src/ui/controls-hud.ts`, `src/ui/portal-view.ts`, `src/styles/portal.css`
- **Mudança:**
  - Adicionar `PortalSignal` tipo `draw` com pontos normalizados (`0..1` em X e Y para funcionar em qualquer resolução/proporção) + cor + `strokeId`.
  - Botão **"Desenhar"** na HUD ativa camada `<canvas>` transparente sobre o palco (com paleta enxuta de 4 cores vibrantes).
  - Traços são enviados em lotes leves (throttled a ~30–50ms) pelo `DataChannel`, desenhados nas duas telas e somem gradualmente (*fade-out* automático após ~6 segundos), mantendo a tela sempre limpa.

### 10.2 Encontros Marcados (Contagem Regressiva)
- **Arquivos:** `src/config/channels.ts`, `functions/api/channels.ts`, `src/ui/portal-view.ts`, `src/styles/portal.css`
- **Mudança:**
  - Aproveitar `ScheduleSlot` (já definido em `src/config/channels.ts`) adicionando `title?: string`.
  - Quando houver um encontro agendado nos próximos 15 minutos, exibir pílula discreta de contagem regressiva (`"Encontro com RJ Sul em 8 min"`).
  - No horário do encontro, desabilitar temporariamente o modo ambiente de baixa taxa (Fase 8) e elevar automaticamente para qualidade máxima configurada.

### 10.3 Mini-Jogo Rápido entre Escolas (Pedra-Papel-Tesoura)
- **Arquivos:** `src/ui/mini-games.ts` *(novo)*, `src/types/portal.ts`, `src/ui/controls-hud.ts`, `src/ui/portal-view.ts`, `src/styles/portal.css`
- **Mudança:**
  - Adicionar `PortalSignal` tipo `game` (`invite`, `choice-commit`, `reveal`, `close`).
  - Overlay leve e translúcido no centro da tela com 3 botões grandes touch (`✊`, `✋`, `✌️`), contagem `3 · 2 · 1`, revelação simultânea do vencedor e botão de fechar/jogar novamente (auto-fecha após 20s de inatividade).

**Critérios de aceite da Fase 10:**
- `npm run typecheck && npm run build` passam.
- Desenhar na Tela 1 aparece proporcionalmente na Tela 2 e desaparece sozinho em ~6s.
- Mini-jogo sincroniza escolha e resultado entre duas telas e limpa toda a UI ao fechar.
- Com os recursos desligados, zero impacto na visualização pura do portal (modo cinema `H` continua intacto).

---

## 7. Fase 11 — Painel Central `/admin` (Cloudflare KV/D1 + Webhooks) & Roadmap IA

**Objetivo:** Eliminar a necessidade de editar scripts/URLs manualmente em cada mini PC quando a rede crescer para dezenas de escolas.

### 11.1 Catálogo Dinâmico em Cloudflare KV ou D1
- **Arquivos:** `wrangler.toml`, `functions/_lib/env.ts`, `functions/api/channels.ts`, `functions/api/admin/*` *(novos)*
- **Mudança:**
  - Conectar binding opcional `PORTAL_KV` (ou `PORTAL_DB` D1) em `functions/api/channels.ts`, mantendo fallback automático para o catálogo estático quando o binding não existir.
  - Criar endpoints protegidos por `PORTAL_ADMIN_KEY`: `PUT /api/admin/units`, `PUT /api/admin/channels`, `PUT /api/admin/schedules`.

### 11.2 Webhooks LiveKit + Painel `/admin` de Monitoramento e Comandos Remotos
- **Arquivos:** `functions/api/webhooks/livekit.ts` *(novo)*, `src/ui/admin-view.ts` *(novo)*, `src/config/url-params.ts`, `src/main.ts`
- **Mudança:**
  - Receber webhooks do LiveKit (`participant_joined`, `participant_left`, `room_finished`) validando a assinatura JWT do webhook e atualizando status em tempo real no KV/D1.
  - Criar rota `/admin` mostrando quais escolas estão online, sala ativa, último heartbeat e botões de ação remota (recarregar kiosk, trocar canal/modo, ativar pausa de privacidade) enviados via `PortalSignal` / metadata.

### 11.3 *(Roadmap Futuro — Opcional)* Intercâmbio Internacional com LiveKit Agents
- Aproveitar a infraestrutura de **LiveKit Agents** (já disponível no projeto LiveKit Cloud) para plugar um agente opcional de **legendas ao vivo / tradução simultânea** em eventos especiais com escolas de outros países, consumindo os eventos de transcrição nativos do SDK LiveKit sem alterar a base do portal.

---

## 8. Fase 12 — Modo Único "Mural SAEA Connect" (Layout Institucional Moderno + Emojis na Janela de Origem)

**Objetivo:** Eliminar a complexidade de múltiplos modos de exibição (`Par 1:1`, `Grade`, `Rodízio`) e unificar toda a experiência em **um único mural ao vivo profissional e moderno**: todas as telas conectadas entram na mesma rede e aparecem automaticamente para todas ao mesmo tempo, com interatividade touch natural.

### 12.1 Modo Único de Rede (Todas as Unidades Online ao Mesmo Tempo)
- **Arquivos:** `src/config/channels.ts`, `src/ui/screen-view.ts`, `src/ui/admin-view.ts`, `functions/api/admin/pair-approve.ts`, `functions/api/admin/device.ts`
- **Mudança:**
  - Padronizar todas as telas pareadas em `/tela` para ingressar automaticamente na **sala unificada da rede** (`portal-rede-saea`, mantendo retrocompatibilidade de `?mode=mirror&peer=...` caso alguém abra `/portal` manualmente).
  - Simplificar o painel `/` (`/admin`): ao vincular ou editar uma tela, o administrador informa apenas **Nome da tela**, **Unidade escolar** (ex.: `MENDEL`, `CASJ`, `CSH`) e, opcionalmente, **Horário ativo** (`07:00-18:00`) — removendo seletores confusos de `Par 1:1`, `Rodízio` e `Conectar com`.
  - Conforme novas escolas ficam online, seus quadros entram suavemente no mural para todas as outras unidades ao mesmo tempo.

### 12.2 Identidade Visual Institucional Premium ("SAEA CONNECT")
- **Arquivos:** `src/ui/portal-view.ts`, `src/styles/portal.css`, `src/ui/icons.ts`
- **Mudança:**
  - **Fundo institucional moderno:** gradiente azul-profundo com ondas luminosas sutis em SVG/CSS (`radial-gradient` + curva suave azul-ciano), substituindo o fundo preto chapado.
  - **Barra superior minimalista fixa:**
    - Canto superior esquerdo: emblema + marca **`SAEA`** (negrito) **`CONNECT`** (leve).
    - Canto superior direito: indicador circular verde + status **`Conectado`** (ou `Reconectando...` em âmbar / `Sem rede` em vermelho) + contador discreto de unidades online (ex.: `3 unidades online`).
  - **Cards arredondados modernos para cada escola:**
    - Cantos arredondados (`18px`), borda luminosa sutil (`1px solid rgba(255, 255, 255, 0.16)`), espaçamento generoso (`16px–20px`) e sombra suave.
    - Rótulo interno no canto inferior esquerdo de cada janela: ponto verde pulsante + **nome em caixa alta e fonte forte** (ex.: `● MENDEL`, `● CASJ`, `● CSH`) + clima/cidade discreto.
  - **Slot vazio elegante com marca d'água institucional:** quando houver número ímpar de escolas conectadas (ex.: 3 escolas em grade 2×2), preencher o espaço restante com um card translúcido contendo a marca d'água **SAEA** e texto discreto (`"Aguardando próxima unidade..."`), mantendo o grid perfeitamente simétrico e equilibrado (sem buraco vazio).

### 12.3 Emojis Surgindo a Partir da Janela de Origem
- **Arquivos:** `src/ui/portal-view.ts`, `src/styles/portal.css`
- **Mudança:**
  - Cada `.portal-tile` passa a ter sua própria camada interna `.portal-tile-reactions` (`position: absolute; inset: 0; pointer-events: none; overflow: hidden;`).
  - Ao receber `PortalSignal` do tipo `reaction` (ou `wave`), localizar exatamente o(s) tile(s) correspondentes a `signal.fromUnit` (`peerId.split('#')[0].toLowerCase() === signal.fromUnit.toLowerCase()`) e **disparar os emojis flutuantes saindo de dentro daquela janela específica**, acompanhados de um breve brilho suave na borda do card de origem!
  - Na tela de quem clicou no emoji, exibir feedback sutil sobre o próprio botão/prévia local confirmando o envio.
  - Manter limpeza automática dos nós DOM em `animationend` + timeout de segurança (zero vazamento de memória).

### 12.4 Interatividade Touch ao Chegar na Tela (Toque para Expandir + Dock Circular)
- **Arquivos:** `src/ui/portal-view.ts`, `src/ui/controls-hud.ts`, `src/styles/portal.css`
- **Mudança:**
  - **Toque para expandir uma escola (Spotlight interativo):**
    - Ao tocar no card de uma escola (ex.: `MENDEL`), o mural faz uma transição suave destacando `MENDEL` em tela principal (com foco de áudio exclusivo nela e miniaturas das demais unidades ao lado/abaixo, ou botão claro **"← Ver todas as unidades"**).
    - Auto-retorna para o mural completo após `90s` de inatividade (ou imediatamente ao tocar em **"Ver todas"**), garantindo que a tela nunca fique "presa" em uma escola só.
  - **Dock inferior minimalista de botões circulares (estilo videoconferência moderna):**
    - Centralizado na base: **Microfone / Segure para falar** (cinza escuro quando mudo, verde quando ativo), **Reações** (`👋 ❤️ ⭐ 😂` em popover/barra flutuante), **Câmera / Privacidade** (pausa câmera local com destaque visual) e **Ajustes** (engrenagem discreta para câmera, qualidade e diagnóstico).
    - Remover do drawer (`C`) a troca manual de layout (`Espelho` / `Grade` / `Rodízio`), mantendo apenas ajustes de hardware (câmera, microfone, qualidade, enquadramento, PiP e "Segure para falar").

**Critérios de aceite da Fase 12:**
- `npm run typecheck && npm run build` passam com código `0`.
- Todas as telas pareadas em `/tela` conectam automaticamente na mesma sala (`portal-rede-saea`) e aparecem juntas no mural com layout 2×2 simétrico (com card marca d'água no slot livre quando houver 3 unidades).
- Enviar `👋`, `❤️`, `⭐` ou `😂` na Unidade A faz os emojis subirem **exatamente dentro do card da Unidade A** na tela das demais unidades.
- Tocar em uma unidade expande aquela janela com foco de áudio e permite voltar para todas com 1 toque (ou auto-retorno em 90s).
- Todos os atalhos (`M`, `X`, `F`, `D`, `C`, `P`, `H`, `R`, `Esc`) e toda a segurança (KV, Device Token SHA-256, CORS, CSP) permanecem 100% intactos.

---

## 9. Protocolo de Execução Segura para a IA (Prompt-Guia + Rollback)

Para executar qualquer fase com segurança em sessões futuras, envie este comando substituindo `<N>` pelo número da fase (`6` a `12`):

> **Prompt recomendado:**
> "Execute **apenas a Fase `<N>`** descrita em `PLANO_UPGRADE.md`.
> 1. Antes de editar qualquer arquivo, leia todos os arquivos citados na fase para confirmar o estado atual.
> 2. Respeite estritamente as Regras de Ouro e Contratos Invioláveis da Seção 1 (URLs, atalhos, endpoints e compatibilidade dos 3 transportes).
> 3. Implemente apenas o escopo da Fase `<N>` sem refatorações fora de escopo.
> 4. Ao finalizar, execute `npm run typecheck` e `npm run build` e confirme saída `0`.
> 5. Atualize a Tabela de Status em `PLANO_UPGRADE.md` marcando a Fase `<N>` como `[x] Concluída` com a data.
> 6. Apresente um resumo objetivo dos arquivos alterados e como testar a fase."

### Protocolo de Rollback
- Antes de iniciar cada fase, confirme árvore limpa com `git status` (ou faça commit da fase anterior).
- Em caso de regressão durante uma fase:
  ```bash
  git diff
  git checkout -- .
  ```
- Nunca faça `pages:deploy` com `typecheck` ou `build` quebrados.
