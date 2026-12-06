import type { DiagnosticsSnapshot } from '../types/portal';
import { ICONS } from './icons';

export class DiagnosticsPanel {
  private readonly element: HTMLElement;
  private readonly fields = new Map<string, HTMLElement>();
  private open = false;
  private onClose?: () => void;

  constructor(container: HTMLElement, onClose?: () => void) {
    this.onClose = onClose;
    this.element = document.createElement('aside');
    this.element.className = 'portal-diagnostics';
    this.element.setAttribute('aria-label', 'Diagnóstico do Portal');

    const title = document.createElement('div');
    title.className = 'diag-title';

    const titleText = document.createElement('span');
    titleText.textContent = 'Diagnóstico WebRTC';
    title.appendChild(titleText);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'hud-btn';
    closeBtn.style.height = '26px';
    closeBtn.style.padding = '0 6px';
    closeBtn.innerHTML = ICONS.close;
    closeBtn.title = 'Fechar (D)';
    closeBtn.addEventListener('click', () => {
      this.setOpen(false);
      this.onClose?.();
    });
    title.appendChild(closeBtn);

    const grid = document.createElement('div');
    grid.className = 'diag-grid';

    const rows: Array<[string, string]> = [
      ['status', 'Estado'],
      ['transport', 'Transporte'],
      ['room', 'Sala'],
      ['peers', 'Pares remotos'],
      ['rx', 'Recepção (RX)'],
      ['tx', 'Envio (TX)'],
      ['rtt', 'Latência (RTT)'],
      ['loss', 'Perda pacotes'],
      ['codec', 'Codec'],
      ['audio', 'Áudio local'],
      ['camera', 'Câmera ativa'],
      ['presence', 'Presença'],
      ['reconnects', 'Reconexões'],
      ['security', 'Segurança'],
    ];

    for (const [key, label] of rows) {
      const kEl = document.createElement('span');
      kEl.className = 'diag-key';
      kEl.textContent = label;

      const vEl = document.createElement('span');
      vEl.className = 'diag-val';
      vEl.textContent = '—';

      grid.append(kEl, vEl);
      this.fields.set(key, vEl);
    }

    this.element.append(title, grid);
    container.appendChild(this.element);
  }

  isOpen(): boolean {
    return this.open;
  }

  setOpen(open: boolean): void {
    this.open = open;
    this.element.classList.toggle('is-open', open);
  }

  toggle(): boolean {
    this.setOpen(!this.open);
    return this.open;
  }

  update(snapshot: DiagnosticsSnapshot): void {
    this.setVal('status', this.formatStatus(snapshot.status));
    this.setVal('transport', snapshot.transport.toUpperCase());
    this.setVal('room', snapshot.room);
    this.setVal('peers', String(snapshot.peerCount));

    const rx =
      snapshot.inboundWidth > 0
        ? `${snapshot.inboundWidth}×${snapshot.inboundHeight} · ${snapshot.inboundFps}fps · ${snapshot.inboundKbps}kbps`
        : 'Aguardando vídeo';
    this.setVal('rx', rx);

    const txRes =
      snapshot.outboundWidth > 0
        ? `${snapshot.outboundWidth}×${snapshot.outboundHeight}`
        : snapshot.captureResolution;
    const txFps =
      snapshot.outboundFps > 0 ? snapshot.outboundFps : snapshot.captureFps;
    this.setVal('tx', `${txRes} · ${txFps}fps · ${snapshot.outboundKbps}kbps`);

    this.setVal('rtt', snapshot.rttMs !== null ? `${snapshot.rttMs} ms` : '—');
    this.setVal(
      'loss',
      snapshot.packetLossPct !== null ? `${snapshot.packetLossPct}%` : '0%',
    );
    this.setVal('codec', snapshot.codec || 'Auto');
    this.setVal('audio', snapshot.audioEnabled ? 'Ativo' : 'Mudo (padrão)');
    this.setVal('camera', snapshot.activeCameraLabel);
    this.setVal(
      'presence',
      snapshot.presenceMode === 'off'
        ? 'Desativado'
        : snapshot.presenceMode === 'ambient'
          ? 'Ambiente (5 fps)'
          : 'Ativo (30 fps)',
    );
    this.setVal('reconnects', String(snapshot.reconnectCount));

    const secEl = this.fields.get('security');
    if (secEl) {
      if (snapshot.corsRestricted === undefined && snapshot.accessKeyEnabled === undefined) {
        secEl.textContent = 'Local / Offline';
        secEl.classList.remove('is-warning');
      } else if (snapshot.corsRestricted && snapshot.accessKeyEnabled) {
        secEl.textContent = 'Protegido (CORS + Chave)';
        secEl.classList.remove('is-warning');
      } else {
        const gaps: string[] = [];
        if (!snapshot.corsRestricted) {
          gaps.push('CORS aberto (*)');
        }
        if (!snapshot.accessKeyEnabled) {
          gaps.push('Sem chave');
        }
        secEl.textContent = gaps.join(' · ');
        secEl.classList.add('is-warning');
      }
      secEl.title = secEl.textContent;
    }
  }

  destroy(): void {
    this.element.remove();
  }

  private setVal(key: string, value: string): void {
    const el = this.fields.get(key);
    if (el) {
      el.textContent = value;
      el.title = value;
    }
  }

  private formatStatus(status: DiagnosticsSnapshot['status']): string {
    switch (status) {
      case 'initializing':
        return 'Inicializando';
      case 'connecting':
        return 'Conectando';
      case 'connected':
        return 'Conectado';
      case 'reconnecting':
        return 'Reconectando';
      case 'offline':
        return 'Sem rede';
      case 'error':
        return 'Falha';
    }
  }
}
