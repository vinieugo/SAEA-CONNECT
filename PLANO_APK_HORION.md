# Plano de Implementação do APK SAEA Connect — Horion M6APro V2 (Abordagem A)

> **Projeto:** SAEA Connect (`https://saea-school-portal.pages.dev`)
> **Hardware Alvo:** Painel Interativo **Horion M6APro V2** (65" / 75" / 86" / 98", Android 14 EDLA, 16 GB RAM, 256 GB ROM, 4K UHD)
> **Arquitetura Escolhida:** **Abordagem A — APK Híbrido Inteligente** (Shell Nativo Kotlin + Android System WebView + Ponte Nativa `window.SaeaNative`)

---

## 1. Visão Executiva & Por que Abordagem A?

Rodar o SAEA Connect dentro do navegador Chrome comum na Horion limita o acesso ao hardware exclusivo do painel, sofre com restrições de economia de energia do Android 14 (*Doze Mode*) e aplica processamento de áudio por software que compete com o DSP de hardware da tela.

A **Abordagem A** envolve a aplicação web atual em um **aplicativo Android nativo dedicado (`com.saea.connect.kiosk`)** que assume o controle do ciclo de vida do sistema operacional, áudio de hardware, rede, energia, boot e sensores físicos — **sem perder a capacidade de atualizar instantaneamente a interface, regras de grade e otimizações WebRTC via Cloudflare Pages**, sem precisar reinstalar APK nas unidades a cada ajuste visual.

### Comparativo Técnico: Navegador Web vs. APK Otimizado Horion

| Capacidade / Recurso | Navegador Chrome / Web | APK Híbrido Otimizado (Abordagem A) |
| :--- | :--- | :--- |
| **Abertura ao ligar na tomada** | Manual (alguém precisa abrir o browser e digitar `/tela`) | **Automática (`BOOT_COMPLETED`)** em tela cheia imersiva |
| **Estabilidade WebRTC 24/7** | Android 14 pode suspender aba/timers em *Doze Mode* | **`ForegroundService` (`camera\|microphone`) + `WakeLock`** mantém rede e mídia vivas sem cortes |
| **Troca de rede (Wi-Fi 6 / Cabo)** | Espera timeout de 15–20s para perceber queda | **`ConnectivityManager.NetworkCallback`** dispara reconexão em milissegundos |
| **Microfones (Array 8 mics, 12m)** | Chrome força AEC/ANC por software (voz cortada/metálica) | **`MODE_IN_COMMUNICATION`** delega eco/ruído ao **DSP AI Acoustic Engine 3.0** + som **60W** |
| **Câmera Quad-Camera AI (48MP+3×8MP)** | Permissão manual/instável; popup a cada limpeza de cache | **Auto-aprovação segura** para a origem oficial + compatível com **Auto-Framing / Speaker Tracking** nativo |
| **Toque IR 50 pontos (`< 30ms`)** | Gesto de pinça, zoom ou barra do navegador atrapalham desenho | **WebView blindado** (zero zoom, zero overscroll, zero pull-to-refresh) |
| **Modo Repouso (`18:00–07:00`)** | Fundo preto, mas backlight 86" segue aceso gastando energia | **Brilho mínimo real / economia de painel LED** controlado por código nativo + sensor de luz |
| **Leitor NFC (ISO 14443 / MIFARE)** | Inacessível no navegador da Horion | **Leitura nativa `< 100ms`** para crachá de coordenação/TI (Menu Técnico/Privacidade) e professor (Fala) |
| **Auto-recuperação de travamento** | Tela branca/congelada se o renderer do Chrome cair | **`onRenderProcessGone`** recria o WebView automaticamente sem intervenção humana |
| **Atualizações de UI e Rede** | Instantâneas (deploy web) | **Continuam instantâneas** (app sempre consome `https://saea-school-portal.pages.dev/tela`) |

---

## 2. Arquitetura Técnica & Estrutura no Monorepo

