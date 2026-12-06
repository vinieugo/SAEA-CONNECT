import { sanitizeSlug, type SchoolUnit } from '../config/channels';
import { buildPortalUrl } from '../config/url-params';
import type { QualityPresetId } from '../types/portal';
import { ICONS } from './icons';

interface AdminDeviceSummary {
  deviceId: string;
  label: string;
  unitId: string;
  unitName: string;
  mode: 'mirror' | 'grid';
  peerUnitId?: string;
  channel?: string;
  rotateSeconds: number;
  quality: QualityPresetId;
  activeHours?: string;
  pushToTalk: boolean;
  createdAt: number;
  lastSeenAt: number;
  online: boolean;
  revoked: boolean;
  configVersion: number;
}

const ADMIN_SESSION_KEY = 'saea-admin-session-key';

export class AdminView {
  private readonly host: HTMLElement;
  private adminKey = '';
  private units: SchoolUnit[] = [];
  private devices: AdminDeviceSummary[] = [];
  private refreshTimer: number | null = null;

  constructor(host: HTMLElement) {
    this.host = host;
  }

  async mount(): Promise<void> {
    try {
      this.adminKey = window.sessionStorage.getItem(ADMIN_SESSION_KEY)?.trim() ?? '';
    } catch {
      this.adminKey = '';
    }

    if (this.adminKey) {
      const ok = await this.loadDashboardData();
      if (ok) {
        this.renderDashboard();
        this.startAutoRefresh();
        return;
      }
      this.adminKey = '';
    }

    this.renderLogin();
  }

  destroy(): void {
    if (this.refreshTimer !== null) {
      window.clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
  }

  private startAutoRefresh(): void {
    if (this.refreshTimer !== null) {
      window.clearInterval(this.refreshTimer);
    }
    this.refreshTimer = window.setInterval(() => {
      void this.loadDashboardData().then((ok) => {
        if (ok) {
          this.renderDevicesList();
        }
      });
    }, 15_000);
  }

  private async loadDashboardData(): Promise<boolean> {
    try {
      const resp = await fetch('/api/admin/devices', {
        headers: { 'X-Admin-Key': this.adminKey },
        cache: 'no-store',
      });
      if (!resp.ok) {
        return false;
      }
      const data = (await resp.json()) as {
        devices?: AdminDeviceSummary[];
        units?: SchoolUnit[];
      };
      this.devices = Array.isArray(data.devices) ? data.devices : [];
      this.units = Array.isArray(data.units) ? data.units : [];
      return true;
    } catch {
      return false;
    }
  }

  private renderLogin(errorMsg = ''): void {
    this.host.innerHTML = '';

    const page = document.createElement('main');
    page.className = 'pairing-page';

    const form = document.createElement('form');
    form.className = 'portal-modal-card';
    form.innerHTML = `<div class="portal-modal-icon">${ICONS.shield}</div><h2>Painel Administrativo SAEA</h2><p>Informe sua senha de administrador para parear telas, gerenciar unidades e controlar conexões remotamente.</p>`;

    const input = document.createElement('input');
    input.type = 'password';
    input.className = 'portal-auth-input';
    input.placeholder = 'Senha de administrador (Chave Mestra)';
    input.autocomplete = 'off';

    const err = document.createElement('div');
    err.className = 'portal-auth-error';
    err.textContent = errorMsg;

    const btn = document.createElement('button');
    btn.type = 'submit';
    btn.className = 'btn btn-primary';
    btn.style.width = '100%';
    btn.textContent = 'Entrar no Painel Administrativo';

    form.append(input, err, btn);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const key = input.value.trim();
      if (!key) {
        err.textContent = 'Digite a senha de administrador.';
        return;
      }
      this.adminKey = key;
      const ok = await this.loadDashboardData();
      if (!ok) {
        this.adminKey = '';
        err.textContent = 'Senha de administrador inválida.';
        return;
      }
      try {
        window.sessionStorage.setItem(ADMIN_SESSION_KEY, key);
      } catch {
        // Ignore
      }
      this.renderDashboard();
      this.startAutoRefresh();
    });

