/** Reads one transaction from a Horizon server. Returns null on 404 and throws on any other failure. */
export async function fetchTx(source, hash, { timeoutMs = 10000, fetchImpl = fetch } = {}) {
  const res = await fetchImpl(`${source}/transactions/${hash}`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`horizon answered ${res.status}`);
  return res.json();
}
