import { expect, test, type Locator, type Page, type Route } from '@playwright/test';

const userId = '11111111-1111-1111-1111-111111111111';
const fakeJwt = `header.${btoa(JSON.stringify({ sub: userId, exp: 2000000000 }))}.signature`;
const fileId = 7001;
const folderId = 5;
const MiB = 1024 * 1024;

type ApiCall = {
  path: string;
  method: string;
  contentType: string;
  authorization: string;
  body: any;
};

type NoteImageMockConfig = {
  uploadResponse?: { id: number; url: string | null; state: 'available' | 'unavailable' };
  imageUrlResponses?: Array<{ state: 'available'; url: string } | { state: 'unavailable' }>;
  imageUrlDelayMs?: number;
  initialNoteContent?: string;
};

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
}

async function mockStudyPath(
  page: Page,
  initiateDelayMs = 0,
  seedSavedBook = false,
  partResponseDelayMs = 0,
  failFirstPart = true,
  noteImageMock: NoteImageMockConfig = {},
) {
  const calls: ApiCall[] = [];
  const sessions = new Map<string, { parts: Map<number, { part_number: number; size_bytes: number; etag: string }>; state: string; id: number }>();
  const attempts = new Map<string, number>();
  let nextUpload = 0;
  let nextFile = fileId;
  let nextItem = 80;
  let failingPart: number | null = null;
  let noteContent = noteImageMock.initialNoteContent || '<p>Existing note</p>';

  await page.addInitScript(token => {
    localStorage.setItem('token', token);
    localStorage.setItem('refresh', 'mock-refresh-token');
  }, fakeJwt);

  await page.route('**/api/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api/, '');
    const method = request.method();
    const contentType = request.headers()['content-type'] || '';
    const authorization = request.headers().authorization || '';
    let body: any = null;
    if (contentType.includes('application/json')) {
      try { body = request.postDataJSON(); } catch { body = null; }
    }
    calls.push({ path, method, contentType, authorization, body });

    if (path === '/storage/uploads/initiate' && method === 'POST') {
      if (initiateDelayMs) await new Promise(resolve => setTimeout(resolve, initiateDelayMs));
      const uploadId = `upload-${++nextUpload}`;
      sessions.set(uploadId, { parts: new Map(), state: 'uploading', id: nextFile });
      return json(route, {
        uploadId,
        state: 'uploading',
        expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        partSizeBytes: 10 * MiB,
        retries: 3,
      });
    }

    const statusMatch = path.match(/^\/storage\/uploads\/([^/]+)\/status$/);
    if (statusMatch && method === 'GET') {
      const session = sessions.get(statusMatch[1]);
      return session
        ? json(route, {
          uploadId: statusMatch[1],
          state: session.state,
          expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
          partSizeBytes: 10 * MiB,
          retries: 3,
          fileId: session.state === 'quarantined' ? session.id : null,
          uploadedParts: [...session.parts.values()],
        })
        : json(route, { error: 'Not found' }, 404);
    }

    const partUrlMatch = path.match(/^\/storage\/uploads\/([^/]+)\/parts$/);
    if (partUrlMatch && method === 'POST') {
      return json(route, {
        url: `${url.origin}/mock-b2/${partUrlMatch[1]}/${body.partNumber}`,
        expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
      });
    }

    const partRecordMatch = path.match(/^\/storage\/uploads\/([^/]+)\/parts\/(\d+)$/);
    if (partRecordMatch && method === 'POST') {
      const session = sessions.get(partRecordMatch[1]);
      if (!session) return json(route, { error: 'Not found' }, 404);
      const partNumber = Number(partRecordMatch[2]);
      session.parts.set(partNumber, {
        part_number: partNumber,
        size_bytes: body.sizeBytes,
        etag: body.etag,
      });
      return json(route, { ok: true });
    }

    const completeMatch = path.match(/^\/storage\/uploads\/([^/]+)\/complete$/);
    if (completeMatch && method === 'POST') {
      const session = sessions.get(completeMatch[1]);
      if (!session) return json(route, { error: 'Not found' }, 404);
      session.state = 'available';
      return json(route, { ok: true, fileId: session.id });
    }

    const abortMatch = path.match(/^\/storage\/uploads\/([^/]+)\/abort$/);
    if (abortMatch && method === 'POST') {
      const session = sessions.get(abortMatch[1]);
      if (session) session.state = 'cancelled';
      return json(route, { ok: true });
    }

    if (path === '/me' && method === 'GET') {
      return json(route, {
        id: userId,
        username: 'storage_test',
        full_name: 'Storage Test',
        email: 'storage-test@example.com',
        role: 'student',
        theme: 'ocean',
        avatar_url: null,
        points: 0,
        tier: 'Bronze',
      });
    }
    if (path === '/me/avatar' && method === 'POST') return json(route, { id: userId, avatar_url: '/mock-avatar.png' });
    if (method === 'GET' && path === '/items') {
      return json(route, seedSavedBook && url.searchParams.get('kind') === 'book' ? [{
        id: 80,
        title: 'Saved book',
        author: 'Storage Test',
        has_file: true,
        file_status: 'ready',
        added_at: new Date().toISOString(),
        notes: null,
        tags: [],
        is_favorite: false,
        folder_id: null,
      }] : []);
    }
    if (path === '/items/80/file' && method === 'GET') {
      return json(route, {
        url: 'https://files.example.test/file/99?t=mock-token',
        name: 'saved.bin',
        mime: 'application/octet-stream',
      });
    }
    if (method === 'GET' && (
      path === '/notifications' || path === '/inbox' || path === '/research-fields' || path === '/notes' || path === '/playlists/3/questions' ||
      path === '/messages/22222222-2222-2222-2222-222222222222'
    )) {
      return json(route, []);
    }
    if (method === 'GET' && (path === '/folders' || path === '/notes/collections')) {
      return json(route, [{ id: folderId, parent_id: null, name: 'Storage folder', title: 'Storage folder', notes: 0 }]);
    }
    if (path === '/message-requests') return json(route, []);
    if (path === '/me/activity') return json(route, { items: [], total: 0, next_offset: null });
    if (path === '/conversations/22222222-2222-2222-2222-222222222222') {
      return json(route, { status: 'accepted', i_started: true, user: { id: '22222222-2222-2222-2222-222222222222', username: 'chat_partner' } });
    }
    if (path === '/requests') {
      return json(route, [{
        id: 42,
        username: 'requester',
        title: 'Storage test request',
        status: 'accepted',
        kind: 'book',
        has_stored_file: false,
        created_at: new Date().toISOString(),
      }]);
    }
    if (path === '/courses/1') return json(route, { course: { id: 1, title: 'Storage course' }, playlists: [{ id: 3, title: 'Storage playlist', creator: 'Storage Test', url: '' }], related: [] });
    if (path === '/notes/44' && method === 'GET') {
      return json(route, {
        id: 44,
        title: 'Storage note',
        content: noteContent,
        paper: 'plain',
        color: 'white',
      });
    }
    if (path === '/items' && method === 'POST') {
      return json(route, { id: nextItem++, ...body });
    }
    if (path === '/notes/images' && method === 'POST') {
      return json(route, noteImageMock.uploadResponse || {
        id: 88,
        url: '/mock-note-image.png',
        state: 'available',
      });
    }
    const noteImageUrlMatch = path.match(/^\/notes\/images\/(\d+)\/url$/);
    if (noteImageUrlMatch && method === 'GET') {
      if (noteImageMock.imageUrlDelayMs) {
        await new Promise(resolve => setTimeout(resolve, noteImageMock.imageUrlDelayMs));
      }
      const responses = noteImageMock.imageUrlResponses || [];
      const response = responses.shift();
      return response ? json(route, response) : json(route, { state: 'unavailable' });
    }
    if (path === '/notes/upload' && method === 'POST') return json(route, { id: 89 });
    if (path === '/playlists/3/questions' && method === 'POST') return json(route, { id: 90 });
    if (path === '/notes/44' && method === 'PUT') {
      noteContent = body.content;
      return json(route, { ok: true });
    }
    if (path.startsWith('/items/') || path.startsWith('/requests/') || path.startsWith('/messages/')) {
      return json(route, { ok: true });
    }
    return json(route, {});
  });

  // A picture that fails to load makes the editor ask for a new link, so these have to load.
  await page.route(/\/mock-(note-image|avatar)\.png$/, route => route.fulfill({ contentType: 'image/png', body: png }));
  await page.route('**/mock-b2/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const [, , uploadId, partNumberText] = url.pathname.split('/');
    const partNumber = Number(partNumberText);
    const key = `${uploadId}:${partNumber}`;
    const attempt = (attempts.get(key) || 0) + 1;
    attempts.set(key, attempt);
    if (partResponseDelayMs) await new Promise(resolve => setTimeout(resolve, partResponseDelayMs));
    if (partNumber === failingPart || (failFirstPart && attempt === 1)) {
      return route.fulfill({ status: 503, body: 'mock transient provider failure' });
    }
    return route.fulfill({ status: 200, headers: { ETag: `"etag-${partNumber}"` }, body: '' });
  });

  return {
    calls,
    failPart: (partNumber: number | null) => { failingPart = partNumber; },
  };
}

