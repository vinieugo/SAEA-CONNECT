import { sanitizeSlug, type SchoolUnit } from '../config/channels';
import { DEFAULT_TRAFFIC_SETTINGS } from '../config/presets';
import {
  calculateTrafficEstimate,
  parseHoursFromRange,
  type TrafficSimulationInput,
} from '../config/traffic-estimator';
import { buildPortalUrl } from '../config/url-params';
import type {
  AmbientProfileMode,
  DailyTrafficMetrics,
  GridResolutionMode,
  MicPolicyMode,
  QualityPresetId,
  TrafficSettings,
} from '../types/portal';
import { ICONS, renderBrandLockup } from './icons';
import { escapeHtml } from './html-escape';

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

type AdminTabId = 'overview' | 'screens' | 'settings' | 'units' | 'tools';

interface NavTabMeta {
  id: AdminTabId;
  label: string;
  shortLabel: string;
  title: string;
  subtitle: string;
  icon: string;
}

const ADMIN_TABS: NavTabMeta[] = [
  {
    id: 'overview',
    label: 'Visão Geral',
    shortLabel: 'Visão',
    title: 'Visão Geral & Consumo por Hora',
    subtitle: 'Monitoramento em tempo real da rede de telas e tráfego horário (Brasília).',
    icon: ICONS.barChart,
  },
  {
    id: 'screens',
    label: 'Telas & Pareamento',
    shortLabel: 'Telas',
    title: 'Telas & Pareamento',
    subtitle: 'Vincule novas telas (/tela) e gerencie unidade, qualidade e horário de operação.',
    icon: ICONS.monitor,
  },
  {
    id: 'settings',
    label: 'Configurações Globais',
    shortLabel: 'Global',
    title: 'Configurações Globais da Rede',
    subtitle: 'Política de microfones, recado do mural, qualidade de vídeo, horário padrão e custos.',
    icon: ICONS.sliders,
  },
  {
    id: 'units',
    label: 'Unidades Escolares',
    shortLabel: 'Unidades',
    title: 'Unidades Escolares',
    subtitle: 'Catálogo global de escolas armazenado no Cloudflare KV.',
    icon: ICONS.building,
  },
  {
    id: 'tools',
    label: 'Ferramentas',
    shortLabel: 'Mais',
    title: 'Ferramentas de Implantação',
    subtitle: 'URL fixa para Windows Kiosk, futuro APK Android e simulação local.',
    icon: ICONS.launch,
  },
];

const LEGACY_ADMIN_SESSION_KEY = 'saea-admin-session-key';

function getSaoPauloDateOffset(daysDelta = 0): string {
  const target = new Date(Date.now() + daysDelta * 86_400_000);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(target);
  const map = new Map<string, string>();
  for (const p of parts) {
    map.set(p.type, p.value);
  }
  return `${map.get('year') ?? '2026'}-${map.get('month') ?? '01'}-${map.get('day') ?? '01'}`;
}

function formatBytesHuman(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 MB';
  }
  const gb = bytes / 1_000_000_000;
  if (gb >= 1) {
    return `${gb.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} GB`;
  }
  const mb = bytes / 1_000_000;
  if (mb >= 1) {
    return `${mb.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB`;
  }
  const kb = bytes / 1_000;
  return `${Math.round(kb)} KB`;
}

function emptyMetricsForDate(date: string): DailyTrafficMetrics {
  return {
    date,
    updatedAt: 0,
    hours: Array.from({ length: 24 }, (_, hour) => ({
      hour,
      rxBytes: 0,
      txBytes: 0,
      activeSeconds: 0,
      deviceIds: [],
    })),
  };
}

export class AdminView {
  private readonly host: HTMLElement;
  private adminConfigured = true;
  private units: SchoolUnit[] = [];
  private devices: AdminDeviceSummary[] = [];
  private traffic: TrafficSettings = { ...DEFAULT_TRAFFIC_SETTINGS };
  private draftTraffic: TrafficSettings = { ...DEFAULT_TRAFFIC_SETTINGS };
  private metrics: DailyTrafficMetrics = emptyMetricsForDate(getSaoPauloDateOffset(0));
  private selectedMetricsDate = getSaoPauloDateOffset(0);
  private metricsViewMode: 'rx' | 'rx_tx' = 'rx';
  private sim: TrafficSimulationInput = {
    screens: 10,
    hoursPerDay: 11,
    daysPerMonth: 22,
    activePct: 30,
  };
  private activeTab: AdminTabId = 'overview';
  private trafficInitialized = false;
  private lastSyncedAt = 0;
  private refreshTimer: number | null = null;
  private pendingPairCode: string | null = null;
  private pendingPairConfirm: string | null = null;
  private qrPairBanner: { ok: boolean; text: string } | null = null;

  private contentEl: HTMLElement | null = null;
  private topbarTitleEl: HTMLElement | null = null;
  private topbarSubEl: HTMLElement | null = null;
  private topbarStatusEl: HTMLElement | null = null;
  private topbarSyncEl: HTMLElement | null = null;
  private navButtons = new Map<AdminTabId, HTMLButtonElement>();
  private navBadges = new Map<AdminTabId, HTMLElement>();

  constructor(host: HTMLElement) {
    this.host = host;
  }

  async mount(): Promise<void> {
    try {
      const params = new URLSearchParams(window.location.search);
      const qrCode = (params.get('pair')?.trim().toUpperCase() ?? '')
        .replace(/[^A-Z0-9-]/g, '')
        .slice(0, 10);
      if (qrCode) {
        this.pendingPairCode = qrCode;
        window.history.replaceState(null, '', '/');
      }
    } catch {
      // Ignore history/URL restriction
    }

    // Remove qualquer senha antiga que tenha ficado salva em storage no navegador
    try {
      window.localStorage.removeItem(LEGACY_ADMIN_SESSION_KEY);
      window.sessionStorage.removeItem(LEGACY_ADMIN_SESSION_KEY);
    } catch {
      // Ignore
    }

    try {
      const sessionResp = await fetch('/api/admin/session', {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (sessionResp.ok) {
        const sessionData = (await sessionResp.json()) as {
          authenticated?: boolean;
          configured?: boolean;
        };
        this.adminConfigured = sessionData.configured !== false;
        if (sessionData.authenticated) {
          const ok = await this.loadDashboardData();
          if (ok) {
            this.preparePendingQrConfirmation();
            this.renderConsole();
            this.startAutoRefresh();
            return;
          }
        }
      }
    } catch {
      // Fallback to login screen
    }

    this.renderLogin(
      this.adminConfigured
        ? ''
        : 'PORTAL_ADMIN_KEY não está configurada no servidor. Configure antes de acessar.',
    );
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
      void this.refreshAll(true);
    }, 30_000);
  }

  private async refreshAll(isBackground = false): Promise<void> {
    const ok = await this.loadDashboardData();
    if (!ok) {
      return;
    }
    const today = getSaoPauloDateOffset(0);
    if (this.selectedMetricsDate !== today) {
      await this.loadMetricsForDate(this.selectedMetricsDate);
    }
    this.updateChromeMeta();

    if (isBackground && this.contentEl) {
      const activeTag = document.activeElement?.tagName;
      const isEditingControl =
        activeTag === 'INPUT' || activeTag === 'SELECT' || activeTag === 'TEXTAREA';
      if (isEditingControl) {
        return;
      }
      if (this.activeTab === 'overview' || this.activeTab === 'screens') {
        this.renderActiveSection();
      }
    } else {
      this.renderActiveSection();
    }
  }

  private handleSessionExpired(): void {
    this.destroy();
    this.renderLogin('Sessão administrativa expirada. Faça login novamente.');
  }

