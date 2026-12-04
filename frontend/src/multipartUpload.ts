export type MultipartCategory =
  | 'textbook'
  | 'paper'
  | 'thesis'
  | 'source_archive'
  | 'lecture_notes'
  | 'presentation'
  | 'image'
  | 'video';

export type MultipartProgress = {
  bytesUploaded: number;
  totalBytes: number;
  percent: number;
  activePart?: number;
};

export type MultipartUploadResult = {
  uploadId: string;
  fileId: number;
};

export type MultipartResumeRecord = {
  uploadId?: string;
  idempotencyKey: string;
  fileName: string;
  sizeBytes: number;
  lastModified: number;
  category: MultipartCategory;
  mimeType: string;
  updatedAt: number;
};

export const CATEGORY_LIMITS: Record<MultipartCategory, number> = {
  textbook: 200 * 1024 * 1024,
  paper: 200 * 1024 * 1024,
  thesis: 200 * 1024 * 1024,
  source_archive: 200 * 1024 * 1024,
  lecture_notes: 50 * 1024 * 1024,
  presentation: 100 * 1024 * 1024,
  image: 15 * 1024 * 1024,
  video: 500 * 1024 * 1024,
};

export function validateMultipartFile(file: Pick<File, 'name' | 'size' | 'type'>, category: MultipartCategory) {
  if (!Number.isSafeInteger(file.size) || file.size <= 0) throw new Error(`"${file.name}" is not a valid file`);
  if (file.size > CATEGORY_LIMITS[category]) {
    throw new Error(`"${file.name}" exceeds the ${Math.round(CATEGORY_LIMITS[category] / 1024 / 1024)} MiB ${category} limit`);
  }
}

function resumeKey(file: Pick<File, 'name' | 'size' | 'type' | 'lastModified'>, category: MultipartCategory) {
  return `studypath:multipart:${category}:${file.name}:${file.size}:${file.type}:${file.lastModified}`;
}

function authHeaders(extra: Record<string, string> = {}) {
  return {
    Authorization: `Bearer ${localStorage.token || ''}`,
    ...extra,
  };
}