// The smallest real image: the photo is opened for cropping, so random bytes are not enough.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

function testFile(name = 'storage-test.pdf', size = 20 * MiB + 1, mimeType = 'application/pdf') {
  return { name, mimeType, buffer: Buffer.alloc(size, 65) };
}

async function setStableInputFile(input: Locator, name: string, size: number, mimeType: string) {
  await input.evaluate((element, payload) => {
    const file = new File([new Uint8Array(payload.size)], payload.name, {
      type: payload.mimeType,
      lastModified: payload.lastModified,
    });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    const fileInput = element as HTMLInputElement;
    fileInput.files = transfer.files;
    fileInput.dispatchEvent(new Event('change', { bubbles: true }));
  }, { name, size, mimeType, lastModified: 1700000000000 });
}

async function attachConsent(page: Page) {
  await page.getByRole('checkbox').check();
}

async function uploadNote(page: Page, file: ReturnType<typeof testFile>) {
  await page.goto(`/notes?folder=${folderId}`);
  await page.getByRole('button', { name: /Upload PDF/ }).first().click();
  await page.locator('input[type="file"]').setInputFiles(file);
}

// A course without videos looks for playlists first; the question form shows once a playlist is chosen.
async function openQuestionForm(page: Page, calls: ApiCall[]) {
  await page.goto('/courses/1');
  await expect.poll(() => calls.some(call => call.path === '/courses/discover')).toBe(true);
  await page.getByRole('button', { name: 'Find playlists on YouTube' }).waitFor();
  await page.getByRole('button', { name: /Storage playlist/ }).click();
  await page.getByPlaceholder('Question title').waitFor();
}

