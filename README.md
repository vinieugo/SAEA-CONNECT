# Portal Escolar Vivo (SAEA) — Telas Horion A + Cloudflare Pages

Portal visual contínuo em tempo real (inspirado nos portais entre cidades estilo Nova York–Dublin) para interligar telas interativas **Horion A** conectadas a mini PCs **Windows** em uma rede de escolas.

Construído em **TypeScript + Vite** (frontend leve sem frameworks pesados) e **Cloudflare Pages Functions** (emissão segura de tokens e proxy SFU na borda), sem exigir banco de dados no MVP.

---

## Principais Recursos

- **Visual "Portal Vivo" sem poluição:** tela cheia 16:9 escura (`#05070a`), sem barras de chamada comuns; badge discreta da escola conectada, fallback visual sereno quando a outra unidade estiver offline e barra flutuante que se oculta após 4,5s de inatividade.
- **Áudio mudo por padrão:** evita eco contínuo entre salas; ativa/desativa com um clique ou tecla `M`, com opção de auto-mudo temporizado (`autoMute=30`).
- **Modos flexíveis via URL (sem banco de dados):**
  - **Espelho / Par (1:1):** `/portal?unit=sp-norte&peer=rj-sul&mode=mirror` (sala determinística `portal-rj-sul--sp-norte`).
  - **Grade simultânea:** `/portal?unit=sp-norte&channel=rede-patios&mode=grid`.
  - **Rodízio automático:** `/portal?unit=sp-norte&channel=rede-patios&mode=grid&rotate=45`.
- **Arquitetura WebRTC modular (SFU + P2P local):**
  - **LiveKit SFU** (`livekit-client` com `adaptiveStream`, `dynacast`, simulcast e JWT HS256 assinado via Web Crypto em `POST /api/token`).
  - **Cloudflare Realtime SFU** (proxy autenticado em `/api/sfu/session`, `/api/sfu/tracks` e `/api/sfu/renegotiate` com ponte plugável para WebSocket/Durable Object).
  - **WebRTC P2P Local (`BroadcastChannel`)** para testar em duas abas na mesma máquina sem criar contas ou configurar segredos.
- **Resiliência Always-On para Windows Kiosk:**
  - Reconexão automática com backoff exponencial + jitter e pílula discreta de status.
  - Watchdog de rede (`online`/`offline`) e detecção de vídeo congelado (`framesDecoded` parado > 15s).
  - Recuperação automática caso a câmera USB da Horion reconecte (`devicechange` / `ended`) + fallback visual se a câmera estiver ocupada em testes com 2 abas.
  - Screen Wake Lock API + scripts prontos para Edge/Chrome Kiosk no Windows.

---

## Estrutura do Projeto

```text
├── .env.example                 # Modelo de variáveis de ambiente
├── .dev.vars.example            # Modelo de segredos locais para Wrangler
├── wrangler.toml                # Configuração Cloudflare Pages + Functions
├── vite.config.ts               # Build otimizado (bundle leve + chunk LiveKit)
├── functions/
│   ├── _lib/                    # Helpers internos (env, CORS/auth, JWT Web Crypto)
│   └── api/
│       ├── _middleware.ts       # CORS e Cache-Control: no-store
│       ├── health.ts            # GET /api/health
│       ├── config.ts            # GET /api/config (config pública segura)
│       ├── channels.ts          # GET /api/channels (ponto modular p/ KV ou D1)
│       ├── token.ts             # POST /api/token (JWT HS256 LiveKit)
│       └── sfu/                 # Proxy autenticado Cloudflare Realtime SFU
├── src/
│   ├── config/                  # Presets Eco/Balanced/HD, canais e parser de URL
│   ├── media/                   # Seleção inteligente da câmera Horion e microfone
│   ├── resilience/              # Backoff exponencial, WakeLock e Watchdog
│   ├── diagnostics/             # Coletor de métricas RTCStats (FPS, bitrate, RTT)
│   ├── transport/               # LiveKit, Cloudflare SFU e Local WebRTC P2P
│   └── ui/                      # Portal, HUD ocultável, Diagnóstico e Launcher
└── scripts/windows/             # Scripts PowerShell/BAT para Kiosk no Windows
```

---

## Parâmetros da URL (`/portal`)

