# SAEA Connect — Plano Estruturado de Evolução (Roadmap Executável por IA)

Este documento organiza todas as próximas evoluções de **áudio, conectividade, resiliência, observabilidade administrativa e interatividade pública** do **SAEA Connect** em fases lógicas, incrementais e autossuficientes.

Cada subfase foi desenhada para que uma IA (ou desenvolvedor) consiga implementar, validar e publicar **uma entrega por vez** sem quebrar a segurança *fail-closed*, a estabilidade do WebRTC ou a cota gratuita do Cloudflare KV.

---

## Regras de Ouro (Invariantes Obrigatórios para a IA)

Antes de implementar qualquer item deste plano, respeite rigorosamente:

1. **Segurança Fail-Closed & Sanitização Obrigatória**
   - Novas rotas `/api/admin/*` devem autenticar com `authenticateAdminRequest` ([functions/_lib/admin-auth.ts](functions/_lib/admin-auth.ts)) e aplicar `checkRateLimit` ([functions/_lib/rate-limit.ts](functions/_lib/rate-limit.ts)).
   - Rotas de dispositivo devem validar `X-Device-Id` / `X-Device-Token` com `verifyDeviceCredentials` ([functions/_lib/kv-store.ts](functions/_lib/kv-store.ts)) e validar `isValidDeviceId`.
   - Todo novo tipo de mensagem no DataChannel (`PortalSignal`) deve ser validado com *allowlist* e limites rígidos em `sanitizeIncomingSignal` + `IncomingSignalRateLimiter` ([src/transport/signal-sanitizer.ts](src/transport/signal-sanitizer.ts)), derivando `fromUnit` da identidade assinada pelo SFU.
   - Nunca interpolar strings externas em `innerHTML` sem `escapeHtml` ([src/ui/html-escape.ts](src/ui/html-escape.ts)) ou `textContent`.
   - Qualquer novo domínio externo deve respeitar a CSP dinâmica em [functions/_middleware.ts](functions/_middleware.ts).

2. **Economia de Cloudflare KV (Plano Gratuito)**
   - Nunca criar gravações frequentes no KV por tela.
   - Qualquer nova telemetria de saúde das telas deve viajar **junto com o payload existente** de `POST /api/device/telemetry` ([functions/api/device/telemetry.ts](functions/api/device/telemetry.ts)) ou piggyback na estrutura já salva em `StoredDevice` / `StoredTrafficSettings` (atualizada no máximo a cada 15–20 min por tela).

3. **Zero Flicker de Vídeo & Zero Memory Leak**
   - Nunca destruir/recriar elementos `<video>` já anexados durante reordenações ou mudanças de destaque; usar CSS `order` e classes CSS.
   - Todo novo `AudioContext`, timer (`setInterval`/`setTimeout`), listener de DOM ou canvas deve ser limpo em `destroy()` e suspenso em `enterSleepMode()`.

4. **Critério Obrigatório de Verificação por Subfase**
   - Ao final de **cada subfase**, executar e confirmar sucesso (`exit code 0`):
     - `npm run typecheck`
     - `npm run build`
   - Garantir que `git status` não exponha segredos (`.dev.vars`) e manter comentários existentes intactos.

---

## Mapa de Ordem Lógica

```text
Fase 1 (Base Física: Áudio + Rede + Diagnóstico)
  ├── 1.1 Compressor/Limitador de Áudio + Fade Suave
  ├── 1.2 Degradação Adaptativa Automática (RTT + Perda de Pacotes)
  └── 1.3 Diagnóstico de Firewall (UDP Direto vs TCP vs TURN/Relay)
        │
        ▼
Fase 2 (Gestão Remota, Revogação Instantânea e Offline Elegante)
  ├── 2.1 Telemetria de Saúde das Telas no Admin (Câmera, RTT, Perda, Mic)
  ├── 2.2 Expulsão Instantânea no LiveKit + Botão "Recarregar Tela"
  └── 2.3 Vitrine da Escola (Vídeos, Slides e História no R2) + Fallback Offline
        │
        ▼
Fase 3 (Interatividade Direcionada & Presença Contextual)
  ├── 3.1 Clima e Cidade Visíveis por Unidade no Mural
  ├── 3.2 "Chamar Escola" Direcionado (Knock-Knock) com 1 Toque
  └── 3.3 Aceno sem Toque (Hands-Free Wave pela Câmera)
        │
        ▼
Fase 4 (Eventos Escolares & Colaboração no Corredor)
  ├── 4.1 Modo "Evento / Palco Principal" (1 Clique no Admin)
  ├── 4.2 Desenho Colaborativo em Tela Expandida (Multi-Escola)
  └── 4.3 Mini-Jogo de Intervalo (Jogo da Velha via DataChannel)
```

---

## Fase 1 — Conforto de Áudio e Resiliência de Rede

### 1.1 Compressor/Limitador de Áudio + Fade Suave de 250ms
**Objetivo:** Evitar sustos, picos de gritaria e estalos nas caixas da Horion 86" ao trocar o foco de escola ou abrir o áudio no corredor.

- **Arquivos alvo:**
  - Criar `src/media/audio-mixer.ts`
  - Editar [src/ui/portal-view.ts](src/ui/portal-view.ts)
  - Editar [src/ui/diagnostics-panel.ts](src/ui/diagnostics-panel.ts) (opcional: status de áudio normalizado)