async function expectMultipartAttached(calls: ApiCall[], attachmentPath: string, timeout = 30_000) {
  await expect.poll(() => calls.some(call => call.path === attachmentPath && call.method === 'POST'), { timeout }).toBe(true);
  const attachment = calls.find(call => call.path === attachmentPath && call.method === 'POST');
  expect(attachment?.body).toMatchObject({ file_id: fileId });
  expect(attachment?.contentType).toContain('application/json');
  expect(calls.some(call => call.path === '/storage/uploads/initiate')).toBe(true);
  expect(calls.filter(call => call.path.endsWith('/status')).every(call => call.authorization === 'Bearer ' + fakeJwt)).toBe(true);
}

test('books retain the small-file FormData upload path', async ({ page }) => {
  const { calls } = await mockStudyPath(page);
  await page.goto(`/books?folder=${folderId}`);
  await page.getByRole('button', { name: /Add book/ }).first().click();
  await page.locator('input[type="file"]').setInputFiles(testFile('small.pdf', 1024));
  await attachConsent(page);
  await page.getByRole('dialog', { name: 'Add a book' }).getByRole('button', { name: 'Add book', exact: true }).click();

  await expect.poll(() => calls.some(call => call.path === '/items/80/file')).toBe(true);
  expect(calls.find(call => call.path === '/items/80/file')?.contentType).toContain('multipart/form-data');
  expect(calls.some(call => call.path === '/storage/uploads/initiate')).toBe(false);
});

