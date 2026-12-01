import { useEffect } from "react";
import { Toaster } from "./components/ui";
import { PanelLayout } from "./layouts/PanelLayout";
import { PortalLayout } from "./layouts/PortalLayout";
import { useRoute } from "./lib/router";
import { resolveScheme, useStore } from "./lib/store";
import { ForgotPassword, MemberLogin, MemberRegister, OAuthConsent, UserLogin } from "./pages/auth/Auth";
import { PanelRoutes } from "./pages/panel/PanelRoutes";
import { PortalRoutes } from "./pages/portal/Portal";
import { CertificateVerify } from "./pages/public/CertificateVerify";
import { Screens } from "./pages/public/Screens";
import { ThemePreview } from "./pages/public/ThemePreview";

/** Top-level router: public theme, auth, `/portal`, and the dynamic panel slug. */
export function App() {
  const route = useRoute();
  const settings = useStore((s) => s.settings);
  const scheme = useStore((s) => s.colorScheme);

  useEffect(() => {
    const apply = () => {
      const t = resolveScheme(settings.themePolicy, scheme, settings.defaultTheme);
      document.documentElement.classList.toggle("dark", t === "dark");
      document.documentElement.dataset.theme = t;
    };
    apply();
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [settings.themePolicy, settings.defaultTheme, scheme]);

  const p = route.path;
  const panel = `/${settings.panelSlug}`;
  let page: React.ReactNode;
  if (p === "/screens") page = <Screens />;
  else if (p === "/login") page = <UserLogin route={route} />;
  else if (p === "/forgot") page = <ForgotPassword audience="users" />;
  else if (p === "/portal/login") page = <MemberLogin />;
  else if (p === "/portal/register") page = <MemberRegister route={route} />;
  else if (p === "/portal/forgot") page = <ForgotPassword audience="members" />;
  else if (p === "/oauth/authorize") page = <OAuthConsent route={route} />;
  else if (p.startsWith("/verify/")) page = <CertificateVerify certNo={decodeURIComponent(p.slice(8))} />;
  else if (p === "/portal" || p.startsWith("/portal/"))
    page = (
      <PortalLayout route={route}>
        <PortalRoutes route={route} />
      </PortalLayout>
    );
  else if (p === panel || p.startsWith(`${panel}/`))
    page = (
      <PanelLayout route={route}>
        <PanelRoutes route={route} />
      </PanelLayout>
    );
  else page = <ThemePreview route={route} />;

  return (
    <>
      {page}
      <Toaster />
    </>
  );
}
