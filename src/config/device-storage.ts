export interface DeviceCredentials {
  deviceId: string;
  deviceToken: string;
}

const DEVICE_STORAGE_KEY = 'saea-device-credentials-v1';

/**
 * Abstração de armazenamento de credenciais do dispositivo.
 * No navegador/Windows Kiosk usa localStorage; ao empacotar como APK Android
 * (Capacitor), basta plugar @capacitor/preferences ou Android Keystore aqui.
 */
export function getDeviceCredentials(): DeviceCredentials | null {
  try {
    const raw = window.localStorage.getItem(DEVICE_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<DeviceCredentials>;
    if (
      typeof parsed.deviceId === 'string' &&
      parsed.deviceId.trim() &&
      typeof parsed.deviceToken === 'string' &&
      parsed.deviceToken.trim()
    ) {
      return {
        deviceId: parsed.deviceId.trim(),
        deviceToken: parsed.deviceToken.trim(),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveDeviceCredentials(creds: DeviceCredentials): void {
  try {
    window.localStorage.setItem(DEVICE_STORAGE_KEY, JSON.stringify(creds));
  } catch {
    // Ignore storage restrictions
  }
}

export function clearDeviceCredentials(): void {
  try {
    window.localStorage.removeItem(DEVICE_STORAGE_KEY);
  } catch {
    // Ignore storage restrictions
  }
}