- **Especificação lógica:**
  1. Criar classe `RemoteAudioMixer` em `src/media/audio-mixer.ts` usando `AudioContext` (criado sob demanda no primeiro desbloqueio de áudio / gesto do usuário para respeitar autoplay policies):
     - Nó `DynamicsCompressorNode` configurado como limitador suave escolar:
       - `threshold = -22`, `knee = 18`, `ratio = 6`, `attack = 0.005`, `release = 0.22`.
     - Nó `GainNode` por `peerId` (`source -> gainNode -> compressor -> destination`) para controlar fade in/out suave de `250ms` (`linearRampToValueAtTime`) ao alternar áudio focado ou mutar/desmutar.
     - Fallback automático: se `AudioContext` não estiver disponível ou `MediaStreamTrack` falhar no `createMediaStreamSource`, manter reprodução direta via `<audio>` nativo sem quebrar o portal.
  2. Integrar em `PortalView.updateTileAudioState()` ([src/ui/portal-view.ts](src/ui/portal-view.ts)):
     - Quando `hear === true` e o mixer estiver ativo, manter o elemento `<audio>` anexado e reproduzindo (`.play()`) com `muted = true` — **nunca pausar nem limpar o `<audio>`** (no Chromium/Edge/WebView Android, `createMediaStreamSource` emudece se a tag original parar).
     - Chamar `await audioCtx.resume()` se o contexto estiver `suspended`, e subir o `GainNode` do `peerId` para `1.0` em `250ms` (reduzindo para `0.0` em `250ms` ao sair do foco).
  3. Limpar `AudioContext` e desconectar nós em `PortalView.cleanupTileEntry()` e `PortalView.destroy()`.
- **Critérios de aceite:**
  - Trocar de card expandido ou ativar o áudio produz transição suave sem estalos.
  - Picos de volume remoto são comprimidos de forma audível sem distorção.
  - `npm run typecheck` e `npm run build` passam sem erros.

---

### 1.2 Degradação Adaptativa Automática por RTT e Perda de Pacotes
**Objetivo:** Evitar congelamento de vídeo quando o Wi-Fi/link de uma escola oscila, ajustando automaticamente a qualidade de envio (`hd → balanced → eco`) e recuperando quando a rede estabilizar.

- **Arquivos alvo:**
  - Editar [src/ui/portal-view.ts](src/ui/portal-view.ts)
  - Editar [src/transport/livekit-transport.ts](src/transport/livekit-transport.ts) (ajuste de bitrate/fps no sender WebRTC)
  - Editar [src/types/portal.ts](src/types/portal.ts) (opcional: `effectiveQuality` no `DiagnosticsSnapshot`)
- **Especificação lógica:**
  1. Em `PortalView`, manter estado `configuredQuality: QualityPresetId` (vindo da config/Admin) e `adaptiveQuality: QualityPresetId`, além de contadores de janela:
     - `poorNetworkStreakSec = 0`
     - `healthyNetworkStreakSec = 0`
  2. A cada 5 segundos no loop de telemetria (quando `status === 'connected'` e `!isSleeping` e `!isPrivacyPaused`):
     - Coletar `collectStats()` do transporte ativo.
     - Considerar **rede degradada** se `packetLossPct >= 5` OU `rttMs >= 350`.
     - Considerar **rede saudável** se `(packetLossPct === null || packetLossPct < 1.5)` E `(rttMs === null || rttMs < 150)`.
  3. Regras de histerese (sem reabrir câmera USB):
     - **Importante:** nunca chamar `localMedia.applyQualityPreset()` durante degradação de rede, pois drivers UVC de câmeras Horion podem reabrir o dispositivo e causar piscão de ~1s na imagem. Ajustar **apenas os parâmetros do sender WebRTC** (`sender.setParameters()` via `transport.setAmbientMode` / novo `setNetworkCapPreset(preset)`) alterando `maxBitrate`, `maxFramerate` e camadas de simulcast ativas.
     - Se rede degradada por `>= 10s` consecutivos: reduzir 1 degrau (`hd → balanced`, `balanced → eco`) no sender WebRTC e exibir `showStatusPill('Link instável — qualidade ajustada automaticamente para manter fluidez', 'info', 4000)`.
     - Se rede saudável por `>= 45s` consecutivos e `adaptiveQuality !== configuredQuality`: restaurar 1 degrau em direção a `configuredQuality`.
  4. Respeitar modo ambiente (`!localPresent`): se estiver em modo ambiente, não forçar subida de bitrate enquanto o corredor estiver vazio.
- **Critérios de aceite:**
  - Simular perda de pacotes/latência alta reduz envio para `eco` em ~10s sem reconexão abrupta; normalizando por ~45s retorna ao preset configurado.
  - Não sobrescreve a preferência salva no Admin (`configuredQuality` permanece íntegra).

---

### 1.3 Diagnóstico de Firewall (UDP Direto vs TCP vs TURN/Relay)
**Objetivo:** Permitir que a equipe de TI da escola veja imediatamente no painel `D` (Diagnóstico) se a rede está bloqueando UDP ou operando em Relay/TURN.