| Parâmetro | Exemplo | Descrição |
| --- | --- | --- |
| `unit` | `sp-norte` | Identificador da escola local (slug) |
| `name` | `Unidade SP Norte` | Nome exibido na tela (opcional) |
| `peer` | `rj-sul` | Unidade destino no modo `mirror` (1:1) |
| `channel` | `patio-central` | Sala compartilhada explícita (usado em `grid` ou canais customizados) |
| `mode` | `mirror` \| `grid` | Par 1:1 (`mirror`) ou Grade multi-escolas (`grid`) |
| `rotate` | `45` | Segundos por unidade no modo rodízio (apenas quando `mode=grid`) |
| `quality` | `eco` \| `balanced` \| `hd` | `eco` (480p@15), `balanced` (720p@24, padrão), `hd` (1080p@24) |
| `transport` | `auto` \| `local` \| `livekit` \| `cloudflare` | Sobrescreve o transporte padrão do servidor |
| `camera` | `Horion` | Seleciona automaticamente a câmera cujo nome contenha o texto |
| `autoMute` | `30` | Desliga o áudio automaticamente após N segundos (0 = manual) |
| `fit` | `cover` \| `contain` | Preencher tela (`cover`, padrão) ou enquadramento inteiro (`contain`) |
| `mirrorSelf` | `1` | Espelha horizontalmente a mini prévia local (PiP) |
| `kiosk` | `1` | Oculta o atalho de retorno ao configurador |
| `key` | `...` | Chave compartilhada caso `PORTAL_ACCESS_KEY` esteja configurada |
| `demo` | `1` | Força câmera simulada em canvas (útil para testes sem webcam) |

### Atalhos de Teclado no Portal

- `M`: Ligar/mutar áudio do portal
- `F`: Alternar tela cheia
- `D`: Abrir/fechar painel rápido de diagnóstico (FPS, resolução, kbps, RTT, perda)
- `C`: Abrir/fechar ajustes de câmera Horion, microfone, qualidade e layout
- `P`: Mostrar/ocultar mini prévia da câmera local (PiP)
- `H`: Modo cinema puro (oculta inclusive badge de nome/relógio)
- `R`: Forçar reconexão manual
- `Esc`: Fechar painéis abertos

---

## 1. Como Rodar Localmente e Testar em Duas Abas

Pré-requisito: **Node.js 20+** instalado no PATH.

```bash
# 1. Instalar dependências
npm install

# 2. Verificar tipos (frontend + Cloudflare Functions)
npm run typecheck

# 3. Subir servidor de desenvolvimento
npm run dev
```

### Teste imediato entre duas abas (sem precisar de conta SFU)

1. Abra `http://localhost:5173/` no navegador.
2. Clique em **Testar 2 Portais (Demo Local)** no configurador (ou abra duas abas manualmente):
   - Aba A: `http://localhost:5173/portal?unit=sp-norte&peer=rj-sul&mode=mirror&transport=local`
   - Aba B: `http://localhost:5173/portal?unit=rj-sul&peer=sp-norte&mode=mirror&transport=local`
3. Se estiver no mesmo PC com apenas 1 webcam física, a segunda aba ativará automaticamente o feed visual de standby para você validar a transmissão WebRTC sem conflito de hardware.

### Testar com outros dispositivos na mesma rede Wi-Fi (LAN)

O servidor de desenvolvimento escuta em `0.0.0.0:5173` e inclui uma ponte automática de sinalização LAN (`/__saea_lan_signal`) para conectar dois aparelhos diferentes na mesma rede no modo `transport=local`:

- **Sem câmera no outro aparelho (HTTP):** `npm run dev` e acesse `http://<SEU-IP-LOCAL>:5173/`
- **Com câmera e microfone no celular/outro PC (HTTPS recomendado):**
  ```bash
  npm run dev:https
  ```
  Acesse `https://<SEU-IP-LOCAL>:5173/` (navegadores exigem HTTPS para liberar `getUserMedia` fora de `localhost`; aceite o certificado local de desenvolvimento no aviso do navegador).
- Caso outro dispositivo na rede não consiga abrir a página, libere a porta `5173/TCP` no Firewall do Windows (rede Privada).

### Teste local completo com Cloudflare Pages Functions

```bash
# Copie o modelo de variáveis locais
cp .dev.vars.example .dev.vars

# Build + servidor Pages Functions local via Wrangler
npm run pages:dev
```

