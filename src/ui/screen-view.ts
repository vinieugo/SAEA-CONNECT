import QRCode from 'qrcode';
import {
  clearDeviceCredentials,
  getDeviceCredentials,
  saveDeviceCredentials,
  type DeviceCredentials,
} from '../config/device-storage';
import type { PortalConfig, QualityPresetId, TrafficSettings } from '../types/portal';
import { ICONS, renderBrandLockup } from './icons';
import { PortalView } from './portal-view';

interface RemoteDeviceConfig {
  deviceId: string;
  label: string;
  unitId: string;
  unitName: string;
  mode: 'mirror' | 'grid';
  peerUnitId?: string;
  peerName?: string;
  channel?: string;
  rotateSeconds: number;
  quality: QualityPresetId;
  activeHours?: string;
  pushToTalk?: boolean;
  configVersion: number;
  traffic?: TrafficSettings;
}

export class ScreenView {
  private readonly host: HTMLElement;
  private portalView: PortalView | null = null;
  private portalMountEl: HTMLElement | null = null;
  private pollTimer: number | null = null;
  private syncTimer: number | null = null;
  private holdTimer: number | null = null;
  private currentConfigVersion = 0;
  private currentTrafficVersion = 0;
  private currentTraffic: TrafficSettings | undefined;
  private currentDeviceId = '';
  private isMounting = false;
  private destroyed = false;
  private accumRxBytes = 0;
  private accumTxBytes = 0;
  private accumActiveSec = 0;
  private lastSampleAt = 0;
  private lastTelemetryFlushAt = 0;
  private initialFlushDone = false;

  constructor(host: HTMLElement) {
    this.host = host;
  }

  async mount(): Promise<void> {
    if (this.destroyed || this.isMounting) {
      return;
    }
    this.isMounting = true;
    try {
      const creds = getDeviceCredentials();
      if (!creds) {
        await this.startPairingFlow();
        return;
      }

      const remote = await this.fetchDeviceConfig(creds);
      if (this.destroyed) {
        return;
      }

      if (remote === 'unauthorized') {
        const confirmed = await this.confirmUnauthorized(creds);
        if (this.destroyed) {
          return;
        }
        if (confirmed) {
          clearDeviceCredentials();
          await this.startPairingFlow('Esta tela foi desvinculada pelo administrador. Gere um novo pareamento.');
          return;
        }
        this.renderOfflineRetry(creds);
        return;
      }

      if (!remote) {
        this.renderOfflineRetry(creds);
        return;
      }

      await this.launchManagedPortal(creds, remote);
    } finally {
      this.isMounting = false;
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.clearTimers();
    this.portalView?.destroy();
    this.portalView = null;
  }

  private clearTimers(): void {
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.syncTimer !== null) {
      window.clearTimeout(this.syncTimer);
      window.clearInterval(this.syncTimer);
      this.syncTimer = null;
    }
    if (this.holdTimer !== null) {
      window.clearTimeout(this.holdTimer);
      this.holdTimer = null;
    }
  }

