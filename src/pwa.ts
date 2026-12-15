import { Capacitor } from '@capacitor/core';

export const isNative = (): boolean => Capacitor.isNativePlatform();

/** Registra o Service Worker (cache do app para funcionar sem internet). */
export const registerServiceWorker = (): void => {
  if (isNative() || !('serviceWorker' in navigator)) {
    return; // no APK os arquivos já ficam dentro do aplicativo
  }
  const secure =
    location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if (!secure) {
    return;
  }
  const register = (): void => {
    navigator.serviceWorker.register('./sw.js').catch((err) => {
      console.warn('Não foi possível ativar o modo offline do app.', err);
    });
  };
  if (document.readyState === 'complete') {
    register();
  } else {
    window.addEventListener('load', register);
  }
};
