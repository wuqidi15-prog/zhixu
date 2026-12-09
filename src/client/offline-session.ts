import type { SessionInfo } from "../shared/types";
import { readOfflineSession } from "./db";

const OFFLINE_IDENTITY_READ_TIMEOUT_MS = 750;

export type ClientSessionInfo = SessionInfo & {
  offline?: boolean;
  offlineAccessBlocked?: boolean;
};

export interface OfflineClientEnvironment {
  userAgent: string;
  platform: string;
  maxTouchPoints: number;
}

export function isMobileOfflineClient(
  environment: OfflineClientEnvironment = {
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    maxTouchPoints: navigator.maxTouchPoints
  }
): boolean {
  return /Android|iPhone|iPad|iPod/i.test(environment.userAgent)
    || (environment.platform === "MacIntel" && environment.maxTouchPoints > 1);
}

export async function createOfflineClientSession(
  allowOfflineAccess = isMobileOfflineClient()
): Promise<ClientSessionInfo> {
  if (!allowOfflineAccess) {
    return {
      authenticated: false,
      setupRequired: false,
      offline: true,
      offlineAccessBlocked: true
    };
  }

  const snapshot = await Promise.race([
    readOfflineSession().catch(() => null),
    new Promise<null>((resolve) => window.setTimeout(() => resolve(null), OFFLINE_IDENTITY_READ_TIMEOUT_MS))
  ]);
  return {
    authenticated: true,
    setupRequired: false,
    username: snapshot?.username ?? "本机离线",
    offline: true
  };
}