- **Arquivos alvo:**
  - Editar [src/types/portal.ts](src/types/portal.ts)
  - Editar [src/diagnostics/stats-collector.ts](src/diagnostics/stats-collector.ts)
  - Editar [src/ui/diagnostics-panel.ts](src/ui/diagnostics-panel.ts)
  - Editar [src/ui/portal-view.ts](src/ui/portal-view.ts)
- **Especificação lógica:**
  1. Em `DiagnosticsSnapshot` ([src/types/portal.ts](src/types/portal.ts)), adicionar `networkPath?: string;` (ex.: `'UDP Direto'`, `'TCP'`, `'Relay / TURN'`, `'Local'`).
  2. Em `StatsCollector.collectFromReports` ([src/diagnostics/stats-collector.ts](src/diagnostics/stats-collector.ts)):
     - Ao inspecionar o `candidate-pair` selecionado (`entry.selected || entry.state === 'succeeded'`), mapear `localCandidateId` e `remoteCandidateId` para os registros `type === 'local-candidate'` / `'remote-candidate'`.
     - Extrair `candidateType` (`host`/`srflx`/`prflx` vs `relay`) e `protocol` (`udp` vs `tcp`).
     - Classificar:
       - Se `candidateType === 'relay'` → `'Relay / TURN (Firewall restrito)'`
       - Else se `protocol === 'tcp'` → `'TCP (UDP bloqueado)'`
       - Else → `'UDP Direto'`
  3. Adicionar linha `['networkPath', 'Rota ICE']` em `DiagnosticsPanel` ([src/ui/diagnostics-panel.ts](src/ui/diagnostics-panel.ts)), marcando `.is-warning` quando for `Relay / TURN` ou `TCP`.
- **Critérios de aceite:**
  - Ao pressionar `D`, a linha `Rota ICE` exibe o caminho real da conexão WebRTC sem erros quando ainda não houver par conectado.

---

## Fase 2 — Observabilidade no Admin, Revogação Instantânea e Offline Elegante

### 2.1 Telemetria de Saúde das Telas no Admin (Piggyback sem Custo de KV)
**Objetivo:** Mostrar no Console Administrativo a saúde real de cada Horion/Mini PC (câmera física vs fallback simulado, RTT, perda de pacotes, microfone aberto/fechado) usando o fluxo já existente.

- **Arquivos alvo:**
  - Editar [functions/_lib/kv-store.ts](functions/_lib/kv-store.ts)
  - Editar [functions/api/device/telemetry.ts](functions/api/device/telemetry.ts)
  - Editar [functions/api/admin/devices.ts](functions/api/admin/devices.ts)
  - Editar [src/ui/portal-view.ts](src/ui/portal-view.ts)
  - Editar [src/ui/screen-view.ts](src/ui/screen-view.ts)
  - Editar [src/ui/admin-view.ts](src/ui/admin-view.ts)
  - Editar [src/styles/portal.css](src/styles/portal.css)
- **Especificação lógica:**
  1. Adicionar campo opcional `health?: DeviceHealthSnapshot` em `StoredDevice` ([functions/_lib/kv-store.ts](functions/_lib/kv-store.ts)):
     ```ts
     export interface DeviceHealthSnapshot {
       cameraOk: boolean;
       cameraLabel?: string;
       audioEnabled: boolean;
       rttMs: number | null;
       packetLossPct: number | null;
       networkPath?: string;
       updatedAt: number;
     }
     ```
  2. Em `POST /api/device/telemetry` ([functions/api/device/telemetry.ts](functions/api/device/telemetry.ts)):
     - Aceitar campo opcional `health` no body JSON, sanitizar estritamente (`cameraLabel` via `sanitizeText(..., 64)`, `rttMs` entre `0..10000`, `packetLossPct` entre `0..100`, `networkPath` via `sanitizeText(..., 40)`).
     - Gravar no `device:{deviceId}` **somente junto com o flush de telemetria (a cada 15 min)** ou se `health.cameraOk` mudou de estado (throttled por `now - (device.health?.updatedAt ?? 0) > 120_000`), mantendo `skipIndexUpdate: true`.
  3. Em `GET /api/admin/devices` ([functions/api/admin/devices.ts](functions/api/admin/devices.ts)), incluir `health: d.health` na resposta sanitizada.
  4. Em `PortalView`, expor `getHealthSnapshot()` combinando `localMedia.getIsSimulatedCamera()`, `getActiveCameraLabel()`, `audioEnabled` e último stats de rede; enviar em `ScreenView.collectAndMaybeFlushTelemetry`.
  5. Em `AdminView` (abas `Visão Geral` e `Telas & Pareamento`), exibir badges visuais seguros (via `escapeHtml` / `textContent`):
     - Alerta âmbar/vermelho se `health?.cameraOk === false` (`Câmera indisponível / Fallback`), RTT e perda.
- **Critérios de aceite:**
  - Desconectar a câmera em uma tela aparece em até 1 ciclo de telemetria no card da tela no Admin.
  - Nenhum texto de `cameraLabel` é injetado sem escape.

---

### 2.2 Expulsão Instantânea no LiveKit + Comando Remoto "Recarregar Tela"
**Objetivo:** Derrubar em <1s uma tela revogada no LiveKit e permitir ao Admin reiniciar remotamente o navegador de uma tela travada sem ir até a escola.

