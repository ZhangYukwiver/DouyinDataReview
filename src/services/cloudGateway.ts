import type { ExploreConnection } from "./explorer";
import { collectorFetch, LocalCollectorError } from "./localCollector";

export interface CloudCreditAccount {
  balance: number;
  trialGranted: boolean;
  trialCredits: number;
  trialAvailable?: boolean;
  membership?: "monthly" | "annual" | null;
  membershipUntil?: number | null;
}

async function request<T>(connection: ExploreConnection, route: string, init: RequestInit = {}): Promise<T> {
  const response = await collectorFetch(connection, route, {
    ...init,
    headers: init.body ? { "Content-Type": "application/json" } : undefined,
    signal: init.signal ?? AbortSignal.timeout(30_000),
  });
  const value = await response.json().catch(() => null) as { error?: string; message?: string } | null;
  if (!response.ok) throw new LocalCollectorError(value?.error ?? `http_${response.status}`, value?.message ?? "云端额度服务暂时没有响应。");
  return value as T;
}

export const peekCloudCreditAccount = (connection: ExploreConnection) =>
  request<CloudCreditAccount>(connection, "/v1/cloud/account?peek=1");

export const claimCloudTrial = (connection: ExploreConnection) =>
  request<CloudCreditAccount>(connection, "/v1/cloud/account", { method: "POST" });

export const redeemCloudCode = (connection: ExploreConnection, code: string) =>
  request<Pick<CloudCreditAccount, "balance" | "membership" | "membershipUntil"> & { creditsAdded: number; alreadyRedeemed: boolean; replayed: boolean }>(connection, "/v1/cloud/redeem", {
    method: "POST", body: JSON.stringify({ code, idempotencyKey: crypto.randomUUID() }),
  });
