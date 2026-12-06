import './styles/portal.css';
import { parsePortalRoute } from './config/url-params';
import { PortalView } from './ui/portal-view';

async function bootstrap(): Promise<void> {
  const host = document.getElementById('app');
  if (!host) {
    return;
  }

  const route = parsePortalRoute(window.location);

  if (route.view === 'screen') {
    const { ScreenView } = await import('./ui/screen-view');
    const screen = new ScreenView(host);
    await screen.mount();
    return;
  }

  if (route.view === 'portal') {
    const view = new PortalView(host, route.config);
    await view.mount();
    return;
  }

  const { AdminView } = await import('./ui/admin-view');
  const admin = new AdminView(host);
  await admin.mount();
}

void bootstrap();
