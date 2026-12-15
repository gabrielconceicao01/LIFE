// Google Drive: listar, pesquisar, ouvir online e baixar músicas para ouvir offline.
// Só leitura. Respeita a permissão de download definida pelo dono do arquivo.

import { byId } from './dom';
import { freeSpace } from './db';
import { clientId, isNativeApp, signIn, signOut } from './drive-auth';
import type { Session } from './drive-auth';

export interface DriveFileInfo {
  name: string;
  mime: string;
  driveId: string;
  md5: string;
  modified: string;
}

export interface DriveHost {
  setStatus(message: string): void;
  /** Músicas do Drive já guardadas no aparelho: id do Drive -> md5 baixado. */
  imported(): Map<string, string>;
  importFile(blob: Blob, info: DriveFileInfo): Promise<boolean>;
  playLocal(driveId: string): void;
  playStream(blob: Blob, name: string): void;
}

interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  md5: string;
  modified: string;
  canDownload: boolean;
}

class AuthError extends Error {}

const API = 'https://www.googleapis.com/drive/v3';
const PAGE_SIZE = 50;
const MAX_BYTES = 300 * 1024 * 1024; // limite por música
const MIME_BY_EXT: Record<string, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
};

const extensionOf = (name: string): string => {
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
};

const kindOf = (file: DriveFile): string => {
  const ext = extensionOf(file.name);
  if (ext) {
    return ext.toUpperCase();
  }
  return file.mimeType.replace('audio/', '').toUpperCase();
};

const formatSize = (bytes: number): string => {
  if (bytes <= 0) {
    return '';
  }
  return bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
};

const escapeQuery = (term: string): string => term.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