  private async startPairingFlow(notice?: string): Promise<void> {
    this.clearTimers();
    this.portalView?.destroy();
    this.portalView = null;

    this.host.innerHTML = '';

    const page = document.createElement('main');
    page.className = 'pairing-page';

    const card = document.createElement('section');
    card.className = 'pairing-card';

    const brandHeader = document.createElement('div');
    brandHeader.className = 'pairing-brand-header';
    brandHeader.innerHTML = renderBrandLockup({
      variant: 'hero',
      subtitle: 'Pareamento de Tela',
    });

    const title = document.createElement('h1');
    title.textContent = 'Vincular esta tela';

    const subtitle = document.createElement('p');
    subtitle.textContent =
      notice ||
      'Escaneie o QR Code com o celular (admin) para criar uma unidade de teste automaticamente, ou digite o código abaixo no painel.';

    const qrArea = document.createElement('div');
    qrArea.className = 'pairing-qr-area';

    const qrBox = document.createElement('div');
    qrBox.className = 'pairing-qr-box is-loading';
    qrBox.textContent = 'QR...';

    const qrHint = document.createElement('div');
    qrHint.className = 'pairing-qr-hint';
    qrHint.textContent = 'Escaneie com o celular para vincular automaticamente';

    qrArea.append(qrBox, qrHint);

    const codeBox = document.createElement('div');
    codeBox.className = 'pairing-code-box';
    codeBox.textContent = '···-···';

    const statusLine = document.createElement('div');
    statusLine.className = 'pairing-status';
    statusLine.textContent = 'Gerando código seguro...';

    const actions = document.createElement('div');
    actions.className = 'pairing-actions';

    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'btn btn-sm';
    refreshBtn.innerHTML = `${ICONS.refresh}<span>Gerar novo código</span>`;
    refreshBtn.addEventListener('click', () => {
      void this.startPairingFlow();
    });

    const adminLink = document.createElement('a');
    adminLink.className = 'btn btn-sm';
    adminLink.href = '/';
    adminLink.textContent = 'Abrir Painel Admin';

    actions.append(refreshBtn, adminLink);
    card.append(brandHeader, title, subtitle, qrArea, codeBox, statusLine, actions);
    page.appendChild(card);
    this.host.appendChild(page);

    try {
      const resp = await this.fetchWithTimeout('/api/device/pair', { method: 'POST' }, 10_000);
      const data = (await resp.json()) as {
        code?: string;
        deviceId?: string;
        claimSecret?: string;
        message?: string;
      };
      if (!resp.ok || !data.code || !data.deviceId) {
        statusLine.textContent =
          data.message || 'Não foi possível gerar o código de pareamento.';
        return;
      }

      const code = data.code;
      const deviceId = data.deviceId;
      const claimSecret = data.claimSecret ?? '';
      codeBox.textContent = code;
      statusLine.textContent = `Aguardando aprovação em ${window.location.origin}...`;

      const pairUrl = `${window.location.origin}/?pair=${encodeURIComponent(code)}`;
      try {
        const svg = await QRCode.toString(pairUrl, {
          type: 'svg',
          margin: 2,
          width: 200,
          color: { dark: '#0b0f17', light: '#ffffff' },
        });
        if (!this.destroyed) {
          qrBox.classList.remove('is-loading');
          qrBox.innerHTML = svg;
        }
      } catch {
        qrArea.hidden = true;
      }

      this.pollTimer = window.setInterval(async () => {
        if (this.destroyed) {
          return;
        }
        try {
          const check = await this.fetchWithTimeout(
            `/api/device/pair?code=${encodeURIComponent(code)}&deviceId=${encodeURIComponent(deviceId)}`,
            {
              cache: 'no-store',
              headers: claimSecret ? { 'X-Pair-Secret': claimSecret } : undefined,
            },
            8000,
          );
          if (check.status === 404) {
            this.clearTimers();
            statusLine.textContent = 'Código expirado. Clique em "Gerar novo código".';
            return;
          }
          const payload = (await check.json()) as {
            status?: string;
            deviceId?: string;
            deviceToken?: string;
          };
          if (payload.status === 'approved' && payload.deviceId && payload.deviceToken) {
            this.clearTimers();
            const creds: DeviceCredentials = {
              deviceId: payload.deviceId,
              deviceToken: payload.deviceToken,
            };
            saveDeviceCredentials(creds);
            statusLine.textContent = 'Tela aprovada! Iniciando portal...';
            const remote = await this.fetchDeviceConfig(creds);
            if (remote && remote !== 'unauthorized') {
              await this.launchManagedPortal(creds, remote);
            }
          }
        } catch {
          // Retry on next tick
        }
      }, 3000);
    } catch {
      statusLine.textContent = 'Sem conexão com o servidor. Verifique a internet e tente novamente.';
    }
  }

