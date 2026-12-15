// Login com a conta Google (OAuth 2.0) — o token fica SÓ na memória, nunca é gravado.
//  • Web/PWA: Google Identity Services (token de acesso de curta duração).
//  • Android (APK): fluxo com código + PKCE no navegador do sistema e retorno por link do app.
// Permissão pedida: somente leitura do Drive (ver e baixar arquivos). Nada é alterado ou apagado.

import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import { App } from '@capacitor/app';
import { Browser } from '@capacitor/browser';

export interface Session {
  token: string;
  expiresAt: number; // milissegundos
}

interface TokenResponse {
  access_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

interface TokenClient {
  requestAccessToken(options?: { prompt?: string }): void;
}

interface GoogleGlobal {
  accounts: {
    oauth2: {
      initTokenClient(config: {
        client_id: string;
        scope: string;
        callback: (response: TokenResponse) => void;
        error_callback?: (error: { type: string }) => void;
      }): TokenClient;
      revoke(token: string, done?: () => void): void;
    };
  };
}

export interface LifeConfig {
  googleClientId?: string;
  androidClientId?: string;
}

declare global {
  interface Window {
    LIFE_CONFIG?: LifeConfig;
    google?: GoogleGlobal;
  }
}

const SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
const GIS_URL = 'https://accounts.google.com/gsi/client';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const REDIRECT_SCHEME = 'com.life.player';
const REDIRECT_URI = `${REDIRECT_SCHEME}:/oauth2redirect`;
const CLIENT_ID_FORMAT = /^[0-9a-z-]+\.apps\.googleusercontent\.com$/i;

export const isNativeApp = (): boolean => Capacitor.isNativePlatform();

/** Client ID configurado em config.js (vazio se ainda não foi preenchido). */
export const clientId = (): string => {
  const config = window.LIFE_CONFIG || {};
  const id = (isNativeApp() ? config.androidClientId : config.googleClientId) || '';
  return CLIENT_ID_FORMAT.test(id) ? id : '';
};

/* ---------------------------- Web / PWA ---------------------------- */

let gisPromise: Promise<void> | null = null;

const loadGis = (): Promise<void> => {
  if (window.google && window.google.accounts) {
    return Promise.resolve();
  }
  if (!gisPromise) {
    gisPromise = new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = GIS_URL;
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => {
        gisPromise = null;
        reject(new Error('Não foi possível carregar o login do Google. Verifique a internet.'));
      };
      document.head.appendChild(script);
    });
  }
  return gisPromise;
};

const webSignIn = async (id: string): Promise<Session> => {
  await loadGis();
  const google = window.google;
  if (!google) {
    throw new Error('Login do Google indisponível.');
  }
  return new Promise<Session>((resolve, reject) => {
    const client = google.accounts.oauth2.initTokenClient({
      client_id: id,
      scope: SCOPE,
      callback: (response) => {
        if (response.access_token) {
          const seconds = response.expires_in || 3600;
          resolve({ token: response.access_token, expiresAt: Date.now() + seconds * 1000 - 30000 });
        } else {
          reject(new Error(response.error_description || 'Login cancelado.'));
        }
      },
      error_callback: (error) => {
        reject(new Error(error.type === 'popup_closed' ? 'Login cancelado.' : 'Não foi possível entrar com o Google.'));
      },
    });
    client.requestAccessToken({ prompt: '' });
  });
};

/* ---------------------------- Android (APK) ---------------------------- */

const base64Url = (bytes: Uint8Array): string => {
  let text = '';
  bytes.forEach((b) => {
    text += String.fromCharCode(b);
  });
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const randomString = (size: number): string => base64Url(crypto.getRandomValues(new Uint8Array(size)));

let cancelPending: (() => void) | null = null;

const nativeSignIn = async (id: string): Promise<Session> => {
  if (cancelPending) {
    cancelPending(); // um novo login cancela o anterior
  }
  const verifier = randomString(48);
  const state = randomString(16);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const params = new URLSearchParams({
    client_id: id,
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    scope: SCOPE,
    code_challenge: base64Url(new Uint8Array(digest)),
    code_challenge_method: 'S256',
    state,
  });

  const code = await new Promise<string>((resolve, reject) => {
    let handle: PluginListenerHandle | null = null;
    const finish = (): void => {
      window.clearTimeout(timer);
      cancelPending = null;
      if (handle) {
        void handle.remove();
      }
    };
    const timer = window.setTimeout(() => {
      finish();
      reject(new Error('Tempo esgotado no login. Tente de novo.'));
    }, 300000);
    cancelPending = () => {
      finish();
      reject(new Error('Login cancelado.'));
    };
    App.addListener('appUrlOpen', (event) => {
      if (!event.url.startsWith(`${REDIRECT_SCHEME}:`)) {
        return;
      }
      const url = new URL(event.url);
      const received = url.searchParams.get('code');
      const ok = url.searchParams.get('state') === state && !url.searchParams.get('error') && received;
      finish();
      void Browser.close().catch(() => undefined);
      if (ok && received) {
        resolve(received);
      } else {
        reject(new Error('Login cancelado ou recusado.'));
      }
    })
      .then((h) => {
        handle = h;
      })
      .catch(reject);
    Browser.open({ url: `${AUTH_URL}?${params.toString()}` }).catch((err) => {
      finish();
      reject(err);
    });
  });

  // A troca do código pelo token usa a rede nativa do Android (sem CORS).
  const response = await CapacitorHttp.post({
    url: TOKEN_URL,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    data: {
      client_id: id,
      code,
      code_verifier: verifier,
      redirect_uri: REDIRECT_URI,
      grant_type: 'authorization_code',
    },
  });
  const data = response.data as TokenResponse | undefined;
  if (response.status !== 200 || !data || !data.access_token) {
    throw new Error('O Google não liberou o acesso. Confira a configuração do Client ID.');
  }
  return { token: data.access_token, expiresAt: Date.now() + (data.expires_in || 3600) * 1000 - 30000 };
};

/* ---------------------------- API pública ---------------------------- */

export const signIn = async (): Promise<Session> => {
  const id = clientId();
  if (!id) {
    throw new Error('Client ID do Google não configurado.');
  }
  return isNativeApp() ? nativeSignIn(id) : webSignIn(id);
};

/** Revoga o acesso no Google. Se não houver internet, o token expira sozinho em até 1 hora. */
export const signOut = async (session: Session): Promise<boolean> => {
  try {
    if (isNativeApp()) {
      const response = await CapacitorHttp.post({
        url: `${REVOKE_URL}?token=${encodeURIComponent(session.token)}`,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      });
      return response.status === 200;
    }
    const google = window.google;
    if (google && google.accounts) {
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 4000);
        google.accounts.oauth2.revoke(session.token, () => {
          window.clearTimeout(timer);
          resolve();
        });
      });
      return true;
    }
  } catch {
    // sem internet: o token apenas expira
  }
  return false;
};
