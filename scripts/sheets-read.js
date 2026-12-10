// Retry individual reads only; never replay a write or a complete update.
export function isSheetsReadQuotaError(error) {
  const status = error?.response?.status ?? error?.code;
  if (Number(status) === 429) return true;
  return Number(status) === 403 && (error?.response?.data?.error?.errors ?? [])
    .some(({ reason }) => ['rateLimitExceeded', 'userRateLimitExceeded'].includes(reason));
}

export async function sheetsRead(operation, {
  attempts = 3,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  random = Math.random,
  log = message => console.warn(message),
} = {}) {
  for (let attempt = 1; ; attempt++) {
    try { return await operation(); }
    catch (error) {
      if (!isSheetsReadQuotaError(error) || attempt >= attempts) throw error;
      // Sheets' per-minute quota refills after one minute. Avoid synchronized retries.
      const delay = 65000 + Math.floor(random() * 5000);
      log(`Google Sheets read quota reached; retry ${attempt}/${attempts - 1} in ${Math.ceil(delay / 1000)}s`);
      await sleep(delay);
    }
  }
}