```mermaid
flowchart TB
  subgraph Horion["Horion M6APro V2 (Android 14 EDLA)"]
    N1["BootReceiver + KioskForegroundService (24/7)"]
    N2["HorionAudioManager (MODE_IN_COMMUNICATION · 8-Mic DSP)"]
    N3["HorionNfcController (ISO 14443 / MIFARE)"]
    N4["HorionDisplayController (Brilho / Repouso / Sensor de Luz)"]
    N5["NetworkMonitor (Wi-Fi 6 / Ethernet Instant Callback)"]
    WV["MainActivity + Android System WebView (GPU + Imersivo)"]
    BR["Ponte Segura: window.SaeaNative & Eventos saea:*"]
    N1 --> WV
    N2 <--> BR
    N3 --> BR
    N4 <--> BR
    N5 --> BR
    WV <--> BR
  end

  subgraph WebApp["Frontend SAEA Connect (/tela)"]
    HBR["src/native/horion-bridge.ts"]
    PV["PortalView + ScreenView + LiveKitTransport (VP8)"]
    BR <--> HBR
    HBR <--> PV
  end

  subgraph Cloud["Infraestrutura SAEA (Nuvem)"]
    CF["Cloudflare Pages + Functions + KV"]
    LK["LiveKit SFU (Cloud ou Self-Hosted)"]
    PV <--> CF
    PV <--> LK
  end
```

### Estrutura de Pastas Prevista

O projeto Android ficará isolado na pasta `android/`, sem interferir no `vite build` nem no deploy da Cloudflare Pages:

```text
SAEA CONNECT/
├── android/                                     # Projeto Android Gradle (Kotlin)
│   ├── build.gradle.kts
│   ├── settings.gradle.kts
│   ├── gradle.properties
│   ├── gradle/wrapper/
│   └── app/
│       ├── build.gradle.kts                     # compileSdk=34, targetSdk=34, minSdk=29
│       ├── proguard-rules.pro
│       └── src/main/
│           ├── AndroidManifest.xml
│           ├── assets/
│           │   └── offline.html                 # Fallback nativo caso falte internet no boot
│           ├── res/
│           │   ├── mipmap-*/ic_launcher.png     # Ícone SAEA Connect (derivado de public/saea-logo.png)
│           │   ├── drawable/splash_brand.xml    # Splash matte #05070a (sem flash branco)
│           │   └── xml/device_admin_receiver.xml # Opcional para Lock Task Mode (Kiosk travado)
│           └── java/com/saea/connect/kiosk/
│               ├── SaeaApplication.kt           # Configuração global e política de crash recovery
│               ├── MainActivity.kt              # Imersivo, WebView 4K, Lock Task e NFC foreground
│               ├── bridge/
│               │   └── SaeaNativeBridge.kt      # @JavascriptInterface + despacho seguro de eventos
│               ├── service/
│               │   ├── KioskForegroundService.kt # Service 24/7 (camera|microphone) + WakeLock
│               │   └── BootReceiver.kt          # Auto-start ao ligar a Horion na tomada
│               └── horion/
│                   ├── HorionAudioManager.kt    # DSP 8-Mic (AI Acoustic Engine 3.0) + foco de áudio
│                   ├── HorionDisplayController.kt # Brilho em repouso + Sensor de luz ambiente
│                   ├── HorionNfcController.kt   # Leitura MIFARE/ISO14443 -> hash SHA-256 -> JS
│                   └── NetworkMonitor.kt        # Callback nativo Wi-Fi 6 / Ethernet
├── .github/workflows/
│   └── build-apk.yml                            # Compila APK automaticamente na nuvem (GitHub Actions)
├── src/native/
│   └── horion-bridge.ts                         # Tipagem e integração limpa da ponte no frontend TS
└── PLANO_APK_HORION.md                          # Este documento
```

### Ambiente de Compilação do `.apk` (Sem Impactar sua Máquina)

> **Diagnóstico verificado do ambiente atual:** esta estação Windows **não possui JDK nem Android SDK** instalados localmente. Para evitar instalações pesadas ou bloqueios operacionais, o plano prevê duas trilhas:
> - **Trilha 1 — Recomendada (100% Nuvem via GitHub Actions):** ao enviar os arquivos para `main`, o workflow `.github/workflows/build-apk.yml` baixa JDK 17 + Android SDK 34 nos servidores do GitHub, compila `app-release.apk` / `app-debug.apk` e disponibiliza o arquivo pronto para download na aba **Actions / Releases** do repositório.
> - **Trilha 2 — Opcional (Compilação Local):** caso a equipe queira compilar na estação futuramente, basta instalar **JDK 17 (Temurin)** + **Android SDK Command-Line Tools (`platforms;android-34`, `build-tools;34.0.0`)**.