async function requestJson<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api${path}`, options);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new StorageRequestError(body.error || 'Storage request failed', response.status);
  return body as T;
}

class StorageRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'StorageRequestError';
  }
}

async function initiate(file: File, category: MultipartCategory, idempotencyKey: string) {
  return requestJson<{
    uploadId: string;
    state: string;
    expiresAt: string;
    partSizeBytes: number;
    retries: number;
  }>('/storage/uploads/initiate', {
    method: 'POST',
    headers: authHeaders({
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    }),
    body: JSON.stringify({
      category,
      fileName: file.name,
      mimeType: file.type || 'application/octet-stream',
      sizeBytes: file.size,
    }),
  });
}

async function getStatus(uploadId: string) {
  return requestJson<{
    uploadId: string;
    state: string;
    expiresAt: string;
    partSizeBytes: number;
    retries: number;
    fileId: number | null;
    uploadedParts: Array<{ part_number: number; size_bytes: number; etag: string }>;
  }>(`/storage/uploads/${uploadId}/status`, {
    headers: authHeaders(),
  });
}

async function getPartUrl(uploadId: string, partNumber: number, partSizeBytes: number, isLast: number) {
  return requestJson<{ url: string; expiresAt: string }>(
    `/storage/uploads/${uploadId}/parts`,
    {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ partNumber, partSizeBytes, isLast }),
    },
  );
}

function reportPart(uploadId: string, partNumber: number, sizeBytes: number, etag: string) {
  return requestJson<{ ok: boolean }>(
    `/storage/uploads/${uploadId}/parts/${partNumber}`,
    {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ sizeBytes, etag }),
    },
  );
}

function uploadPart(
  url: string,
  blob: Blob,
  signal?: AbortSignal,
  onProgress: (loadedBytes: number) => void = () => {},
): Promise<{ etag: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    const cleanup = () => signal?.removeEventListener('abort', abort);
    xhr.open('PUT', url, true);
    xhr.timeout = 15 * 60 * 1000;
    xhr.onload = () => {
      cleanup();
      if (xhr.status >= 200 && xhr.status < 300) {
        const etag = xhr.getResponseHeader('ETag');
        if (!etag) return reject(new Error('Storage provider did not return an ETag'));
        resolve({ etag });
      } else {
        reject(new Error(`Chunk upload failed with status ${xhr.status}`));
      }
    };
    xhr.onerror = () => {
      cleanup();
      reject(new Error('Network failure while uploading chunk'));
    };
    xhr.ontimeout = () => {
      cleanup();
      reject(new Error('Chunk upload timed out'));
    };
    xhr.onabort = () => {
      cleanup();
      reject(new DOMException('Upload cancelled', 'AbortError'));
    };
    xhr.upload.onprogress = event => onProgress(event.loaded);
    if (signal) {
      if (signal.aborted) {
        xhr.abort();
        reject(new DOMException('Upload cancelled', 'AbortError'));
        return;
      }
      signal.addEventListener('abort', abort, { once: true });
    }
    xhr.send(blob);
  });
}

export class ResumableMultipartUploader {
  private abortController = new AbortController();
  private paused = false;
  private uploadId: string | null = null;
  private running: Promise<MultipartUploadResult> | null = null;

  constructor(
    private readonly file: File,
    private readonly category: MultipartCategory,
    private readonly onProgress: (progress: MultipartProgress) => void = () => {},
  ) {}

  pause() {
    this.paused = true;
  }

  resumeUpload() {
    this.paused = false;
  }

  cancel() {
    this.abortController.abort();
  }

  async abort(): Promise<void> {
    this.cancel();
    const running = this.running;
    if (running) {
      try {
        await running;
      } catch (error) {
        if (!this.abortController.signal.aborted) throw error;
      }
    }
    if (!this.uploadId) {
      localStorage.removeItem(resumeKey(this.file, this.category));
      return;
    }
    await requestJson<{ ok: boolean }>(`/storage/uploads/${this.uploadId}/abort`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: '{}',
    });
    const key = resumeKey(this.file, this.category);
    localStorage.removeItem(key);
    this.uploadId = null;
  }

  async resume(): Promise<MultipartUploadResult> {
    if (this.running) return this.running;
    const running = this.resumeUploadFile();
    this.running = running;
    try {
      return await running;
    } finally {
      if (this.running === running) this.running = null;
    }
  }

  private async resumeUploadFile(): Promise<MultipartUploadResult> {
    validateMultipartFile(this.file, this.category);
    const storageKey = resumeKey(this.file, this.category);
    let uploadId: string | null = null;
    let idempotencyKey = cryptoRandomId();
    try {
      const existing = JSON.parse(localStorage.getItem(storageKey) || 'null') as MultipartResumeRecord | null;
      if (existing?.uploadId) uploadId = existing.uploadId;
      if (existing?.idempotencyKey) idempotencyKey = existing.idempotencyKey;
    } catch {
      uploadId = null;
    }

    let initiation: {
      uploadId: string;
      state: string;
      expiresAt: string;
      partSizeBytes: number;
      retries: number;
    };
    if (uploadId) {
      try {
        const status = await getStatus(uploadId);
        if (status.state === 'finalized' && status.fileId) {
          localStorage.removeItem(storageKey);
          return { uploadId, fileId: status.fileId };
        }
        if (status.state === 'quarantined') {
          throw new StorageRequestError('Upload is unavailable; it was not server-validated', 409);
        }
        if (status.state === 'cancelled' || status.state === 'expired' || status.state === 'failed') {
          uploadId = null;
          idempotencyKey = cryptoRandomId();
        }
      } catch (error) {
        if (!(error instanceof StorageRequestError) || error.status !== 404) throw error;
        uploadId = null;
        idempotencyKey = cryptoRandomId();
      }
    }

    if (!uploadId) {
      localStorage.setItem(storageKey, JSON.stringify({
        idempotencyKey,
        fileName: this.file.name,
        sizeBytes: this.file.size,
        lastModified: this.file.lastModified,
        category: this.category,
        mimeType: this.file.type,
        updatedAt: Date.now(),
      } satisfies MultipartResumeRecord));
      initiation = await initiate(this.file, this.category, idempotencyKey);
      uploadId = initiation.uploadId;
    } else {
      const status = await getStatus(uploadId);
      if (status.state === 'finalized' && status.fileId) {
        localStorage.removeItem(storageKey);
        this.uploadId = null;
        return { uploadId, fileId: status.fileId };
      }
      initiation = {
        uploadId,
        state: status.state,
        expiresAt: status.expiresAt,
        partSizeBytes: status.partSizeBytes,
        retries: status.retries,
      };
    }
    this.uploadId = uploadId;

    localStorage.setItem(storageKey, JSON.stringify({
      uploadId,
      idempotencyKey,
      fileName: this.file.name,
      sizeBytes: this.file.size,
      lastModified: this.file.lastModified,
      category: this.category,
      mimeType: this.file.type,
      updatedAt: Date.now(),
    } satisfies MultipartResumeRecord));

    if (this.abortController.signal.aborted) {
      await requestJson<{ ok: boolean }>(`/storage/uploads/${uploadId}/abort`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: '{}',
      });
      localStorage.removeItem(storageKey);
      this.uploadId = null;
      throw new DOMException('Upload cancelled', 'AbortError');
    }

    const status = await getStatus(uploadId);
    const completedParts = new Map(
      status.uploadedParts.map(part => [part.part_number, part]),
    );
    const partSize = initiation.partSizeBytes;
    const partsCount = Math.ceil(this.file.size / partSize);
    let bytesUploaded = 0;
    for (const part of status.uploadedParts) bytesUploaded += Number(part.size_bytes);
    const inFlightBytes = new Map<number, number>();
    const publishProgress = (activePart?: number) => {
      const currentBytes = Math.min(
        this.file.size,
        bytesUploaded + [...inFlightBytes.values()].reduce((total, size) => total + size, 0),
      );
      this.onProgress({
        bytesUploaded: currentBytes,
        totalBytes: this.file.size,
        percent: this.file.size ? currentBytes / this.file.size * 100 : 0,
        ...(activePart === undefined ? {} : { activePart }),
      });
    };
    publishProgress();

    const concurrency = 3;
    for (let batchStart = 1; batchStart <= partsCount; batchStart += concurrency) {
      if (this.abortController.signal.aborted) throw new DOMException('Upload cancelled', 'AbortError');
      while (this.paused) {
        await new Promise(resolve => setTimeout(resolve, 100));
        if (this.abortController.signal.aborted) throw new DOMException('Upload cancelled', 'AbortError');
      }
      const batch = Array.from(
        { length: Math.min(concurrency, partsCount - batchStart + 1) },
        (_, offset) => batchStart + offset,
      ).filter(partNumber => !completedParts.has(partNumber));
      await Promise.all(batch.map(async (partNumber): Promise<void> => {
        const start = (partNumber - 1) * partSize;
        const end = Math.min(start + partSize, this.file.size);
        const blob = this.file.slice(start, end);
        const isLast = end === this.file.size ? 1 : 0;
        let lastError: unknown;
        let etag = '';
        for (let attempt = 0; attempt < initiation.retries; attempt++) {
          try {
            const part = await getPartUrl(uploadId, partNumber, blob.size, isLast);
            const uploaded = await uploadPart(
              part.url,
              blob,
              this.abortController.signal,
              loadedBytes => {
                inFlightBytes.set(partNumber, Math.min(blob.size, loadedBytes));
                publishProgress(partNumber);
              },
            );
            await reportPart(uploadId, partNumber, blob.size, uploaded.etag);
            etag = uploaded.etag;
            completedParts.set(partNumber, { part_number: partNumber, size_bytes: blob.size, etag });
            bytesUploaded += blob.size;
            inFlightBytes.delete(partNumber);
            publishProgress(partNumber);
            break;
          } catch (error) {
            lastError = error;
            inFlightBytes.delete(partNumber);
            publishProgress(partNumber);
            if (this.abortController.signal.aborted) throw error;
            if (attempt + 1 < initiation.retries) {
              await new Promise(resolve => setTimeout(resolve, Math.min(3000, 300 * 2 ** attempt)));
            }
          }
        }
        if (!etag) throw lastError instanceof Error ? lastError : new Error(`Failed to upload part ${partNumber}`);
      }));
    }

    const completion = await requestJson<{ ok: boolean; fileId: number }>(
      `/storage/uploads/${uploadId}/complete`,
      {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          parts: [...completedParts.entries()].map(([partNumber, part]) => ({
            partNumber,
            sizeBytes: part.size_bytes,
            etag: part.etag,
          })),
        }),
      },
    );
    localStorage.removeItem(storageKey);
    this.uploadId = null;
    return { uploadId, fileId: completion.fileId };
  }
}

function cryptoRandomId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
