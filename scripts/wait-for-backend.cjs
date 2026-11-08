const healthUrl = 'http://127.0.0.1:4000/api/health';
const timeoutAt = Date.now() + 120_000;

const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

async function waitForBackend() {
  while (Date.now() < timeoutAt) {
    try {
      const response = await fetch(healthUrl);
      if (response.ok) {
        console.log('[FRONTEND] Backend is ready');
        return;
      }
    } catch {
      // The backend may still be starting.
    }

    await delay(500);
  }

  console.error(`[FRONTEND] Backend did not become ready at ${healthUrl} within 120 seconds`);
  process.exitCode = 1;
}

waitForBackend();