    page.appendChild(form);
    this.host.appendChild(page);
    window.setTimeout(() => input.focus(), 50);
  }

  private devicesContainer: HTMLElement | null = null;
  private unitsContainer: HTMLElement | null = null;
  private pairUnitSelect: HTMLSelectElement | null = null;

  private renderDashboard(): void {
    this.host.innerHTML = '';

    const page = document.createElement('div');
    page.className = 'launcher-page';

    const shell = document.createElement('div');
    shell.className = 'launcher-shell';

    // Header
    const hero = document.createElement('header');
    hero.className = 'launcher-hero';
    hero.innerHTML = `<div><div class="launcher-brand">SAEA Connect · Gestão Centralizada</div><h1>Painel de Telas & Unidades</h1><p>Aprove códigos exibidos em <code>/tela</code> (Windows Kiosk ou APK Android) e controle todas as escolas em tempo real.</p></div>`;

    const actionsTop = document.createElement('div');
    actionsTop.className = 'launcher-status-group';

    const screenLink = document.createElement('a');
    screenLink.className = 'btn btn-sm';
    screenLink.href = '/tela';
    screenLink.target = '_blank';
    screenLink.textContent = 'Abrir /tela (Pareamento)';

    const logoutBtn = document.createElement('button');
    logoutBtn.type = 'button';
    logoutBtn.className = 'btn btn-sm';
    logoutBtn.textContent = 'Sair';
    logoutBtn.addEventListener('click', () => {
      this.destroy();
      try {
        window.sessionStorage.removeItem(ADMIN_SESSION_KEY);
      } catch {
        // Ignore
      }
      this.adminKey = '';
      this.renderLogin();
    });

    actionsTop.append(screenLink, logoutBtn);
    hero.appendChild(actionsTop);

    // =========================================================================
    // Bloco 1: Aprovar Pareamento de Nova Tela
    // =========================================================================
    const pairCard = document.createElement('section');
    pairCard.className = 'launcher-units-panel';

    const pairTitle = document.createElement('h2');
    pairTitle.className = 'launcher-section-title';
    pairTitle.textContent = '1. Vincular Nova Tela (Código exibido em /tela)';

    const pairForm = document.createElement('form');
    pairForm.className = 'admin-pair-form';

    const codeInput = document.createElement('input');
    codeInput.type = 'text';
    codeInput.placeholder = 'Código (ex.: K7M-49P)';
    codeInput.maxLength = 7;
    codeInput.style.textTransform = 'uppercase';
    codeInput.style.fontFamily = 'var(--font-mono)';

    const labelInput = document.createElement('input');
    labelInput.type = 'text';
    labelInput.placeholder = 'Nome da tela (ex.: Pátio Principal)';

    this.pairUnitSelect = document.createElement('select');

    const pairHoursInput = document.createElement('input');
    pairHoursInput.type = 'text';
    pairHoursInput.placeholder = 'Horário (ex.: 07:00-18:00)';

    const approveBtn = document.createElement('button');
    approveBtn.type = 'submit';
    approveBtn.className = 'btn btn-primary';
    approveBtn.textContent = 'Vincular Tela';

    const pairFeedback = document.createElement('div');
    pairFeedback.className = 'admin-feedback';

    pairForm.append(
      this.wrap('Código na tela', codeInput),
      this.wrap('Identificação da tela', labelInput),
      this.wrap('Unidade escolar', this.pairUnitSelect),
      this.wrap('Horário ativo (opcional)', pairHoursInput),
      approveBtn,
    );

    pairForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      pairFeedback.textContent = '';

      const resp = await fetch('/api/admin/pair-approve', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Key': this.adminKey,
        },
        body: JSON.stringify({
          code: codeInput.value.trim(),
          label: labelInput.value.trim(),
          unitId: this.pairUnitSelect?.value,
          mode: 'grid',
          channel: 'rede-saea',
          rotateSeconds: 0,
          quality: 'balanced',
          activeHours: pairHoursInput.value.trim() || undefined,
        }),
      });

      const data = (await resp.json()) as { ok?: boolean; message?: string };
      if (!resp.ok || !data.ok) {
        pairFeedback.className = 'admin-feedback is-error';
        pairFeedback.textContent = data.message || 'Falha ao aprovar pareamento.';
        return;
      }

      pairFeedback.className = 'admin-feedback is-ok';
      pairFeedback.textContent = 'Tela vinculada! Ela já aparecerá no mural para todas as unidades.';
      codeInput.value = '';
      labelInput.value = '';
      pairHoursInput.value = '';
      await this.loadDashboardData();
      this.renderDevicesList();
    });

    pairCard.append(pairTitle, pairForm, pairFeedback);

    // =========================================================================
    // Bloco 2: Telas Pareadas (Controle Remoto em Tempo Real)
    // =========================================================================
    const devicesCard = document.createElement('section');
    devicesCard.className = 'launcher-units-panel';
    const devicesHead = document.createElement('div');
    devicesHead.className = 'units-panel-header';
    devicesHead.innerHTML = `<div><h2>2. Telas Conectadas</h2><span class="units-panel-sub">Todas as telas online aparecem juntas no mural da rede. Alterações são aplicadas em até 20s.</span></div>`;
    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'btn btn-sm';
    refreshBtn.innerHTML = `${ICONS.refresh}<span>Atualizar</span>`;
    refreshBtn.addEventListener('click', async () => {
      await this.loadDashboardData();
      this.renderDevicesList();
    });
    devicesHead.appendChild(refreshBtn);

    this.devicesContainer = document.createElement('div');
    this.devicesContainer.className = 'admin-devices-list';
    devicesCard.append(devicesHead, this.devicesContainer);

    // =========================================================================
    // Bloco 3: Unidades Escolares (Cloudflare KV Global)
    // =========================================================================
    const unitsCard = document.createElement('section');
    unitsCard.className = 'launcher-units-panel';
    const unitsTitle = document.createElement('h2');
    unitsTitle.className = 'launcher-section-title';
    unitsTitle.textContent = '3. Unidades Escolares (Salvas na Nuvem Cloudflare KV)';

    const addUnitForm = document.createElement('form');
    addUnitForm.className = 'add-unit-form';
    const uName = document.createElement('input');
    uName.type = 'text';
    uName.placeholder = 'Nome da nova escola (ex.: Colégio Morumbi)';
    const uCity = document.createElement('input');
    uCity.type = 'text';
    uCity.placeholder = 'Cidade (ex.: São Paulo)';
    const uAddBtn = document.createElement('button');
    uAddBtn.type = 'submit';
    uAddBtn.className = 'btn btn-primary btn-sm';
    uAddBtn.innerHTML = `${ICONS.plus}<span>Adicionar Unidade</span>`;
    addUnitForm.append(uName, uCity, uAddBtn);

    addUnitForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const name = uName.value.trim();
      if (!name) {
        return;
      }
      const slug = sanitizeSlug(name, 42, 'unidade');
      const nextUnits: SchoolUnit[] = [
        ...this.units.filter((u) => u.id !== slug),
        { id: slug, name, location: uCity.value.trim() || undefined },
      ];
      const resp = await fetch('/api/admin/units', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Key': this.adminKey,
        },
        body: JSON.stringify({ units: nextUnits }),
      });
      if (resp.ok) {
        uName.value = '';
        uCity.value = '';
        await this.loadDashboardData();
        this.syncUnitDropdowns();
        this.renderUnitsList();
        this.renderDevicesList();
      }
    });

    this.unitsContainer = document.createElement('div');
    this.unitsContainer.className = 'units-grid';
    unitsCard.append(unitsTitle, addUnitForm, this.unitsContainer);

    // =========================================================================
    // Bloco 4: Ferramentas Rápidas & URL Fixa das Telas (Recolhível)
    // =========================================================================
    const toolsDetails = document.createElement('details');
    toolsDetails.className = 'launcher-advanced';
    const toolsSummary = document.createElement('summary');
    toolsSummary.textContent = '4. Ferramentas rápidas (URL fixa das telas & Demo local)';

    const toolsWrap = document.createElement('div');
    toolsWrap.style.display = 'flex';
    toolsWrap.style.flexWrap = 'wrap';
    toolsWrap.style.gap = '10px';
    toolsWrap.style.alignItems = 'center';

    const fixedTelaUrl = `${window.location.origin}/tela`;
    const copyTelaBtn = document.createElement('button');
    copyTelaBtn.type = 'button';
    copyTelaBtn.className = 'btn btn-sm';
    copyTelaBtn.innerHTML = `${ICONS.copy}<span>Copiar URL fixa das telas (${fixedTelaUrl})</span>`;
    copyTelaBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(fixedTelaUrl);
        copyTelaBtn.innerHTML = `${ICONS.copy}<span>URL /tela copiada!</span>`;
        window.setTimeout(() => {
          copyTelaBtn.innerHTML = `${ICONS.copy}<span>Copiar URL fixa das telas (${fixedTelaUrl})</span>`;
        }, 2000);
      } catch {
        window.prompt('URL fixa para todas as telas e APK:', fixedTelaUrl);
      }
    });

    const demoBtn = document.createElement('button');
    demoBtn.type = 'button';
    demoBtn.className = 'btn btn-demo btn-sm';
    demoBtn.innerHTML = `${ICONS.camera}<span>Testar 2 Portais (Demo Local)</span>`;
    demoBtn.addEventListener('click', () => {
      const unitA = this.units[0]?.id ?? 'sp-norte';
      const unitB = this.units[1]?.id ?? 'rj-sul';
      const urlA = buildPortalUrl(window.location.origin, {
        unit: unitA,
        peer: unitB,
        mode: 'mirror',
        transport: 'local',
      });
      const urlB = buildPortalUrl(window.location.origin, {
        unit: unitB,
        peer: unitA,
        mode: 'mirror',
        transport: 'local',
      });
      window.open(urlB, '_blank', 'noopener');
      window.open(urlA, '_blank', 'noopener');
    });

    toolsWrap.append(copyTelaBtn, demoBtn);
    toolsDetails.append(toolsSummary, toolsWrap);

    shell.append(hero, pairCard, devicesCard, unitsCard, toolsDetails);
    page.appendChild(shell);
    this.host.appendChild(page);

    this.syncUnitDropdowns();
    this.renderUnitsList();
    this.renderDevicesList();
  }

  private syncUnitDropdowns(): void {
    const sel = this.pairUnitSelect;
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = '';
    for (const u of this.units) {
      const opt = document.createElement('option');
      opt.value = u.id;
      opt.textContent = u.location ? `${u.name} (${u.location})` : u.name;
      sel.appendChild(opt);
    }
    if (prev && this.units.some((u) => u.id === prev)) {
      sel.value = prev;
    }
  }

  private renderUnitsList(): void {
    if (!this.unitsContainer) return;
    this.unitsContainer.innerHTML = '';

    for (const u of this.units) {
      const card = document.createElement('div');
      card.className = 'unit-card';
      const main = document.createElement('div');
      main.className = 'unit-card-main';
      main.innerHTML = `<strong>${u.name}</strong><span>${u.location ? `${u.location} · ${u.id}` : u.id}</span>`;
      card.appendChild(main);

      if (this.units.length > 1) {
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'unit-card-delete';
        del.title = `Remover ${u.name}`;
        del.innerHTML = ICONS.trash;
        del.addEventListener('click', async () => {
          const next = this.units.filter((item) => item.id !== u.id);
          const resp = await fetch('/api/admin/units', {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              'X-Admin-Key': this.adminKey,
            },
            body: JSON.stringify({ units: next }),
          });
          if (resp.ok) {
            await this.loadDashboardData();
            this.syncUnitDropdowns();
            this.renderUnitsList();
          }
        });
        card.appendChild(del);
      }

      this.unitsContainer.appendChild(card);
    }
  }

  private renderDevicesList(): void {
    if (!this.devicesContainer) return;
    this.devicesContainer.innerHTML = '';

    if (this.devices.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'launcher-hint';
      empty.textContent =
        'Nenhuma tela pareada ainda. Abra /tela em uma Horion A ou celular e digite o código acima para vincular.';
      this.devicesContainer.appendChild(empty);
      return;
    }

    for (const dev of this.devices) {
      const row = document.createElement('div');
      row.className = 'admin-device-card';

      const head = document.createElement('div');
      head.className = 'admin-device-head';
      head.innerHTML = `
        <div class="admin-device-title">
          <span class="portal-live-dot" data-state="${dev.online ? 'live' : 'waiting'}"></span>
          <strong>${dev.label}</strong>
          <span class="link-card-badge">${dev.online ? 'Online' : 'Offline'}</span>
        </div>
        <code>${dev.deviceId} · v${dev.configVersion}</code>
      `;

      const controls = document.createElement('div');
      controls.className = 'admin-device-controls';

      const unitSel = document.createElement('select');
      for (const u of this.units) {
        const o1 = document.createElement('option');
        o1.value = u.id;
        o1.textContent = u.name;
        unitSel.appendChild(o1);
      }
      unitSel.value = dev.unitId;

      const qualitySel = document.createElement('select');
      qualitySel.innerHTML = `
        <option value="eco">Eco (480p)</option>
        <option value="balanced">Equilibrado (720p)</option>
        <option value="hd">HD (1080p)</option>
      `;
      qualitySel.value = dev.quality;

      const hoursInput = document.createElement('input');
      hoursInput.type = 'text';
      hoursInput.value = dev.activeHours ?? '';
      hoursInput.placeholder = 'Horário (ex.: 07:00-18:00)';

      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'btn btn-primary btn-sm';
      saveBtn.textContent = 'Aplicar';
      saveBtn.addEventListener('click', async () => {
        saveBtn.textContent = 'Salvando...';
        await fetch('/api/admin/device', {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'X-Admin-Key': this.adminKey,
          },
          body: JSON.stringify({
            deviceId: dev.deviceId,
            unitId: unitSel.value,
            mode: 'grid',
            channel: 'rede-saea',
            rotateSeconds: 0,
            quality: qualitySel.value as QualityPresetId,
            activeHours: hoursInput.value.trim() || undefined,
            pushToTalk: dev.pushToTalk,
          }),
        });
        await this.loadDashboardData();
        this.renderDevicesList();
      });

      const revokeBtn = document.createElement('button');
      revokeBtn.type = 'button';
      revokeBtn.className = 'btn btn-sm btn-danger';
      revokeBtn.textContent = 'Revogar';
      revokeBtn.addEventListener('click', async () => {
        if (!window.confirm(`Revogar e desvincular a tela "${dev.label}"?`)) {
          return;
        }
        await fetch(`/api/admin/device?deviceId=${encodeURIComponent(dev.deviceId)}`, {
          method: 'DELETE',
          headers: { 'X-Admin-Key': this.adminKey },
        });
        await this.loadDashboardData();
        this.renderDevicesList();
      });

      controls.append(
        this.wrap('Unidade', unitSel),
        this.wrap('Qualidade', qualitySel),
        this.wrap('Horário ativo', hoursInput),
        saveBtn,
        revokeBtn,
      );

      row.append(head, controls);
      this.devicesContainer.appendChild(row);
    }
  }

  private wrap(labelText: string, control: HTMLElement): HTMLElement {
    const field = document.createElement('div');
    field.className = 'field';
    const label = document.createElement('label');
    label.textContent = labelText;
    field.append(label, control);
    return field;
  }
}
