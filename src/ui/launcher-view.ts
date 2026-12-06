import { fetchChannelDirectory } from '../config/channels';
import { QUALITY_PRESETS } from '../config/presets';
import { buildPortalUrl } from '../config/url-params';
import { fetchServerConfig } from '../transport/factory';
import type {
  PortalConfig,
  PortalMode,
  QualityPresetId,
  TransportMode,
} from '../types/portal';
import { ICONS } from './icons';

export class LauncherView {
  private readonly host: HTMLElement;
  private readonly initialConfig: PortalConfig;

  constructor(host: HTMLElement, initialConfig: PortalConfig) {
    this.host = host;
    this.initialConfig = initialConfig;
  }

  async mount(): Promise<void> {
    const [serverCfg, directory] = await Promise.all([
      fetchServerConfig(),
      fetchChannelDirectory(),
    ]);

    const state: PortalConfig = {
      ...this.initialConfig,
      peer: this.initialConfig.peer || 'rj-sul',
      cameraQuery: this.initialConfig.cameraQuery || undefined,
      quality: serverCfg.defaultQuality || this.initialConfig.quality,
    };

    this.host.innerHTML = '';

    const page = document.createElement('div');
    page.className = 'launcher-page';

    const shell = document.createElement('div');
    shell.className = 'launcher-shell';

    // Cabeçalho
    const hero = document.createElement('header');
    hero.className = 'launcher-hero';

    const heroLeft = document.createElement('div');
    const brand = document.createElement('div');
    brand.className = 'launcher-brand';
    brand.textContent = import.meta.env.VITE_PORTAL_BRAND || 'Portal Escolar SAEA';

    const title = document.createElement('h1');
    title.textContent = 'Configurador de Portal Horion A';

    const subtitle = document.createElement('p');
    subtitle.textContent =
      'Gere o link de modo Kiosk para mini PCs Windows ou abra duas janelas para testar imediatamente.';

    heroLeft.append(brand, title, subtitle);

    const statusChip = document.createElement('div');
    statusChip.className = 'launcher-status-chip';
    statusChip.textContent = `Motor WebRTC ativo: ${serverCfg.transport.toUpperCase()}`;

    hero.append(heroLeft, statusChip);

    // Card principal
    const card = document.createElement('section');
    card.className = 'launcher-card';

    const form = document.createElement('div');
    form.className = 'launcher-form';

    const unitInput = this.createInput('text', state.unit, 'sp-norte');
    const unitList = document.createElement('datalist');
    unitList.id = 'saea-units-list';
    for (const u of directory.units) {
      const opt = document.createElement('option');
      opt.value = u.id;
      opt.textContent = u.name;
      unitList.appendChild(opt);
    }
    unitInput.setAttribute('list', unitList.id);

    const modeSelect = document.createElement('select');
    modeSelect.innerHTML = `
      <option value="mirror">Espelho / Par (1:1)</option>
      <option value="grid">Grade simultânea</option>
      <option value="carousel">Rodízio automático (45s)</option>
    `;
    modeSelect.value =
      state.mode === 'grid' && state.rotateSeconds > 0
        ? 'carousel'
        : state.mode;

    const peerInput = this.createInput('text', state.peer ?? 'rj-sul', 'rj-sul');
    peerInput.setAttribute('list', unitList.id);

    const channelInput = this.createInput(
      'text',
      state.channel ?? '',
      'ex.: patio-central (opcional em 1:1)',
    );

    const qualitySelect = document.createElement('select');
    for (const preset of Object.values(QUALITY_PRESETS)) {
      const opt = document.createElement('option');
      opt.value = preset.id;
      opt.textContent = preset.label;
      qualitySelect.appendChild(opt);
    }
    qualitySelect.value = state.quality;

    const transportSelect = document.createElement('select');
    transportSelect.innerHTML = `
      <option value="auto">Automático (servidor)</option>
      <option value="local">Local P2P (2 abas sem SFU)</option>
      <option value="livekit">LiveKit SFU</option>
      <option value="cloudflare">Cloudflare Realtime SFU</option>
    `;
    transportSelect.value = state.transport;

    const cameraInput = this.createInput(
      'text',
      state.cameraQuery ?? '',
      'Horion (opcional — detecta automático)',
    );

    const autoMuteInput = this.createInput(
      'number',
      String(state.autoMuteSeconds || 0),
      '0 = manual',
    );
    autoMuteInput.min = '0';
    autoMuteInput.max = '600';

    const kioskCheck = document.createElement('input');
    kioskCheck.type = 'checkbox';
    kioskCheck.checked = state.kiosk;

    const demoCheck = document.createElement('input');
    demoCheck.type = 'checkbox';
    demoCheck.checked = state.demoCamera;

    const checksRow = document.createElement('div');
    checksRow.className = 'field is-full';
    const checksWrap = document.createElement('div');
    checksWrap.className = 'field-checks';

    const kioskLbl = document.createElement('label');
    kioskLbl.className = 'check-label';
    kioskLbl.append(kioskCheck, document.createTextNode('Modo Kiosk (oculta link de saída)'));

    const demoLbl = document.createElement('label');
    demoLbl.className = 'check-label';
    demoLbl.append(demoCheck, document.createTextNode('Forçar câmera simulada (sem webcam)'));

    checksWrap.append(kioskLbl, demoLbl);
    checksRow.appendChild(checksWrap);

    const peerField = this.wrapField('Unidade destino (Par 1:1)', peerInput);

    form.append(
      this.wrapField('Unidade local (slug)', unitInput),
      this.wrapField('Modo do portal', modeSelect),
      peerField,
      this.wrapField('Canal compartilhado', channelInput),
      this.wrapField('Qualidade / CPU', qualitySelect),
      this.wrapField('Transporte WebRTC', transportSelect),
      this.wrapField('Filtro de câmera Windows', cameraInput),
      this.wrapField('Auto-mudo (segundos, 0 = off)', autoMuteInput),
      checksRow,
      unitList,
    );

    // Painel direito: URL gerada + ações
    const preview = document.createElement('div');
    preview.className = 'launcher-preview';

    const urlBox = document.createElement('div');
    const urlLabel = document.createElement('div');
    urlLabel.className = 'preview-label';
    urlLabel.textContent = 'URL pronta para Kiosk / Horion A';

    const urlCode = document.createElement('pre');
    urlCode.className = 'preview-url';
    urlBox.append(urlLabel, urlCode);

    const actions = document.createElement('div');
    actions.className = 'launcher-actions';

    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'btn btn-primary';
    openBtn.innerHTML = `${ICONS.launch}<span>Abrir Portal Agora</span>`;

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn';
    copyBtn.innerHTML = `${ICONS.copy}<span>Copiar URL Kiosk</span>`;

    const demoPairBtn = document.createElement('button');
    demoPairBtn.type = 'button';
    demoPairBtn.className = 'btn btn-demo';
    demoPairBtn.innerHTML = `${ICONS.camera}<span>Testar 2 Portais (Demo Local)</span>`;

    const hint = document.createElement('div');
    hint.className = 'launcher-hint';
    hint.textContent =
      'O portal inicia sempre com áudio mudo (M ativa o microfone). Se você abrir duas abas no mesmo PC com apenas 1 câmera física, a segunda aba usa feed visual automático para você testar sem travar.';

    actions.append(openBtn, copyBtn, demoPairBtn);
    preview.append(urlBox, actions, hint);

    card.append(form, preview);
    shell.append(hero, card);
    page.appendChild(shell);
    this.host.appendChild(page);

    const readFormState = (): PortalConfig => {
      const modeVal = modeSelect.value;
      const mode: PortalMode = modeVal === 'mirror' ? 'mirror' : 'grid';
      const rotateSeconds = modeVal === 'carousel' ? 45 : 0;

      peerField.style.display = mode === 'mirror' ? 'flex' : 'none';

      return {
        ...state,
        unit: unitInput.value.trim() || 'sp-norte',
        unitName: unitInput.value.trim() || 'sp-norte',
        peer: mode === 'mirror' ? peerInput.value.trim() || 'rj-sul' : undefined,
        channel: channelInput.value.trim() || undefined,
        mode,
        rotateSeconds,
        quality: qualitySelect.value as QualityPresetId,
        transport: transportSelect.value as TransportMode,
        cameraQuery: cameraInput.value.trim() || undefined,
        autoMuteSeconds: Math.max(0, Number.parseInt(autoMuteInput.value || '0', 10) || 0),
        kiosk: kioskCheck.checked,
        demoCamera: demoCheck.checked,
      };
    };

    const refreshPreview = () => {
      const current = readFormState();
      urlCode.textContent = buildPortalUrl(window.location.origin, current);
    };

    for (const el of [
      unitInput,
      modeSelect,
      peerInput,
      channelInput,
      qualitySelect,
      transportSelect,
      cameraInput,
      autoMuteInput,
      kioskCheck,
      demoCheck,
    ]) {
      el.addEventListener('input', refreshPreview);
      el.addEventListener('change', refreshPreview);
    }

    openBtn.addEventListener('click', () => {
      const targetUrl = buildPortalUrl(window.location.origin, readFormState());
      window.location.assign(targetUrl);
    });

    copyBtn.addEventListener('click', async () => {
      const targetUrl = buildPortalUrl(window.location.origin, readFormState());
      try {
        await navigator.clipboard.writeText(targetUrl);
        copyBtn.innerHTML = `${ICONS.copy}<span>URL copiada!</span>`;
        window.setTimeout(() => {
          copyBtn.innerHTML = `${ICONS.copy}<span>Copiar URL Kiosk</span>`;
        }, 2000);
      } catch {
        window.prompt('Copie a URL do portal:', targetUrl);
      }
    });

    demoPairBtn.addEventListener('click', () => {
      const current = readFormState();
      const unitA = current.unit || 'sp-norte';
      const unitB = current.peer || 'rj-sul';

      const urlA = buildPortalUrl(window.location.origin, {
        ...current,
        unit: unitA,
        peer: unitB,
        mode: 'mirror',
        transport: 'local',
      });

      const urlB = buildPortalUrl(window.location.origin, {
        ...current,
        unit: unitB,
        peer: unitA,
        mode: 'mirror',
        transport: 'local',
      });

      window.open(urlB, '_blank', 'noopener');
      window.location.assign(urlA);
    });

    refreshPreview();
  }

  private createInput(type: string, value: string, placeholder: string): HTMLInputElement {
    const input = document.createElement('input');
    input.type = type;
    input.value = value;
    input.placeholder = placeholder;
    return input;
  }

  private wrapField(labelText: string, control: HTMLElement): HTMLElement {
    const field = document.createElement('div');
    field.className = 'field';
    const label = document.createElement('label');
    label.textContent = labelText;
    field.append(label, control);
    return field;
  }
}