- **Arquivos alvo:**
  - Editar [functions/_lib/livekit-jwt.ts](functions/_lib/livekit-jwt.ts) (helper para assinar JWT administrativo de sala LiveKit: `roomAdmin: true` + helper `kickDeviceFromLiveKit`)
  - Editar [functions/api/admin/device.ts](functions/api/admin/device.ts)
  - Editar [functions/api/admin/unpair-device.ts](functions/api/admin/unpair-device.ts) (mesmo helper de expulsão ao desvincular pelo menu técnico)
  - Editar [functions/_lib/kv-store.ts](functions/_lib/kv-store.ts) (`reloadNonce?: number` em `StoredDevice`)
  - Editar [functions/api/device/config.ts](functions/api/device/config.ts)
  - Editar [src/ui/screen-view.ts](src/ui/screen-view.ts)
  - Editar [src/ui/admin-view.ts](src/ui/admin-view.ts)
- **Especificação lógica:**
  1. **Expulsão instantânea no `DELETE /api/admin/device` e `POST /api/admin/unpair-device`:**
     - Antes de apagar o registro no KV, ler o `StoredDevice` para descobrir sua sala (`resolveAllowedRoomForDevice(device)`) e `unitId`.
     - Se `hasLiveKitConfig(env)`: converter `LIVEKIT_URL` (`wss://...` → `https://...`), assinar JWT de curta duração (60s) com permissão `video: { roomAdmin: true, room }` e chamar `twirp/livekit.RoomService/ListParticipants` + `RemoveParticipant` identificando o participante pelo atributo `deviceId`.
     - *Importante:* incluir `attributes: { unit: unitSlug, deviceId: verifiedDevice.deviceId }` ao assinar o token de dispositivo pareado em [functions/api/token.ts](functions/api/token.ts) para expulsar **apenas o dispositivo revogado** quando houver mais de uma tela na mesma unidade!
     - Reaproveitar o mesmo helper também em `POST /api/admin/unpair-device` para cobrir a revogação pelo menu técnico da tela; falhas na chamada REST ao LiveKit não devem impedir a exclusão no KV (best-effort).
  2. **Comando remoto `Recarregar tela`:**
     - Adicionar `reloadNonce?: number` em `StoredDevice`.
     - Em `PUT /api/admin/device`, aceitar `action: 'reload'` (incrementando `reloadNonce = Date.now()` sem incrementar `configVersion` ou preservando configurações).
     - Expor `reloadNonce` em `GET /api/device/config`.
     - Em `ScreenView`, armazenar `initialReloadNonce`: quando `next.reloadNonce` mudar em um ciclo de sync, executar `window.location.reload()`.
     - Adicionar botão `Reiniciar tela` na aba `Telas & Pareamento` do `AdminView`.
- **Critérios de aceite:**
  - Ao revogar uma tela pareada, a conexão LiveKit daquela tela específica cai imediatamente sem aguardar o ciclo de 60s.
  - Clicar em `Reiniciar tela` no Admin recarrega o `/tela` correspondente no próximo ciclo de sync.

---

### 2.3 Vitrine da Escola (Vídeos, Slides e História no R2) + Fallback Offline
**Objetivo:** Permitir que o público explore vídeos curtos, slides de fotos e a história de cada escola mesmo quando essa unidade estiver offline/fora do horário — **e** manter a própria tela interativa e funcional com conteúdo em cache se a internet local cair. Tudo usando **Cloudflare R2** (10 GB gratuitos + egresso US$ 0,00/GB) servido sob autenticação *fail-closed* via `/api/media/*`.

- **Arquivos alvo:**
  - Editar [wrangler.toml](wrangler.toml) (binding `[[r2_buckets]]` com `binding = "PORTAL_MEDIA"`)
  - Editar [functions/_lib/env.ts](functions/_lib/env.ts) (`PORTAL_MEDIA?: R2Bucket`)
  - Editar [functions/_lib/kv-store.ts](functions/_lib/kv-store.ts) (interface `UnitShowcase` em `StoredUnit`, sanitizada em `saveUnitsToKv`)
  - Criar `functions/api/admin/media.ts` (`PUT` upload binário em streaming / `DELETE` remoção de mídia no R2)
  - Criar `functions/api/media/[[path]].ts` (`GET` autenticado com suporte a HTTP `Range` / streaming)
  - Editar [src/ui/admin-view.ts](src/ui/admin-view.ts) (editor de Vitrine na aba `Unidades Escolares`)
  - Criar `src/ui/unit-showcase-modal.ts` (modal interativo *lazy-loaded* de vídeo + carrossel de slides + história)
  - Editar [src/ui/portal-view.ts](src/ui/portal-view.ts) e [src/ui/screen-view.ts](src/ui/screen-view.ts)
  - Editar [src/styles/portal.css](src/styles/portal.css)