  private async loadDashboardData(): Promise<boolean> {
    try {
      const resp = await fetch('/api/admin/devices', {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (resp.status === 401) {
        return false;
      }
      if (!resp.ok) {
        return false;
      }
      const data = (await resp.json()) as {
        devices?: AdminDeviceSummary[];
        units?: SchoolUnit[];
        traffic?: TrafficSettings;
        metrics?: DailyTrafficMetrics;
      };
      this.devices = Array.isArray(data.devices) ? data.devices : [];
      this.units = Array.isArray(data.units) ? data.units : [];
      if (data.traffic) {
        this.traffic = { ...DEFAULT_TRAFFIC_SETTINGS, ...data.traffic };
      }
      if (data.metrics && this.selectedMetricsDate === data.metrics.date) {
        this.metrics = data.metrics;
      }
      if (!this.trafficInitialized) {
        this.draftTraffic = { ...this.traffic };
        const activeCount = this.devices.filter((d) => !d.revoked).length;
        this.sim.screens = Math.max(2, activeCount > 0 ? activeCount : 10);
        const parsedHours = parseHoursFromRange(this.traffic.defaultActiveHours);
        if (parsedHours !== null) {
          this.sim.hoursPerDay = parsedHours;
        }
        this.trafficInitialized = true;
      }
      this.lastSyncedAt = Date.now();
      return true;
    } catch {
      return false;
    }
  }

  private async loadMetricsForDate(date: string): Promise<void> {
    try {
      const resp = await fetch(`/api/admin/metrics?date=${encodeURIComponent(date)}`, {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (resp.status === 401) {
        this.handleSessionExpired();
        return;
      }
      if (!resp.ok) {
        return;
      }
      const data = (await resp.json()) as { metrics?: DailyTrafficMetrics };
      if (data.metrics) {
        this.metrics = data.metrics;
      }
    } catch {
      // Ignore transient network errors
    }
  }

  private renderLogin(errorMsg = ''): void {
    this.host.innerHTML = '';

    const page = document.createElement('main');
    page.className = 'pairing-page';

    const form = document.createElement('form');
    form.className = 'portal-modal-card';
    const safePairCode = this.pendingPairCode ? escapeHtml(this.pendingPairCode) : '';
    const loginDescription = this.pendingPairCode
      ? `Código <strong>${safePairCode}</strong> detectado via QR Code. Informe a senha de administrador para revisar e vincular a tela.`
      : 'Informe sua senha de administrador para parear telas, acompanhar o tráfego por hora e gerenciar unidades.';
    form.innerHTML = `${renderBrandLockup({ variant: 'hero', subtitle: 'Console Administrativo' })}<p>${loginDescription}</p>`;

    const input = document.createElement('input');
    input.type = 'password';
    input.className = 'portal-auth-input';
    input.placeholder = 'Senha de administrador';
    input.autocomplete = 'current-password';

    const err = document.createElement('div');
    err.className = 'portal-auth-error';
    err.textContent = errorMsg;

    const btn = document.createElement('button');
    btn.type = 'submit';
    btn.className = 'btn btn-primary';
    btn.style.width = '100%';
    btn.textContent = 'Entrar no Console';

    form.append(input, err, btn);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const key = input.value.trim();
      if (!key) {
        err.textContent = 'Digite a senha de administrador.';
        return;
      }
      btn.disabled = true;
      err.textContent = '';
      try {
        const loginResp = await fetch('/api/admin/login', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: key }),
        });
        const loginData = (await loginResp.json().catch(() => ({}))) as {
          ok?: boolean;
          message?: string;
        };
        if (!loginResp.ok || !loginData.ok) {
          err.textContent = loginData.message || 'Senha de administrador inválida.';
          return;
        }
        input.value = '';
        const ok = await this.loadDashboardData();
        if (!ok) {
          err.textContent = 'Não foi possível carregar os dados do console.';
          return;
        }
        this.preparePendingQrConfirmation();
        this.renderConsole();
        this.startAutoRefresh();
      } catch {
        err.textContent = 'Erro de conexão ao autenticar com o servidor.';
      } finally {
        btn.disabled = false;
      }
    });