---

## 3. Contrato da Ponte Nativa (`window.SaeaNative`)

A comunicação entre o Kotlin nativo e o código TypeScript existente seguirá um contrato estrito e versionado:

### 3.1 Métodos Expostos pelo APK para o Web App (`window.SaeaNative`)

| Método | Retorno / Parâmetro | Comportamento no Hardware Horion |
| :--- | :--- | :--- |
| `getBridgeVersion()` | `number` | Retorna versão do contrato nativo (ex.: `1`) |
| `getDeviceInfo()` | `string` (JSON) | Modelo (`M6APro V2`), Android SDK (`34`), WebView version, app version, status LockTask |
| `hasHardwareAudioDsp()` | `boolean` | Indica ao Web App que a tela possui DSP nativo de 8 microfones (desliga duplo AEC/ANC via software) |
| `setAudioCommunicationMode(enabled: boolean)` | `void` | Alterna `AudioManager` entre `MODE_IN_COMMUNICATION` (microfone ativo / fala) e `MODE_NORMAL` (somente escuta/mural) |
| `setSleepMode(sleeping: boolean)` | `void` | No repouso (`18:00–07:00`), reduz brilho do display ao mínimo, libera áudio e mantém apenas watchdog leve; ao acordar, restaura brilho e foco |
| `setAmbientBrightnessAuto(enabled: boolean)` | `void` | Ativa/pausa ajuste suave conforme sensor de luz (`Sensor.TYPE_LIGHT`) |
| `getNetworkState()` | `string` (JSON) | Retorna `{ online: boolean, type: "ethernet" \| "wifi" \| "none", validated: boolean }` |
| `reloadClean()` | `void` | Limpa cache HTTP volátil do WebView e recarrega a URL mantendo `localStorage` intacto (credenciais de pareamento preservadas) |
| `requestKioskExit()` | `void` | Permite sair do Lock Task Mode após autenticação técnica (Menu Admin / NFC TI) |

### 3.2 Eventos Disparados do APK para o Web App (`window.dispatchEvent`)

| Evento (`CustomEvent`) | `event.detail` | Ação no `PortalView` / `ScreenView` |
| :--- | :--- | :--- |
| `saea:network` | `{ online, type, changedAt }` | Dispara reconexão LiveKit imediata na troca Wi-Fi/Ethernet, sem esperar timeout do navegador |
| `saea:nfc` | `{ uidHash, tech, readAt }` | Crachá autorizado (SHA-256 do UID) abre Menu Técnico, alterna Privacidade ou libera botão Falar |
| `saea:ambient-light` | `{ lux, level: "dim" \| "normal" \| "bright" }` | Permite ajuste discreto de contraste/brilho se necessário |
| `saea:lifecycle` | `{ state: "resumed" \| "paused" }` | Garante ressincronização de câmera/relógio ao voltar de interrupções do sistema |

### 3.3 Regras Inegociáveis de Segurança da Ponte
1. **Whitelist rígida de origem:** O WebView só expõe/aceita chamadas de `window.SaeaNative` quando a URL carregada pertence estritamente a `https://saea-school-portal.pages.dev` (ou domínio customizado oficial SAEA configurado em `BuildConfig`). Páginas externas ou `offline.html` não recebem privilégios administrativos.
2. **Zero segredos embutidos no APK:** Nenhuma senha de admin, chave LiveKit ou token fixo é compilado no código Kotlin/Java. Toda autenticação continua usando o pareamento por dispositivo (`/api/device/pair`) em `localStorage` + KV.
3. **Privacidade NFC:** O leitor NFC nunca expõe dados pessoais ou UID bruto em logs; envia apenas `uidHash = SHA-256(uid + salt)` ao Web App.

---

## 4. Matriz de Responsabilidades (IA vs. Equipe Humana / TI)