- **Especificação lógica:**
  1. **Infraestrutura R2 & Metadados no KV:**
     - Adicionar `PORTAL_MEDIA?: R2Bucket` ao `PortalEnv` e configurar `[[r2_buckets]]` (`binding = "PORTAL_MEDIA"`, `bucket_name = "saea-portal-media"`) em [wrangler.toml](wrangler.toml).
     - Estender `StoredUnit` ([functions/_lib/kv-store.ts](functions/_lib/kv-store.ts)) com `showcase?: UnitShowcase`:
       ```ts
       export interface UnitShowcaseSlide {
         key: string;       // chave no R2: units/{unitId}/{uuid}.webp
         caption?: string;  // até 100 chars via sanitizeText
       }
       export interface UnitShowcase {
         history?: string;        // até 600 chars via sanitizeText
         highlights?: string[];   // até 5 itens de até 80 chars cada
         coverKey?: string;       // capa leve WebP/JPEG para o card offline
         videoKey?: string;       // MP4/WebM curto (até 25 MB)
         slides?: UnitShowcaseSlide[]; // até 10 slides (até 3 MB cada)
         updatedAt: number;
       }
       ```
     - Em `saveUnitsToKv()`, validar estritamente todas as chaves R2 (`/^units\/[a-z0-9_-]{1,48}\/[a-zA-Z0-9_-]{8,64}\.(mp4|webm|webp|jpg|jpeg|png)$/`) e sanitizar textos com `sanitizeText`.

  2. **Upload Seguro no Admin (`functions/api/admin/media.ts`):**
     - `PUT /api/admin/media?unitId=...&kind=cover|video|slide` e `DELETE /api/admin/media?key=...`: protegidos por `authenticateAdminRequest` + `checkRateLimit('admin-media:' + ip, 30, 60_000)`.
     - **Upload em streaming binário direto (evita estouro dos 128 MB de RAM do Worker):** não usar `request.formData()` para arquivos grandes. Enviar o arquivo cru no body (`Content-Type: video/mp4`, `image/webp`, etc.), validar `Content-Length` antes de ler e usar `request.body` com stream que inspeciona apenas os primeiros 16 bytes para conferir *magic bytes* antes de gravar no R2.
     - **Validação real de conteúdo (magic bytes + MIME + teto de tamanho):**
       - Imagens (`image/webp`, `image/jpeg`, `image/png`): máximo **3 MB**; verificar cabeçalhos binários reais (`RIFF....WEBP`, `FF D8 FF`, `89 50 4E 47`).
       - Vídeos (`video/mp4`, `video/webm`): máximo **25 MB** (~60s em 720p H.264); verificar assinaturas `ftyp` (MP4) ou `1A 45 DF A3` (EBML/WebM).
     - Gerar chave imutável no servidor (`units/${unitId}/${crypto.randomUUID()}.${ext}` — **nunca** aceitar nome de arquivo do cliente para evitar *path traversal*).
     - Gravar no R2 com `httpMetadata: { contentType }`; se `kind` for `'cover'` ou `'video'` e já existir objeto anterior, apagar o objeto órfão no R2 para manter o uso perto de ~2% do plano gratuito.

  3. **Entrega Privada Autenticada com Streaming (`functions/api/media/[[path]].ts`):**
     - `GET /api/media/units/...`: **fail-closed** — exigir pelo menos um de:
       - `verifyDeviceCredentials(env, X-Device-Id, X-Device-Token)` (ou token via `?dt=` apenas se necessário para `<video src>` nativo — preferir `fetch` com header + `Blob URL` ou `Cache API` para nunca expor token em URLs/logs!).
       - **Recomendado sem expor token em URL:** para imagens e slides, fazer `fetch('/api/media/...')` com headers `X-Device-Id`/`X-Device-Token` (ou cookie admin) e usar `URL.createObjectURL(blob)` + `Cache API`; para vídeo (`<video>`), buscar com `fetch` + cache local (`Cache API`) ou emitir cookie `HttpOnly` de mídia de curta duração (`__Host-saea_media`, válido apenas em `Path=/api/media`) ao autenticar `/api/device/config`, permitindo `<video src="/api/media/...">` com `Range` nativo do navegador e **zero credencial na URL**!
     - Suportar cabeçalho HTTP `Range` no `env.PORTAL_MEDIA.get(key, { range: request.headers })` retornando `206 Partial Content`, `Accept-Ranges: bytes`, `X-Content-Type-Options: nosniff`, `Content-Disposition: inline`, `Cache-Control: private, max-age=86400`.
     - Zero alteração necessária na CSP (`'self'` já cobre `/api/media/*`).

  4. **Editor no Console Admin ([src/ui/admin-view.ts](src/ui/admin-view.ts)):**
     - Na aba `Unidades Escolares`, botão **"Editar Vitrine"** em cada escola abrindo painel/modal com:
       - Campo de história da escola (`textarea` até 600 chars) + até 5 destaques rápidos.
       - Upload de foto de capa, vídeo institucional curto (com aviso de recomendação 720p H.264/MP4 até 25 MB) e até 10 slides com legenda + botão excluir item.

  5. **Experiência no Mural ([src/ui/unit-showcase-modal.ts](src/ui/unit-showcase-modal.ts), [src/ui/portal-view.ts](src/ui/portal-view.ts), [src/ui/screen-view.ts](src/ui/screen-view.ts)):**
     - **Cenário A — Outra escola offline / fora do horário:**
       - Unidades do catálogo com `showcase` que não estejam online no WebRTC aparecem no mural como cards interativos elegantes (capa WebP ~80 KB em lazy-load + selo discreto `"Offline · Toque para conhecer"`).
       - **Carregamento sob demanda:** o vídeo MP4 e os slides **só são baixados quando alguém toca no card**, abrindo o `UnitShowcaseModal` com vídeo (controles simples de play/pause/mudo), carrossel de slides com legenda e texto da história da escola.
       - **Alívio de GPU e auto-retorno:** ao fechar (ou automaticamente após **60s sem interação**), `video.pause()`, `video.src = ''`, `video.load()` liberam imediatamente memória de vídeo da GPU da Horion.
     - **Cenário B — Queda de internet na própria tela:**
       - Salvar em `localStorage` (`saea-last-device-config-v1`, **sem credenciais**, apenas dados públicos de exibição: `unitName`, `dailyNotice`, `activeHours`, `timezone`, `units`, `savedAt`).
       - Pré-cachear em segundo plano na `Cache API` (`saea-showcase-cache-v1`) apenas a capa, slides e vídeo **da própria unidade** (e manter LRU das últimas 3 escolas clicadas, máx. ~120 MB).
       - Em `ScreenView.mount()`: se `remote === null` e houver cache válido (`< 7 dias`), iniciar o mural offline com relógio, último recado do dia e acesso completo à Vitrine em cache + pílula discreta `"Sem internet — explorando vitrine local · reconectando..."`, tentando reconectar a cada 15s em background.