export const initDrive = (host: DriveHost): { open: () => void } => {
  const modal = byId<HTMLElement>('driveModal');
  const card = byId<HTMLElement>('driveCard');
  const backdrop = byId<HTMLElement>('driveBackdrop');
  const closeBtn = byId<HTMLButtonElement>('driveClose');
  const accountEl = byId<HTMLElement>('driveAccount');
  const connectBox = byId<HTMLElement>('driveConnect');
  const connectBtn = byId<HTMLButtonElement>('driveConnectBtn');
  const setupMsg = byId<HTMLElement>('driveSetup');
  const browserBox = byId<HTMLElement>('driveBrowser');
  const searchInput = byId<HTMLInputElement>('driveSearch');
  const searchBtn = byId<HTMLButtonElement>('driveSearchBtn');
  const refreshBtn = byId<HTMLButtonElement>('driveRefresh');
  const listEl = byId<HTMLUListElement>('driveList');
  const moreBtn = byId<HTMLButtonElement>('driveMore');
  const msgEl = byId<HTMLElement>('driveMsg');
  const disconnectBtn = byId<HTMLButtonElement>('driveDisconnect');

  let session: Session | null = null;
  let files: DriveFile[] = [];
  let nextPage = '';
  let term = '';
  let busy = false;
  let isOpen = false;
  let lastFocused: Element | null = null;

  const setMsg = (text: string): void => {
    msgEl.textContent = text;
  };

  /* ------------------------------ API ------------------------------ */

  const authedFetch = async (url: string): Promise<Response> => {
    if (!session || Date.now() >= session.expiresAt) {
      throw new AuthError('Sua sessão do Google expirou. Conecte novamente.');
    }
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${session.token}` },
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
    if (response.status === 401) {
      throw new AuthError('Sua sessão do Google expirou. Conecte novamente.');
    }
    if (response.status === 403) {
      throw new Error('O Google negou o acesso a este arquivo (sem permissão para baixar).');
    }
    if (response.status === 404) {
      throw new Error('Este arquivo não existe mais no Drive.');
    }
    if (!response.ok) {
      throw new Error(`O Google Drive respondeu com erro ${response.status}.`);
    }
    return response;
  };

  const fetchAccount = async (): Promise<string> => {
    const response = await authedFetch(`${API}/about?fields=${encodeURIComponent('user(displayName,emailAddress)')}`);
    const data: unknown = await response.json();
    const user = (data as { user?: { displayName?: unknown; emailAddress?: unknown } }).user;
    const email = user && typeof user.emailAddress === 'string' ? user.emailAddress : '';
    const name = user && typeof user.displayName === 'string' ? user.displayName : '';
    return email || name || 'Conta Google';
  };

  const fetchFiles = async (pageToken: string): Promise<{ list: DriveFile[]; next: string }> => {
    let q = "mimeType contains 'audio/' and trashed = false";
    if (term) {
      q += ` and name contains '${escapeQuery(term)}'`;
    }
    const params = new URLSearchParams({
      q,
      pageSize: String(PAGE_SIZE),
      orderBy: 'name',
      fields: 'nextPageToken,files(id,name,mimeType,size,md5Checksum,modifiedTime,capabilities/canDownload)',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    });
    if (pageToken) {
      params.set('pageToken', pageToken);
    }
    const response = await authedFetch(`${API}/files?${params.toString()}`);
    const data = (await response.json()) as { files?: unknown; nextPageToken?: unknown };
    const list: DriveFile[] = [];
    if (Array.isArray(data.files)) {
      for (const item of data.files) {
        if (typeof item !== 'object' || item === null) {
          continue;
        }
        const f = item as Record<string, unknown>;
        if (typeof f.id !== 'string' || typeof f.name !== 'string') {
          continue;
        }
        const caps = f.capabilities as { canDownload?: unknown } | undefined;
        list.push({
          id: f.id,
          name: f.name.slice(0, 200),
          mimeType: typeof f.mimeType === 'string' ? f.mimeType : 'audio/mpeg',
          size: Number(f.size) || 0,
          md5: typeof f.md5Checksum === 'string' ? f.md5Checksum : '',
          modified: typeof f.modifiedTime === 'string' ? f.modifiedTime : '',
          canDownload: !caps || caps.canDownload !== false,
        });
      }
    }
    return { list, next: typeof data.nextPageToken === 'string' ? data.nextPageToken : '' };
  };

  /** Baixa o arquivo inteiro para a memória, mostrando o progresso. */
  const download = async (file: DriveFile, onProgress: (percent: number) => void): Promise<Blob> => {
    if (file.size > MAX_BYTES) {
      throw new Error('Arquivo muito grande (limite de 300 MB por música).');
    }
    const response = await authedFetch(
      `${API}/files/${encodeURIComponent(file.id)}?alt=media&supportsAllDrives=true`
    );
    const type = file.mimeType.startsWith('audio/') ? file.mimeType : MIME_BY_EXT[extensionOf(file.name)] || 'audio/mpeg';
    let blob: Blob;
    if (response.body) {
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let received = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (value) {
          chunks.push(value);
          received += value.length;
          if (received > MAX_BYTES) {
            void reader.cancel();
            throw new Error('Arquivo muito grande (limite de 300 MB por música).');
          }
          if (file.size > 0) {
            onProgress(Math.min(100, Math.round((received / file.size) * 100)));
          }
        }
      }
      blob = new Blob(chunks, { type });
    } else {
      blob = new Blob([await response.arrayBuffer()], { type });
    }
    if (file.size > 0 && blob.size !== file.size) {
      throw new Error('O download veio incompleto. Tente novamente.');
    }
    return blob;
  };

  /* ------------------------------ Tela ------------------------------ */

  const showConnected = (connected: boolean): void => {
    connectBox.hidden = connected;
    browserBox.hidden = !connected;
    disconnectBtn.hidden = !connected;
    accountEl.hidden = !connected;
  };

  const describeError = (err: unknown): string => {
    if (err instanceof AuthError) {
      session = null;
      files = [];
      nextPage = '';
      listEl.textContent = '';
      showConnected(false);
      return err.message;
    }
    if (err instanceof DOMException && err.name === 'QuotaExceededError') {
      return 'Sem espaço no aparelho para guardar esta música.';
    }
    if (err instanceof TypeError) {
      return 'Sem conexão com o Google Drive. Suas músicas baixadas continuam disponíveis offline.';
    }
    return err instanceof Error ? err.message : 'Algo deu errado. Tente novamente.';
  };

  const makeButton = (label: string, className: string, onClick: (btn: HTMLButtonElement) => void): HTMLButtonElement => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = className;
    btn.textContent = label;
    btn.disabled = busy;
    btn.addEventListener('click', () => onClick(btn));
    return btn;
  };

  const renderList = (): void => {
    listEl.textContent = '';
    const have = host.imported();
    for (const file of files) {
      const li = document.createElement('li');
      li.className = 'drive__item';

      const info = document.createElement('div');
      info.className = 'drive__info';
      const name = document.createElement('span');
      name.className = 'drive__name';
      name.textContent = file.name;
      const meta = document.createElement('span');
      meta.className = 'drive__meta';
      const stored = have.get(file.id);
      const outdated = stored !== undefined && file.md5 !== '' && stored !== '' && stored !== file.md5;
      let state = '';
      if (!file.canDownload) {
        state = 'Download bloqueado pelo dono';
      } else if (outdated) {
        state = 'Atualização disponível';
      } else if (stored !== undefined) {
        state = 'Offline ✓';
      }
      meta.textContent = [kindOf(file), formatSize(file.size), state].filter(Boolean).join(' · ');
      info.append(name, meta);

      const actions = document.createElement('div');
      actions.className = 'drive__actions';
      if (file.canDownload) {
        if (stored !== undefined) {
          actions.appendChild(makeButton('Ouvir', 'drive__btn', () => host.playLocal(file.id)));
        } else {
          actions.appendChild(makeButton('Ouvir online', 'drive__btn', (btn) => void stream(file, btn)));
        }
        if (stored === undefined || outdated) {
          actions.appendChild(
            makeButton(outdated ? 'Atualizar' : 'Baixar', 'drive__btn drive__btn--main', (btn) => void save(file, btn))
          );
        }
      }
      li.append(info, actions);
      listEl.appendChild(li);
    }
    moreBtn.hidden = nextPage === '';
    if (files.length === 0 && session) {
      setMsg(term ? 'Nenhuma música encontrada com esse nome.' : 'Nenhum arquivo de áudio encontrado no seu Drive.');
    }
  };

  const setBusy = (value: boolean): void => {
    busy = value;
    for (const el of [searchBtn, refreshBtn, moreBtn, connectBtn, disconnectBtn]) {
      el.disabled = value;
    }
    for (const btn of Array.from(listEl.querySelectorAll('button'))) {
      btn.disabled = value;
    }
  };

  const loadList = async (append: boolean): Promise<void> => {
    if (busy) {
      return;
    }
    if (!navigator.onLine) {
      setMsg('Sem internet. Suas músicas baixadas continuam disponíveis offline.');
      return;
    }
    setBusy(true);
    setMsg('Carregando…');
    try {
      const result = await fetchFiles(append ? nextPage : '');
      files = append ? files.concat(result.list) : result.list;
      nextPage = result.next;
      setMsg('');
      renderList();
    } catch (err) {
      setMsg(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  const save = async (file: DriveFile, btn: HTMLButtonElement): Promise<void> => {
    if (busy) {
      return;
    }
    if (!navigator.onLine) {
      setMsg('Sem internet. Conecte-se para baixar.');
      return;
    }
    setBusy(true);
    btn.textContent = 'Baixando…';
    try {
      const space = await freeSpace();
      if (space !== null && file.size > 0 && space < file.size * 1.1) {
        throw new DOMException('Sem espaço', 'QuotaExceededError');
      }
      const blob = await download(file, (p) => {
        btn.textContent = `Baixando ${p}%`;
      });
      const ok = await host.importFile(blob, {
        name: file.name,
        mime: blob.type,
        driveId: file.id,
        md5: file.md5,
        modified: file.modified,
      });
      setMsg(ok ? 'Música salva no aparelho. Ela toca mesmo sem internet.' : 'Não foi possível salvar esta música no aparelho.');
    } catch (err) {
      setMsg(describeError(err));
    } finally {
      setBusy(false);
      if (session) {
        renderList();
      }
    }
  };

  const stream = async (file: DriveFile, btn: HTMLButtonElement): Promise<void> => {
    if (busy) {
      return;
    }
    if (!navigator.onLine) {
      setMsg('Sem internet. Só as músicas baixadas tocam offline.');
      return;
    }
    setBusy(true);
    btn.textContent = 'Carregando…';
    try {
      const blob = await download(file, (p) => {
        btn.textContent = `Carregando ${p}%`;
      });
      host.playStream(blob, file.name);
      setMsg('Tocando do Drive. Toque em “Baixar” se quiser guardar no aparelho.');
    } catch (err) {
      setMsg(describeError(err));
    } finally {
      setBusy(false);
      if (session) {
        renderList();
      }
    }
  };

  const connect = async (): Promise<void> => {
    if (busy) {
      return;
    }
    if (!navigator.onLine) {
      setMsg('Sem internet. Conecte-se para entrar com o Google.');
      return;
    }
    setBusy(true);
    setMsg('Abrindo o login do Google…');
    try {
      session = await signIn();
      accountEl.textContent = `Conectado: ${await fetchAccount()}`;
      showConnected(true);
      setMsg('');
      setBusy(false);
      await loadList(false);
    } catch (err) {
      session = null;
      setMsg(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async (): Promise<void> => {
    if (busy || !session) {
      return;
    }
    setBusy(true);
    const current = session;
    session = null;
    files = [];
    nextPage = '';
    term = '';
    searchInput.value = '';
    listEl.textContent = '';
    const revoked = await signOut(current);
    showConnected(false);
    setBusy(false);
    setMsg(
      revoked
        ? 'Conta desconectada e acesso revogado. Suas músicas baixadas continuam no aparelho.'
        : 'Conta desconectada. Sem internet, o acesso expira sozinho em até 1 hora.'
    );
    host.setStatus('Google Drive desconectado.');
  };

  /* ---------------------------- Abrir e fechar ---------------------------- */

  const prepare = (): void => {
    const configured = clientId() !== '';
    connectBtn.disabled = !configured;
    setupMsg.hidden = configured;
    setupMsg.textContent = isNativeApp()
      ? 'Para usar o Drive no app Android, preencha androidClientId em config.js (veja o README).'
      : 'Para usar o Drive, preencha googleClientId em config.js (veja o README).';
    showConnected(session !== null);
    if (!navigator.onLine) {
      setMsg('Sem internet. Suas músicas baixadas continuam disponíveis offline.');
    }
  };

  const open = (): void => {
    if (isOpen) {
      return;
    }
    lastFocused = document.activeElement;
    isOpen = true;
    modal.hidden = false;
    document.body.classList.add('no-scroll');
    prepare();
    (session ? searchInput : connectBtn.disabled ? closeBtn : connectBtn).focus();
  };

  const close = (): void => {
    if (!isOpen) {
      return;
    }
    isOpen = false;
    modal.hidden = true;
    document.body.classList.remove('no-scroll');
    if (lastFocused instanceof HTMLElement) {
      lastFocused.focus();
    }
  };

  const trapFocus = (ev: KeyboardEvent): void => {
    const focusable = Array.from(
      card.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled])')
    ).filter((el) => !el.closest('[hidden]'));
    if (focusable.length === 0) {
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (ev.shiftKey && document.activeElement === first) {
      ev.preventDefault();
      last.focus();
    } else if (!ev.shiftKey && document.activeElement === last) {
      ev.preventDefault();
      first.focus();
    }
  };

  const runSearch = (): void => {
    term = searchInput.value.trim().slice(0, 100);
    void loadList(false);
  };

  closeBtn.addEventListener('click', close);
  backdrop.addEventListener('click', close);
  connectBtn.addEventListener('click', () => void connect());
  disconnectBtn.addEventListener('click', () => void disconnect());
  searchBtn.addEventListener('click', runSearch);
  searchInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      runSearch();
    }
  });
  refreshBtn.addEventListener('click', () => void loadList(false));
  moreBtn.addEventListener('click', () => void loadList(true));
  document.addEventListener('keydown', (ev) => {
    if (!isOpen) {
      return;
    }
    if (ev.key === 'Escape') {
      close();
    } else if (ev.key === 'Tab') {
      trapFocus(ev);
    }
  });
  // Voltou a ter internet com a janela aberta: atualiza a biblioteca do Drive.
  window.addEventListener('online', () => {
    if (isOpen && session) {
      void loadList(false);
    }
  });

  return { open };
};
