/**
 * Снимок всего экрана монитора.
 *
 * `getDisplayMedia` — единственный браузерный способ снять не вкладку, а
 * физический экран (вместе с другими окнами). Пользователь сам выбирает, что
 * снимать: монитор, окно или вкладку; без подтверждения браузер этого не даёт.
 * Поэтому вызов делается прямо из обработчика кнопки, а не в момент отправки
 * замечания.
 *
 * Панель замечания на время кадра прячется (как и в остальных снимках), а слой
 * разметки остаётся: если в кадр попало окно браузера, разметка будет видна.
 */

import type { ScreenShot } from "./capture";
import { CAPTURE_SKIP_ATTR } from "./capture";

/** Больше этого по стороне не рендерим: защита от гигантских рабочих столов. */
const MAX_SIDE = 8192;
/** Лимит сервера — 6 МиБ; оставляем запас на служебные заголовки. */
const MAX_JPEG_BYTES = 5.5 * 1024 * 1024;
const JPEG_QUALITY = 0.85;

export type MonitorCaptureOptions = {
  /** Что спрятать на время кадра. По умолчанию — панель модуля. */
  hideSelector?: string;
  /** Пауза, чтобы браузер успел перерисовать кадр без панели. */
  settleMs?: number;
};

export async function captureMonitor(options: MonitorCaptureOptions = {}): Promise<ScreenShot> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getDisplayMedia) {
    throw new Error("Браузер не поддерживает снимок экрана монитора");
  }

  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { displaySurface: "monitor" },
    audio: false,
  });

  try {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await waitForFrame(video);
    await video.play().catch(() => undefined);

    const hidden = hideNodes(options.hideSelector || `[${CAPTURE_SKIP_ATTR}]`);
    try {
      await settle(options.settleMs ?? 120);
      return renderJpeg(video);
    } finally {
      hidden.restore();
    }
  } finally {
    stream.getTracks().forEach((track) => track.stop());
  }
}

/** Ждём метаданные и первый кадр: у потока они приходят не сразу. */
function waitForFrame(video: HTMLVideoElement): Promise<void> {
  if (video.videoWidth > 0 && video.videoHeight > 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      cleanup();
      reject(new Error("Не дождались кадра с экрана"));
    }, 8000);
    const onReady = () => {
      if (!video.videoWidth || !video.videoHeight) return;
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error("Не удалось прочитать поток с экрана"));
    };
    const cleanup = () => {
      window.clearTimeout(timeout);
      video.removeEventListener("loadedmetadata", onReady);
      video.removeEventListener("loadeddata", onReady);
      video.removeEventListener("canplay", onReady);
      video.removeEventListener("error", onError);
    };
    video.addEventListener("loadedmetadata", onReady);
    video.addEventListener("loadeddata", onReady);
    video.addEventListener("canplay", onReady);
    video.addEventListener("error", onError);
  });
}

function hideNodes(selector: string): { restore: () => void } {
  const nodes = findNodes(selector);
  const previous = nodes.map((node) => node.style.visibility);
  nodes.forEach((node) => {
    node.style.visibility = "hidden";
  });
  return {
    restore: () => {
      nodes.forEach((node, index) => {
        node.style.visibility = previous[index];
      });
    },
  };
}

/** Ищем и в обычном DOM, и в открытых shadow root: расширение живёт в них. */
function findNodes(selector: string): HTMLElement[] {
  const found: HTMLElement[] = [];
  const visit = (root: Document | ShadowRoot | Element) => {
    found.push(...Array.from(root.querySelectorAll<HTMLElement>(selector)));
    root.querySelectorAll("*").forEach((element) => {
      const shadow = (element as HTMLElement).shadowRoot;
      if (shadow) visit(shadow);
    });
  };
  visit(document);
  return found;
}

function settle(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => window.setTimeout(resolve, ms));
    });
  });
}

/** Рисуем кадр в JPEG; при переполнении лимита постепенно уменьшаем. */
function renderJpeg(video: HTMLVideoElement): ScreenShot {
  const sourceWidth = video.videoWidth;
  const sourceHeight = video.videoHeight;
  if (!sourceWidth || !sourceHeight) throw new Error("Пустой кадр с экрана");

  let width = sourceWidth;
  let height = sourceHeight;
  const side = Math.max(width, height);
  if (side > MAX_SIDE) {
    const scale = MAX_SIDE / side;
    width = Math.round(width * scale);
    height = Math.round(height * scale);
  }

  let dataUrl = "";
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Браузер не дал canvas для снимка монитора");
    context.fillStyle = "#000000";
    context.fillRect(0, 0, width, height);
    context.drawImage(video, 0, 0, width, height);
    dataUrl = canvas.toDataURL("image/jpeg", JPEG_QUALITY);
    if (dataUrlBytes(dataUrl) <= MAX_JPEG_BYTES) {
      return { dataUrl, width, height };
    }
    if (width < 480 || height < 320) break;
    width = Math.round(width * 0.8);
    height = Math.round(height * 0.8);
  }

  throw new Error("Снимок монитора слишком большой — уменьшите разрешение экрана");
}

/** Размер JPEG в байтах по длине base64. */
function dataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(",");
  const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.floor((base64.length * 3) / 4) - padding;
}
