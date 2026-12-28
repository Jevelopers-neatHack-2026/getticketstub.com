"use client";
// Mounted once in the root layout. Feature-detects WebMCP (`document.modelContext` / `navigator.modelContext`)
// behind the per-request rollout switch and keeps registered tools synced with route, session, and project state.
import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { getAccountState, refreshAccount, useAccount } from "@/customer/account/useAccount";
import { isWebMcpConfig, type WebMcpConfig } from "./config";
import { useWebMcpBridge } from "./context";
import { detectModelContext, mountWebMcpTools } from "./tools";

export function WebMcpMount({ config }: { config: WebMcpConfig | null }) {
  const pathname = usePathname() ?? "/";
  const { status: accountStatus, account } = useAccount();
  const accountId = account?.id ?? null;
  const bridge = useWebMcpBridge();
  const hasIntake = !!bridge.intakeHandler;
  const activeStubId = bridge.activeProject?.stubId ?? null;

  useEffect(() => {
    if (!isWebMcpConfig(config) || !config.enabled) return;
    const surface = detectModelContext();
    if (!surface) return;

    const controller = new AbortController();
    const verifySession = async (): Promise<boolean> => {
      if (!await refreshAccount()) return false;
      const latest = getAccountState();
      return latest.status === "in" && latest.account.id === accountId;
    };

    const cleanup = mountWebMcpTools(
      surface,
      {
        config,
        pathname,
        accountStatus,
        accountId,
        signal: controller.signal,
        verifySession,
      },
      controller,
    );

    return cleanup;
  }, [config, pathname, accountStatus, accountId, hasIntake, activeStubId, bridge.generation]);

  return null;
}