    page.appendChild(form);
    this.host.appendChild(page);
    window.setTimeout(() => input.focus(), 50);
  }

  private renderConsole(): void {
    this.host.innerHTML = '';
    this.navButtons.clear();
    this.navBadges.clear();

    const shell = document.createElement('div');
    shell.className = 'admin-console';

    // Sidebar fixa
    const sidebar = document.createElement('aside');
    sidebar.className = 'admin-sidebar';

    const brand = document.createElement('div');
    brand.className = 'admin-sidebar-brand';

    const brandInfo = document.createElement('div');
    brandInfo.className = 'admin-sidebar-brand-info';
    brandInfo.innerHTML = renderBrandLockup({
      variant: 'sidebar',
      subtitle: 'Console Administrativo',
    });

    const mobileHeaderActions = document.createElement('div');
    mobileHeaderActions.className = 'admin-mobile-header-actions';

    const mobileRefreshBtn = document.createElement('button');
    mobileRefreshBtn.type = 'button';
    mobileRefreshBtn.className = 'btn btn-sm admin-mobile-icon-btn';
    mobileRefreshBtn.title = 'Atualizar dados';
    mobileRefreshBtn.setAttribute('aria-label', 'Atualizar dados');
    mobileRefreshBtn.innerHTML = ICONS.refresh;
    mobileRefreshBtn.addEventListener('click', () => {
      void this.refreshAll(false);
    });

    const mobileLogoutBtn = document.createElement('button');
    mobileLogoutBtn.type = 'button';
    mobileLogoutBtn.className = 'btn btn-sm admin-mobile-icon-btn';
    mobileLogoutBtn.title = 'Sair do console';
    mobileLogoutBtn.setAttribute('aria-label', 'Sair do console');
    mobileLogoutBtn.innerHTML = ICONS.lock;
    mobileLogoutBtn.addEventListener('click', () => this.logout());

    mobileHeaderActions.append(mobileRefreshBtn, mobileLogoutBtn);
    brand.append(brandInfo, mobileHeaderActions);

    const nav = document.createElement('nav');
    nav.className = 'admin-nav';
    nav.setAttribute('aria-label', 'Navegação administrativa');

    for (const tab of ADMIN_TABS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'admin-nav-btn';
      btn.dataset.tab = tab.id;

      const left = document.createElement('span');
      left.className = 'admin-nav-label';
      left.innerHTML = `${tab.icon}<span class="admin-nav-text-desktop">${tab.label}</span><span class="admin-nav-text-mobile">${tab.shortLabel}</span>`;
      btn.appendChild(left);

      if (tab.id === 'screens' || tab.id === 'units') {
        const badge = document.createElement('span');
        badge.className = 'admin-nav-badge';
        btn.appendChild(badge);
        this.navBadges.set(tab.id, badge);
      }

      btn.addEventListener('click', () => {
        if (this.activeTab === tab.id) {
          return;
        }
        this.activeTab = tab.id;
        this.updateChromeMeta();
        this.renderActiveSection();
      });

      nav.appendChild(btn);
      this.navButtons.set(tab.id, btn);
    }

    const sidebarFooter = document.createElement('div');
    sidebarFooter.className = 'admin-sidebar-footer';

    const screenLink = document.createElement('a');
    screenLink.className = 'btn btn-sm';
    screenLink.href = '/tela';
    screenLink.target = '_blank';
    screenLink.rel = 'noopener noreferrer';
    screenLink.innerHTML = `${ICONS.launch}<span>Abrir /tela</span>`;

    const logoutBtn = document.createElement('button');
    logoutBtn.type = 'button';
    logoutBtn.className = 'btn btn-sm';
    logoutBtn.innerHTML = `${ICONS.lock}<span>Sair</span>`;
    logoutBtn.addEventListener('click', () => this.logout());

    sidebarFooter.append(screenLink, logoutBtn);
    sidebar.append(brand, nav, sidebarFooter);

    // Área principal (Topbar + Workspace)
    const main = document.createElement('div');
    main.className = 'admin-main';

    const topbar = document.createElement('header');
    topbar.className = 'admin-topbar';

    const headingWrap = document.createElement('div');
    headingWrap.className = 'admin-topbar-heading';
    this.topbarTitleEl = document.createElement('h1');
    this.topbarSubEl = document.createElement('p');
    headingWrap.append(this.topbarTitleEl, this.topbarSubEl);

    const metaWrap = document.createElement('div');
    metaWrap.className = 'admin-topbar-meta';

    this.topbarStatusEl = document.createElement('span');
    this.topbarStatusEl.className = 'admin-status-pill';

    this.topbarSyncEl = document.createElement('span');
    this.topbarSyncEl.className = 'admin-sync-time';

    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'btn btn-sm';
    refreshBtn.innerHTML = `${ICONS.refresh}<span>Atualizar</span>`;
    refreshBtn.addEventListener('click', () => {
      void this.refreshAll(false);
    });

    metaWrap.append(this.topbarStatusEl, this.topbarSyncEl, refreshBtn);
    topbar.append(headingWrap, metaWrap);

    this.contentEl = document.createElement('main');
    this.contentEl.className = 'admin-content';

    main.append(topbar, this.contentEl);
    shell.append(sidebar, main);
    this.host.appendChild(shell);

    this.updateChromeMeta();
    this.renderActiveSection();
  }

  private updateChromeMeta(): void {
    const meta = ADMIN_TABS.find((t) => t.id === this.activeTab) ?? ADMIN_TABS[0];
    if (this.topbarTitleEl) {
      this.topbarTitleEl.textContent = meta.title;
    }
    if (this.topbarSubEl) {
      this.topbarSubEl.textContent = meta.subtitle;
    }

    for (const [id, btn] of this.navButtons.entries()) {
      btn.classList.toggle('is-active', id === this.activeTab);
    }

    const activeDevices = this.devices.filter((d) => !d.revoked);
    const onlineCount = activeDevices.filter((d) => d.online).length;

    const screensBadge = this.navBadges.get('screens');
    if (screensBadge) {
      screensBadge.textContent = `${onlineCount}/${activeDevices.length}`;
    }
    const unitsBadge = this.navBadges.get('units');
    if (unitsBadge) {
      unitsBadge.textContent = String(this.units.length);
    }

    if (this.topbarStatusEl) {
      this.topbarStatusEl.innerHTML = `<span class="portal-live-dot" data-state="${onlineCount > 0 ? 'live' : 'waiting'}"></span><span>${onlineCount} de ${activeDevices.length} telas online</span>`;
    }

    if (this.topbarSyncEl && this.lastSyncedAt > 0) {
      const timeStr = new Date(this.lastSyncedAt).toLocaleTimeString('pt-BR', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
      this.topbarSyncEl.textContent = `Atualizado às ${timeStr}`;
    }
  }

  private renderActiveSection(): void {
    if (!this.contentEl) {
      return;
    }
    this.contentEl.innerHTML = '';

    switch (this.activeTab) {
      case 'overview':
        this.contentEl.appendChild(this.renderOverviewSection());
        break;
      case 'screens':
        this.contentEl.appendChild(this.renderScreensSection());
        break;
      case 'settings':
        this.contentEl.appendChild(this.renderGlobalSettingsSection());
        break;
      case 'units':
        this.contentEl.appendChild(this.renderUnitsSection());
        break;
      case 'tools':
        this.contentEl.appendChild(this.renderToolsSection());
        break;
    }
  }

  // ===========================================================================
  // Aba 1: Visão Geral + Dashboard de Tráfego por Hora Real
  // ===========================================================================
  private renderOverviewSection(): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'admin-section-stack';

    const activeDevices = this.devices.filter((d) => !d.revoked);
    const onlineCount = activeDevices.filter((d) => d.online).length;
    const totalRx = this.metrics.hours.reduce((acc, h) => acc + h.rxBytes, 0);
    const totalTx = this.metrics.hours.reduce((acc, h) => acc + h.txBytes, 0);
    const totalActiveSec = this.metrics.hours.reduce((acc, h) => acc + h.activeSeconds, 0);

    let peakBucket = this.metrics.hours[0];
    for (const h of this.metrics.hours) {
      if (h.rxBytes > (peakBucket?.rxBytes ?? 0)) {
        peakBucket = h;
      }
    }

    // Faixa executiva de KPIs
    const kpiStrip = document.createElement('div');
    kpiStrip.className = 'admin-kpi-strip';
    kpiStrip.innerHTML = `
      <div class="admin-kpi-box">
        <span class="traffic-kpi-label">Telas Online Agora</span>
        <strong class="traffic-kpi-value ${onlineCount > 0 ? 'is-emerald' : ''}">${onlineCount} / ${activeDevices.length}</strong>
        <span class="traffic-kpi-sub">${activeDevices.length === 0 ? 'Nenhuma tela vinculada' : 'Monitoramento via heartbeat'}</span>
      </div>
      <div class="admin-kpi-box">
        <span class="traffic-kpi-label">Unidades Escolares</span>
        <strong class="traffic-kpi-value">${this.units.length}</strong>
        <span class="traffic-kpi-sub">Salvas no Cloudflare KV</span>
      </div>
      <div class="admin-kpi-box">
        <span class="traffic-kpi-label">Tráfego em ${escapeHtml(this.metrics.date)}</span>
        <strong class="traffic-kpi-value">${formatBytesHuman(totalRx)}</strong>
        <span class="traffic-kpi-sub">Download faturável · Upload ${formatBytesHuman(totalTx)}</span>
      </div>
      <div class="admin-kpi-box">
        <span class="traffic-kpi-label">Pico Horário do Dia</span>
        <strong class="traffic-kpi-value">${peakBucket && peakBucket.rxBytes > 0 ? `${String(peakBucket.hour).padStart(2, '0')}h · ${formatBytesHuman(peakBucket.rxBytes)}` : '—'}</strong>
        <span class="traffic-kpi-sub">${(totalActiveSec / 3600).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} horas-tela medidas</span>
      </div>
    `;

    // Painel principal: Gráfico de Tráfego por Hora (00h–23h)
    const chartPanel = document.createElement('section');
    chartPanel.className = 'admin-panel';

    const chartHead = document.createElement('div');
    chartHead.className = 'admin-panel-head';
    chartHead.innerHTML = `
      <div>
        <h2>Tráfego Real por Hora (00h–23h · Brasília)</h2>
        <span class="units-panel-sub">Medição agregada por hora enviada pelas telas conectadas (histórico de 14 dias no KV).</span>
      </div>
    `;

    const controls = document.createElement('div');
    controls.className = 'admin-hourly-controls';

    const todayStr = getSaoPauloDateOffset(0);
    const yesterdayStr = getSaoPauloDateOffset(-1);

    const todayBtn = document.createElement('button');
    todayBtn.type = 'button';
    todayBtn.className = `btn btn-sm ${this.selectedMetricsDate === todayStr ? 'btn-primary' : ''}`;
    todayBtn.textContent = 'Hoje';
    todayBtn.addEventListener('click', () => {
      void this.selectMetricsDate(todayStr);
    });

    const yestBtn = document.createElement('button');
    yestBtn.type = 'button';
    yestBtn.className = `btn btn-sm ${this.selectedMetricsDate === yesterdayStr ? 'btn-primary' : ''}`;
    yestBtn.textContent = 'Ontem';
    yestBtn.addEventListener('click', () => {
      void this.selectMetricsDate(yesterdayStr);
    });

    const dateInput = document.createElement('input');
    dateInput.type = 'date';
    dateInput.className = 'admin-date-input';
    dateInput.value = this.selectedMetricsDate;
    dateInput.max = todayStr;
    dateInput.addEventListener('change', () => {
      if (dateInput.value) {
        void this.selectMetricsDate(dateInput.value);
      }
    });

    const modeSelect = document.createElement('select');
    modeSelect.className = 'admin-mode-select';
    modeSelect.innerHTML = `
      <option value="rx">Download (faturado)</option>
      <option value="rx_tx">Download + Upload</option>
    `;
    modeSelect.value = this.metricsViewMode;
    modeSelect.addEventListener('change', () => {
      this.metricsViewMode = modeSelect.value === 'rx_tx' ? 'rx_tx' : 'rx';
      this.renderActiveSection();
    });

    controls.append(todayBtn, yestBtn, dateInput, modeSelect);
    chartHead.appendChild(controls);

    // SVG de 24 colunas
    const chartWrap = document.createElement('div');
    chartWrap.className = 'admin-hourly-chart-wrap';

    const values = this.metrics.hours.map((h) =>
      this.metricsViewMode === 'rx_tx' ? h.rxBytes + h.txBytes : h.rxBytes,
    );
    const maxBytes = Math.max(...values, 10_000_000); // mínimo 10 MB para escala legível
    const peakHourIdx = this.metrics.hours.reduce(
      (best, h, idx) => (h.rxBytes > this.metrics.hours[best].rxBytes ? idx : best),
      0,
    );

    const svgW = 780;
    const svgH = 220;
    const padL = 62;
    const padR = 16;
    const padT = 18;
    const padB = 34;
    const plotW = svgW - padL - padR;
    const plotH = svgH - padT - padB;
    const stepW = plotW / 24;
    const barW = Math.max(12, stepW - 8);

    const yTicks = [0, 0.25, 0.5, 0.75, 1];
    const gridSvg = yTicks
      .map((ratio) => {
        const y = padT + plotH * (1 - ratio);
        const label = formatBytesHuman(maxBytes * ratio);
        return `
          <line x1="${padL}" y1="${y.toFixed(1)}" x2="${svgW - padR}" y2="${y.toFixed(1)}" stroke="rgba(148,163,184,0.16)" stroke-width="1" />
          <text x="${padL - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" fill="#94a3b8" font-size="10">${label}</text>
        `;
      })
      .join('');

    const barsSvg = this.metrics.hours
      .map((bucket, idx) => {
        const x = padL + idx * stepW + (stepW - barW) / 2;
        const rxH = (bucket.rxBytes / maxBytes) * plotH;
        const txH =
          this.metricsViewMode === 'rx_tx' ? (bucket.txBytes / maxBytes) * plotH : 0;
        const totalH = rxH + txH;
        const baseY = padT + plotH;

        const rxY = baseY - rxH;
        const txY = rxY - txH;

        const isPeak = idx === peakHourIdx && bucket.rxBytes > 0;
        const rxFill = isPeak ? '#3b82f6' : '#2563eb';
        const hourLabel = `${String(bucket.hour).padStart(2, '0')}h`;
        const tooltip = `${String(bucket.hour).padStart(2, '0')}:00–${String(bucket.hour).padStart(2, '0')}:59 · Download: ${formatBytesHuman(bucket.rxBytes)} · Upload: ${formatBytesHuman(bucket.txBytes)} · ${bucket.deviceIds.length} tela(s)`;

        const showTickLabel = idx % 2 === 0;
        const labelEl = showTickLabel
          ? `<text x="${(x + barW / 2).toFixed(1)}" y="${(baseY + 16).toFixed(1)}" text-anchor="middle" fill="#94a3b8" font-size="10">${hourLabel}</text>`
          : '';

        if (totalH <= 0.5) {
          return `
            <g>
              <title>${tooltip}</title>
              <rect x="${x.toFixed(1)}" y="${(baseY - 2).toFixed(1)}" width="${barW.toFixed(1)}" height="2" rx="1" fill="rgba(148,163,184,0.22)" />
              ${labelEl}
            </g>
          `;
        }

        const rxRect = `<rect x="${x.toFixed(1)}" y="${rxY.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(2, rxH).toFixed(1)}" rx="3" fill="${rxFill}" />`;
        const txRect =
          txH > 0.5
            ? `<rect x="${x.toFixed(1)}" y="${txY.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1.5, txH).toFixed(1)}" rx="2" fill="#10b981" />`
            : '';

        return `
          <g>
            <title>${tooltip}</title>
            ${rxRect}
            ${txRect}
            ${labelEl}
          </g>
        `;
      })
      .join('');

    chartWrap.innerHTML = `
      <svg viewBox="0 0 ${svgW} ${svgH}" class="admin-hourly-svg" role="img" aria-label="Gráfico de tráfego por hora">
        ${gridSvg}
        ${barsSvg}
      </svg>
    `;

    // Resumo diário consolidado
    const totalGbRx = totalRx / 1_000_000_000;
    const estLkDayUsd = totalGbRx * 0.12;
    const estCfDayUsd = totalGbRx * 0.05;
    const nfUsd = new Intl.NumberFormat('pt-BR', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });

    const summary = document.createElement('div');
    summary.className = 'admin-hourly-summary';
    summary.innerHTML = `
      <div><span>Download acumulado:</span> <strong>${formatBytesHuman(totalRx)}</strong></div>
      <div><span>Upload acumulado:</span> <strong>${formatBytesHuman(totalTx)}</strong></div>
      <div><span>Custo variável (LiveKit US$ 0,12/GB):</span> <strong>US$ ${nfUsd.format(estLkDayUsd)}</strong></div>
      <div><span>Alternativa Cloudflare (US$ 0,05/GB):</span> <strong class="is-emerald">US$ ${nfUsd.format(estCfDayUsd)}</strong></div>
    `;

    chartPanel.append(chartHead, chartWrap, summary);

    if (totalRx === 0 && totalTx === 0) {
      const emptyNote = document.createElement('p');
      emptyNote.className = 'traffic-internal-note';
      emptyNote.textContent =
        'Nenhum tráfego registrado nesta data ainda. Telas pareadas em /tela enviam telemetria real automaticamente após o 1º minuto de transmissão e depois a cada 15 minutos.';
      chartPanel.appendChild(emptyNote);
    }

    // Painel secundário: Resumo rápido das telas
    const quickPanel = document.createElement('section');
    quickPanel.className = 'admin-panel';
    const quickHead = document.createElement('div');
    quickHead.className = 'admin-panel-head';
    quickHead.innerHTML = `<div><h2>Status das Unidades & Telas</h2><span class="units-panel-sub">Visão rápida das telas cadastradas na rede.</span></div>`;
    const goScreensBtn = document.createElement('button');
    goScreensBtn.type = 'button';
    goScreensBtn.className = 'btn btn-sm';
    goScreensBtn.textContent = 'Gerenciar telas e pareamento →';
    goScreensBtn.addEventListener('click', () => {
      this.activeTab = 'screens';
      this.updateChromeMeta();
      this.renderActiveSection();
    });
    quickHead.appendChild(goScreensBtn);
    quickPanel.appendChild(quickHead);

    if (activeDevices.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'launcher-hint';
      empty.textContent =
        'Nenhuma tela pareada ainda. Acesse a aba "Telas & Pareamento" para vincular sua primeira Horion A.';
      quickPanel.appendChild(empty);
    } else {
      const table = document.createElement('div');
      table.className = 'admin-quick-table';
      for (const dev of activeDevices) {
        const row = document.createElement('div');
        row.className = 'admin-quick-row';
        row.innerHTML = `
          <div class="admin-device-title">
            <span class="portal-live-dot" data-state="${dev.online ? 'live' : 'waiting'}"></span>
            <strong>${escapeHtml(dev.label)}</strong>
            <span class="link-card-badge">${dev.online ? 'Online' : 'Offline'}</span>
          </div>
          <span class="admin-quick-meta">${escapeHtml(dev.unitName)}</span>
          <span class="admin-quick-meta">${escapeHtml(dev.activeHours || '24h')}</span>
          <code>${escapeHtml(dev.deviceId)}</code>
        `;
        table.appendChild(row);
      }
      quickPanel.appendChild(table);
    }

    wrap.append(kpiStrip, chartPanel, quickPanel);
    return wrap;
  }

  private renderGlobalSettingsSection(): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'admin-section-stack';
    wrap.append(
      this.buildMicPolicyPanel(),
      this.buildDailyNoticePanel(),
      this.renderTrafficSection(),
    );
    return wrap;
  }

  private buildDailyNoticePanel(): HTMLElement {
    const noticePanel = document.createElement('section');
    noticePanel.className = 'admin-panel';
    const noticeHead = document.createElement('div');
    noticeHead.className = 'admin-panel-head';
    noticeHead.innerHTML = `<div><h2>Recado do Dia no Mural</h2><span class="units-panel-sub">Exibido no card institucional do mural quando houver número ímpar de unidades conectadas.</span></div>`;

    const noticeForm = document.createElement('form');
    noticeForm.className = 'admin-notice-form';

    const noticeInput = document.createElement('input');
    noticeInput.type = 'text';
    noticeInput.maxLength = 140;
    noticeInput.placeholder = 'Ex.: Feira de Ciências neste sábado às 09h — Unidade BH Centro';
    noticeInput.value = this.traffic.dailyNotice ?? '';

    const noticeSaveBtn = document.createElement('button');
    noticeSaveBtn.type = 'submit';
    noticeSaveBtn.className = 'btn btn-primary btn-sm';
    noticeSaveBtn.textContent = 'Publicar no Mural';

    const noticeClearBtn = document.createElement('button');
    noticeClearBtn.type = 'button';
    noticeClearBtn.className = 'btn btn-sm';
    noticeClearBtn.textContent = 'Limpar';

    const noticeFeedback = document.createElement('div');
    noticeFeedback.className = 'admin-feedback';

    const submitNotice = async (nextNotice: string) => {
      noticeFeedback.className = 'admin-feedback';
      noticeFeedback.textContent = 'Publicando recado...';
      noticeSaveBtn.disabled = true;
      noticeClearBtn.disabled = true;
      try {
        const resp = await fetch('/api/admin/traffic', {
          method: 'PUT',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ dailyNotice: nextNotice }),
        });
        if (resp.status === 401) {
          this.handleSessionExpired();
          return;
        }
        const data = (await resp.json()) as {
          ok?: boolean;
          traffic?: TrafficSettings;
          message?: string;
        };
        if (!resp.ok || !data.ok || !data.traffic) {
          noticeFeedback.className = 'admin-feedback is-error';
          noticeFeedback.textContent = data.message || 'Falha ao publicar recado.';
          return;
        }
        this.traffic = data.traffic;
        this.draftTraffic = { ...this.draftTraffic, dailyNotice: data.traffic.dailyNotice };
        noticeInput.value = data.traffic.dailyNotice ?? '';
        noticeFeedback.className = 'admin-feedback is-ok';
        noticeFeedback.textContent = nextNotice
          ? 'Recado publicado! As telas atualizam em até 45s.'
          : 'Recado removido do mural.';
      } catch {
        noticeFeedback.className = 'admin-feedback is-error';
        noticeFeedback.textContent = 'Erro de conexão ao salvar recado.';
      } finally {
        noticeSaveBtn.disabled = false;
        noticeClearBtn.disabled = false;
      }
    };

    noticeForm.addEventListener('submit', (event) => {
      event.preventDefault();
      void submitNotice(noticeInput.value.trim());
    });
    noticeClearBtn.addEventListener('click', () => {
      noticeInput.value = '';
      void submitNotice('');
    });

    const noticeActions = document.createElement('div');
    noticeActions.className = 'admin-device-actions';
    noticeActions.append(noticeSaveBtn, noticeClearBtn);
    noticeForm.append(noticeInput, noticeActions);
    noticePanel.append(noticeHead, noticeForm, noticeFeedback);
    return noticePanel;
  }

  private buildMicPolicyPanel(): HTMLElement {
    const micPanel = document.createElement('section');
    micPanel.className = 'admin-panel';
    const micHead = document.createElement('div');
    micHead.className = 'admin-panel-head';
    micHead.innerHTML = `<div><h2>Controle Global de Microfones</h2><span class="units-panel-sub">Habilite e trave todos os microfones abertos, bloqueie todos fechados ou deixe livre para controle local em cada tela.</span></div>`;

    const micGrid = document.createElement('div');
    micGrid.className = 'admin-mic-policy-grid';

    const micFeedback = document.createElement('div');
    micFeedback.className = 'admin-feedback';

    const micOptions: Array<{
      mode: MicPolicyMode;
      title: string;
      desc: string;
      toneClass: string;
    }> = [
      {
        mode: 'user',
        title: 'Livre na tela',
        desc: 'Cada unidade liga/desliga o próprio microfone',
        toneClass: '',
      },
      {
        mode: 'locked_open',
        title: 'Todos abertos (Travado)',
        desc: 'Liga o áudio em todas as telas e impede silenciar',
        toneClass: 'is-open',
      },
      {
        mode: 'locked_closed',
        title: 'Todos fechados (Travado)',
        desc: 'Desliga e bloqueia o microfone em todas as telas',
        toneClass: 'is-closed',
      },
    ];

    const micBtns = new Map<MicPolicyMode, HTMLButtonElement>();
    const currentMicPolicy: MicPolicyMode = this.traffic.micPolicy ?? 'user';

    const syncMicButtons = (activeMode: MicPolicyMode) => {
      for (const [mode, btn] of micBtns.entries()) {
        btn.classList.toggle('is-active', mode === activeMode);
      }
    };

    for (const item of micOptions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `admin-mic-policy-btn ${item.toneClass}`.trim();
      if (item.mode === currentMicPolicy) {
        btn.classList.add('is-active');
      }
      btn.innerHTML = `<strong>${item.title}</strong><span>${item.desc}</span>`;
      btn.addEventListener('click', async () => {
        for (const b of micBtns.values()) {
          b.disabled = true;
        }
        micFeedback.className = 'admin-feedback';
        micFeedback.textContent = 'Aplicando política global de microfone...';
        try {
          const resp = await fetch('/api/admin/traffic', {
            method: 'PUT',
            credentials: 'same-origin',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ micPolicy: item.mode }),
          });
          if (resp.status === 401) {
            this.handleSessionExpired();
            return;
          }
          const data = (await resp.json()) as {
            ok?: boolean;
            traffic?: TrafficSettings;
            message?: string;
          };
          if (!resp.ok || !data.ok || !data.traffic) {
            micFeedback.className = 'admin-feedback is-error';
            micFeedback.textContent =
              data.message || 'Falha ao atualizar política de microfones.';
            return;
          }
          this.traffic = data.traffic;
          this.draftTraffic = { ...this.draftTraffic, micPolicy: data.traffic.micPolicy };
          syncMicButtons(data.traffic.micPolicy ?? item.mode);
          micFeedback.className = 'admin-feedback is-ok';
          micFeedback.textContent =
            'Política aplicada! As telas atualizam automaticamente sem reiniciar o vídeo.';
        } catch {
          micFeedback.className = 'admin-feedback is-error';
          micFeedback.textContent = 'Erro de conexão ao salvar política de microfones.';
        } finally {
          for (const b of micBtns.values()) {
            b.disabled = false;
          }
        }
      });
      micBtns.set(item.mode, btn);
      micGrid.appendChild(btn);
    }

    micPanel.append(micHead, micGrid, micFeedback);
    return micPanel;
  }

  private async selectMetricsDate(date: string): Promise<void> {
    this.selectedMetricsDate = date;
    await this.loadMetricsForDate(date);
    this.renderActiveSection();
  }

  // ===========================================================================
  // Aba 2: Telas & Pareamento
  // ===========================================================================
  private preparePendingQrConfirmation(): void {
    if (!this.pendingPairCode) {
      return;
    }
    this.pendingPairConfirm = this.pendingPairCode;
    this.pendingPairCode = null;
    this.activeTab = 'screens';
  }

  private async confirmPendingQrPair(code: string): Promise<void> {
    this.pendingPairConfirm = null;
    this.qrPairBanner = {
      ok: true,
      text: `Vinculando código ${code} como unidade de teste...`,
    };
    this.renderActiveSection();

    try {
      const resp = await fetch('/api/admin/pair-approve', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          code,
          autoTestUnit: true,
          mode: 'grid',
          channel: 'rede-saea',
          rotateSeconds: 0,
          quality: 'balanced',
        }),
      });
      if (resp.status === 401) {
        this.handleSessionExpired();
        return;
      }
      const data = (await resp.json()) as {
        ok?: boolean;
        unitId?: string;
        unitName?: string;
        message?: string;
      };

      if (!resp.ok || !data.ok) {
        this.qrPairBanner = {
          ok: false,
          text: data.message || `Não foi possível vincular o código ${code}.`,
        };
        this.renderActiveSection();
        return;
      }

      this.qrPairBanner = {
        ok: true,
        text: `Tela vinculada como "${data.unitName ?? data.unitId}" (${code})!`,
      };
      await this.loadDashboardData();
      this.updateChromeMeta();
      this.renderActiveSection();
    } catch {
      this.qrPairBanner = {
        ok: false,
        text: `Erro de rede ao vincular o código ${code}.`,
      };
      this.renderActiveSection();
    }
  }

  private renderScreensSection(): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'admin-section-stack';
    wrap.id = 'admin-screens-panel';

    if (this.pendingPairConfirm) {
      const code = this.pendingPairConfirm;
      const confirmBanner = document.createElement('div');
      confirmBanner.className = 'admin-qr-banner is-confirm';

      const msgEl = document.createElement('span');
      const strongCode = document.createElement('strong');
      strongCode.textContent = code;
      msgEl.append(
        'Confirmar vínculo da tela com código ',
        strongCode,
        ' (criará nova unidade de teste)?',
      );

      const actionsEl = document.createElement('div');
      actionsEl.className = 'admin-qr-confirm-actions';

      const approveQrBtn = document.createElement('button');
      approveQrBtn.type = 'button';
      approveQrBtn.className = 'btn btn-primary btn-sm';
      approveQrBtn.textContent = 'Confirmar e Vincular';
      approveQrBtn.addEventListener('click', () => {
        void this.confirmPendingQrPair(code);
      });

      const cancelQrBtn = document.createElement('button');
      cancelQrBtn.type = 'button';
      cancelQrBtn.className = 'btn btn-sm';
      cancelQrBtn.textContent = 'Cancelar';
      cancelQrBtn.addEventListener('click', () => {
        this.pendingPairConfirm = null;
        confirmBanner.remove();
      });

      actionsEl.append(approveQrBtn, cancelQrBtn);
      confirmBanner.append(msgEl, actionsEl);
      wrap.appendChild(confirmBanner);
    }

    if (this.qrPairBanner) {
      const banner = document.createElement('div');
      banner.className = `admin-qr-banner ${this.qrPairBanner.ok ? 'is-ok' : 'is-error'}`;
      const msgEl = document.createElement('span');
      msgEl.textContent = this.qrPairBanner.text;
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'btn btn-sm';
      closeBtn.innerHTML = ICONS.close;
      closeBtn.title = 'Fechar aviso';
      closeBtn.setAttribute('aria-label', 'Fechar aviso');
      closeBtn.addEventListener('click', () => {
        this.qrPairBanner = null;
        banner.remove();
      });
      banner.append(msgEl, closeBtn);
      wrap.appendChild(banner);
    }

    // Card 1: Parear nova tela
    const pairCard = document.createElement('section');
    pairCard.className = 'admin-panel';

    const pairTitle = document.createElement('div');
    pairTitle.className = 'admin-panel-head';
    pairTitle.innerHTML = `<div><h2>Vincular Nova Tela</h2><span class="units-panel-sub">Digite o código exibido em /tela para conectar o dispositivo à rede SAEA.</span></div>`;

    const pairForm = document.createElement('form');
    pairForm.className = 'admin-pair-form';

    const codeInput = document.createElement('input');
    codeInput.type = 'text';
    codeInput.placeholder = 'Código (ex.: K7M-49P)';
    codeInput.maxLength = 7;
    codeInput.autocapitalize = 'characters';
    codeInput.spellcheck = false;
    codeInput.style.textTransform = 'uppercase';
    codeInput.style.fontFamily = 'var(--font-mono)';

    const labelInput = document.createElement('input');
    labelInput.type = 'text';
    labelInput.placeholder = 'Nome da tela (ex.: Pátio Principal)';

    const unitSelect = document.createElement('select');
    for (const u of this.units) {
      const opt = document.createElement('option');
      opt.value = u.id;
      opt.textContent = u.location ? `${u.name} (${u.location})` : u.name;
      unitSelect.appendChild(opt);
    }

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
      this.wrap('Unidade escolar', unitSelect),
      this.wrap('Horário ativo (opcional)', pairHoursInput),
      approveBtn,
    );

    pairForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      pairFeedback.textContent = '';

      const resp = await fetch('/api/admin/pair-approve', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          code: codeInput.value.trim(),
          label: labelInput.value.trim(),
          unitId: unitSelect.value,
          mode: 'grid',
          channel: 'rede-saea',
          rotateSeconds: 0,
          quality: 'balanced',
          activeHours: pairHoursInput.value.trim() || undefined,
        }),
      });
      if (resp.status === 401) {
        this.handleSessionExpired();
        return;
      }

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
      this.updateChromeMeta();
      this.renderActiveSection();
    });

    pairCard.append(pairTitle, pairForm, pairFeedback);

    // Card 2: Lista de telas conectadas
    const devicesCard = document.createElement('section');
    devicesCard.className = 'admin-panel';

    const devicesHead = document.createElement('div');
    devicesHead.className = 'admin-panel-head';
    devicesHead.innerHTML = `<div><h2>Telas Conectadas</h2><span class="units-panel-sub">Todas as telas online entram automaticamente no mural único. Alterações propagam em até 45s.</span></div>`;

    const devicesList = document.createElement('div');
    devicesList.className = 'admin-devices-list';

    if (this.devices.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'launcher-hint';
      empty.textContent =
        'Nenhuma tela pareada ainda. Abra /tela em uma Horion A ou celular e informe o código acima.';
      devicesList.appendChild(empty);
    } else {
      for (const dev of this.devices) {
        const row = document.createElement('div');
        row.className = 'admin-device-card';

        const head = document.createElement('div');
        head.className = 'admin-device-head';
        head.innerHTML = `
          <div class="admin-device-title">
            <span class="portal-live-dot" data-state="${dev.online ? 'live' : 'waiting'}"></span>
            <strong>${escapeHtml(dev.label)}</strong>
            <span class="link-card-badge">${dev.online ? 'Online' : 'Offline'}</span>
          </div>
          <code>${escapeHtml(dev.deviceId)} · v${dev.configVersion}</code>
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
          const resp = await fetch('/api/admin/device', {
            method: 'PUT',
            credentials: 'same-origin',
            headers: {
              'Content-Type': 'application/json',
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
          if (resp.status === 401) {
            this.handleSessionExpired();
            return;
          }
          await this.loadDashboardData();
          this.updateChromeMeta();
          this.renderActiveSection();
        });

        const revokeBtn = document.createElement('button');
        revokeBtn.type = 'button';
        revokeBtn.className = 'btn btn-sm btn-danger';
        revokeBtn.textContent = 'Revogar';
        revokeBtn.addEventListener('click', async () => {
          if (!window.confirm(`Revogar e desvincular a tela "${dev.label}"?`)) {
            return;
          }
          const resp = await fetch(`/api/admin/device?deviceId=${encodeURIComponent(dev.deviceId)}`, {
            method: 'DELETE',
            credentials: 'same-origin',
          });
          if (resp.status === 401) {
            this.handleSessionExpired();
            return;
          }
          await this.loadDashboardData();
          this.updateChromeMeta();
          this.renderActiveSection();
        });

        const actionsWrap = document.createElement('div');
        actionsWrap.className = 'admin-device-actions';
        actionsWrap.append(saveBtn, revokeBtn);

        controls.append(
          this.wrap('Unidade', unitSel),
          this.wrap('Qualidade', qualitySel),
          this.wrap('Horário ativo', hoursInput),
          actionsWrap,
        );

        row.append(head, controls);
        devicesList.appendChild(row);
      }
    }

    devicesCard.append(devicesHead, devicesList);
    wrap.append(pairCard, devicesCard);
    return wrap;
  }

  // ===========================================================================
  // Aba 3: Customização de Tráfego & Projeção Mensal
  // ===========================================================================
  private renderTrafficSection(): HTMLElement {
    const panel = document.createElement('section');
    panel.className = 'admin-panel';

    const header = document.createElement('div');
    header.className = 'admin-panel-head';
    header.innerHTML = `<div><h2>Customização de Tráfego</h2><span class="units-panel-sub">Configure apenas parâmetros que influenciam a experiência visual das telas e simule o consumo mensal.</span></div>`;

    const grid = document.createElement('div');
    grid.className = 'admin-traffic-grid';

    const controlsCol = document.createElement('form');
    controlsCol.className = 'admin-traffic-controls';

    const gridResSel = document.createElement('select');
    gridResSel.innerHTML = `
      <option value="180p">Econômica · 180p nos cards (recomendada)</option>
      <option value="360p">Padrão · 360p nos cards</option>
      <option value="720p">Alta definição · 720p nos cards</option>
    `;
    gridResSel.value = this.draftTraffic.gridResolution;

    const expandedSel = document.createElement('select');
    expandedSel.innerHTML = `
      <option value="eco">Eco (480p · 15 fps)</option>
      <option value="balanced">Equilibrado (720p · 30 fps)</option>
      <option value="hd">HD (1080p · 30 fps)</option>
    `;
    expandedSel.value = this.draftTraffic.expandedQuality;

    const presenceWrap = document.createElement('label');
    presenceWrap.className = 'traffic-toggle-row';
    const presenceChk = document.createElement('input');
    presenceChk.type = 'checkbox';
    presenceChk.checked = this.draftTraffic.presenceAdaptive;
    const presenceText = document.createElement('span');
    presenceText.textContent =
      'Economia por presença (reduzir FPS/bitrate quando o corredor estiver vazio)';
    presenceWrap.append(presenceChk, presenceText);

    const ambientSel = document.createElement('select');
    ambientSel.innerHTML = `
      <option value="ultra">Econômico · 2 fps · 100 kbps (recomendado)</option>
      <option value="balanced">Moderado · 5 fps · 250 kbps</option>
      <option value="smooth">Fluido · 10 fps · 450 kbps</option>
    `;
    ambientSel.value = this.draftTraffic.ambientProfile;
    ambientSel.disabled = !this.draftTraffic.presenceAdaptive;

    const hoursInput = document.createElement('input');
    hoursInput.type = 'text';
    hoursInput.placeholder = 'Ex.: 07:00-18:00 (ou vazio para 24h)';
    hoursInput.value = this.draftTraffic.defaultActiveHours;

    const saveBtn = document.createElement('button');
    saveBtn.type = 'submit';
    saveBtn.className = 'btn btn-primary';
    saveBtn.textContent = 'Salvar e aplicar na rede';

    const feedback = document.createElement('div');
    feedback.className = 'admin-feedback';

    const internalNote = document.createElement('p');
    internalNote.className = 'traffic-internal-note';
    internalNote.textContent =
      'Otimizações internas sem impacto ao usuário permanecem sempre ativas: áudio DTX voz (24 kbps), adaptiveStream por janela, pausa em sala vazia e throttling de KV.';

    controlsCol.append(
      this.wrap('Resolução das miniaturas no Mural', gridResSel),
      this.wrap('Qualidade ao tocar para expandir', expandedSel),
      presenceWrap,
      this.wrap('Fluidez no modo ambiente (sem presença)', ambientSel),
      this.wrap('Horário ativo padrão da rede', hoursInput),
      saveBtn,
      feedback,
      internalNote,
    );

    const simCol = document.createElement('div');
    simCol.className = 'admin-traffic-sim';

    const simHeader = document.createElement('div');
    simHeader.className = 'traffic-sim-header';
    simHeader.innerHTML = `<strong>Projeção de consumo em 1 mês</strong><span>Simule quantidade de telas, jornada e fluxo escolar</span>`;

    const simRow = document.createElement('div');
    simRow.className = 'traffic-sim-row';

    const screensInput = document.createElement('input');
    screensInput.type = 'number';
    screensInput.min = '2';
    screensInput.max = '50';
    screensInput.value = String(this.sim.screens);

    const simHoursInput = document.createElement('input');
    simHoursInput.type = 'number';
    simHoursInput.min = '1';
    simHoursInput.max = '24';
    simHoursInput.step = '0.5';
    simHoursInput.value = String(this.sim.hoursPerDay);

    const daysInput = document.createElement('input');
    daysInput.type = 'number';
    daysInput.min = '1';
    daysInput.max = '31';
    daysInput.value = String(this.sim.daysPerMonth);

    const activeInput = document.createElement('input');
    activeInput.type = 'number';
    activeInput.min = '5';
    activeInput.max = '100';
    activeInput.step = '5';
    activeInput.value = String(this.sim.activePct);

    simRow.append(
      this.wrap('Telas simultâneas', screensInput),
      this.wrap('Horas / dia', simHoursInput),
      this.wrap('Dias / mês', daysInput),
      this.wrap('Movimento (%)', activeInput),
    );

    const kpiGrid = document.createElement('div');
    kpiGrid.className = 'traffic-kpi-grid';

    const chartBox = document.createElement('div');
    chartBox.className = 'traffic-chart-box';

    const chartFooter = document.createElement('div');
    chartFooter.className = 'traffic-chart-footer';

    simCol.append(simHeader, simRow, kpiGrid, chartBox, chartFooter);
    grid.append(controlsCol, simCol);
    panel.append(header, grid);

    const refreshProjection = () => {
      ambientSel.disabled = !this.draftTraffic.presenceAdaptive;
      const est = calculateTrafficEstimate(this.draftTraffic, this.sim);
      const nfInt = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
      const nfDec = new Intl.NumberFormat('pt-BR', {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      });

      kpiGrid.innerHTML = `
        <div class="traffic-kpi-card">
          <span class="traffic-kpi-label">Tráfego total / mês</span>
          <strong class="traffic-kpi-value">${nfInt.format(Math.round(est.totalGbMonth))} GB</strong>
          <span class="traffic-kpi-sub">${nfInt.format(Math.round(est.mbPerScreenHour))} MB/h por tela</span>
        </div>
        <div class="traffic-kpi-card">
          <span class="traffic-kpi-label">LiveKit Cloud</span>
          <strong class="traffic-kpi-value">US$ ${nfDec.format(est.livekitUsdMonth)}</strong>
          <span class="traffic-kpi-sub">${est.livekitPlanLabel}</span>
        </div>
        <div class="traffic-kpi-card">
          <span class="traffic-kpi-label">Cloudflare SFU</span>
          <strong class="traffic-kpi-value is-emerald">US$ ${nfDec.format(est.cloudflareUsdMonth)}</strong>
          <span class="traffic-kpi-sub">US$ 0,05 / GB · sem assinatura</span>
        </div>
        <div class="traffic-kpi-card">
          <span class="traffic-kpi-label">Economia vs. 720p</span>
          <strong class="traffic-kpi-value is-emerald">-${est.savingsPct}%</strong>
          <span class="traffic-kpi-sub">-US$ ${nfDec.format(est.savingsUsdMonth)} / mês no LiveKit</span>
        </div>
      `;

      const maxGb = Math.max(est.baselineGbMonth, est.totalGbMonth, 260);
      const barMaxW = 310;
      const barStartX = 165;
      const wCurrent = Math.max(8, (est.totalGbMonth / maxGb) * barMaxW);
      const wBaseline = Math.max(8, (est.baselineGbMonth / maxGb) * barMaxW);
      const ship250X = barStartX + (250 / maxGb) * barMaxW;

      chartBox.innerHTML = `
        <div class="traffic-chart-head">
          <span>Comparativo mensal de banda e custo (GB e US$/mês)</span>
          <span class="traffic-chart-legend">Base: 720p contínuo sem presença</span>
        </div>
        <svg viewBox="0 0 580 148" class="traffic-svg-chart" role="img" aria-label="Gráfico de consumo mensal estimado">
          <line x1="${barStartX}" y1="12" x2="${barStartX}" y2="122" stroke="rgba(148,163,184,0.28)" stroke-width="1" />
          <line x1="${ship250X.toFixed(1)}" y1="12" x2="${ship250X.toFixed(1)}" y2="122" stroke="rgba(245,158,11,0.55)" stroke-width="1" stroke-dasharray="3 3" />
          <text x="${Math.min(ship250X + 4, 490).toFixed(1)}" y="136" fill="#cbd5e1" font-size="9.5" opacity="0.72">Franquia Ship 250 GB</text>

          <text x="6" y="34" fill="#e2e8f0" font-size="11" font-weight="600">Atual · LiveKit Cloud</text>
          <rect x="${barStartX}" y="20" width="${wCurrent.toFixed(1)}" height="20" rx="4" fill="#2563eb" />
          <text x="${(barStartX + wCurrent + 8).toFixed(1)}" y="34" fill="#e2e8f0" font-size="10.5">${nfInt.format(Math.round(est.totalGbMonth))} GB · US$ ${nfDec.format(est.livekitUsdMonth)}</text>

          <text x="6" y="69" fill="#e2e8f0" font-size="11" font-weight="600">Atual · Cloudflare SFU</text>
          <rect x="${barStartX}" y="55" width="${wCurrent.toFixed(1)}" height="20" rx="4" fill="#10b981" />
          <text x="${(barStartX + wCurrent + 8).toFixed(1)}" y="69" fill="#34d399" font-size="10.5">${nfInt.format(Math.round(est.totalGbMonth))} GB · US$ ${nfDec.format(est.cloudflareUsdMonth)}</text>

          <text x="6" y="104" fill="#94a3b8" font-size="11" font-weight="500">Sem otimizações (720p)</text>
          <rect x="${barStartX}" y="90" width="${wBaseline.toFixed(1)}" height="20" rx="4" fill="#64748b" opacity="0.72" />
          <text x="${(barStartX + wBaseline + 8).toFixed(1)}" y="104" fill="#94a3b8" font-size="10.5">${nfInt.format(Math.round(est.baselineGbMonth))} GB · US$ ${nfDec.format(est.baselineLivekitUsdMonth)}</text>
        </svg>
      `;

      const minStatus = est.livekitMinutesWarning
        ? `Excede os 150.000 min inclusos no plano Ship.`
        : `Dentro da franquia de 150.000 min do plano Ship.`;
      chartFooter.textContent = `Tempo total conectado: ${nfInt.format(est.totalMinutesMonth)} min/mês (${nfInt.format(est.totalHoursMonth)} horas-tela). ${minStatus}`;
    };

    const syncDraftAndRefresh = () => {
      this.draftTraffic = {
        ...this.draftTraffic,
        gridResolution: gridResSel.value as GridResolutionMode,
        expandedQuality: expandedSel.value as QualityPresetId,
        presenceAdaptive: presenceChk.checked,
        ambientProfile: ambientSel.value as AmbientProfileMode,
        defaultActiveHours: hoursInput.value.trim(),
      };
      refreshProjection();
    };

    gridResSel.addEventListener('change', syncDraftAndRefresh);
    expandedSel.addEventListener('change', syncDraftAndRefresh);
    presenceChk.addEventListener('change', syncDraftAndRefresh);
    ambientSel.addEventListener('change', syncDraftAndRefresh);
    hoursInput.addEventListener('input', () => {
      const parsed = parseHoursFromRange(hoursInput.value);
      if (parsed !== null) {
        this.sim.hoursPerDay = parsed;
        simHoursInput.value = String(parsed);
      }
      syncDraftAndRefresh();
    });

    screensInput.addEventListener('input', () => {
      this.sim.screens = Math.max(2, Number(screensInput.value) || 2);
      refreshProjection();
    });
    simHoursInput.addEventListener('input', () => {
      this.sim.hoursPerDay = Math.max(1, Math.min(24, Number(simHoursInput.value) || 1));
      refreshProjection();
    });
    daysInput.addEventListener('input', () => {
      this.sim.daysPerMonth = Math.max(1, Math.min(31, Number(daysInput.value) || 1));
      refreshProjection();
    });
    activeInput.addEventListener('input', () => {
      this.sim.activePct = Math.max(5, Math.min(100, Number(activeInput.value) || 5));
      refreshProjection();
    });

    controlsCol.addEventListener('submit', async (event) => {
      event.preventDefault();
      feedback.className = 'admin-feedback';
      feedback.textContent = 'Salvando configuração...';
      saveBtn.disabled = true;

      try {
        const resp = await fetch('/api/admin/traffic', {
          method: 'PUT',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            gridResolution: gridResSel.value,
            expandedQuality: expandedSel.value,
            presenceAdaptive: presenceChk.checked,
            ambientProfile: ambientSel.value,
            defaultActiveHours: hoursInput.value.trim(),
            dailyNotice: this.traffic.dailyNotice ?? '',
          }),
        });
        if (resp.status === 401) {
          this.handleSessionExpired();
          return;
        }
        const data = (await resp.json()) as {
          ok?: boolean;
          traffic?: TrafficSettings;
          message?: string;
        };
        if (!resp.ok || !data.ok || !data.traffic) {
          feedback.className = 'admin-feedback is-error';
          feedback.textContent = data.message || 'Falha ao salvar configuração.';
          return;
        }
        this.traffic = data.traffic;
        this.draftTraffic = { ...data.traffic };
        feedback.className = 'admin-feedback is-ok';
        feedback.textContent = `Salvo (v${data.traffic.version}). As telas aplicarão automaticamente em até 45s.`;
      } catch {
        feedback.className = 'admin-feedback is-error';
        feedback.textContent = 'Erro de conexão ao salvar no servidor.';
      } finally {
        saveBtn.disabled = false;
      }
    });

    refreshProjection();
    return panel;
  }

  // ===========================================================================
  // Aba 4: Unidades Escolares
  // ===========================================================================
  private renderUnitsSection(): HTMLElement {
    const unitsCard = document.createElement('section');
    unitsCard.className = 'admin-panel';

    const head = document.createElement('div');
    head.className = 'admin-panel-head';
    head.innerHTML = `<div><h2>Unidades Escolares</h2><span class="units-panel-sub">Cadastre ou remova escolas da rede (salvas globalmente no Cloudflare KV).</span></div>`;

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
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ units: nextUnits }),
      });
      if (resp.status === 401) {
        this.handleSessionExpired();
        return;
      }
      if (resp.ok) {
        await this.loadDashboardData();
        this.updateChromeMeta();
        this.renderActiveSection();
      }
    });

    const unitsGrid = document.createElement('div');
    unitsGrid.className = 'units-grid';

    for (const u of this.units) {
      const card = document.createElement('div');
      card.className = 'unit-card';
      const main = document.createElement('div');
      main.className = 'unit-card-main';
      main.innerHTML = `<strong>${escapeHtml(u.name)}</strong><span>${escapeHtml(u.location ? `${u.location} · ${u.id}` : u.id)}</span>`;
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
            credentials: 'same-origin',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ units: next }),
          });
          if (resp.status === 401) {
            this.handleSessionExpired();
            return;
          }
          if (resp.ok) {
            await this.loadDashboardData();
            this.updateChromeMeta();
            this.renderActiveSection();
          }
        });
        card.appendChild(del);
      }

      unitsGrid.appendChild(card);
    }

    unitsCard.append(head, addUnitForm, unitsGrid);
    return unitsCard;
  }

  // ===========================================================================
  // Aba 5: Ferramentas
  // ===========================================================================
  private renderToolsSection(): HTMLElement {
    const panel = document.createElement('section');
    panel.className = 'admin-panel';

    const head = document.createElement('div');
    head.className = 'admin-panel-head';
    head.innerHTML = `<div><h2>Ferramentas de Implantação & Testes</h2><span class="units-panel-sub">Use o mesmo endereço em todas as telas Horion A (Windows Kiosk ou APK Android).</span></div>`;

    const toolsGrid = document.createElement('div');
    toolsGrid.className = 'admin-tools-grid';

    const fixedTelaUrl = `${window.location.origin}/tela`;

    const urlCard = document.createElement('div');
    urlCard.className = 'admin-device-card';
    urlCard.innerHTML = `
      <strong>URL fixa para todas as telas</strong>
      <p class="traffic-internal-note">Configure esta URL no navegador em modo Kiosk ou como página inicial do APK Android. Ao abrir pela primeira vez, a tela exibe o código de pareamento de 6 dígitos.</p>
      <code class="admin-url-code">${escapeHtml(fixedTelaUrl)}</code>
    `;
    const copyTelaBtn = document.createElement('button');
    copyTelaBtn.type = 'button';
    copyTelaBtn.className = 'btn btn-primary btn-sm';
    copyTelaBtn.innerHTML = `${ICONS.copy}<span>Copiar URL /tela</span>`;
    copyTelaBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(fixedTelaUrl);
        copyTelaBtn.innerHTML = `${ICONS.copy}<span>Copiada!</span>`;
        window.setTimeout(() => {
          copyTelaBtn.innerHTML = `${ICONS.copy}<span>Copiar URL /tela</span>`;
        }, 2000);
      } catch {
        window.prompt('URL fixa para todas as telas e APK:', fixedTelaUrl);
      }
    });
    urlCard.appendChild(copyTelaBtn);

    const demoCard = document.createElement('div');
    demoCard.className = 'admin-device-card';
    demoCard.innerHTML = `
      <strong>Simulação Local de 2 Portais</strong>
      <p class="traffic-internal-note">Abre duas abas locais conectadas entre si via WebRTC local para validar layout, câmera e reações sem consumir minutos do LiveKit.</p>
    `;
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
      window.open(urlB, '_blank', 'noopener,noreferrer');
      window.open(urlA, '_blank', 'noopener,noreferrer');
    });
    demoCard.appendChild(demoBtn);

    toolsGrid.append(urlCard, demoCard);
    panel.append(head, toolsGrid);
    return panel;
  }

  private logout(): void {
    this.destroy();
    try {
      window.localStorage.removeItem(LEGACY_ADMIN_SESSION_KEY);
      window.sessionStorage.removeItem(LEGACY_ADMIN_SESSION_KEY);
    } catch {
      // Ignore
    }
    void fetch('/api/admin/logout', {
      method: 'POST',
      credentials: 'same-origin',
    }).catch(() => {});
    this.renderLogin();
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