- **Critérios de aceite:**
  - `GET /api/media/...` retorna `401` sem credencial válida e `206 Partial Content` para player `<video>` autenticado.
  - Upload rejeita arquivos fora de MIME/magic bytes ou acima do limite (25 MB vídeo / 3 MB imagem).
  - Tocar em uma unidade offline no mural abre vídeo, slides e história; fechar libera o `<video>` e auto-fecha em 60s de inatividade.
  - Desligar o Wi-Fi antes ou depois de abrir `/tela` mantém mural, relógio, recado e vitrine funcionando offline até a rede voltar.

---

## Fase 3 — Interatividade Direcionada & Presença Contextual

### 3.1 Clima e Cidade Visíveis por Unidade no Mural
**Objetivo:** Reforçar a experiência de "janela para outra cidade" exibindo discretamente cidade e temperatura de cada escola conectada.

- **Arquivos alvo:**
  - Editar [src/ui/weather-badge.ts](src/ui/weather-badge.ts)
  - Editar [src/ui/portal-view.ts](src/ui/portal-view.ts)
  - Editar [src/styles/portal.css](src/styles/portal.css)
- **Especificação lógica:**
  1. Em `weather-badge.ts`, garantir cache de 30 min por `unit.id` e fila leve (máximo 1 requisição por segundo para não disparar rajada na API Open-Meteo ao entrar com 8 escolas).
  2. Em `PortalView.renderPeers()`, criar um sub-elemento discreto `.portal-tile-weather` ao lado ou abaixo do rótulo `.portal-tile-label` (ou visível quando `has-expanded` / `peers.length <= 4`), preenchido exclusivamente com `textContent` (ex.: `☀️ 27°C · São Paulo`).
  3. Ocultar em telas muito pequenas ou grades 9–12 para não poluir miniaturas.
- **Critérios de aceite:**
  - Cada unidade com coordenadas (`lat`/`lon`) no catálogo exibe sua temperatura local e cidade no card de forma limpa e responsiva.

---

### 3.2 "Chamar Escola" Direcionado (Knock-Knock com 1 Toque)
**Objetivo:** Permitir que alunos/professores chamem uma escola específica do mural (em vez de acenar no vácuo), destacando o chamado na tela de destino com botão de 1 toque para expandir e abrir áudio.

- **Arquivos alvo:**
  - Editar [src/types/portal.ts](src/types/portal.ts)
  - Editar [src/transport/signal-sanitizer.ts](src/transport/signal-sanitizer.ts)
  - Editar [src/ui/portal-view.ts](src/ui/portal-view.ts)
  - Editar [src/styles/portal.css](src/styles/portal.css)
- **Especificação lógica:**
  1. Adicionar variante `call` ao `PortalSignal`:
     ```ts
     | {
         type: 'call';
         targetUnit: string;
         fromUnit: string;
         fromName: string;
         sentAt: number;
       }
     ```
  2. Em `sanitizeIncomingSignal` ([src/transport/signal-sanitizer.ts](src/transport/signal-sanitizer.ts)):
     - Validar `targetUnit` com `cleanUnitSlug`.
     - Em `IncomingSignalRateLimiter`, limitar `call` para no máximo **1 chamada a cada 15s por unidade remetente** (anti-spam no corredor).
  3. UX no remetente (`PortalView`):
     - Quando uma unidade está expandida (`expandedPeerId`) ou via botão flutuante discreto no canto do card expandido, exibir botão **"Chamar esta escola 👋"** (respeitando cooldown de 15s).
  4. UX no destinatário (`PortalView.handleIncomingSignal`):
     - Só reagir se `signal.targetUnit === sanitizeSlug(this.config.unit)`.
     - Destacar o card da unidade chamadora com borda pulsante (`.is-calling`) + pílula clicável por 10s:
       `"${signal.fromName} está chamando vocês! Toque para conversar 👋"`
     - Ao tocar na pílula: expandir automaticamente o card da escola chamadora e (se `micPolicy === 'user'` e áudio desligado) habilitar o microfone com auto-mute de segurança se configurado.
- **Critérios de aceite:**
  - Chamados direcionados aparecem apenas na unidade `targetUnit`.
  - Cooldown impede spam consecutivo; `fromUnit` não pode ser falsificado.

---