test('notes use multipart, retry failed provider parts, and support pause/resume', async ({ page }) => {
  test.setTimeout(90_000);
  const { calls } = await mockStudyPath(page, 750);
  await uploadNote(page, testFile('large-note.pdf', 40 * MiB + 1));
  await page.getByRole('button', { name: 'Pause upload' }).waitFor();
  await page.getByRole('button', { name: 'Pause upload' }).click();
  await expect(page.getByRole('button', { name: 'Resume upload' })).toBeVisible();
  await expect.poll(() => calls.some(call => call.path.endsWith('/status'))).toBe(true);
  await page.waitForTimeout(500);
  expect(calls.some(call => /^\/storage\/uploads\/[^/]+\/parts$/.test(call.path))).toBe(false);
  await page.getByRole('button', { name: 'Resume upload' }).click();

  await expectMultipartAttached(calls, '/notes/upload', 30_000);
  expect(calls.filter(call => call.path.match(/\/storage\/uploads\/[^/]+\/parts\/\d+$/)).length).toBe(5);
  expect(calls.filter(call => call.path.endsWith('/complete')).length).toBe(1);
});

test('multipart upload reports in-flight XHR byte progress', async ({ page }) => {
  test.setTimeout(90_000);
  const { calls } = await mockStudyPath(page, 0, false, 750, false);
  await uploadNote(page, testFile('progress-note.pdf', 20 * MiB + 1));

  const progress = page.getByRole('status').locator('progress');
  await expect(progress).toBeVisible();
  await expect.poll(async () => Number(await progress.getAttribute('value'))).toBeGreaterThan(0);
  await expectMultipartAttached(calls, '/notes/upload', 30_000);
});

