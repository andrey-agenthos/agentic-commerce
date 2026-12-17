// F19.11: the SES event webhook arrives through SNS; a new subscription is confirmed by visiting
// its SubscribeURL (F24 §16.2). Only AWS SNS hosts are visited.

export async function confirmSnsSubscription(url: string): Promise<void> {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || !/^sns\.[a-z0-9-]+\.amazonaws\.com$/.test(parsed.hostname)) {
    return;
  }
  await fetch(parsed, { method: 'GET', signal: AbortSignal.timeout(10_000) });
}