### 3.3 Aceno sem Toque (Hands-Free Wave pela Câmera)
**Objetivo:** Permitir que crianças menores ou pessoas passando em frente à tela 86" disparem um aceno `👋` levantando/acenando com a mão sem precisar alcançar o dock inferior.

- **Arquivos alvo:**
  - Editar [functions/_lib/kv-store.ts](functions/_lib/kv-store.ts) e [src/types/portal.ts](src/types/portal.ts) (`handsFreeWaveEnabled?: boolean` em `TrafficSettings`, padrão `false`)
  - Editar [src/ui/admin-view.ts](src/ui/admin-view.ts) e [src/ui/screen-view.ts](src/ui/screen-view.ts) (toggle na aba `Configurações Globais`, aplicado ao vivo sem reiniciar vídeo)
  - Editar [src/media/presence-detector.ts](src/media/presence-detector.ts)
  - Editar [src/ui/portal-view.ts](src/ui/portal-view.ts)
- **Especificação lógica:**
  1. Adicionar toggle **`Aceno sem toque pela câmera`** em `Configurações Globais` no Admin (padrão **desativado** `false`, para evitar disparos acidentais antes de calibrar corredores movimentados).
  2. No loop 8×5 do `PresenceDetector` ([src/media/presence-detector.ts](src/media/presence-detector.ts)), calcular separadamente a energia de movimento nas **2 linhas superiores centrais** (`zr in [0,1]`, `zc in [2..5]`) vs média global das outras zonas.
  3. Disparar callback opcional `onWaveGesture?: () => void` somente quando:
     - `present === true` e houver movimento localizado forte na zona superior por **2 amostras consecutivas** (`topZoneMotion >= 28` com `restMotion < 14`, evitando disparar quando uma turma inteira passa correndo).
     - Cooldown interno mínimo de **20 segundos** entre gestos automáticos.
  4. Em `PortalView`, ligar `onWaveGesture` ao `handleSendWave()` apenas se `traffic.handsFreeWaveEnabled === true && !isSleeping && !isPrivacyPaused && peers.length > 0 && !sharedCanvas?.isActive()`, exibindo feedback visual discreto `"Aceno detectado pela câmera 👋"`.
- **Critérios de aceite:**
  - Recurso vem desativado por padrão e pode ser ativado/desativado ao vivo no Admin.
  - Quando ativo, acenar na parte superior do campo da câmera envia `👋` automaticamente com cooldown de 20s e zero disparo quando ninguém está presente ou em mudança de luz.

---

## Fase 4 — Modo Evento & Colaboração Inter-Escolas

### 4.1 Modo "Evento / Palco Principal" (1 Clique no Admin)
**Objetivo:** Em eventos escolares (coral, feira de ciências, pronunciamento da direção), o Admin seleciona uma unidade como Palco e todas as telas da rede fixam aquela unidade em tela cheia.

- **Arquivos alvo:**
  - Editar [functions/_lib/kv-store.ts](functions/_lib/kv-store.ts) (`stageUnitId?: string` em `StoredTrafficSettings` e `saveTrafficSettingsToKv`)
  - Editar [src/types/portal.ts](src/types/portal.ts)
  - Editar [src/ui/admin-view.ts](src/ui/admin-view.ts) (seletor na aba `Configurações Globais`)
  - Editar [src/ui/screen-view.ts](src/ui/screen-view.ts) (aplicar ao vivo sem reiniciar vídeo quando apenas `stageUnitId` mudar!)
  - Editar [src/ui/portal-view.ts](src/ui/portal-view.ts) (`applyStageUnit(stageUnitId?: string)`)
- **Especificação lógica:**
  1. Adicionar `stageUnitId?: string` (sanitizado com `sanitizeSlug` ou `''` para desativar) em `StoredTrafficSettings`.
  2. Em `ScreenView.runSyncCycle()`: incluir `stageUnitId` na verificação `onlyLiveUiChanged` para que entrar/sair do Modo Evento ocorra **ao vivo sem reiniciar a câmera nem desconectar o WebRTC**.
  3. Em `PortalView.applyStageUnit(unitId)`:
     - Se `unitId` corresponder a um peer remoto conectado: expandir automaticamente esse peer, desabilitar o auto-retorno de 90s (`expandedAutoReturnTimer`) enquanto o palco estiver ativo, ocultar o botão `← Ver todas as unidades` e exibir selo discreto `"Modo Evento · Palco Principal"`.
     - **Precedência do Modo Evento:** enquanto `stageUnitId` estiver ativo, **desabilitar e fechar** desenho colaborativo (4.2), mini-jogo (4.3) e convites de "Chamar escola" (3.2) para ninguém rabiscar ou interromper apresentações/pronunciamentos da direção.
     - Se `unitId` for a própria unidade local: manter aviso `"Esta unidade está no Palco Principal para toda a rede"`.
     - Ao limpar `stageUnitId` no Admin, chamar `clearExpandedPeer()` automaticamente em todas as telas e reabilitar as interações normais.
- **Critérios de aceite:**
  - Ativar e encerrar o Modo Evento no Admin transforma e restaura todas as telas sem derrubar a chamada de vídeo.

---

### 4.2 Desenho Colaborativo em Tela Expandida (Multi-Escola)
**Objetivo:** Quando duas escolas estão interagindo (ou em tela expandida), permitir que o desenho de ambas apareça sincronizado no mesmo quadro compartilhado, com cor automática ou selecionável.

