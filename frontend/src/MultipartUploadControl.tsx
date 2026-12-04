import { useCallback, useRef, useState } from 'react';
import {
  ResumableMultipartUploader,
  type MultipartCategory,
  type MultipartProgress,
  type MultipartUploadResult,
} from './api';

export function useMultipartUpload() {
  const uploader = useRef<ResumableMultipartUploader | null>(null);
  const [progress, setProgress] = useState<MultipartProgress | null>(null);
  const [busy, setBusy] = useState(false);
  const [paused, setPaused] = useState(false);

  const upload = useCallback(async (file: File, category: MultipartCategory): Promise<MultipartUploadResult> => {
    const active = new ResumableMultipartUploader(file, category, setProgress);
    uploader.current = active;
    setPaused(false);
    setBusy(true);
    setProgress({ bytesUploaded: 0, totalBytes: file.size, percent: 0 });
    try {
      const result = await active.resume();
      uploader.current = null;
      setProgress(null);
      setPaused(false);
      return result;
    } finally {
      setBusy(false);
    }
  }, []);

  const pause = useCallback(() => {
    uploader.current?.pause();
    setPaused(true);
  }, []);

  const resume = useCallback(() => {
    uploader.current?.resumeUpload();
    setPaused(false);
  }, []);

  const cancel = useCallback(async () => {
    const active = uploader.current;
    if (!active) return;
    await active.abort();
    uploader.current = null;
    setProgress(null);
    setPaused(false);
    setBusy(false);
  }, []);

  return { upload, pause, resume, cancel, busy, paused, progress };
}

export function MultipartUploadStatus({
  progress,
  onPause,
  onResume,
  onCancel,
  paused = false,
  disabled = false,
}: {
  progress: MultipartProgress | null;
  onPause?: () => void;
  onResume?: () => void;
  onCancel: () => void;
  paused?: boolean;
  disabled?: boolean;
}) {
  if (!progress) return null;
  return (
    <div role="status" aria-live="polite">
      <progress value={progress.bytesUploaded} max={progress.totalBytes} />
      <span>{Math.round(progress.percent)}% uploaded</span>
      {onPause && onResume && (
        <button type="button" className="pill alt sm" disabled={disabled} onClick={paused ? onResume : onPause}>
          {paused ? 'Resume upload' : 'Pause upload'}
        </button>
      )}
      <button type="button" className="pill alt sm" disabled={disabled} onClick={onCancel}>
        Cancel upload
      </button>
    </div>
  );
}