test('multipart upload resumes recorded parts after a reload and re-selection', async ({ page }) => {
  test.setTimeout(120_000);
  const { calls, failPart } = await mockStudyPath(page);
  failPart(2);
  const uploadFile = testFile('resumable-book.pdf', 40 * MiB + 1);
  await page.goto(`/books?folder=${folderId}`);
  await page.getByRole('button', { name: /Add book/ }).first().click();
  await setStableInputFile(page.locator('input[type="file"]'), uploadFile.name, uploadFile.buffer.length, uploadFile.mimeType);
  await attachConsent(page);
  await page.getByRole('dialog', { name: 'Add a book' }).getByRole('button', { name: 'Add book', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Add a book' }).getByText(/Book created, but its attachment was not saved/)).toBeVisible({ timeout: 30_000 });
  expect(calls.filter(call => /\/storage\/uploads\/[^/]+\/parts\/1$/.test(call.path))).toHaveLength(1);
  expect(calls.filter(call => /\/storage\/uploads\/[^/]+\/parts\/3$/.test(call.path))).toHaveLength(1);
  const savedResumeRecord = await page.evaluate(() => Object.entries(localStorage)
    .filter(([key]) => key.startsWith('studypath:multipart:'))
    .map(([key, value]) => ({ key, value: JSON.parse(value) })));
  expect(savedResumeRecord).toHaveLength(1);

  await page.reload();
  failPart(null);
  await page.getByRole('button', { name: /Add book/ }).first().click();
  const fileInput = page.locator('input[type="file"]');
  await setStableInputFile(fileInput, uploadFile.name, uploadFile.buffer.length, uploadFile.mimeType);
  await attachConsent(page);
  await page.getByRole('dialog', { name: 'Add a book' }).getByRole('button', { name: 'Add book', exact: true }).click();

  await expectMultipartAttached(calls, '/items/81/file');
  const completed = calls.find(call => call.path.endsWith('/complete'));
  expect(completed?.body.parts).toHaveLength(5);
  expect(calls.filter(call => /\/storage\/uploads\/[^/]+\/parts\/1$/.test(call.path))).toHaveLength(1);
});

test('cancelling a multipart upload aborts its server session without attaching a file', async ({ page }) => {
  test.setTimeout(90_000);
  const { calls } = await mockStudyPath(page, 750);
  await uploadNote(page, testFile('cancelled-note.pdf'));
  await page.getByRole('button', { name: 'Cancel upload' }).waitFor();
  await page.getByRole('button', { name: 'Cancel upload' }).click();

  await expect.poll(() => calls.some(call => call.path.endsWith('/abort'))).toBe(true);
  expect(calls.some(call => call.path.endsWith('/complete'))).toBe(false);
  expect(calls.some(call => call.path === '/notes/upload')).toBe(false);
});

test('Research paper uploads use multipart and attach the returned file ID', async ({ page }) => {
  test.setTimeout(90_000);
  const { calls } = await mockStudyPath(page);
  await page.goto(`/research?folder=${folderId}`);
  await page.getByRole('button', { name: /Add paper/ }).first().click();
  await page.locator('input[type="file"]').setInputFiles(testFile('research.pdf'));
  await page.getByPlaceholder('Title *').fill('Multipart research');
  await page.getByRole('combobox', { name: 'Journal or conference' }).click();
  await page.getByRole('option', { name: 'Journal' }).click();
  await attachConsent(page);
  await page.getByRole('dialog', { name: 'Add a paper' }).getByRole('button', { name: 'Add paper', exact: true }).click();

  await expectMultipartAttached(calls, '/items/80/file');
});

test('Toolkit note uploads use multipart and preserve the selected collection', async ({ page }) => {
  test.setTimeout(90_000);
  const { calls } = await mockStudyPath(page);
  await page.goto(`/notes?folder=${folderId}`);
  await page.getByRole('button', { name: /Upload PDF/ }).first().click();
  await page.locator('input[type="file"]').setInputFiles(testFile('toolkit-notes.pdf'));

  await expect.poll(() => calls.some(call => call.path === '/notes/upload' && call.method === 'POST')).toBe(true);
  const uploadCall = calls.find(call => call.path === '/notes/upload' && call.method === 'POST');
  expect(uploadCall?.body).toMatchObject({ file_id: fileId, collection_id: folderId });
  expect(uploadCall?.contentType).toContain('application/json');
});

test('Q&A attachments use multipart and attach the returned file ID', async ({ page }) => {
  test.setTimeout(90_000);
  const { calls } = await mockStudyPath(page);
  await openQuestionForm(page, calls);
  await page.getByPlaceholder('Question title').fill('Storage question');
  await page.getByPlaceholder('Describe your doubt').fill('Question with a large attachment');
  await page.locator('input[type="file"]').setInputFiles(testFile('question.pdf'));
  await page.getByRole('button', { name: 'Post Question' }).click();

  await expectMultipartAttached(calls, '/playlists/3/questions');
});

// Not built yet: the app sends every request file as one form, and the server refuses those above 20 MiB.
test.fixme('Messages request attachments use multipart and attach the returned file ID', async ({ page }) => {
  test.setTimeout(90_000);
  const { calls } = await mockStudyPath(page);
  page.on('dialog', dialog => dialog.accept());
  await page.goto('/messages');
  await page.getByRole('tab', { name: /Requests/ }).click();
  await page.getByText('Storage test request').waitFor();
  await page.getByLabel('Send file').setInputFiles(testFile('message.pdf'));

  await expectMultipartAttached(calls, '/requests/42/send');
});

test('Chat attachments use multipart and attach the returned file ID', async ({ page }) => {
  test.setTimeout(90_000);
  const { calls } = await mockStudyPath(page);
  await page.goto('/chat/22222222-2222-2222-2222-222222222222');
  await page.locator('input[type="file"]').setInputFiles(testFile('chat.pdf'));
  await page.getByRole('button', { name: 'Send message' }).click();

  await expectMultipartAttached(calls, '/messages/22222222-2222-2222-2222-222222222222');
});

test('large inline note images use multipart before note attachment and autosave', async ({ page }) => {
  test.setTimeout(90_000);
  const { calls } = await mockStudyPath(page);
  await page.goto('/notes/edit/44');
  await page.getByRole('button', { name: 'Insert image' }).click();
  await page.locator('input[type="file"][accept*="image/png"]').setInputFiles(testFile('inline.png', 6 * MiB, 'image/png'));

  await expect.poll(() => calls.some(call => call.path === '/notes/images' && call.method === 'POST')).toBe(true);
  const imageCall = calls.find(call => call.path === '/notes/images' && call.method === 'POST');
  expect(imageCall?.body).toMatchObject({ file_id: fileId });
  expect(calls.some(call => call.path === '/storage/uploads/initiate')).toBe(true);
  await expect.poll(() => calls.some(call =>
    call.path === '/notes/44' && call.method === 'PUT' && String(call.body?.content).includes('data-file-id="88"'),
  )).toBe(true);
});

test('ready inline note images insert a signed URL and retain their file ID', async ({ page }) => {
  const { calls } = await mockStudyPath(page);
  await page.goto('/notes/edit/44');
  await page.getByRole('button', { name: 'Insert image' }).click();
  await page.locator('input[type="file"][accept*="image/png"]').setInputFiles(
    testFile('ready-inline.png', 1024, 'image/png'),
  );

  await expect(page.locator('.tiptap img[src="/mock-note-image.png"]')).toBeVisible();
  expect(calls.some(call => /^\/notes\/images\/\d+\/url$/.test(call.path))).toBe(false);
  await page.keyboard.press('Control+s');
  await expect.poll(() => calls.some(call => call.path === '/notes/44' && call.method === 'PUT')).toBe(true);
  const saved = calls.find(call => call.path === '/notes/44' && call.method === 'PUT');
  expect(saved?.body.content).toContain('data-file-id="88"');
  expect(saved?.body.content).toContain('src="/mock-note-image.png"');
});

test('legacy quarantined note images fail closed and do not expose an empty source', async ({ page }) => {
  const { calls } = await mockStudyPath(
    page,
    0,
    false,
    0,
    false,
    {
      uploadResponse: { id: 88, url: null, state: 'unavailable' },
      imageUrlResponses: [{ state: 'unavailable' }],
    },
  );
  await page.goto('/notes/edit/44');
  await page.getByRole('button', { name: 'Insert image' }).click();
  await page.locator('input[type="file"][accept*="image/png"]').setInputFiles(
    testFile('scanning-inline.png', 1024, 'image/png'),
  );
  await expect.poll(() => calls.some(call => call.path === '/notes/images' && call.method === 'POST')).toBe(true);
  await expect(page.locator('.ne-img-scan-unavailable')).toContainText('unavailable');
  await expect(page.locator('.tiptap img[src=""]')).toHaveCount(0);
  await page.keyboard.press('Control+s');
  await expect.poll(() => calls.some(call => call.path === '/notes/44' && call.method === 'PUT')).toBe(true);
  const saved = calls.find(call => call.path === '/notes/44' && call.method === 'PUT');
  expect(saved?.body.content).toContain('data-file-id="88"');

});

test('profile avatar retains the small-file FormData upload path', async ({ page }) => {
  const { calls } = await mockStudyPath(page);
  await page.goto('/profile');
  await page.locator('.avatar-upload input[type="file"]').setInputFiles({ name: 'avatar.png', mimeType: 'image/png', buffer: png });
  await page.getByRole('button', { name: 'Save Photo' }).click();

  await expect.poll(() => calls.some(call => call.path === '/me/avatar' && call.method === 'POST')).toBe(true);
  expect(calls.find(call => call.path === '/me/avatar')?.contentType).toContain('multipart/form-data');
  expect(calls.some(call => call.path === '/storage/uploads/initiate')).toBe(false);
});

test('book download uses the authenticated StudyPath delivery URL and in-app viewer', async ({ page }) => {
  const { calls } = await mockStudyPath(page, 0, true);
  await page.route('https://files.example.test/**', route => route.fulfill({
    status: 200,
    contentType: 'application/octet-stream',
    body: 'mock private file content',
  }));
  await page.goto('/books');
  await page.getByRole('button', { name: 'Open Unsorted' }).click();
  await page.getByRole('button', { name: 'Saved book', exact: true }).click();

  const viewer = page.getByRole('dialog', { name: 'Viewing saved.bin' });
  await expect(viewer).toBeVisible();
  await expect(viewer.getByRole('link', { name: /Download saved.bin/ })).toBeVisible();
  const downloadRequest = calls.find(call => call.path === '/items/80/file' && call.method === 'GET');
  expect(downloadRequest?.authorization).toBe('Bearer ' + fakeJwt);
});

test('small attachments stay on the legacy FormData routes across the active features', async ({ page }) => {
  const { calls } = await mockStudyPath(page);

  await page.goto(`/research?folder=${folderId}`);
  await page.getByRole('button', { name: /Add paper/ }).first().click();
  await page.locator('input[type="file"]').setInputFiles(testFile('small-research.pdf', 1024));
  await page.getByPlaceholder('Title *').fill('Small research paper');
  await page.getByRole('combobox', { name: 'Journal or conference' }).click();
  await page.getByRole('option', { name: 'Journal' }).click();
  await attachConsent(page);
  await page.getByRole('dialog', { name: 'Add a paper' }).getByRole('button', { name: 'Add paper', exact: true }).click();
  await expect.poll(() => calls.some(call => call.path === '/items/80/file')).toBe(true);
  expect(calls.find(call => call.path === '/items/80/file')?.contentType).toContain('multipart/form-data');

  await page.goto(`/notes?folder=${folderId}`);
  await page.getByRole('button', { name: /Upload PDF/ }).first().click();
  await page.locator('input[type="file"]').setInputFiles(testFile('small-notes.pdf', 1024));
  await expect.poll(() => calls.some(call => call.path === '/notes/upload')).toBe(true);
  expect(calls.find(call => call.path === '/notes/upload')?.contentType).toContain('multipart/form-data');

  await openQuestionForm(page, calls);
  await page.getByPlaceholder('Question title').fill('Small Q&A attachment');
  await page.getByPlaceholder('Describe your doubt').fill('Small attachment');
  await page.locator('input[type="file"]').setInputFiles(testFile('small-question.pdf', 1024));
  await page.getByRole('button', { name: 'Post Question' }).click();
  await expect.poll(() => calls.some(call => call.path === '/playlists/3/questions' && call.method === 'POST')).toBe(true);
  expect(calls.find(call => call.path === '/playlists/3/questions' && call.method === 'POST')?.contentType).toContain('multipart/form-data');

  await page.goto('/messages');
  page.on('dialog', dialog => dialog.accept());
  await page.getByRole('tab', { name: /Requests/ }).click();
  await page.getByLabel('Send file').setInputFiles(testFile('small-request.pdf', 1024));
  await expect.poll(() => calls.some(call => call.path === '/requests/42/send')).toBe(true);
  expect(calls.find(call => call.path === '/requests/42/send')?.contentType).toContain('multipart/form-data');

  await page.goto('/chat/22222222-2222-2222-2222-222222222222');
  await page.locator('input[type="file"]').setInputFiles(testFile('small-chat.pdf', 1024));
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect.poll(() => calls.some(call => call.path === '/messages/22222222-2222-2222-2222-222222222222' && call.method === 'POST')).toBe(true);
  expect(calls.find(call => call.path === '/messages/22222222-2222-2222-2222-222222222222' && call.method === 'POST')?.contentType).toContain('multipart/form-data');

  await page.goto('/notes/edit/44');
  await page.getByRole('button', { name: 'Insert image' }).click();
  await page.locator('input[type="file"][accept*="image/png"]').setInputFiles(testFile('small-inline.png', 1024, 'image/png'));
  await expect.poll(() => calls.some(call => call.path === '/notes/images' && call.method === 'POST')).toBe(true);
  expect(calls.find(call => call.path === '/notes/images' && call.method === 'POST')?.contentType).toContain('multipart/form-data');
  expect(calls.some(call => call.path === '/storage/uploads/initiate')).toBe(false);
});
