import type { GifInspectionResult, ImageMatrix } from '../core';

const VIDEO_TIMEOUT_MS = 15_000;
const VIDEO_MIME: Record<string, string> = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/mp4', webm: 'video/webm' };

export interface VideoSource {
  blob: Blob;
  width: number;
  height: number;
  duration: number;
}

export function isVideoFile(file: File): boolean {
  return file.type.startsWith('video/') || (file.name.split('.').pop()?.toLowerCase() ?? '') in VIDEO_MIME;
}

function waitFor(video: HTMLVideoElement, event: 'loadeddata' | 'seeked', start: () => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const finish = (error?: Error): void => {
      clearTimeout(timer);
      video.removeEventListener(event, onDone);
      video.removeEventListener('error', onError);
      if (error) reject(error);
      else resolve();
    };
    const onDone = (): void => finish();
    const onError = (): void =>
      finish(new Error('읽을 수 없는 영상 형식입니다. H.264 MP4로 다시 저장하거나 GIF 파일을 지정하세요.'));
    const timer = setTimeout(() => finish(new Error('영상을 읽는 데 시간이 너무 오래 걸립니다.')), VIDEO_TIMEOUT_MS);
    video.addEventListener(event, onDone);
    video.addEventListener('error', onError);
    start();
  });
}

async function openVideo(blob: Blob): Promise<{ video: HTMLVideoElement; close: () => void }> {
  const url = URL.createObjectURL(blob);
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  const close = (): void => {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  };
  try {
    await waitFor(video, 'loadeddata', () => {
      video.src = url;
    });
    if (video.videoWidth === 0 || !Number.isFinite(video.duration) || video.duration <= 0) {
      throw new Error('영상 크기나 길이를 읽을 수 없습니다. H.264 MP4로 다시 저장하거나 GIF 파일을 지정하세요.');
    }
    return { video, close };
  } catch (err) {
    close();
    throw err;
  }
}

export async function readVideoSource(file: File): Promise<VideoSource> {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  // Chromium은 video/quicktime을 거절하지만 내용이 H.264면 mp4로 열 수 있다.
  const blob = new Blob([file], { type: VIDEO_MIME[ext] ?? (file.type || 'video/mp4') });
  const { video, close } = await openVideo(blob);
  const source = { blob, width: video.videoWidth, height: video.videoHeight, duration: video.duration };
  close();
  return source;
}

/** 분할 계획은 원본 크기만 쓰므로 영상을 불투명한 GIF처럼 넘긴다. */
export function videoAsInspection(source: VideoSource): GifInspectionResult {
  return {
    ok: true,
    signature: 'GIF89a',
    width: source.width,
    height: source.height,
    frameCount: 0,
    loopCount: 0,
    frames: [],
    transparencyIssue: null,
  };
}

/** 영상을 출력 크기에 맞춰 그려 주는 함수와 정리 함수를 만든다. */
export async function createVideoFrameReader(
  source: VideoSource,
  width: number,
  height: number,
  matrix: ImageMatrix | null,
): Promise<{ getFrame: (timeSec: number) => Promise<Uint8ClampedArray>; close: () => void }> {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2D 캔버스 컨텍스트를 생성하지 못했습니다.');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  const { video, close } = await openVideo(source.blob);
  const [a, b, c, d, e, f] = matrix ?? [width, 0, 0, height, 0, 0];

  return {
    close,
    getFrame: async (timeSec) => {
      await waitFor(video, 'seeked', () => {
        video.currentTime = timeSec;
      });
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.setTransform(a, b, c, d, e, f);
      ctx.drawImage(video, 0, 0, 1, 1);
      return ctx.getImageData(0, 0, width, height).data;
    },
  };
}