- **Arquivos alvo:**
  - Editar [src/ui/shared-canvas.ts](src/ui/shared-canvas.ts)
  - Editar [src/ui/portal-view.ts](src/ui/portal-view.ts)
- **Especificação lógica:**
  1. Em `PortalView.drawSegmentsOnUnit(fromUnit, segments)`:
     - Quando `this.expandedPeerId` estiver aberto e o `fromUnit` corresponder ao peer expandido, se `this.sharedCanvas?.isActive()` estiver aberto (ou sempre sobre o palco expandido), espelhar os traços no `sharedCanvas.addRemoteSegments(segments)` **além** do `TileDrawOverlay` do card, para que ambos vejam seus traços na mesma área visível em tela cheia.
  2. Adicionar flag visual discreta na toolbar do `SharedCanvasOverlay` mostrando `"Quadro compartilhado com [Unidade]"` quando em modo expandido.
- **Critérios de aceite:**
  - Duas abas/telas desenhando em modo expandido enxergam os traços uma da outra sobre a mesma tela principal, sumindo suavemente após 8s.

---

### 4.3 Mini-Jogo de Intervalo (Jogo da Velha Inter-Escolas via DataChannel)
**Objetivo:** Criar um ponto de encontro rápido e divertido no intervalo entre duas escolas sem consumir banda de vídeo adicional.

- **Arquivos alvo:**
  - Criar `src/ui/mini-game-overlay.ts`
  - Editar [functions/_lib/kv-store.ts](functions/_lib/kv-store.ts) (`gamesEnabled?: boolean` em `StoredTrafficSettings`, padrão `true`)
  - Editar [src/types/portal.ts](src/types/portal.ts)
  - Editar [src/transport/signal-sanitizer.ts](src/transport/signal-sanitizer.ts)
  - Editar [src/ui/admin-view.ts](src/ui/admin-view.ts) e [src/ui/screen-view.ts](src/ui/screen-view.ts) (toggle **"Jogos de intervalo"** em `Configurações Globais`, aplicado ao vivo)
  - Editar [src/ui/controls-hud.ts](src/ui/controls-hud.ts)
  - Editar [src/ui/portal-view.ts](src/ui/portal-view.ts)
  - Editar [src/styles/portal.css](src/styles/portal.css)
- **Especificação lógica:**
  1. Adicionar toggle **`Jogos de intervalo`** em `Configurações Globais` no Admin (para liberar no recreio/eventos ou bloquear em período de provas sem reiniciar vídeo); ignorar e fechar jogos automaticamente quando `gamesEnabled === false` ou quando o **Modo Evento (`stageUnitId`)** estiver ativo.
  2. Adicionar variante `game` ao `PortalSignal`:
     ```ts
     | {
         type: 'game';
         action: 'invite' | 'move' | 'reset' | 'close';
         gameId: string;
         targetUnit: string;
         cell?: number; // 0..8
         fromUnit: string;
         fromName: string;
         sentAt: number;
       }
     ```
  3. Validar em `sanitizeIncomingSignal` ([src/transport/signal-sanitizer.ts](src/transport/signal-sanitizer.ts)):
     - `action` na allowlist `['invite', 'move', 'reset', 'close']`.
     - `gameId` regex `/^[a-zA-Z0-9_-]{4,32}$/`.
     - `cell` inteiro estritamente entre `0` e `8`.
     - Rate-limit: máximo 10 eventos de jogo a cada 5s por unidade.
  4. Em `MiniGameOverlay` (`src/ui/mini-game-overlay.ts`):
     - Tabuleiro 3×3 translúcido no canto inferior/central ao expandir uma unidade (botão **"Jogar 3×3"** no card expandido ou no popover de reações, visível apenas quando `gamesEnabled !== false` e `!stageUnitId`).
     - Controle estrito de turno local vs remoto (`X` para desafiante, `O` para convidado), detecção de vitória/empate com confetti/reação automática `⭐`.
     - **Auto-fechamento após 45s de inatividade** para a tela nunca ficar presa em um jogo abandonado no corredor.
- **Critérios de aceite:**
  - Duas escolas conseguem iniciar, jogar e finalizar uma partida 3×3 em tempo real; se ninguém tocar por 45s, o overlay fecha sozinho voltando ao portal limpo.

---

## Como Instruir a IA para Executar Este Plano

Você pode pedir a execução incremental com comandos curtos como:

- `"Implemente a Fase 1 completa (1.1, 1.2 e 1.3) do PLANO_EVOLUCAO_SAEA_CONNECT.md, rode typecheck e build."`
- `"Execute a Fase 2.1 e 2.2 do PLANO_EVOLUCAO_SAEA_CONNECT.md respeitando as regras de KV e segurança."`
- `"Implemente a Fase 3.2 (Chamar Escola) e faça deploy após validar."`

### Checklist de Encerramento de Cada Fase
1. `npm run typecheck` sem erros (`tsc --noEmit` + `tsc -p tsconfig.functions.json --noEmit`).
2. `npm run build` sem erros.
3. Auditoria rápida de `innerHTML` e `signal-sanitizer.ts` caso novos campos visuais ou sinais tenham sido criados.
4. `npx wrangler pages deploy ./dist --project-name=saea-school-portal --branch=main` quando aprovado para produção.