  private renderOfflineRetry(creds: DeviceCredentials): void {
    this.clearTimers();
    this.host.innerHTML = '';
    const page = document.createElement('main');
    page.className = 'pairing-page';
    const card = document.createElement('section');
    card.className = 'pairing-card';
    card.innerHTML = `${renderBrandLockup({ variant: 'hero', subtitle: 'Conexão Interrompida' })}<h1>Sem conexão com o servidor</h1>`;
    const msg = document.createElement('p');
    msg.append('Esta tela já está vinculada (', document.createTextNode(creds.deviceId), '). Tentando reconectar automaticamente...');
    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'btn btn-primary';
    retryBtn.textContent = 'Tentar agora';
    retryBtn.addEventListener('click', () => {
      void this.mount();
    });
    card.append(msg, retryBtn);
    page.appendChild(card);
    this.host.appendChild(page);

    this.syncTimer = window.setTimeout(() => {
      this.syncTimer = null;
      if (!this.destroyed) {
        void this.mount();
      }
    }, 10_000);
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit = {},
    timeoutMs = 10_000,
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, {
        ...init,
        signal: controller.signal,
      });
    } finally {
      window.clearTimeout(timer);
    }
  }

  private async confirmUnauthorized(creds: DeviceCredentials): Promise<boolean> {
    await new Promise<void>((resolve) => window.setTimeout(resolve, 2500));
    if (this.destroyed) {
      return false;
    }
    const retry = await this.fetchDeviceConfig(creds);
    return retry === 'unauthorized';
  }

  private async fetchDeviceConfig(
    creds: DeviceCredentials,
  ): Promise<RemoteDeviceConfig | 'unauthorized' | null> {
    try {
      const resp = await this.fetchWithTimeout(
        '/api/device/config',
        {
          headers: {
            'X-Device-Id': creds.deviceId,
            'X-Device-Token': creds.deviceToken,
            Accept: 'application/json',
          },
          cache: 'no-store',
        },
        10_000,
      );
      if (resp.status === 401) {
        return 'unauthorized';
      }
      if (!resp.ok) {
        return null;
      }
      return (await resp.json()) as RemoteDeviceConfig;
    } catch {
      return null;
    }
  }

  private async launchManagedPortal(
    creds: DeviceCredentials,
    remote: RemoteDeviceConfig,
  ): Promise<void> {
    this.clearTimers();
    this.portalView?.destroy();
    this.portalView = null;

    this.currentConfigVersion = remote.configVersion;
    this.currentTrafficVersion = remote.traffic?.version ?? 0;
    this.currentTraffic = remote.traffic;
    this.currentDeviceId = creds.deviceId;
    this.host.innerHTML = '';

    this.portalMountEl = document.createElement('div');
    this.portalMountEl.style.width = '100%';
    this.portalMountEl.style.height = '100%';
    this.host.appendChild(this.portalMountEl);

    // Zona oculta de gesto de 4s no canto superior esquerdo (Menu Técnico Admin para APK/Kiosk)
    const adminZone = document.createElement('div');
    adminZone.className = 'screen-admin-zone';
    const cancelHold = () => {
      if (this.holdTimer !== null) {
        window.clearTimeout(this.holdTimer);
        this.holdTimer = null;
      }
    };
    adminZone.addEventListener('pointerdown', () => {
      cancelHold();
      this.holdTimer = window.setTimeout(() => {
        this.holdTimer = null;
        this.openTechAdminModal();
      }, 4000);
    });
    adminZone.addEventListener('pointerup', cancelHold);
    adminZone.addEventListener('pointercancel', cancelHold);
    adminZone.addEventListener('pointerleave', cancelHold);
    this.host.appendChild(adminZone);

    const isMirror = remote.mode === 'mirror' && Boolean(remote.peerUnitId);
    const portalConfig: PortalConfig = {
      unit: remote.unitId,
      unitName: remote.unitName || remote.unitId,
      peer: isMirror ? remote.peerUnitId : undefined,
      peerName: isMirror ? remote.peerName : undefined,
      channel: remote.channel || 'rede-saea',
      mode: isMirror ? 'mirror' : 'grid',
      rotateSeconds: remote.rotateSeconds || 0,
      quality: remote.traffic?.expandedQuality ?? remote.quality,
      transport: 'auto',
      activeHours: remote.activeHours || remote.traffic?.defaultActiveHours || undefined,
      pushToTalk: Boolean(remote.pushToTalk),
      presenceAdaptive: remote.traffic?.presenceAdaptive ?? true,
      autoMuteSeconds: 0,
      fitMode: 'cover',
      mirrorSelf: false,
      kiosk: true,
      demoCamera: false,
      deviceId: creds.deviceId,
      deviceToken: creds.deviceToken,
      traffic: remote.traffic,
    };

    this.portalView = new PortalView(this.portalMountEl, portalConfig);
    await this.portalView.mount();

    this.lastSampleAt = Date.now();
    this.lastTelemetryFlushAt = Date.now();
    this.scheduleNextSync(creds);
  }

  private scheduleNextSync(creds: DeviceCredentials): void {
    if (this.destroyed) {
      return;
    }
    if (this.syncTimer !== null) {
      window.clearTimeout(this.syncTimer);
      window.clearInterval(this.syncTimer);
      this.syncTimer = null;
    }

    const sleeping = this.portalView?.isInSleepMode() ?? false;
    const delayMs = sleeping
      ? 240_000 + Math.round((Math.random() - 0.5) * 30_000)
      : 60_000 + Math.round((Math.random() - 0.5) * 16_000);

    this.syncTimer = window.setTimeout(() => {
      void this.runSyncCycle(creds);
    }, delayMs);
  }

  private async runSyncCycle(creds: DeviceCredentials): Promise<void> {
    if (this.destroyed) {
      return;
    }

    if (this.portalView?.isInSleepMode()) {
      this.lastSampleAt = Date.now();
    } else {
      await this.collectAndMaybeFlushTelemetry(creds);
    }

    const next = await this.fetchDeviceConfig(creds);
    if (this.destroyed) {
      return;
    }
    if (next === 'unauthorized') {
      const confirmed = await this.confirmUnauthorized(creds);
      if (this.destroyed) {
        return;
      }
      if (confirmed) {
        clearDeviceCredentials();
        await this.startPairingFlow('Acesso desta tela foi revogado pelo administrador.');
        return;
      }
      this.scheduleNextSync(creds);
      return;
    }
    const nextTrafficVersion = next?.traffic?.version ?? 0;
    if (next && next.configVersion !== this.currentConfigVersion) {
      await this.launchManagedPortal(creds, next);
      return;
    }
    if (next && nextTrafficVersion !== this.currentTrafficVersion) {
      const prevT = this.currentTraffic;
      const nextT = next.traffic;
      const onlyLiveUiChanged =
        Boolean(prevT && nextT) &&
        prevT!.gridResolution === nextT!.gridResolution &&
        prevT!.expandedQuality === nextT!.expandedQuality &&
        prevT!.presenceAdaptive === nextT!.presenceAdaptive &&
        prevT!.ambientProfile === nextT!.ambientProfile &&
        (prevT!.defaultActiveHours ?? '') === (nextT!.defaultActiveHours ?? '');

      if (onlyLiveUiChanged) {
        this.currentTrafficVersion = nextTrafficVersion;
        this.currentTraffic = nextT;
        this.portalView?.updateDailyNotice(nextT?.dailyNotice ?? '');
        void this.portalView?.applyMicPolicy(nextT?.micPolicy ?? 'user');
      } else {
        await this.launchManagedPortal(creds, next);
        return;
      }
    }

    this.scheduleNextSync(creds);
  }

  private async collectAndMaybeFlushTelemetry(creds: DeviceCredentials): Promise<void> {
    if (!this.portalView) {
      return;
    }
    const now = Date.now();
    const elapsedSec = Math.min(180, Math.max(1, (now - this.lastSampleAt) / 1000));
    this.lastSampleAt = now;

    const delta = await this.portalView.sampleTrafficBytesDelta(elapsedSec);
    this.accumRxBytes += delta.rxBytes;
    this.accumTxBytes += delta.txBytes;
    this.accumActiveSec += Math.round(elapsedSec);

    const dueInitial = !this.initialFlushDone && this.accumActiveSec >= 40;
    const duePeriodic =
      now - this.lastTelemetryFlushAt >= 900_000 && this.accumActiveSec >= 60;

    if (!dueInitial && !duePeriodic) {
      return;
    }

    const rxToSend = this.accumRxBytes;
    const txToSend = this.accumTxBytes;
    const secToSend = this.accumActiveSec;

    try {
      const resp = await this.fetchWithTimeout(
        '/api/device/telemetry',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Device-Id': creds.deviceId,
            'X-Device-Token': creds.deviceToken,
          },
          body: JSON.stringify({
            rxBytes: rxToSend,
            txBytes: txToSend,
            activeSeconds: secToSend,
          }),
        },
        10_000,
      );
      if (resp.ok) {
        this.accumRxBytes = 0;
        this.accumTxBytes = 0;
        this.accumActiveSec = 0;
        this.lastTelemetryFlushAt = now;
        this.initialFlushDone = true;
      }
    } catch {
      // Mantém acumuladores para enviar no próximo ciclo sem perder dados
    }
  }

  private openTechAdminModal(): void {
    const existing = this.host.querySelector('.screen-tech-overlay');
    if (existing) {
      return;
    }

    const overlay = document.createElement('div');
    overlay.className = 'portal-auth-overlay is-open screen-tech-overlay';

    const form = document.createElement('form');
    form.className = 'portal-modal-card';
    const iconWrap = document.createElement('div');
    iconWrap.className = 'portal-modal-icon';
    iconWrap.innerHTML = ICONS.lock;
    const heading = document.createElement('h2');
    heading.textContent = 'Menu do Administrador';
    const desc = document.createElement('p');
    const codeEl = document.createElement('code');
    codeEl.textContent = this.currentDeviceId;
    desc.append(
      'ID da tela: ',
      codeEl,
      document.createElement('br'),
      'Informe a senha de administrador para desvincular e revogar esta tela.',
    );
    form.append(iconWrap, heading, desc);

    const passInput = document.createElement('input');
    passInput.type = 'password';
    passInput.className = 'portal-auth-input';
    passInput.placeholder = 'Senha de administrador';
    passInput.autocomplete = 'off';

    const errEl = document.createElement('div');
    errEl.className = 'portal-auth-error';

    const row = document.createElement('div');
    row.style.display = 'flex';
    row.style.gap = '8px';
    row.style.width = '100%';

    const unpairBtn = document.createElement('button');
    unpairBtn.type = 'submit';
    unpairBtn.className = 'btn btn-primary';
    unpairBtn.style.flex = '1';
    unpairBtn.textContent = 'Desvincular tela';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'btn';
    closeBtn.textContent = 'Fechar';
    closeBtn.addEventListener('click', () => overlay.remove());

    row.append(unpairBtn, closeBtn);
    form.append(passInput, errEl, row);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const key = passInput.value.trim();
      if (!key) {
        errEl.textContent = 'Digite a senha de administrador.';
        return;
      }
      try {
        unpairBtn.disabled = true;
        const resp = await fetch('/api/admin/unpair-device', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            deviceId: this.currentDeviceId,
            password: key,
          }),
        });
        const data = (await resp.json().catch(() => ({}))) as { message?: string };
        if (!resp.ok) {
          errEl.textContent = data.message || 'Senha de administrador incorreta.';
          return;
        }
        overlay.remove();
        clearDeviceCredentials();
        await this.startPairingFlow('Tela desvinculada e revogada pelo administrador.');
      } catch {
        errEl.textContent = 'Erro ao validar senha com o servidor.';
      } finally {
        unpairBtn.disabled = false;
      }
    });

    overlay.appendChild(form);
    this.host.appendChild(overlay);
    window.setTimeout(() => passInput.focus(), 50);
  }
}
