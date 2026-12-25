import type { ReactNode } from "react";
import { Navigate, useLocation } from "react-router";
import { useRouteReady } from "@/components/route-progress";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n/I18nProvider";
import { authClient } from "@/lib/auth-client";
import { routeFallbackForPathname } from "@/lib/route-resources";

/** 客户端受保护路由：先确认会话，再挂载 settings/subscriptions/history 等会打私有 API 的页面。 */
export function ProtectedRoute({ children, adminOnly = false }: { children: ReactNode; adminOnly?: boolean }) {
  const location = useLocation();
  const { data: sessionData, isPending, retrySession } = authClient.useSession();

  if (retrySession) return <SessionRetry onRetry={retrySession} />;

  if (isPending && !sessionData?.session) {
    // 只有冷启动且没有任何本地 session 时才挡住私有页面；已有 session 的刷新不能把已登录导航清成黑屏。
    return routeFallbackForPathname(location.pathname);
  }
  if (!sessionData?.session) {
    const next = `${location.pathname}${location.search}`;
    return <Navigate to={`/login?next=${encodeURIComponent(next)}`} replace />;
  }
  if (adminOnly && (sessionData.user.role !== "admin" || sessionData.user.banned)) {
    // adminOnly 是前端体验防线：避免无权限页面挂载后再弹失败 toast；后端 requireAdmin 仍是最终授权点。
    return <Navigate to="/settings" replace />;
  }

  return <>{children}</>;
}

function SessionRetry({ onRetry }: { onRetry: () => void }) {
  useRouteReady();
  const { t } = useI18n();
  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-4 px-4 text-center">
      <p role="alert">{t("error.loginUnavailable")}</p>
      <Button onClick={onRetry}>{t("system.retry")}</Button>
    </main>
  );
}