Esta divisão define exatamente o que a **IA executa ponta a ponta** no repositório e quais são os **checkpoints presenciais** que exigem acesso físico à tela Horion M6APro V2.

| Área / Tarefa | Responsabilidade da IA (Execução Autônoma) | Responsabilidade Humana (Equipe TI / Usuário) |
| :--- | :--- | :--- |
| **1. Projeto Android & Gradle** | Criar toda a estrutura `android/`, `build.gradle.kts`, `AndroidManifest.xml`, ProGuard, splash matte e ícone a partir de `public/saea-logo.png` | Nenhuma |
| **2. Camada Kiosk & Resiliência** | Implementar `MainActivity`, `KioskForegroundService`, `BootReceiver`, `NetworkMonitor`, `offline.html` e auto-recuperação de WebView | Nenhuma |
| **3. Integração Hardware Horion** | Implementar `HorionAudioManager`, `HorionDisplayController` e `HorionNfcController` seguindo APIs padrão Android 14 + compatibilidade Horion | Informar caso alguma tela use aplicativo proprietário OEM que trave NFC/câmera em paralelo |
| **4. Ponte JS & Web App** | Criar `src/native/horion-bridge.ts` e integrar no `PortalView` / `ScreenView` preservando **100%** o funcionamento em navegadores comuns | Nenhuma |
| **5. Pipeline de Build `.apk`** | Criar `.github/workflows/build-apk.yml`, validar build local web (`npm run typecheck && npm run build`) e monitorar se o workflow gera o `.apk` sem erros | Se desejar assinatura Release corporativa própria, gerar/fornecer o keystore `.jks` nos *GitHub Secrets* |
| **6. Instalação na Horion** | Gerar guia exato passo a passo e comandos `adb` prontos para copiar e colar | Instalar o `.apk` na Horion (via pendrive USB ou `adb install`) |
| **7. Permissões / Device Owner** | Documentar os comandos exatos `dpm set-device-owner` (se quiser Kiosk 100% travado) | Conceder permissões iniciais na tela ou rodar comando `adb` conectado à Horion |
| **8. Homologação Física** | Fornecer roteiro objetivo de testes e ajustar rapidamente código caso apareça log/comportamento específico de driver Horion | Testar câmera Quad-AI, áudio a 4–6m, leitura de crachá NFC, boot automático e 1 turno escolar contínuo |

---

## 5. Roadmap de Execução em 6 Fases

### Fase 0 — Governança, `.gitignore` e Pipeline CI de `.apk`
- **Responsabilidade da IA:**
  - Atualizar `.gitignore` para artefatos Gradle/Android (`android/.gradle/`, `android/app/build/`, `*.jks`, `local.properties`).
  - Criar `.github/workflows/build-apk.yml` com cache Gradle e publicação do artefato `.apk` no GitHub Actions.
- **Critério de Validação (Done):**
  - `git status` limpo, build Web (`vite build`) inalterado e workflow YAML validado.