---

## 2. Como Publicar na Cloudflare (Cloudflare Pages + Functions)

### Opção A: Deploy contínuo via Git (Cloudflare Dashboard)

1. Suba o repositório para o GitHub/GitLab.
2. No painel da Cloudflare, acesse **Workers & Pages → Create → Pages → Connect to Git**.
3. Configure o build exatamente assim:
   - **Framework preset:** `None` (ou `Vite`)
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
   - **Node version (opcional):** `NODE_VERSION = 20`
4. Em **Settings → Environment variables**, adicione as variáveis de produção (Production e Preview) conforme a seção abaixo.

### Opção B: Deploy direto via Wrangler CLI

```bash
# Login único na conta Cloudflare
npx wrangler login

# Build e deploy do frontend + pasta functions/
npm run pages:deploy

# Cadastrar segredos em produção (nunca coloque segredos no wrangler.toml)
npx wrangler pages secret put LIVEKIT_URL
npx wrangler pages secret put LIVEKIT_API_KEY
npx wrangler pages secret put LIVEKIT_API_SECRET
```

---

## 3. Configurando o SFU em Produção (Entre Escolas)

O modo `local` (`BroadcastChannel`) funciona apenas no mesmo computador/navegador. Para interligar escolas reais pela internet com baixa latência e suporte a NAT/firewalls escolares:

### Recomendado para MVP rápido: **LiveKit Cloud (ou LiveKit Server)**

1. Crie um projeto gratuito ou dedicado no LiveKit Cloud e obtenha `LIVEKIT_URL`, `LIVEKIT_API_KEY` e `LIVEKIT_API_SECRET`.
2. Cadastre essas 3 variáveis como segredos no Cloudflare Pages (ou em `.dev.vars` localmente).
3. Mantenha `PORTAL_TRANSPORT=auto` (ou `livekit`). O endpoint `POST /api/token` passa a emitir tokens JWT HS256 automaticamente na borda da Cloudflare.

### Alternativa: **Cloudflare Realtime SFU (Calls API)**

1. Crie um App no painel **Calls / Realtime** da Cloudflare e obtenha `CF_SFU_APP_ID` e `CF_SFU_APP_TOKEN`.
2. Cadastre-os como segredos no Cloudflare Pages e defina `PORTAL_TRANSPORT=cloudflare`.
3. Para descoberta de sessões entre diferentes escolas na nuvem, configure `CF_SFU_SIGNALING_WS_URL` apontando para um Worker + Durable Object de sala.

> **Evolução futura de canais e agendamentos:** O endpoint `functions/api/channels.ts` e o módulo `src/config/channels.ts` já isolam o catálogo de unidades/canais. Para agendamento automático por horário de aula, basta ligar **Cloudflare KV** ou **Cloudflare D1** nesse handler mantendo o mesmo contrato JSON.

---

## 4. Configurando os Mini PCs Windows + Telas Horion A (Modo Kiosk)

1. **Energia do Windows:** em *Opções de Energia*, defina **Nunca** para desligar tela e suspender o mini PC. Desative protetor de tela.
2. **Permissão e câmera:** conecte o cabo USB touch/câmera da Horion A e confirme no aplicativo Câmera do Windows que o nome da câmera aparece (geralmente contém `Horion` ou `USB Video`).
3. **Configurar inicialização em tela cheia:**
   - Edite o topo de `scripts/windows/start-portal-kiosk.bat` com a URL publicada na Cloudflare (`BASE_URL`), o identificador da escola (`UNIT`) e a escola par (`PEER`).
   - Copie um atalho desse `.bat` para `Win + R` → `shell:startup`.
   - **Ou** registre uma tarefa agendada resiliente executando no PowerShell:

```powershell
cd "C:\caminho\do\Projeto SAEA\scripts\windows"
powershell -ExecutionPolicy Bypass -File .\install-startup-task.ps1 `
  -BaseUrl "https://seu-portal.pages.dev" `
  -Unit "sp-norte" `
  -Peer "rj-sul" `
  -Mode "mirror" `
  -Quality "balanced" `
  -Camera "Horion"
```

Os scripts iniciam o Microsoft Edge (ou Chrome) com `--kiosk`, `--autoplay-policy=no-user-gesture-required`, `--use-fake-ui-for-media-stream` e reinicialização automática caso o navegador seja fechado.
