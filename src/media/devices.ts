export interface MediaDeviceOption {
  deviceId: string;
  label: string;
  kind: MediaDeviceKind;
  isHorionLikely: boolean;
}

interface StoredDevicePref {
  deviceId: string;
  label: string;
}

const HORION_PRIORITY_KEYWORDS = ['horion', 'usb video', 'uvc', 'integrated', 'webcam'];
const DEPRIORITIZED_CAMERA_KEYWORDS = [
  'virtual',
  'obs',
  'infrared',
  'ir camera',
  'windows hello',
  'snap camera',
  'manycam',
];

function storageKey(kind: 'cam' | 'mic', unit: string): string {
  return `saea_portal_${kind}_${unit}`;
}

export function isHorionSpecificLabel(label: string): boolean {
  return /horion/i.test(label);
}

export function isDeprioritizedCameraLabel(label: string): boolean {
  const lower = label.toLowerCase();
  return DEPRIORITIZED_CAMERA_KEYWORDS.some((kw) => lower.includes(kw));
}

export function isPreferredCameraLabel(label: string): boolean {
  if (isDeprioritizedCameraLabel(label)) {
    return false;
  }
  const lower = label.toLowerCase();
  return HORION_PRIORITY_KEYWORDS.some((kw) => lower.includes(kw));
}

export function saveDevicePreference(
  kind: 'cam' | 'mic',
  unit: string,
  deviceId: string,
  label: string,
): void {
  try {
    const payload: StoredDevicePref = { deviceId, label };
    window.localStorage.setItem(storageKey(kind, unit), JSON.stringify(payload));
  } catch {
    // Modo privado/kiosk restrito pode bloquear localStorage; ignore silenciosamente.
  }
}

export function loadDevicePreference(
  kind: 'cam' | 'mic',
  unit: string,
): StoredDevicePref | null {
  try {
    const raw = window.localStorage.getItem(storageKey(kind, unit));
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<StoredDevicePref>;
    if (typeof parsed.deviceId === 'string' && typeof parsed.label === 'string') {
      return { deviceId: parsed.deviceId, label: parsed.label };
    }
    return null;
  } catch {
    return null;
  }
}

export async function enumerateMediaDevices(): Promise<{
  cameras: MediaDeviceOption[];
  microphones: MediaDeviceOption[];
}> {
  if (!navigator.mediaDevices?.enumerateDevices) {
    return { cameras: [], microphones: [] };
  }

  try {
    const rawDevices = await navigator.mediaDevices.enumerateDevices();
    const cameras: MediaDeviceOption[] = [];
    const microphones: MediaDeviceOption[] = [];

    let camIndex = 1;
    let micIndex = 1;

    for (const dev of rawDevices) {
      if (dev.kind === 'videoinput') {
        const label = dev.label.trim() || `Câmera ${camIndex}`;
        cameras.push({
          deviceId: dev.deviceId,
          label,
          kind: dev.kind,
          isHorionLikely: isPreferredCameraLabel(label),
        });
        camIndex += 1;
      } else if (dev.kind === 'audioinput') {
        const label = dev.label.trim() || `Microfone ${micIndex}`;
        microphones.push({
          deviceId: dev.deviceId,
          label,
          kind: dev.kind,
          isHorionLikely: isHorionSpecificLabel(label),
        });
        micIndex += 1;
      }
    }

    return { cameras, microphones };
  } catch {
    return { cameras: [], microphones: [] };
  }
}

export function pickPreferredCamera(
  cameras: MediaDeviceOption[],
  unit: string,
  cameraQuery?: string,
): MediaDeviceOption | null {
  if (cameras.length === 0) {
    return null;
  }

  // 1. Filtro explícito via URL (?camera=Horion)
  if (cameraQuery && cameraQuery.trim()) {
    const q = cameraQuery.trim().toLowerCase();
    const byQuery = cameras.find((cam) => cam.label.toLowerCase().includes(q));
    if (byQuery) {
      return byQuery;
    }
  }

  // 2. Preferência salva para esta unidade (primeiro por deviceId, depois por label para resistir a re-enumeração USB)
  const saved = loadDevicePreference('cam', unit);
  if (saved) {
    const byId = cameras.find((cam) => cam.deviceId === saved.deviceId && cam.deviceId !== '');
    if (byId) {
      return byId;
    }
    if (saved.label) {
      const byLabel = cameras.find(
        (cam) => cam.label.toLowerCase() === saved.label.toLowerCase(),
      );
      if (byLabel) {
        return byLabel;
      }
    }
  }

  // 3. Heurística para tela Horion A / webcam USB no Windows (ignora câmeras virtuais/IR)
  for (const kw of HORION_PRIORITY_KEYWORDS) {
    const matched = cameras.find(
      (cam) =>
        !isDeprioritizedCameraLabel(cam.label) &&
        cam.label.toLowerCase().includes(kw),
    );
    if (matched) {
      return matched;
    }
  }

  // 4. Primeira câmera física não-depriorizada
  const firstPhysical = cameras.find((cam) => !isDeprioritizedCameraLabel(cam.label));
  return firstPhysical ?? cameras[0];
}

export function pickPreferredMicrophone(
  microphones: MediaDeviceOption[],
  unit: string,
  cameraQuery?: string,
): MediaDeviceOption | null {
  if (microphones.length === 0) {
    return null;
  }

  if (cameraQuery && cameraQuery.trim()) {
    const q = cameraQuery.trim().toLowerCase();
    const byQuery = microphones.find((mic) => mic.label.toLowerCase().includes(q));
    if (byQuery) {
      return byQuery;
    }
  }

  const saved = loadDevicePreference('mic', unit);
  if (saved) {
    const byId = microphones.find((mic) => mic.deviceId === saved.deviceId && mic.deviceId !== '');
    if (byId) {
      return byId;
    }
    if (saved.label) {
      const byLabel = microphones.find(
        (mic) => mic.label.toLowerCase() === saved.label.toLowerCase(),
      );
      if (byLabel) {
        return byLabel;
      }
    }
  }

  const horionMic = microphones.find((mic) => isHorionSpecificLabel(mic.label));
  return horionMic ?? microphones[0];
}