### Fase 1 — Fundação Android 14 + Identidade SAEA Connect
- **Responsabilidade da IA:**
  - Estruturar projeto Kotlin (`minSdk = 29`, `targetSdk = 34`, `compileSdk = 34`) com orientação `sensorLandscape` / `landscape` fixa.
  - Gerar ícones adaptativos a partir de [saea-logo.png](file:///c:/Users/ciniv/Documents/SAEA%20CONNECT/public/saea-logo.png) e splash screen nativo `#05070a` (evitando flash branco ao ligar o painel).
- **Critério de Validação (Done):**
  - App compila via Gradle no GitHub Actions sem warnings críticos de manifesto Android 14.

### Fase 2 — Motor WebView Otimizado para Horion 4K
- **Responsabilidade da IA:**
  - Configurar `WebView` com aceleração por hardware GPU, `mediaPlaybackRequiresUserGesture = false`, `domStorageEnabled = true`, `databaseEnabled = true`,User-Agent identificado (`SAEAKiosk/1.0 Horion-M6AProV2`).
  - Implementar `WebChromeClient.onPermissionRequest` aprovando câmera e microfone automaticamente **exclusivamente** para a origem oficial.
  - Desativar zoom (`setSupportZoom(false)`), seleção de texto longa e *overscroll* para preservar a fluidez dos **50 pontos de toque IR (`< 30ms`)** no Desenho Compartilhado.
  - Implementar `WebViewClient.onRenderProcessGone` (reinicia o WebView automaticamente sem tela branca caso o Chromium interno trave) e fallback `assets/offline.html` com tentativa automática de reconexão a cada 5s.
- **Critério de Validação (Done):**
  - Ao abrir `/tela`, exibe o QR Code de pareamento sem popups repetitivos e recupera sozinho após desligar/religar o Wi-Fi.

### Fase 3 — Resiliência 24/7, Boot Automático & Modo Kiosk
- **Responsabilidade da IA:**
  - Criar `KioskForegroundService` declarado com `foregroundServiceType="camera|microphone|dataSync"` (exigência do Android 14) + `PARTIAL_WAKE_LOCK` + `WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON`.
  - Criar `BootReceiver` escutando `android.intent.action.BOOT_COMPLETED` para iniciar o SAEA Connect assim que a Horion receber energia.
  - Criar `NetworkMonitor` sobre `ConnectivityManager.NetworkCallback` notificando imediatamente o JS via `saea:network` quando a interface ativa (Ethernet ou Wi-Fi 6) mudar.
  - Adicionar suporte opcional a **Lock Task Mode** (`DeviceAdminReceiver`) para impedir saída acidental pelo botão Home/Voltar de alunos.
- **Critério de Validação (Done):**
  - Checkpoint humano na Horion: reiniciar o painel na tomada → app abre sozinho em tela cheia e mantém chamada contínua sem entrar em suspensão.

### Fase 4 — Aproveitamento Exclusivo do Hardware Horion M6APro V2
- **Responsabilidade da IA:**
  - **Áudio Array 8 Microfones + Som 60W (`HorionAudioManager`):** configurar `AudioManager.MODE_IN_COMMUNICATION` apenas durante fala ativa (`setAudioCommunicationMode(true)`), permitindo que o **AI Acoustic Engine 3.0** da Horion faça cancelamento de eco e redução dos >300 ruídos de fundo em hardware, com fallback limpo para `MODE_NORMAL` em repouso.
  - **Display & Economia de Energia (`HorionDisplayController`):** integrar `setSleepMode(true)` reduzindo `screenBrightness` ao mínimo (`0.01f`) fora do expediente escolar (`18:00–07:00`) e restaurando automaticamente às `07:00`, além de emitir leitura opcional do sensor de luz (`Sensor.TYPE_LIGHT`).
  - **Leitor NFC (`HorionNfcController`):** ativar `NfcAdapter.enableForegroundDispatch` na `MainActivity` para capturar aproximação de cartões/crachás ISO 14443 / MIFARE (`< 100ms`), calcular SHA-256 do UID e despachar evento `saea:nfc` para a camada web.
  - **Quad-Camera AI:** garantir que o WebView selecione e mantenha a câmera principal integrada da Horion sem conflito de lock ao alternar repouso/ativo, permitindo que os recursos nativos de *Auto-Framing* e *Speaker Tracking* do firmware da Horion operem normalmente no stream enviado ao LiveKit.
- **Critério de Validação (Done):**
  - Checkpoint humano: testar microfone a 4–6 metros com outro pátio ouvindo sem eco, confirmar redução real de brilho no modo repouso e leitura de um cartão NFC pela moldura.

### Fase 5 — Integração na Camada Web (`src/native/horion-bridge.ts`)
- **Responsabilidade da IA:**
  - Criar `src/native/horion-bridge.ts` com detecção segura (`typeof window.SaeaNative !== 'undefined'`).
  - Integrar em [portal-view.ts](file:///c:/Users/ciniv/Documents/SAEA%20CONNECT/src/ui/portal-view.ts) e [local-media.ts](file:///c:/Users/ciniv/Documents/SAEA%20CONNECT/src/media/local-media.ts):
    - Quando `hasHardwareAudioDsp() === true`: desabilitar AEC/ANC duplicado por software do navegador (deixando o array de 8 mics + DSP Horion trabalhar puro) e chamar `setAudioCommunicationMode(true/false)` ao ativar/desativar o botão **Falar** ou PTT.
    - Conectar `enterSleepMode()` / `exitSleepMode()` a `SaeaNative.setSleepMode(true/false)` e usar `SaeaNative.reloadClean()` ao acordar após repouso longo.
    - Escutar `saea:network` para disparar `triggerManualReconnect()` instantaneamente quando a rede retornar.
    - Escutar `saea:nfc` para ações rápidas autenticadas por crachá (ex.: alternar Privacidade ou abrir Menu Técnico sem precisar segurar 4s no canto da tela).
- **Critério de Validação (Done):**
  - `npm run typecheck && npm run build` passando `0`, e comportamento no navegador desktop/Chrome **100% idêntico** (sem erros quando `window.SaeaNative` não existe).

### Fase 6 — Geração do APK, Homologação na Horion e Implantação
- **Responsabilidade da IA:**
  - Disparar/acompanhar o build final do `.apk` via GitHub Actions, publicar atualização web correspondente na Cloudflare Pages e entregar comandos de instalação e Device Owner.
- **Responsabilidade Humana (Checkpoints na M6APro V2):**
  1. Instalar `saea-connect-kiosk.apk` na Horion (pendrive USB ou `adb install -r`).
  2. Abrir 1 vez, confirmar permissões de câmera/microfone e parear com o QR Code de `/tela`.
  3. Desativar otimização de bateria do Android para o app **SAEA Connect** (*Configurações → Apps → Bateria → Sem restrições*).
  4. *(Opcional — Kiosk travado contra alunos)* Via ADB antes de subir o painel na parede:
     ```bash
     adb shell dpm set-device-owner com.saea.connect.kiosk/.DeviceAdminReceiver
     ```
  5. Validar checklist de campo: boot na tomada, áudio 4–6m sem eco, desenho multi-touch, queda simulada de Wi-Fi, entrada/saída automática do modo repouso.

---

## 6. Riscos Conhecidos & Mitigações (Engenharia Sênior)

| Risco | Impacto | Mitigação Planejada no APK |
| :--- | :--- | :--- |
| **Versão antiga do Android System WebView na Horion** | WebRTC VP8 ou CSS moderno com falhas | Como a M6APro V2 possui **Google EDLA oficial**, atualizar *Android System WebView* pela Play Store na configuração inicial (e validar versão mínima no `getDeviceInfo()`). |
| **Duplo cancelamento de eco (DSP Horion + WebRTC Chrome)** | Áudio picotado ou abafado em pátio | `hasHardwareAudioDsp()` sinaliza para a camada web enviar `echoCancellation: false, noiseSuppression: false` quando o DSP nativo estiver ativo (com flag remota de fallback caso algum modelo precise voltar para software AEC). |
| **OEM Killing / Economia agressiva de memória** | App fechado durante a madrugada | `KioskForegroundService` contínuo + instrução de whitelist de bateria + `BootReceiver`. |
| **Persistência do pareamento entre atualizações do APK** | Tela pedir QR Code após atualizar app | Manter sempre mesmo `applicationId` (`com.saea.connect.kiosk`) e **mesma chave de assinatura (Keystore)** em todas as versões futuras, preservando o `localStorage` com `deviceId` e `deviceToken`. |
| **Trava em Lock Task Mode sem saída técnica** | Dificuldade para TI acessar configurações da Horion | Saída protegida prevista no Menu Técnico (gesto 4s no canto superior esquerdo ou crachá NFC cadastrado da TI) chamando `stopLockTask()`. |

---

## 7. Resumo do Fluxo para Iniciar Execução

Quando este plano for aprovado, a execução pela IA seguirá exatamente esta cadência:
1. **Fases 0 + 1 + 2 + 3:** Scaffolding completo em `android/` + workflow `.github/workflows/build-apk.yml` + WebView Kiosk/Boot/Service/Network.
2. **Fase 4:** Módulos de hardware Horion (`Audio`, `Display`, `NFC`).
3. **Fase 5:** Ponte `src/native/horion-bridge.ts` integrada ao Web App e publicada na Cloudflare Pages.
4. **Fase 6:** Geração do primeiro `.apk` via GitHub Actions para você baixar e testar diretamente em uma Horion M6APro V2.
