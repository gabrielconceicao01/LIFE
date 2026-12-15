// LIFE — player de música: o disco da vitrola gira com o som, as cores seguem a capa
// e a letra sobe na tela no tempo da música.
// Tudo fica dentro de uma função para não poluir o escopo global
// (assim o index.html funciona até abrindo o arquivo com duplo clique).
import { byId } from './dom';
import {
  deleteTrack,
  getSetting,
  listTracks,
  newId,
  requestPersistentStorage,
  saveTrack,
  setSetting,
  storageAvailable,
} from './db';
import { initDrive } from './drive';
import type { DriveFileInfo, DriveHost } from './drive';
import { initIntro } from './intro';
import { registerServiceWorker } from './pwa';

(() => {
  'use strict';

  /* ------------------------------------------------------------------ */
  /* Tipos e constantes                                                  */
  /* ------------------------------------------------------------------ */

  interface Theme {
    vars: Record<string, string>;
    mark: string; // cor da marca do rótulo do disco
    meta: string; // cor da barra do navegador no celular
  }

  interface Cover {
    url: string; // imagem original (tela de bloqueio do celular)
    mime: string;
    bg: string; // versão pequena usada nos fundos
    theme: Theme;
  }

  interface LyricLine {
    time: number; // segundos (só vale quando a letra tem tempo)
    text: string;
  }

  interface Lyrics {
    synced: boolean;
    lines: LyricLine[];
  }

  interface TagInfo {
    cover: Uint8Array | null;
    lyrics: Lyrics | null;
    title: string;
    artist: string;
  }

  interface Track {
    id: string;
    name: string; // nome do arquivo original
    source: 'local' | 'drive' | 'stream';
    driveId: string;
    md5: string;
    modified: string;
    addedAt: number;
    saved: boolean; // guardada no aparelho (toca offline)
    file: Blob;
    url: string;
    title: string;
    artist: string;
    tags: Promise<TagInfo> | null;
    cover: Cover | null;
    coverPromise: Promise<void> | null;
    lyrics: Lyrics | null;
    lyricsPromise: Promise<void> | null;
    lyricsDone: boolean;
    lyricsFailed: boolean;
  }

  interface RecordText {
    title: string;
  }

  const TAU = Math.PI * 2;

  // Posição do disco na imagem da vitrola (imagem recortada: 327 x 344).
  const IMAGE_W = 327;
  const IMAGE_H = 344;
  const RECORD = { cx: 157.7, cy: 206.2, rx: 63.5, ry: 22.2 };
  const MAIN_MIN = IMAGE_W;
  const MAIN_MAX = IMAGE_W * 4;

  // Velocidade do disco (radianos por segundo).
  const BASE_SPEED = 2.1; // ~20 rpm quando a música está calma
  const BOOST_SPEED = 7.5; // acréscimo máximo quando a música está intensa

  const APP_NAME = 'LIFE';
  const AUDIO_EXT = /\.(mp3|wav|ogg|oga|m4a|mp4|aac|flac|opus|weba)$/i;

  // Limites de segurança
  const MAX_TRACKS = 300;
  const MAX_TAG_BYTES = 32 * 1024 * 1024;
  const MAX_LYRIC_LINES = 2000;
  const MAX_LYRIC_CHARS = 300;
  const MAX_LYRICS_RESPONSE = 200000;

  const LYRICS_API = 'https://lrclib.net/api/search';

  const DEFAULT_MARK = 'rgba(160, 45, 35, 0.92)';
  const DEFAULT_META = '#120a05';
  const THEME_KEYS = [
    '--accent',
    '--accent-soft',
    '--text',
    '--muted',
    '--bg-a',
    '--bg-b',
    '--glass',
    '--line',
    '--track-on',
    '--on-accent',
    '--glow',
    '--hue-shift',
    '--sat-mul',
  ];

  /* ------------------------------------------------------------------ */
  /* Acesso ao DOM                                                       */
  /* ------------------------------------------------------------------ */

  const stage = byId<HTMLButtonElement>('stage');
  const recordCanvas = byId<HTMLCanvasElement>('recordCanvas');
  const bigCanvas = byId<HTMLCanvasElement>('bigCanvas');
  const nowCover = byId<HTMLElement>('nowCover');
  const nowEyebrow = byId<HTMLElement>('nowEyebrow');
  const nowTitle = byId<HTMLElement>('nowTitle');
  const nowArtist = byId<HTMLElement>('nowArtist');
  const seek = byId<HTMLInputElement>('seek');
  const timeCurrent = byId<HTMLElement>('timeCurrent');
  const timeTotal = byId<HTMLElement>('timeTotal');
  const volumeInput = byId<HTMLInputElement>('volume');
  const volumeLabel = byId<HTMLElement>('volumeLabel');
  const fileInput = byId<HTMLInputElement>('fileInput');
  const statusEl = byId<HTMLElement>('status');
  const lyricsBox = byId<HTMLElement>('lyrics');
  const lyricsList = byId<HTMLUListElement>('lyricsList');
  const lyricsMsg = byId<HTMLElement>('lyricsMsg');
  const playlistEl = byId<HTMLUListElement>('playlist');
  const emptyMsg = byId<HTMLElement>('emptyMsg');
  const modal = byId<HTMLElement>('modal');
  const modalCard = byId<HTMLElement>('modalCard');
  const modalBackdrop = byId<HTMLElement>('modalBackdrop');
  const modalClose = byId<HTMLButtonElement>('modalClose');
  const modalState = byId<HTMLElement>('modalState');
  const modalTitle = byId<HTMLElement>('modalTitle');
  const modalArtist = byId<HTMLElement>('modalArtist');
  const dropzone = byId<HTMLElement>('dropzone');
  const driveOpen = byId<HTMLButtonElement>('driveOpen');
  const bgA = byId<HTMLElement>('bgA');
  const bgB = byId<HTMLElement>('bgB');
  const themeMeta = document.getElementById('themeColor') as HTMLMetaElement | null;

  const toggleButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.js-toggle'));
  const prevButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.js-prev'));
  const nextButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.js-next'));

  const recordCtx = recordCanvas.getContext('2d');
  const bigCtx = bigCanvas.getContext('2d');
  if (!recordCtx || !bigCtx) {
    throw new Error('Este navegador não suporta canvas 2D.');
  }

  recordCanvas.width = IMAGE_W * 2;
  recordCanvas.height = IMAGE_H * 2;

  const rootStyle = document.documentElement.style;

  /* ------------------------------------------------------------------ */
  /* Estado                                                              */
  /* ------------------------------------------------------------------ */

  const tracks: Track[] = [];
  let current = -1;
  let playing = false;
  let volume = 0.8;
  let seeking = false;
  let modalOpen = false;
  let lastFocused: Element | null = null;
  let statusTimer = 0;
  let markColor = DEFAULT_MARK;
  let pendingDelete: string | null = null;
  let pendingTimer = 0;

  // Animação
  let angle = 0; // rotação atual do disco
  let spinFactor = 0; // 0 = parado, 1 = girando (suaviza partida e parada)
  let energy = 0; // intensidade da música (0 a 1)
  let lastFrame = 0;
  let dirty = true; // força redesenho mesmo parado
  let needsResize = true; // recalcula o tamanho dos canvas

  // Letra na tela
  let lyricsShown: Lyrics | null = null;
  let lyricEls: HTMLElement[] = [];
  let lyricIndex = -2;

  const audio = new Audio();
  audio.preload = 'metadata';
  audio.volume = volume;

  /* ------------------------------------------------------------------ */
  /* Áudio: análise do som (Web Audio API)                               */
  /* ------------------------------------------------------------------ */

  let audioCtx: AudioContext | null = null;
  let analyser: AnalyserNode | null = null;
  let gainNode: GainNode | null = null;
  let freqData: Uint8Array | null = null;

  const ensureAudioGraph = (): void => {
    if (audioCtx) {
      if (audioCtx.state === 'suspended') {
        void audioCtx.resume();
      }
      return;
    }
    try {
      const Ctor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) {
        return;
      }
      const context = new Ctor();
      const source = context.createMediaElementSource(audio);
      const analyserNode = context.createAnalyser();
      analyserNode.fftSize = 512;
      analyserNode.smoothingTimeConstant = 0.6;
      const gain = context.createGain();
      gain.gain.value = volume;

      source.connect(analyserNode);
      analyserNode.connect(gain);
      gain.connect(context.destination);

      audio.volume = 1; // o volume passa a ser controlado pelo GainNode
      audioCtx = context;
      analyser = analyserNode;
      gainNode = gain;
      freqData = new Uint8Array(analyserNode.frequencyBinCount);
      if (context.state === 'suspended') {
        void context.resume();
      }
    } catch (err) {
      console.warn('Análise de áudio indisponível, usando animação simulada.', err);
    }
  };

  const setRangeFill = (input: HTMLInputElement): void => {
    const min = Number(input.min) || 0;
    const max = Number(input.max) || 100;
    const pct = max > min ? ((Number(input.value) - min) / (max - min)) * 100 : 0;
    input.style.setProperty('--pct', `${Math.min(100, Math.max(0, pct))}%`);
  };

  const setVolume = (value: number): void => {
    volume = Math.min(1, Math.max(0, value));
    if (gainNode) {
      gainNode.gain.value = volume;
    } else {
      audio.volume = volume;
    }
    volumeLabel.textContent = `${Math.round(volume * 100)}%`;
    setRangeFill(volumeInput);
  };

  /** Lê o som que está tocando agora e devolve a intensidade suavizada (0 a 1). */
  const sampleEnergy = (dt: number, nowMs: number): number => {
    let target = 0;
    if (playing) {
      if (analyser && freqData) {
        analyser.getByteFrequencyData(freqData);
        let bass = 0;
        for (let i = 0; i < 8; i++) {
          bass += freqData[i];
        }
        bass /= 8 * 255;
        let mid = 0;
        for (let i = 8; i < 48; i++) {
          mid += freqData[i];
        }
        mid /= 40 * 255;
        target = Math.min(1, bass * 0.75 + mid * 0.95);
      } else {
        // Sem análise de áudio: pulsa suavemente para continuar animado.
        target = 0.4 + 0.3 * Math.sin(nowMs * 0.006);
      }
    }
    const rate = target > energy ? 18 : 3; // sobe rápido, desce devagar
    energy += (target - energy) * (1 - Math.exp(-dt * rate));
    return energy;
  };

  /* ------------------------------------------------------------------ */
  /* Leitura binária segura                                              */
  /* ------------------------------------------------------------------ */

  const readBuffer = (blob: Blob): Promise<ArrayBuffer> => {
    if (typeof blob.arrayBuffer === 'function') {
      return blob.arrayBuffer();
    }
    return new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(blob);
    });
  };

  const readBytes = async (blob: Blob, start: number, length: number): Promise<Uint8Array> =>
    new Uint8Array(await readBuffer(blob.slice(start, start + length)));

  const be32 = (b: Uint8Array, o: number): number =>
    b[o] * 0x1000000 + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
  const be24 = (b: Uint8Array, o: number): number => (b[o] << 16) + (b[o + 1] << 8) + b[o + 2];
  const synchsafe = (b: Uint8Array, o: number): number =>
    ((b[o] & 0x7f) << 21) | ((b[o + 1] & 0x7f) << 14) | ((b[o + 2] & 0x7f) << 7) | (b[o + 3] & 0x7f);

  const ascii = (b: Uint8Array, o: number, n: number): string => {
    let s = '';
    for (let i = 0; i < n; i++) {
      s += String.fromCharCode(b[o + i]);
    }
    return s;
  };

  const sniffImage = (b: Uint8Array): string | null => {
    if (b.length < 12) {
      return null;
    }
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
      return 'image/jpeg';
    }
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
      return 'image/png';
    }
    if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) {
      return 'image/gif';
    }
    if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') {
      return 'image/webp';
    }
    if (b[0] === 0x42 && b[1] === 0x4d) {
      return 'image/bmp';
    }
    return null;
  };

  const undoUnsync = (b: Uint8Array): Uint8Array => {
    const out = new Uint8Array(b.length);
    let j = 0;
    for (let i = 0; i < b.length; i++) {
      out[j++] = b[i];
      if (b[i] === 0xff && i + 1 < b.length && b[i + 1] === 0x00) {
        i++;
      }
    }
    return out.subarray(0, j);
  };

  /** Posição logo depois do terminador de texto (ou -1 se não achar). */
  const skipTerminated = (b: Uint8Array, start: number, encoding: number): number => {
    if (encoding === 1 || encoding === 2) {
      for (let i = start; i + 1 < b.length; i += 2) {
        if (b[i] === 0 && b[i + 1] === 0) {
          return i + 2;
        }
      }
      return -1;
    }
    for (let i = start; i < b.length; i++) {
      if (b[i] === 0) {
        return i + 1;
      }
    }
    return -1;
  };

  const decodeText = (b: Uint8Array, encoding: number): string => {
    try {
      let label = 'iso-8859-1';
      if (encoding === 3) {
        label = 'utf-8';
      } else if (encoding === 2) {
        label = 'utf-16be';
      } else if (encoding === 1) {
        label = b[0] === 0xfe && b[1] === 0xff ? 'utf-16be' : 'utf-16le';
      }
      return new TextDecoder(label).decode(b);
    } catch {
      return '';
    }
  };

  /* ------------------------------------------------------------------ */
  /* Letras: formatos .lrc, texto simples, USLT e SYLT                   */
  /* ------------------------------------------------------------------ */

  const cleanLine = (s: string): string =>
    s.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, MAX_LYRIC_CHARS);

  const finishLyrics = (lines: LyricLine[], synced: boolean): Lyrics | null => {
    const kept = lines.slice(0, MAX_LYRIC_LINES);
    if (kept.length < 2) {
      return null;
    }
    if (synced) {
      kept.sort((a, b) => a.time - b.time);
    }
    return { synced, lines: kept };
  };

  const LRC_STAMP = /^\s*\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/;
  const LRC_WORD_STAMP = /<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g;

  const parseLrc = (text: string): Lyrics | null => {
    const lines: LyricLine[] = [];
    const rawLines = text.split(/\r\n|\r|\n/, MAX_LYRIC_LINES * 2);
    for (const raw of rawLines) {
      if (raw.length > MAX_LYRIC_CHARS * 2) {
        continue;
      }
      let rest = raw;
      const times: number[] = [];
      for (let k = 0; k < 8; k++) {
        const m = LRC_STAMP.exec(rest);
        if (!m) {
          break;
        }
        const frac = m[3] ? Number(`0.${m[3]}`) : 0;
        times.push(Number(m[1]) * 60 + Number(m[2]) + frac);
        rest = rest.slice(m[0].length);
      }
      if (times.length === 0) {
        continue;
      }
      const lineText = cleanLine(rest.replace(LRC_WORD_STAMP, ''));
      for (const time of times) {
        lines.push({ time, text: lineText });
      }
    }
    return finishLyrics(lines, true);
  };

  const parsePlain = (text: string): Lyrics | null => {
    const lines = text
      .split(/\r\n|\r|\n/, MAX_LYRIC_LINES * 2)
      .map(cleanLine)
      .filter((l) => l.length > 0)
      .map((l) => ({ time: 0, text: l }));
    return finishLyrics(lines, false);
  };

  const parseUslt = (d: Uint8Array): Lyrics | null => {
    if (d.length < 6) {
      return null;
    }
    const encoding = d[0];
    const p = skipTerminated(d, 4, encoding);
    if (p < 0) {
      return null;
    }
    const text = decodeText(d.subarray(p), encoding);
    return parseLrc(text) || parsePlain(text);
  };

  const parseSylt = (d: Uint8Array): Lyrics | null => {
    if (d.length < 8 || d[4] !== 2) {
      return null; // só aceita tempo em milissegundos
    }
    const encoding = d[0];
    const term = encoding === 1 || encoding === 2 ? 2 : 1;
    let p = skipTerminated(d, 6, encoding);
    if (p < 0) {
      return null;
    }
    const lines: LyricLine[] = [];
    while (p < d.length && lines.length < MAX_LYRIC_LINES) {
      const end = skipTerminated(d, p, encoding);
      if (end < 0 || end + 4 > d.length) {
        break;
      }
      lines.push({
        time: be32(d, end) / 1000,
        text: cleanLine(decodeText(d.subarray(p, end - term), encoding)),
      });
      p = end + 4;
    }
    return finishLyrics(lines, true);
  };

  interface Picture {
    type: number;
    image: Uint8Array;
  }

  const parseApic = (data: Uint8Array, v22: boolean): Picture | null => {
    if (data.length < 8) {
      return null;
    }
    let p = 0;
    const encoding = data[p++];
    if (v22) {
      p += 3; // formato da imagem (JPG/PNG)
    } else {
      while (p < data.length && data[p] !== 0) {
        p++;
      }
      p++; // fim do tipo MIME
    }
    const type = data[p++];
    const after = skipTerminated(data, p, encoding);
    if (after < 0 || after >= data.length) {
      return null;
    }
    return { type, image: data.subarray(after) };
  };

  /* ------------------------------------------------------------------ */
  /* Leitura das etiquetas do arquivo (MP3, FLAC e M4A/MP4)              */
  /* ------------------------------------------------------------------ */

  const FRAME_KINDS = new Map<string, 'pic' | 'text' | 'sync' | 'title' | 'artist'>([
    ['APIC', 'pic'],
    ['PIC', 'pic'],
    ['USLT', 'text'],
    ['ULT', 'text'],
    ['SYLT', 'sync'],
    ['SLT', 'sync'],
    ['TIT2', 'title'],
    ['TT2', 'title'],
    ['TPE1', 'artist'],
    ['TP1', 'artist'],
  ]);

  const emptyTags = (): TagInfo => ({ cover: null, lyrics: null, title: '', artist: '' });

  /** Quadro de texto (título/artista): só o primeiro valor, sem caracteres estranhos. */
  const parseTextFrame = (d: Uint8Array): string =>
    d.length < 2 ? '' : cleanLine(decodeText(d.subarray(1), d[0]).split('\u0000')[0]);

  const readId3 = async (file: Blob): Promise<TagInfo> => {
    const result = emptyTags();
    const head = await readBytes(file, 0, 10);
    if (head.length < 10 || ascii(head, 0, 3) !== 'ID3') {
      return result;
    }
    const ver = head[3];
    const flags = head[5];
    const size = synchsafe(head, 6);
    if (ver < 2 || ver > 4 || size <= 0 || size > MAX_TAG_BYTES) {
      return result;
    }
    let tag = await readBytes(file, 10, size);
    if (flags & 0x80 && ver < 4) {
      tag = undoUnsync(tag);
    }
    let pos = 0;
    if (flags & 0x40 && ver >= 3) {
      pos = ver === 3 ? 4 + be32(tag, 0) : synchsafe(tag, 0);
    }
    const idLen = ver === 2 ? 3 : 4;
    const hdrLen = ver === 2 ? 6 : 10;
    let bestPic: Picture | null = null;
    let synced: Lyrics | null = null;
    let plain: Lyrics | null = null;
    let title = '';
    let artist = '';

    while (pos + hdrLen <= tag.length) {
      if (tag[pos] === 0) {
        break; // área de preenchimento
      }
      const kind = FRAME_KINDS.get(ascii(tag, pos, idLen));
      let fsize: number;
      if (ver === 2) {
        fsize = be24(tag, pos + 3);
      } else if (ver === 3) {
        fsize = be32(tag, pos + 4);
      } else {
        fsize = synchsafe(tag, pos + 4);
      }
      const f2 = ver >= 3 ? tag[pos + 9] : 0;
      pos += hdrLen;
      if (!(fsize > 0) || pos + fsize > tag.length) {
        break;
      }
      if (kind) {
        let data = tag.subarray(pos, pos + fsize);
        let usable = true;
        if (ver === 3 && f2 & 0xc0) {
          usable = false; // comprimido ou criptografado
        }
        if (ver === 4) {
          if (f2 & 0x0c) {
            usable = false;
          } else {
            if (f2 & 0x40) {
              data = data.subarray(1); // identificador de grupo
            }
            if (f2 & 0x01) {
              data = data.subarray(4); // indicador de tamanho
            }
            if (f2 & 0x02) {
              data = undoUnsync(data);
            }
          }
        }
        if (usable) {
          if (kind === 'pic') {
            const pic = parseApic(data, ver === 2);
            if (pic && sniffImage(pic.image) && (!bestPic || (pic.type === 3 && bestPic.type !== 3))) {
              bestPic = pic;
            }
          } else if (kind === 'sync') {
            synced = synced || parseSylt(data);
          } else if (kind === 'text') {
            plain = plain || parseUslt(data);
          } else if (kind === 'title') {
            title = title || parseTextFrame(data);
          } else {
            artist = artist || parseTextFrame(data);
          }
        }
      }
      pos += fsize;
    }
    result.cover = bestPic ? bestPic.image : null;
    result.lyrics = synced || plain;
    result.title = title;
    result.artist = artist;
    return result;
  };

  const le32 = (b: Uint8Array, o: number): number =>
    b[o] + (b[o + 1] << 8) + (b[o + 2] << 16) + b[o + 3] * 0x1000000;

  /** Comentários Vorbis do FLAC: TITLE, ARTIST e LYRICS. */
  const parseVorbis = (d: Uint8Array, info: TagInfo): void => {
    let p = 4 + le32(d, 0);
    if (p + 4 > d.length) {
      return;
    }
    const count = le32(d, p);
    p += 4;
    for (let i = 0; i < count && i < 200 && p + 4 <= d.length; i++) {
      const n = le32(d, p);
      p += 4;
      if (n > d.length - p) {
        break;
      }
      const entry = decodeText(d.subarray(p, p + n), 3);
      p += n;
      const eq = entry.indexOf('=');
      if (eq < 1) {
        continue;
      }
      const key = entry.slice(0, eq).toUpperCase();
      const value = entry.slice(eq + 1);
      if (key === 'TITLE' && !info.title) {
        info.title = cleanLine(value);
      } else if (key === 'ARTIST' && !info.artist) {
        info.artist = cleanLine(value);
      } else if ((key === 'LYRICS' || key === 'UNSYNCEDLYRICS') && !info.lyrics && value.length <= MAX_LYRICS_RESPONSE) {
        info.lyrics = parseLrc(value) || parsePlain(value);
      }
    }
  };

  const readFlac = async (file: Blob): Promise<TagInfo> => {
    const info = emptyTags();
    let off = 4;
    let best: Picture | null = null;
    for (let guard = 0; guard < 128; guard++) {
      const h = await readBytes(file, off, 4);
      if (h.length < 4) {
        break;
      }
      const last = (h[0] & 0x80) !== 0;
      const type = h[0] & 0x7f;
      const len = be24(h, 1);
      if (type === 4 && len > 8 && len < MAX_TAG_BYTES) {
        parseVorbis(await readBytes(file, off + 4, len), info);
      } else if (type === 6 && len > 40 && len < MAX_TAG_BYTES) {
        const d = await readBytes(file, off + 4, len);
        if (d.length === len) {
          const picType = be32(d, 0);
          const mimeLen = be32(d, 4);
          let p = 8 + mimeLen;
          if (p + 4 <= d.length) {
            const descLen = be32(d, p);
            p += 4 + descLen + 16;
            if (p + 4 <= d.length) {
              const dataLen = be32(d, p);
              p += 4;
              if (dataLen > 0 && p + dataLen <= d.length) {
                const image = d.subarray(p, p + dataLen);
                if (sniffImage(image) && (!best || (picType === 3 && best.type !== 3))) {
                  best = { type: picType, image };
                }
              }
            }
          }
        }
      }
      off += 4 + len;
      if (last) {
        break;
      }
    }
    info.cover = best ? best.image : null;
    return info;
  };

  interface Range {
    s: number;
    e: number;
  }

  /** Procura átomos filhos de um tipo dentro de um intervalo (M4A/MP4). */
  const childAtoms = (buf: Uint8Array, ranges: Range[], name: string): Range[] => {
    const found: Range[] = [];
    for (const r of ranges) {
      let p = r.s;
      while (p + 8 <= r.e) {
        let size = be32(buf, p);
        let hdr = 8;
        if (size === 1 && p + 16 <= r.e) {
          size = be32(buf, p + 8) * 0x100000000 + be32(buf, p + 12);
          hdr = 16;
        } else if (size === 0) {
          size = r.e - p;
        }
        if (size < hdr || p + size > r.e) {
          break;
        }
        if (ascii(buf, p + 4, 4) === name) {
          found.push({ s: p + hdr, e: p + size });
        }
        p += size;
      }
    }
    return found;
  };

  const readMp4 = async (file: Blob): Promise<TagInfo> => {
    const info = emptyTags();
    let off = 0;
    for (let guard = 0; guard < 256; guard++) {
      const h = await readBytes(file, off, 16);
      if (h.length < 8) {
        break;
      }
      let size = be32(h, 0);
      let hdr = 8;
      if (size === 1 && h.length >= 16) {
        size = be32(h, 8) * 0x100000000 + be32(h, 12);
        hdr = 16;
      } else if (size === 0) {
        size = file.size - off;
      }
      if (size < hdr) {
        break;
      }
      if (ascii(h, 4, 4) === 'moov') {
        if (size > MAX_TAG_BYTES * 2) {
          break;
        }
        const buf = await readBytes(file, off + hdr, size - hdr);
        let ranges: Range[] = [{ s: 0, e: buf.length }];
        ranges = childAtoms(buf, ranges, 'udta');
        ranges = childAtoms(buf, ranges, 'meta').map((r) => ({ s: r.s + 4, e: r.e }));
        const ilst = childAtoms(buf, ranges, 'ilst');

        const textOf = (name: string): string => {
          for (const r of childAtoms(buf, childAtoms(buf, ilst, name), 'data')) {
            const t = decodeText(buf.subarray(r.s + 8, r.e), 3);
            if (t) {
              return t;
            }
          }
          return '';
        };
        info.title = cleanLine(textOf('\u00a9nam'));
        info.artist = cleanLine(textOf('\u00a9ART'));
        const lyr = textOf('\u00a9lyr');
        if (lyr && lyr.length <= MAX_LYRICS_RESPONSE) {
          info.lyrics = parseLrc(lyr) || parsePlain(lyr);
        }
        for (const r of childAtoms(buf, childAtoms(buf, ilst, 'covr'), 'data')) {
          const image = buf.subarray(r.s + 8, r.e);
          if (sniffImage(image)) {
            info.cover = image;
            break;
          }
        }
        return info;
      }
      off += size;
    }
    return info;
  };

  const readTags = async (file: Blob): Promise<TagInfo> => {
    try {
      const head = await readBytes(file, 0, 12);
      if (ascii(head, 0, 3) === 'ID3') {
        return await readId3(file);
      }
      if (ascii(head, 0, 4) === 'fLaC') {
        return await readFlac(file);
      }
      if (head.length >= 8 && ascii(head, 4, 4) === 'ftyp') {
        return await readMp4(file);
      }
    } catch (err) {
      console.warn('Não foi possível ler as etiquetas do arquivo.', err);
    }
    return emptyTags();
  };

  const getTags = (track: Track): Promise<TagInfo> => {
    if (!track.tags) {
      track.tags = readTags(track.file);
    }
    return track.tags;
  };

  /* ------------------------------------------------------------------ */
  /* Letra pela internet (LRCLIB), com limites de segurança              */
  /* ------------------------------------------------------------------ */

  const safeText = (value: unknown): string =>
    typeof value === 'string' && value.length > 0 && value.length <= MAX_LYRICS_RESPONSE ? value : '';

  /** Tira "(Official Video)", "[HD]", número da faixa etc. para a busca achar a música. */
  const cleanForSearch = (s: string): string =>
    s
      .replace(/[([][^)\]]*[)\]]/g, ' ')
      .replace(/^\d{1,3}\s*[-.)_]\s*/, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);

  /** Uma busca no LRCLIB. Devolve null se não achou; lança erro se a rede falhou. */
  const searchLyrics = async (params: URLSearchParams, wanted: number): Promise<Lyrics | null> => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(`${LYRICS_API}?${params.toString()}`, {
        signal: controller.signal,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        headers: { Accept: 'application/json' },
      });
      if (res.status === 404) {
        return null;
      }
      if (!res.ok) {
        throw new Error(`Serviço de letras respondeu ${res.status}`);
      }
      const data: unknown = await res.json();
      if (!Array.isArray(data)) {
        return null;
      }
      let bestSynced = '';
      let bestPlain = '';
      let bestScore = Infinity;
      for (const item of data.slice(0, 10)) {
        if (typeof item !== 'object' || item === null) {
          continue;
        }
        const entry = item as Record<string, unknown>;
        const synced = safeText(entry.syncedLyrics);
        const plain = safeText(entry.plainLyrics);
        if (!synced && !plain) {
          continue;
        }
        const duration = typeof entry.duration === 'number' ? entry.duration : NaN;
        const known = Number.isFinite(wanted) && Number.isFinite(duration);
        const diff = known ? Math.abs(duration - wanted) : 5;
        if (diff > 15) {
          continue; // outra versão da música
        }
        const score = diff + (synced ? 0 : 1000);
        if (score < bestScore) {
          bestScore = score;
          bestSynced = synced;
          bestPlain = plain;
        }
      }
      return (bestSynced && parseLrc(bestSynced)) || (bestPlain ? parsePlain(bestPlain) : null);
    } finally {
      window.clearTimeout(timer);
    }
  };

  /** Procura a letra pelo artista e título (até 2 tentativas). */
  const fetchOnlineLyrics = async (
    artist: string,
    title: string,
    wanted: number
  ): Promise<{ lyrics: Lyrics | null; failed: boolean }> => {
    const name = cleanForSearch(title);
    const by = cleanForSearch(artist);
    if (!name || typeof fetch !== 'function') {
      return { lyrics: null, failed: false };
    }
    const attempts: URLSearchParams[] = [];
    if (by) {
      attempts.push(new URLSearchParams({ track_name: name, artist_name: by }));
    }
    attempts.push(new URLSearchParams({ q: by ? `${by} ${name}` : name }));
    try {
      for (const params of attempts) {
        const lyrics = await searchLyrics(params, wanted);
        if (lyrics) {
          return { lyrics, failed: false };
        }
      }
      return { lyrics: null, failed: false };
    } catch {
      return { lyrics: null, failed: true }; // sem internet, bloqueado ou fora do ar
    }
  };

  /* ------------------------------------------------------------------ */
  /* Cores da capa                                                       */
  /* ------------------------------------------------------------------ */

  const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));

  const rgbToHsl = (r8: number, g8: number, b8: number): [number, number, number] => {
    const r = r8 / 255;
    const g = g8 / 255;
    const b = b8 / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    const d = max - min;
    let h = 0;
    let s = 0;
    if (d > 0) {
      s = clamp(d / (1 - Math.abs(2 * l - 1)), 0, 1);
      if (max === r) {
        h = ((g - b) / d) % 6;
      } else if (max === g) {
        h = (b - r) / d + 2;
      } else {
        h = (r - g) / d + 4;
      }
      h *= 60;
      if (h < 0) {
        h += 360;
      }
    }
    return [h, s, l];
  };

  const hsl = (h: number, s: number, l: number): string =>
    `hsl(${Math.round(h)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%)`;
  const hsla = (h: number, s: number, l: number, a: number): string =>
    `hsla(${Math.round(h)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%, ${a})`;

  const hslToHex = (h: number, s: number, l: number): string => {
    const k = (n: number): number => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = (n: number): number => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    const hex = (v: number): string => Math.round(v * 255).toString(16).padStart(2, '0');
    return `#${hex(f(0))}${hex(f(8))}${hex(f(4))}`;
  };

  const normalizeHue = (deg: number): number => {
    let d = ((deg % 360) + 360) % 360;
    if (d > 180) {
      d -= 360;
    }
    return d;
  };

  /** Descobre as cores principais da capa e monta o tema da página. */
  const computeTheme = (data: Uint8ClampedArray): Theme => {
    const N = 18;
    const weight: number[] = new Array<number>(N).fill(0);
    const hueSum: number[] = new Array<number>(N).fill(0);
    const satSum: number[] = new Array<number>(N).fill(0);
    let vividSum = 0;
    let count = 0;

    for (let i = 0; i + 3 < data.length; i += 4) {
      if (data[i + 3] < 128) {
        continue;
      }
      const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
      const vivid = s * (1 - Math.abs(2 * l - 1));
      vividSum += vivid;
      count++;
      const b = Math.min(N - 1, Math.floor((h / 360) * N));
      const wt = vivid * vivid;
      weight[b] += wt;
      hueSum[b] += wt * h;
      satSum[b] += wt * s;
    }

    const colorfulness = count > 0 ? vividSum / count : 0;
    let b1 = 0;
    for (let b = 1; b < N; b++) {
      if (weight[b] > weight[b1]) {
        b1 = b;
      }
    }

    // Capas sem cor (preto e branco / cinza): tema neutro
    if (colorfulness < 0.07 || weight[b1] <= 0) {
      const h = 38;
      return {
        vars: {
          '--accent': hsl(h, 0.1, 0.72),
          '--accent-soft': hsl(h, 0.1, 0.86),
          '--text': hsl(h, 0.08, 0.95),
          '--muted': hsl(h, 0.06, 0.74),
          '--bg-a': hsl(h, 0.06, 0.16),
          '--bg-b': hsl(h, 0.05, 0.07),
          '--glass': hsla(h, 0.06, 0.08, 0.52),
          '--line': hsla(h, 0.1, 0.9, 0.2),
          '--track-on': hsla(h, 0.1, 0.72, 0.2),
          '--on-accent': hsl(h, 0.1, 0.09),
          '--glow': hsla(h, 0.1, 0.72, 0.3),
          '--hue-shift': '0deg',
          '--sat-mul': '0.3',
        },
        mark: hsl(h, 0.08, 0.34),
        meta: hslToHex(h, 0.05, 0.07),
      };
    }

    const h1 = hueSum[b1] / weight[b1];
    const s1 = clamp(satSum[b1] / weight[b1], 0.5, 0.9);

    // Segunda cor: a mais forte que seja bem diferente da primeira
    let b2 = -1;
    for (let b = 0; b < N; b++) {
      const diff = Math.abs(b - b1);
      const dist = Math.min(diff, N - diff);
      if (b !== b1 && dist >= 3 && weight[b] > weight[b1] * 0.15 && (b2 < 0 || weight[b] > weight[b2])) {
        b2 = b;
      }
    }
    const h2 = b2 >= 0 ? hueSum[b2] / weight[b2] : (h1 + 40) % 360;
    const s2 = b2 >= 0 ? clamp(satSum[b2] / weight[b2], 0.4, 0.85) : s1;

    const satMul = clamp(0.55 + colorfulness * 3, 0.6, 1.45);

    return {
      vars: {
        '--accent': hsl(h1, s1, 0.64),
        '--accent-soft': hsl(h1, clamp(s1 + 0.05, 0, 0.95), 0.8),
        '--text': hsl(h1, 0.3, 0.95),
        '--muted': hsl(h1, 0.22, 0.76),
        '--bg-a': hsl(h1, clamp(s1 * 0.55, 0.12, 0.5), 0.17),
        '--bg-b': hsl(h2, clamp(s2 * 0.5, 0.1, 0.45), 0.07),
        '--glass': hsla(h1, 0.3, 0.08, 0.52),
        '--line': hsla(h1, 0.4, 0.85, 0.22),
        '--track-on': hsla(h1, s1, 0.6, 0.22),
        '--on-accent': hsl(h1, 0.45, 0.09),
        '--glow': hsla(h1, s1, 0.6, 0.35),
        '--hue-shift': `${Math.round(normalizeHue(h1 - 32))}deg`,
        '--sat-mul': satMul.toFixed(2),
      },
      mark: hsl(h1, 0.62, 0.38),
      meta: hslToHex(h2, clamp(s2 * 0.5, 0.1, 0.45), 0.07),
    };
  };

  const loadImage = (url: string): Promise<HTMLImageElement> =>
    new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Imagem inválida'));
      img.src = url;
    });

  const drawSquare = (g: CanvasRenderingContext2D, img: HTMLImageElement, size: number): void => {
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    const side = Math.min(w, h);
    g.drawImage(img, (w - side) / 2, (h - side) / 2, side, side, 0, 0, size, size);
  };

  const buildCover = async (blob: Blob): Promise<Cover | null> => {
    const url = URL.createObjectURL(blob);
    try {
      const img = await loadImage(url);
      if (!img.naturalWidth || !img.naturalHeight) {
        throw new Error('Imagem vazia');
      }
      const small = document.createElement('canvas');
      small.width = 48;
      small.height = 48;
      const sctx = small.getContext('2d', { willReadFrequently: true });
      if (!sctx) {
        throw new Error('Canvas indisponível');
      }
      drawSquare(sctx, img, 48);
      const theme = computeTheme(sctx.getImageData(0, 0, 48, 48).data);

      let bg = url;
      try {
        const c = document.createElement('canvas');
        c.width = 192;
        c.height = 192;
        const cctx = c.getContext('2d');
        if (cctx) {
          drawSquare(cctx, img, 192);
          bg = c.toDataURL('image/jpeg', 0.85);
        }
      } catch {
        bg = url;
      }
      return { url, mime: blob.type || 'image/jpeg', bg, theme };
    } catch (err) {
      console.warn('Não foi possível usar esta capa.', err);
      URL.revokeObjectURL(url);
      return null;
    }
  };

  /* ------------------------------------------------------------------ */
  /* Aplicação do tema (fundo, cores, vitrola)                           */
  /* ------------------------------------------------------------------ */

  let bgActive: HTMLElement = bgB;

  const setBackground = (url: string | null): void => {
    if (!url) {
      bgA.classList.remove('is-on');
      bgB.classList.remove('is-on');
      return;
    }
    const nextEl = bgActive === bgA ? bgB : bgA;
    nextEl.style.backgroundImage = `url("${url}")`;
    nextEl.classList.add('is-on');
    bgActive.classList.remove('is-on');
    bgActive = nextEl;
  };

  const setNowCover = (cover: Cover | null): void => {
    if (cover) {
      nowCover.style.backgroundImage = `url("${cover.bg}")`;
      nowCover.dataset.empty = 'false';
      nowCover.textContent = '';
    } else {
      nowCover.style.backgroundImage = '';
      nowCover.dataset.empty = 'true';
      nowCover.textContent = '♪';
    }
  };

  const applyTheme = (cover: Cover | null): void => {
    if (cover) {
      for (const key of THEME_KEYS) {
        rootStyle.setProperty(key, cover.theme.vars[key]);
      }
      rootStyle.setProperty('--cover-bg', `url("${cover.bg}")`);
      markColor = cover.theme.mark;
    } else {
      for (const key of THEME_KEYS) {
        rootStyle.removeProperty(key);
      }
      rootStyle.removeProperty('--cover-bg');
      markColor = DEFAULT_MARK;
    }
    if (themeMeta) {
      themeMeta.content = cover ? cover.theme.meta : DEFAULT_META;
    }
    setBackground(cover ? cover.bg : null);
    setNowCover(cover);
    dirty = true;
  };

  /* ------------------------------------------------------------------ */
  /* Desenho do disco                                                    */
  /* ------------------------------------------------------------------ */

  const fitText = (g: CanvasRenderingContext2D, text: string, maxWidth: number): string => {
    if (g.measureText(text).width <= maxWidth) {
      return text;
    }
    let t = text;
    while (t.length > 1 && g.measureText(`${t}…`).width > maxWidth) {
      t = t.slice(0, -1);
    }
    return `${t.replace(/\s+$/, '')}…`;
  };

  /** Desenha um disco de vinil centrado em (0,0) com raio R, girado em `rot`. */
  const paintRecord = (
    g: CanvasRenderingContext2D,
    R: number,
    rot: number,
    text: RecordText | null
  ): void => {
    g.save();
    g.rotate(rot);

    // Corpo do disco
    const body = g.createRadialGradient(0, 0, R * 0.2, 0, 0, R);
    body.addColorStop(0, '#262626');
    body.addColorStop(0.6, '#151515');
    body.addColorStop(1, '#0a0a0a');
    g.fillStyle = body;
    g.beginPath();
    g.arc(0, 0, R, 0, TAU);
    g.fill();

    // Sulcos finos
    g.lineWidth = Math.max(0.12, R * 0.004);
    g.strokeStyle = 'rgba(255, 255, 255, 0.05)';
    g.beginPath();
    for (let r = R * 0.38; r < R * 0.97; r += R * 0.016) {
      g.moveTo(r, 0);
      g.arc(0, 0, r, 0, TAU);
    }
    g.stroke();

    // Separações entre faixas
    g.strokeStyle = 'rgba(255, 255, 255, 0.1)';
    g.lineWidth = Math.max(0.2, R * 0.007);
    g.beginPath();
    for (const f of [0.55, 0.71, 0.85]) {
      g.moveTo(R * f, 0);
      g.arc(0, 0, R * f, 0, TAU);
    }
    g.stroke();

    // Reflexos de luz (giram junto com o disco, deixando o movimento visível)
    g.fillStyle = 'rgba(255, 255, 255, 0.075)';
    for (const a of [0, Math.PI]) {
      g.beginPath();
      g.moveTo(0, 0);
      g.arc(0, 0, R * 0.98, a - 0.28, a + 0.28);
      g.closePath();
      g.fill();
    }

    // Borda
    g.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    g.lineWidth = Math.max(0.2, R * 0.006);
    g.beginPath();
    g.arc(0, 0, R * 0.993, 0, TAU);
    g.stroke();

    // Rótulo central
    const L = R * 0.34;
    const label = g.createRadialGradient(0, 0, 0, 0, 0, L);
    label.addColorStop(0, '#f8f2e4');
    label.addColorStop(1, '#e2d5b8');
    g.fillStyle = label;
    g.beginPath();
    g.arc(0, 0, L, 0, TAU);
    g.fill();

    g.strokeStyle = 'rgba(120, 80, 40, 0.55)';
    g.lineWidth = Math.max(0.2, R * 0.01);
    g.beginPath();
    g.arc(0, 0, L * 0.93, 0, TAU);
    g.stroke();

    // Marca colorida (acompanha a capa e mostra bem a rotação)
    g.fillStyle = markColor;
    g.beginPath();
    g.arc(0, 0, L * 0.84, -0.6, 0.6);
    g.arc(0, 0, L * 0.68, 0.6, -0.6, true);
    g.closePath();
    g.fill();

    if (text) {
      g.fillStyle = '#3b2a1c';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.font = `700 ${L * 0.15}px Georgia, "Times New Roman", serif`;
      g.fillText(fitText(g, text.title, L * 1.0), 0, -L * 0.3);
      g.font = `600 ${L * 0.1}px "Segoe UI", Arial, sans-serif`;
      g.fillStyle = 'rgba(59, 42, 28, 0.75)';
      g.fillText('33⅓ RPM', 0, L * 0.34);
    }

    // Eixo
    g.fillStyle = '#c9c9c9';
    g.beginPath();
    g.arc(0, 0, Math.max(0.5, R * 0.024), 0, TAU);
    g.fill();
    g.fillStyle = '#6d6d6d';
    g.beginPath();
    g.arc(0, 0, Math.max(0.25, R * 0.01), 0, TAU);
    g.fill();

    g.restore();
  };

  const currentTitle = (): string => (current >= 0 ? tracks[current].title : APP_NAME);

  const drawMain = (): void => {
    const g = recordCtx;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, recordCanvas.width, recordCanvas.height);
    const s = recordCanvas.width / IMAGE_W;
    g.setTransform(s, 0, 0, s, 0, 0);
    g.translate(RECORD.cx, RECORD.cy);
    g.scale(1, RECORD.ry / RECORD.rx); // achata o círculo na perspectiva da foto
    paintRecord(g, RECORD.rx, angle, null);
  };

  const drawBig = (): void => {
    const size = bigCanvas.width;
    if (size === 0) {
      return;
    }
    const g = bigCtx;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, size, size);
    g.translate(size / 2, size / 2);
    paintRecord(g, size * 0.485, angle, { title: currentTitle() });
  };

  /** Ajusta a resolução dos canvas ao tamanho real na tela (nítido e leve). */
  const syncCanvasSizes = (): void => {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const mainW = recordCanvas.clientWidth;
    if (mainW > 0) {
      const px = clamp(Math.round(mainW * dpr), MAIN_MIN, MAIN_MAX);
      if (recordCanvas.width !== px) {
        recordCanvas.width = px;
        recordCanvas.height = Math.round((px * IMAGE_H) / IMAGE_W);
      }
    }
    if (modalOpen) {
      const bigW = bigCanvas.clientWidth;
      if (bigW > 0) {
        const px = Math.round(bigW * Math.min(dpr, 2));
        if (bigCanvas.width !== px) {
          bigCanvas.width = px;
          bigCanvas.height = px;
        }
      }
    }
    dirty = true;
  };

  /* ------------------------------------------------------------------ */
  /* Letra na tela                                                       */
  /* ------------------------------------------------------------------ */

  const setLyricsMessage = (message: string): void => {
    lyricsShown = null;
    lyricEls = [];
    lyricIndex = -2;
    lyricsList.textContent = '';
    lyricsList.hidden = true;
    lyricsMsg.textContent = message;
    lyricsMsg.hidden = false;
  };

  const lyricIndexAt = (lyrics: Lyrics, time: number, duration: number): number => {
    const n = lyrics.lines.length;
    if (!lyrics.synced) {
      return Number.isFinite(duration) && duration > 0 ? Math.min(n - 1, Math.floor((time / duration) * n)) : 0;
    }
    let lo = 0;
    let hi = n - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lyrics.lines[mid].time <= time) {
        found = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return found;
  };

  /** Destaca a linha atual e faz a letra subir até ela. */
  const updateLyrics = (force: boolean): void => {
    if (!lyricsShown) {
      return;
    }
    const idx = lyricIndexAt(lyricsShown, audio.currentTime, audio.duration);
    if (idx === lyricIndex && !force) {
      return;
    }
    if (lyricIndex >= 0 && lyricEls[lyricIndex]) {
      lyricEls[lyricIndex].classList.remove('is-active');
    }
    lyricIndex = idx;
    if (idx >= 0 && lyricEls[idx]) {
      lyricEls[idx].classList.add('is-active');
    }
    const target = lyricEls[Math.max(0, idx)];
    if (target) {
      const offset = target.offsetTop + target.offsetHeight / 2 - lyricsBox.clientHeight / 2;
      lyricsList.style.transform = `translateY(${-Math.max(0, offset)}px)`;
    }
  };

  const renderLyrics = (lyrics: Lyrics): void => {
    lyricsList.textContent = '';
    lyricEls = lyrics.lines.map((line) => {
      const li = document.createElement('li');
      li.className = 'lyrics__line';
      li.textContent = line.text || '♪';
      lyricsList.appendChild(li);
      return li;
    });
    lyricsShown = lyrics;
    lyricIndex = -2;
    lyricsMsg.hidden = true;
    lyricsList.hidden = false;
    lyricsList.style.transform = 'translateY(0px)';
    updateLyrics(true);
  };

  /* ------------------------------------------------------------------ */
  /* Laço de animação                                                    */
  /* ------------------------------------------------------------------ */

  const frame = (now: number): void => {
    const dt = Math.min(0.05, Math.max(0, (now - lastFrame) / 1000));
    lastFrame = now;

    if (needsResize) {
      needsResize = false;
      syncCanvasSizes();
      updateLyrics(true);
    }

    spinFactor += ((playing ? 1 : 0) - spinFactor) * (1 - Math.exp(-dt * (playing ? 4 : 1.6)));
    if (!playing && spinFactor < 0.002) {
      spinFactor = 0;
    }
    const e = sampleEnergy(dt, now);

    if (playing) {
      updateLyrics(false);
    }
    if (spinFactor > 0 || playing || dirty) {
      angle = (angle + (BASE_SPEED + e * BOOST_SPEED) * spinFactor * dt) % TAU;
      drawMain();
      if (modalOpen) {
        drawBig();
      }
      dirty = false;
    }
    requestAnimationFrame(frame);
  };

  /* ------------------------------------------------------------------ */
  /* Interface                                                           */
  /* ------------------------------------------------------------------ */

  const formatTime = (seconds: number): string => {
    if (!Number.isFinite(seconds) || seconds < 0) {
      return '0:00';
    }
    const total = Math.floor(seconds);
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  const setStatus = (message: string): void => {
    statusEl.textContent = message;
    window.clearTimeout(statusTimer);
    if (message) {
      statusTimer = window.setTimeout(() => {
        statusEl.textContent = '';
      }, 6000);
    }
  };

  const parseName = (fileName: string): { title: string; artist: string } => {
    const base = fileName.replace(/\.[^.]+$/, '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
    const idx = base.indexOf(' - ');
    if (idx > 0 && idx < base.length - 3) {
      return { artist: base.slice(0, idx).trim(), title: base.slice(idx + 3).trim() };
    }
    return { title: base || 'Música sem nome', artist: '' };
  };

    const updateStateLabels = (): void => {
    let label = 'Nenhuma música';
    if (current >= 0) {
      label = playing ? 'Tocando agora' : 'Pausado';
    }
    nowEyebrow.textContent = label;
    modalState.textContent = current >= 0 ? label : 'Nenhum disco';
    stage.setAttribute(
      'aria-label',
      current >= 0 ? `Abrir o disco: ${tracks[current].title}` : 'Abrir o disco'
    );
  };

  const setPlayingUI = (value: boolean): void => {
    playing = value;
    for (const btn of toggleButtons) {
      btn.dataset.playing = String(value);
      btn.setAttribute('aria-label', value ? 'Pausar' : 'Tocar');
    }
    updateStateLabels();
    try {
      if ('mediaSession' in navigator) {
        navigator.mediaSession.playbackState = value ? 'playing' : 'paused';
      }
    } catch {
      // ignorado: nem todo navegador oferece controles na tela de bloqueio
    }
    dirty = true;
  };

  const refreshMediaSession = (): void => {
    try {
      if (!('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') {
        return;
      }
      if (current < 0) {
        navigator.mediaSession.metadata = null;
        return;
      }
      const t = tracks[current];
      const artwork = t.cover ? [{ src: t.cover.url, sizes: '512x512', type: t.cover.mime }] : [];
      navigator.mediaSession.metadata = new MediaMetadata({
        title: t.title,
        artist: t.artist,
        album: APP_NAME,
        artwork,
      });
    } catch {
      // ignorado
    }
  };

  const updateNowPlaying = (): void => {
    const t = current >= 0 ? tracks[current] : null;
    const title = t ? t.title : 'Nenhuma música carregada';
    const artist = t ? t.artist : '';
    nowTitle.textContent = title;
    nowArtist.textContent = artist;
    modalTitle.textContent = title;
    modalArtist.textContent = artist;
    document.title = t ? `${t.title} — ${APP_NAME}` : APP_NAME;
    updateStateLabels();
    refreshMediaSession();
    dirty = true;
  };

  const trashIcon = (): SVGSVGElement => {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'M9 3h6l1 2h4v2H4V5h4l1-2zM6 9h12l-1 12H7L6 9z');
    path.setAttribute('fill', 'currentColor');
    svg.appendChild(path);
    return svg;
  };

  const trackTag = (t: Track): string => {
    if (t.saved) {
      return 'Offline';
    }
    return t.source === 'stream' ? 'Online' : 'Não salva';
  };

  const renderPlaylist = (): void => {
    playlistEl.textContent = '';
    emptyMsg.hidden = tracks.length > 0;
    tracks.forEach((t, i) => {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'track';
      if (i === current) {
        btn.setAttribute('aria-current', 'true');
      }
      const head = document.createElement('span');
      head.className = 'track__head';
      const title = document.createElement('span');
      title.className = 'track__title';
      title.textContent = t.title;
      const tag = document.createElement('span');
      tag.className = 'track__tag';
      tag.textContent = trackTag(t);
      head.append(title, tag);
      btn.appendChild(head);
      if (t.artist) {
        const artist = document.createElement('span');
        artist.className = 'track__artist';
        artist.textContent = t.artist;
        btn.appendChild(artist);
      }
      btn.addEventListener('click', () => loadTrack(i, true));
      li.appendChild(btn);

      // A lixeira aparece na música selecionada; o segundo toque confirma.
      if (i === current) {
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'track__del';
        if (pendingDelete === t.id) {
          del.classList.add('is-confirm');
          del.textContent = 'Apagar?';
          del.setAttribute('aria-label', `Confirmar: apagar ${t.title}`);
        } else {
          del.appendChild(trashIcon());
          del.setAttribute('aria-label', `Apagar ${t.title}`);
        }
        del.addEventListener('click', () => askDelete(t));
        li.appendChild(del);
      }
      playlistEl.appendChild(li);
    });
  };

  const updateSeek = (): void => {
    const dur = audio.duration;
    const cur = audio.currentTime;
    timeCurrent.textContent = formatTime(cur);
    timeTotal.textContent = formatTime(dur);
    if (!seeking) {
      seek.value = Number.isFinite(dur) && dur > 0 ? String(Math.round((cur / dur) * 1000)) : '0';
    }
    setRangeFill(seek);
  };

  const onTime = (): void => {
    updateSeek();
    updateLyrics(false);
  };

  /* ------------------------------------------------------------------ */
  /* Capa e letra de cada música                                         */
  /* ------------------------------------------------------------------ */

  interface TrackOptions {
    id?: string;
    source?: 'local' | 'drive' | 'stream';
    driveId?: string;
    md5?: string;
    modified?: string;
    addedAt?: number;
    saved?: boolean;
    title?: string;
    artist?: string;
  }

  const createTrack = (file: Blob, name: string, options: TrackOptions = {}): Track => {
    const parsed = parseName(name);
    return {
      id: options.id || newId(),
      name,
      source: options.source || 'local',
      driveId: options.driveId || '',
      md5: options.md5 || '',
      modified: options.modified || '',
      addedAt: options.addedAt || Date.now(),
      saved: options.saved === true,
      file,
      url: URL.createObjectURL(file),
      title: options.title || parsed.title,
      artist: options.artist === undefined ? parsed.artist : options.artist,
      tags: null,
      cover: null,
      coverPromise: null,
      lyrics: null,
      lyricsPromise: null,
      lyricsDone: false,
      lyricsFailed: false,
    };
  };

  const resolveCover = (track: Track): Promise<void> => {
    if (!track.coverPromise) {
      track.coverPromise = (async () => {
        try {
          const { cover } = await getTags(track);
          const mime = cover ? sniffImage(cover) : null;
          track.cover = cover && mime ? await buildCover(new Blob([cover], { type: mime })) : null;
        } catch (err) {
          console.warn('Falha ao preparar a capa.', err);
        }
      })();
    }
    return track.coverPromise;
  };

  const syncTheme = async (): Promise<void> => {
    if (current < 0) {
      applyTheme(null);
      return;
    }
    const track = tracks[current];
    await resolveCover(track);
    if (tracks[current] !== track) {
      return; // o usuário já trocou de música
    }
    applyTheme(track.cover);
    refreshMediaSession();
  };

  /** Usa o título e o artista gravados no arquivo (mais certos que o nome do arquivo). */
  const applyTags = async (track: Track): Promise<boolean> => {
    const tags = await getTags(track);
    let changed = false;
    if (tags.title && tags.title !== track.title) {
      track.title = tags.title;
      changed = true;
    }
    if (tags.artist && tags.artist !== track.artist) {
      track.artist = tags.artist;
      changed = true;
    }
    return changed;
  };

  const loadTags = async (list: Track[]): Promise<void> => {
    let changed = false;
    for (const track of list) {
      changed = (await applyTags(track)) || changed;
    }
    if (changed) {
      renderPlaylist();
      updateNowPlaying();
    }
  };

  const waitForDuration = (): Promise<void> =>
    new Promise<void>((resolve) => {
      if (Number.isFinite(audio.duration)) {
        resolve();
        return;
      }
      const done = (): void => {
        window.clearTimeout(timer);
        audio.removeEventListener('loadedmetadata', done);
        resolve();
      };
      const timer = window.setTimeout(done, 2000);
      audio.addEventListener('loadedmetadata', done);
    });

  /** Ordem: letra com tempo no arquivo, internet, letra simples no arquivo. */
  const resolveLyrics = (track: Track): Promise<void> => {
    if (!track.lyricsPromise) {
      track.lyricsDone = false;
      track.lyricsPromise = (async () => {
        let lyrics: Lyrics | null = null;
        let failed = false;
        try {
          const embedded = (await getTags(track)).lyrics;
          if (embedded && embedded.synced) {
            lyrics = embedded;
          } else {
            await waitForDuration();
            const wanted = tracks[current] === track ? audio.duration : NaN;
            const online = await fetchOnlineLyrics(track.artist, track.title, wanted);
            failed = online.failed;
            lyrics = online.lyrics && online.lyrics.synced ? online.lyrics : embedded || online.lyrics;
          }
        } catch (err) {
          console.warn('Falha ao preparar a letra.', err);
        }
        track.lyrics = lyrics;
        track.lyricsFailed = failed && !lyrics;
        track.lyricsDone = true;
        if (track.lyricsFailed) {
          track.lyricsPromise = null; // tenta de novo na próxima vez que a música for aberta
        }
      })();
    }
    return track.lyricsPromise;
  };

  const showLyrics = async (): Promise<void> => {
    if (current < 0) {
      setLyricsMessage('A letra da música aparece aqui.');
      return;
    }
    const track = tracks[current];
    if (await applyTags(track)) {
      renderPlaylist();
      if (tracks[current] === track) {
        updateNowPlaying();
      }
    }
    if (tracks[current] !== track) {
      return;
    }
    const pending = resolveLyrics(track);
    if (!track.lyricsDone) {
      setLyricsMessage('Procurando a letra…');
    }
    await pending;
    if (tracks[current] !== track) {
      return;
    }
    if (track.lyrics) {
      renderLyrics(track.lyrics);
    } else {
      setLyricsMessage(
        track.lyricsFailed
          ? 'Não consegui buscar a letra agora. Verifique a internet.'
          : 'Letra não encontrada para esta música.'
      );
    }
  };

  /* ------------------------------------------------------------------ */
  /* Reprodução                                                          */
  /* ------------------------------------------------------------------ */

  const play = async (): Promise<void> => {
    if (current < 0) {
      if (tracks.length === 0) {
        setStatus('Adicione uma música primeiro.');
        return;
      }
      loadTrack(0, false);
    }
    ensureAudioGraph();
    try {
      await audio.play();
    } catch (err) {
      const name = err instanceof DOMException ? err.name : '';
      if (name === 'NotAllowedError') {
        setStatus('Toque no botão ▶ para começar a música.');
      } else if (name !== 'AbortError') {
        setStatus('Não foi possível tocar este arquivo.');
      }
    }
  };

  const toggle = (): void => {
    if (audio.paused) {
      void play();
    } else {
      audio.pause();
    }
  };

  function loadTrack(index: number, autoplay: boolean): void {
    if (index < 0 || index >= tracks.length) {
      return;
    }
    current = index;
    if (tracks[index].saved) {
      void setSetting('lastTrack', tracks[index].id);
    }
    audio.src = tracks[index].url;
    audio.load();
    updateNowPlaying();
    renderPlaylist();
    updateSeek();
    void syncTheme();
    void showLyrics();
    if (autoplay) {
      void play();
    }
  }

  const next = (): void => {
    if (current + 1 < tracks.length) {
      loadTrack(current + 1, true);
    } else if (current >= 0) {
      audio.currentTime = 0;
      audio.pause();
    }
  };

  const previous = (): void => {
    if (current < 0) {
      return;
    }
    if (audio.currentTime > 3 || current === 0) {
      audio.currentTime = 0;
    } else {
      loadTrack(current - 1, true);
    }
  };

  const addFiles = (list: File[]): void => {
    const room = Math.max(0, MAX_TRACKS - tracks.length);
    const files = list.filter((f) => f.type.startsWith('audio/') || AUDIO_EXT.test(f.name)).slice(0, room);
    if (files.length === 0) {
      setStatus(room === 0 ? 'Limite de músicas na playlist atingido.' : 'Nenhum arquivo de áudio válido foi selecionado.');
      return;
    }
    const firstNew = tracks.length;
    const added = files.map((f) => createTrack(f, f.name));
    for (const track of added) {
      tracks.push(track);
    }
    setStatus(added.length === 1 ? 'Salvando a música no aparelho…' : `Salvando ${added.length} músicas no aparelho…`);
    void saveAll(added);
    void loadTags(added);
    if (current < 0) {
      loadTrack(firstNew, true);
    } else {
      renderPlaylist();
    }
  };

  /* ------------------------------------------------------------------ */
  /* Biblioteca permanente (IndexedDB), lixeira e Google Drive           */
  /* ------------------------------------------------------------------ */

  const saveErrorMessage = (err: unknown): string =>
    err instanceof DOMException && err.name === 'QuotaExceededError'
      ? 'Sem espaço no aparelho para guardar a música.'
      : 'Não foi possível guardar a música no aparelho.';

  const persistTrack = async (track: Track): Promise<boolean> => {
    try {
      const mime = track.file.type;
      await saveTrack({
        id: track.id,
        name: track.name,
        title: track.title,
        artist: track.artist,
        mime,
        size: track.file.size,
        source: track.source === 'drive' ? 'drive' : 'local',
        driveId: track.driveId,
        md5: track.md5,
        modified: track.modified,
        addedAt: track.addedAt,
        blob: track.file,
      });
      track.saved = true;
      void requestPersistentStorage();
      if (tracks[current] === track) {
        void setSetting('lastTrack', track.id);
      }
      return true;
    } catch (err) {
      track.saved = false;
      setStatus(saveErrorMessage(err));
      return false;
    }
  };

  const saveAll = async (list: Track[]): Promise<void> => {
    let failed = 0;
    for (const track of list) {
      if (!(await persistTrack(track))) {
        failed++;
      }
    }
    renderPlaylist();
    if (failed === 0) {
      setStatus(list.length === 1 ? 'Música salva no aparelho. Ela toca offline.' : `${list.length} músicas salvas no aparelho. Elas tocam offline.`);
    }
  };

  /** Tira a música da lista e do player (sem mexer no armazenamento). */
  const detachTrack = (index: number): void => {
    const track = tracks[index];
    if (!track) {
      return;
    }
    tracks.splice(index, 1);
    URL.revokeObjectURL(track.url);
    if (index < current) {
      current--;
    } else if (index === current) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      current = -1;
      if (tracks.length > 0) {
        loadTrack(Math.min(index, tracks.length - 1), false);
      } else {
        updateNowPlaying();
        applyTheme(null);
        setLyricsMessage('A letra da música aparece aqui.');
        updateSeek();
      }
    }
    renderPlaylist();
  };

  const askDelete = (track: Track): void => {
    window.clearTimeout(pendingTimer);
    if (pendingDelete !== track.id) {
      pendingDelete = track.id;
      pendingTimer = window.setTimeout(() => {
        pendingDelete = null;
        renderPlaylist();
      }, 4000);
      renderPlaylist();
      return;
    }
    pendingDelete = null;
    void (async () => {
      if (track.saved) {
        try {
          await deleteTrack(track.id);
        } catch {
          setStatus('Não foi possível apagar a música do aparelho.');
          renderPlaylist();
          return;
        }
      }
      const index = tracks.indexOf(track);
      if (index >= 0) {
        detachTrack(index);
      }
      setStatus('Música apagada.');
    })();
  };

  /** Guarda (ou atualiza) uma música baixada do Google Drive. */
  const importDriveFile = async (blob: Blob, info: DriveFileInfo): Promise<boolean> => {
    const index = tracks.findIndex((t) => t.source === 'drive' && t.driveId === info.driveId);
    if (index >= 0) {
      const old = tracks[index];
      const updated = createTrack(blob, info.name, {
        id: old.id,
        source: 'drive',
        driveId: info.driveId,
        md5: info.md5,
        modified: info.modified,
        addedAt: old.addedAt,
      });
      if (!(await persistTrack(updated))) {
        URL.revokeObjectURL(updated.url);
        return false;
      }
      tracks[index] = updated;
      URL.revokeObjectURL(old.url);
      if (index === current) {
        loadTrack(index, false);
      }
      renderPlaylist();
      void loadTags([updated]);
      return true;
    }
    const track = createTrack(blob, info.name, {
      source: 'drive',
      driveId: info.driveId,
      md5: info.md5,
      modified: info.modified,
    });
    if (!(await persistTrack(track))) {
      URL.revokeObjectURL(track.url);
      return false;
    }
    tracks.push(track);
    renderPlaylist();
    void loadTags([track]);
    if (current < 0) {
      loadTrack(tracks.length - 1, false);
    }
    return true;
  };

  const playDriveStream = (blob: Blob, name: string): void => {
    const track = createTrack(blob, name, { source: 'stream' });
    const old = tracks.findIndex((t) => t.source === 'stream');
    tracks.push(track);
    void loadTags([track]);
    loadTrack(tracks.length - 1, true);
    if (old >= 0) {
      detachTrack(old);
    }
  };

  const driveHost: DriveHost = {
    setStatus,
    imported: () => {
      const map = new Map<string, string>();
      for (const t of tracks) {
        if (t.source === 'drive' && t.saved) {
          map.set(t.driveId, t.md5);
        }
      }
      return map;
    },
    importFile: importDriveFile,
    playLocal: (driveId) => {
      const index = tracks.findIndex((t) => t.source === 'drive' && t.driveId === driveId);
      if (index >= 0) {
        loadTrack(index, true);
      }
    },
    playStream: playDriveStream,
  };

  /** Ao abrir o app: volta a biblioteca salva e as configurações. */
  const restoreLibrary = async (): Promise<void> => {
    const savedVolume = await getSetting<number>('volume');
    if (typeof savedVolume === 'number' && savedVolume >= 0 && savedVolume <= 1) {
      volumeInput.value = String(Math.round(savedVolume * 100));
      setVolume(savedVolume);
    }
    if (!(await storageAvailable())) {
      setStatus('O navegador não permite guardar músicas neste modo. Elas valem só enquanto o app estiver aberto.');
      return;
    }
    try {
      const stored = (await listTracks()).sort((a, b) => a.addedAt - b.addedAt);
      const known = new Set(tracks.map((t) => t.id));
      const restored = stored
        .filter((rec) => !known.has(rec.id))
        .map((rec) =>
          createTrack(rec.blob, rec.name, {
            id: rec.id,
            source: rec.source,
            driveId: rec.driveId,
            md5: rec.md5,
            modified: rec.modified,
            addedAt: rec.addedAt,
            saved: true,
            title: rec.title,
            artist: rec.artist,
          })
        );
      tracks.unshift(...restored);
      if (current >= 0) {
        current += restored.length;
      }
      renderPlaylist();
      void loadTags(restored);
      const last = await getSetting<string>('lastTrack');
      if (current < 0 && last) {
        const index = tracks.findIndex((t) => t.id === last);
        if (index >= 0) {
          loadTrack(index, false);
        }
      }
    } catch (err) {
      console.warn('Não foi possível abrir a biblioteca salva.', err);
    }
  };

  /* ------------------------------------------------------------------ */
  /* Janela do disco                                                     */
  /* ------------------------------------------------------------------ */

  const openModal = (): void => {
    if (modalOpen) {
      return;
    }
    lastFocused = document.activeElement;
    modal.hidden = false;
    modalOpen = true;
    document.body.classList.add('no-scroll');
    modalClose.focus();
    needsResize = true;
    dirty = true;
  };

  const closeModal = (): void => {
    if (!modalOpen) {
      return;
    }
    modal.hidden = true;
    modalOpen = false;
    document.body.classList.remove('no-scroll');
    if (lastFocused instanceof HTMLElement) {
      lastFocused.focus();
    }
  };

  const trapFocus = (ev: KeyboardEvent): void => {
    const focusable = Array.from(
      modalCard.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input:not([disabled])')
    );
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

  /* ------------------------------------------------------------------ */
  /* Eventos                                                             */
  /* ------------------------------------------------------------------ */

  stage.addEventListener('click', openModal);
  modalClose.addEventListener('click', closeModal);
  modalBackdrop.addEventListener('click', closeModal);

  document.addEventListener('keydown', (ev) => {
    if (!modalOpen) {
      return;
    }
    if (ev.key === 'Escape') {
      closeModal();
    } else if (ev.key === 'Tab') {
      trapFocus(ev);
    }
  });

  for (const btn of toggleButtons) {
    btn.addEventListener('click', toggle);
  }
  for (const btn of prevButtons) {
    btn.addEventListener('click', previous);
  }
  for (const btn of nextButtons) {
    btn.addEventListener('click', next);
  }

  fileInput.addEventListener('change', () => {
    const files = Array.from(fileInput.files || []); // copia antes de limpar o input
    fileInput.value = '';
    addFiles(files);
  });

  volumeInput.addEventListener('input', () => setVolume(Number(volumeInput.value) / 100));
  volumeInput.addEventListener('change', () => void setSetting('volume', volume));

  seek.addEventListener('pointerdown', () => {
    seeking = true;
  });
  seek.addEventListener('change', () => {
    seeking = false;
  });
  seek.addEventListener('input', () => {
    const dur = audio.duration;
    if (Number.isFinite(dur) && dur > 0) {
      audio.currentTime = (Number(seek.value) / 1000) * dur;
      onTime();
    }
  });

  audio.addEventListener('play', () => setPlayingUI(true));
  audio.addEventListener('pause', () => setPlayingUI(false));
  audio.addEventListener('timeupdate', onTime);
  audio.addEventListener('seeked', onTime);
  audio.addEventListener('loadedmetadata', onTime);
  audio.addEventListener('durationchange', onTime);
  audio.addEventListener('ended', () => {
    setPlayingUI(false);
    next();
  });
  audio.addEventListener('error', () => {
    if (current >= 0) {
      setStatus('Não foi possível ler este arquivo de áudio.');
    }
    setPlayingUI(false);
  });

  // Tamanho da tela mudou (girar o celular, redimensionar a janela)
  const markResize = (): void => {
    needsResize = true;
  };
  window.addEventListener('resize', markResize);
  window.addEventListener('orientationchange', markResize);
  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(markResize);
    observer.observe(recordCanvas);
    observer.observe(bigCanvas);
    observer.observe(lyricsBox);
  }

  // Controles na tela de bloqueio / fones (quando o navegador oferece)
  try {
    if ('mediaSession' in navigator) {
      navigator.mediaSession.setActionHandler('play', () => void play());
      navigator.mediaSession.setActionHandler('pause', () => audio.pause());
      navigator.mediaSession.setActionHandler('previoustrack', previous);
      navigator.mediaSession.setActionHandler('nexttrack', next);
    }
  } catch {
    // ignorado
  }

  // Arrastar e soltar arquivos na página (computador)
  const hasFiles = (ev: DragEvent): boolean =>
    Array.from((ev.dataTransfer && ev.dataTransfer.types) || []).includes('Files');

  window.addEventListener('dragover', (ev) => {
    if (hasFiles(ev)) {
      ev.preventDefault();
      dropzone.hidden = false;
    }
  });
  window.addEventListener('dragleave', (ev) => {
    if (ev.relatedTarget === null) {
      dropzone.hidden = true;
    }
  });
  window.addEventListener('drop', (ev) => {
    if (hasFiles(ev)) {
      ev.preventDefault();
      dropzone.hidden = true;
      addFiles(Array.from((ev.dataTransfer && ev.dataTransfer.files) || []));
    }
  });

  /* ------------------------------------------------------------------ */
  /* Início                                                              */
  /* ------------------------------------------------------------------ */

  initIntro();
  registerServiceWorker();
  const drive = initDrive(driveHost);
  driveOpen.addEventListener('click', drive.open);
  void restoreLibrary();

  setVolume(volume);
  setRangeFill(seek);
  renderPlaylist();
  updateNowPlaying();
  setPlayingUI(false);
  updateSeek();
  requestAnimationFrame((t) => {
    lastFrame = t;
    frame(t);
  });
})();
