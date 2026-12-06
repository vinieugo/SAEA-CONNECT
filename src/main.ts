import './styles/portal.css';
import { parsePortalRoute } from './config/url-params';
import { LauncherView } from './ui/launcher-view';
import { PortalView } from './ui/portal-view';

async function bootstrap(): Promise<void> {
  const host = document.getElementById('app');
  if (!host) {
    return;
  }

  const route = parsePortalRoute(window.location);

  if (route.view === 'portal') {
    const view = new PortalView(host, route.config);
    await view.mount();
    return;
  }

  const launcher = new LauncherView(host, route.config);
  await launcher.mount();
}

void bootstrap();
