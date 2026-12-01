import { type FormEvent, type ReactNode, useState } from "react";
import { FaGithub, FaGoogle, FaLinkedin, FaMicrosoft } from "react-icons/fa6";
import {
  LuFingerprint,
  LuGraduationCap,
  LuKeyRound,
  LuMailCheck,
  LuShieldCheck,
  LuSmartphone,
} from "react-icons/lu";
import { Button, Callout, Field, Input, Select } from "../../components/ui";
import { INSTITUTION, oauthClients, scopeDescriptions } from "../../lib/fixtures";
import { Link, navigate, type Route } from "../../lib/router";
import { useStore } from "../../lib/store";

/** Split-screen frame shared by every auth screen. */
function AuthFrame({
  audience,
  title,
  subtitle,
  children,
}: {
  audience: "users" | "members";
  title: string;
  subtitle: string;
  children: ReactNode;
}) {
  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <aside className="relative hidden flex-col justify-between overflow-hidden bg-gradient-to-br from-brand-600 to-indigo-900 p-10 text-white lg:flex">
        <Link to="/" className="flex items-center gap-2 text-lg font-semibold">
          <LuGraduationCap size={26} /> {INSTITUTION.short} Alumni
        </Link>
        <div>
          <p className="text-3xl font-semibold leading-tight">
            {audience === "users"
              ? "Staff & verified alumni workspace"
              : "Member portal for friends, partners and families"}
          </p>
          <p className="mt-3 max-w-md text-white/80">
            {audience === "users"
              ? "Internal accounts use a separate session scope from external members. MFA and passkeys are enforced per role."
              : "External members register with a password or a connected social account. Your session never grants dashboard access."}
          </p>
        </div>
        <p className="text-xs text-white/60">{INSTITUTION.tagline}</p>
      </aside>
      <main className="flex items-center justify-center p-6">
        <div className="w-full max-w-sm">
          <span className="mb-2 inline-block rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium uppercase tracking-wide text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            {audience === "users" ? "Internal · users" : "External · members"}
          </span>
          <h1 className="text-2xl font-semibold">{title}</h1>
          <p className="mt-1 text-sm text-slate-500">{subtitle}</p>
          <div className="mt-6 space-y-4">{children}</div>
        </div>
      </main>
    </div>
  );
}

const SOCIAL = [
  { id: "google", label: "Google", icon: <FaGoogle /> },
  { id: "linkedin", label: "LinkedIn", icon: <FaLinkedin /> },
  { id: "github", label: "GitHub", icon: <FaGithub /> },
  { id: "microsoft", label: "Microsoft", icon: <FaMicrosoft /> },
];

function SocialButtons({ verb, next }: { verb: string; next: string }) {
  const toast = useStore((s) => s.toast);
  return (
    <div className="grid grid-cols-2 gap-2">
      {SOCIAL.map((s) => (
        <Button
          key={s.id}
          variant="secondary"
          icon={s.icon}
          onClick={() => {
            toast(`OAuth redirect to ${s.label} (mock) — state + PKCE verifier stored`, "info");
            navigate(next);
          }}
        >
          {s.label}
        </Button>
      ))}
      <p className="col-span-2 text-center text-xs text-slate-500">
        {verb} with a connected provider · or use email
      </p>
    </div>
  );
}

/** Internal user login with password → MFA (TOTP) step and passkey option. */
export function UserLogin({ route }: { route: Route }) {
  const slug = useStore((s) => s.settings.panelSlug);
  const toast = useStore((s) => s.toast);
  const [step, setStep] = useState<"password" | "mfa">("password");
  const next = route.query.get("next") ?? `/${slug}`;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (step === "password") setStep("mfa");
    else {
      toast("Signed in · session scope: users");
      navigate(next.startsWith("/events") ? next : `/${slug}`);
    }
  };
  return (
    <AuthFrame
      audience="users"
      title={step === "password" ? "Sign in to the panel" : "Two-factor verification"}
      subtitle={
        step === "password"
          ? "Staff, editors and verified alumni."
          : "Enter the 6-digit code from your authenticator app."
      }
    >
      <form onSubmit={submit} className="space-y-4">
        {step === "password" ? (
          <>
            <Field label="Email or username">
              <Input type="email" required defaultValue="aditya.pratama@nit.ac.id" autoComplete="username" />
            </Field>
            <Field
              label={
                <span className="flex justify-between">
                  Password{" "}
                  <Link to="/forgot" className="text-brand-600 hover:underline">
                    Forgot?
                  </Link>
                </span>
              }
            >
              <Input
                type="password"
                required
                defaultValue="correct-horse-battery"
                autoComplete="current-password"
              />
            </Field>
            <Button type="submit" className="w-full">
              Continue
            </Button>
            <Button
              variant="secondary"
              className="w-full"
              icon={<LuFingerprint />}
              onClick={() => {
                toast("WebAuthn assertion verified (mock)");
                navigate(`/${slug}`);
              }}
            >
              Sign in with a passkey
            </Button>
          </>
        ) : (
          <>
            <Field label="Authentication code" hint="Codes rotate every 30 seconds.">
              <Input
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                required
                defaultValue="482913"
                className="text-center font-mono text-lg tracking-[0.5em]"
              />
            </Field>
            <Button type="submit" className="w-full" icon={<LuShieldCheck />}>
              Verify & sign in
            </Button>
            <button
              type="button"
              onClick={() => setStep("password")}
              className="w-full text-center text-sm text-slate-500 hover:underline"
            >
              Use a recovery code instead
            </button>
          </>
        )}
      </form>
      <p className="text-center text-sm text-slate-500">
        Not alumni or staff?{" "}
        <Link to="/portal/login" className="text-brand-600 hover:underline">
          Member portal
        </Link>
      </p>
    </AuthFrame>
  );
}

/** Password reset (users and members share the flow, scoped per audience). */
export function ForgotPassword({ audience }: { audience: "users" | "members" }) {
  const [sent, setSent] = useState(false);
  const allow = useStore((s) => s.settings.allowPasswordReset);
  const passkey = useStore((s) => s.settings.passkeyRecovery);
  const back = audience === "users" ? "/login" : "/portal/login";
  return (
    <AuthFrame
      audience={audience}
      title="Reset your password"
      subtitle="We'll email a single-use link valid for 30 minutes."
    >
      {!allow ? (
        <Callout tone="warning" title="Password reset disabled">
          An administrator disabled self-service reset. Contact support.
        </Callout>
      ) : sent ? (
        <Callout tone="success" title="Check your inbox">
          <span className="inline-flex items-center gap-1">
            <LuMailCheck /> If an account exists, a reset link has been sent. Links are hashed at rest and
            expire after one use.
          </span>
        </Callout>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setSent(true);
          }}
          className="space-y-4"
        >
          <Field label="Email">
            <Input type="email" required placeholder="you@example.com" />
          </Field>
          <Button type="submit" className="w-full" icon={<LuKeyRound />}>
            Send reset link
          </Button>
        </form>
      )}
      {passkey && (
        <Callout tone="info" title="Passkey recovery">
          If you registered a passkey, you can recover by signing in with it, then setting a new password.
        </Callout>
      )}
      <Link to={back} className="block text-center text-sm text-brand-600 hover:underline">
        ← Back to sign in
      </Link>
    </AuthFrame>
  );
}

/** External member login. */
export function MemberLogin() {
  const toast = useStore((s) => s.toast);
  return (
    <AuthFrame
      audience="members"
      title="Member sign in"
      subtitle="Tickets, certificates, support and orders."
    >
      <SocialButtons verb="Sign in" next="/portal" />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          toast("Signed in · session scope: members");
          navigate("/portal");
        }}
        className="space-y-4"
      >
        <Field label="Email">
          <Input type="email" required defaultValue="rina.halim@example.com" />
        </Field>
        <Field
          label={
            <span className="flex justify-between">
              Password{" "}
              <Link to="/portal/forgot" className="text-brand-600 hover:underline">
                Forgot?
              </Link>
            </span>
          }
        >
          <Input type="password" required defaultValue="member-password" />
        </Field>
        <Button type="submit" className="w-full">
          Sign in
        </Button>
      </form>
      <p className="text-center text-sm text-slate-500">
        New here?{" "}
        <Link to="/portal/register" className="text-brand-600 hover:underline">
          Create a member account
        </Link>
      </p>
    </AuthFrame>
  );
}

/** External member registration honoring `allowMemberRegistration` and default status. */
export function MemberRegister({ route }: { route: Route }) {
  const settings = useStore((s) => s.settings);
  const [done, setDone] = useState(false);
  const event = route.query.get("event");
  if (!settings.allowMemberRegistration) {
    return (
      <AuthFrame
        audience="members"
        title="Registration closed"
        subtitle="New member sign-ups are currently disabled."
      >
        <Link to="/portal/login" className="text-brand-600 hover:underline">
          Sign in instead →
        </Link>
      </AuthFrame>
    );
  }
  return (
    <AuthFrame
      audience="members"
      title="Create member account"
      subtitle={
        event
          ? `You'll be registered for “${event.replace(/-/g, " ")}” after sign-up.`
          : "Join events and access member services."
      }
    >
      {done ? (
        <>
          <Callout
            tone={settings.defaultRegistrationStatus === "active" ? "success" : "info"}
            title={settings.defaultRegistrationStatus === "active" ? "Account active" : "Pending approval"}
          >
            {settings.defaultRegistrationStatus === "active"
              ? "Your account is ready."
              : "An administrator will review your account. We emailed a verification link."}
          </Callout>
          <Button className="w-full" onClick={() => navigate("/portal")}>
            Go to portal
          </Button>
        </>
      ) : (
        <>
          <SocialButtons verb="Sign up" next="/portal" />
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setDone(true);
            }}
            className="space-y-3"
          >
            <Field label="Full name">
              <Input required placeholder="Rina Halim" />
            </Field>
            <Field label="Email">
              <Input type="email" required placeholder="you@example.com" />
            </Field>
            <Field label="Organization">
              <Input placeholder="Company, school or 'Parent'" />
            </Field>
            <Field label="Password" hint="Min. 12 characters. Hashed with Argon2id.">
              <Input type="password" required minLength={12} />
            </Field>
            <label className="flex items-start gap-2 text-xs text-slate-500">
              <input type="checkbox" required className="mt-0.5" /> I agree to the{" "}
              <Link to="/page/code-of-conduct" className="text-brand-600">
                Code of Conduct
              </Link>{" "}
              and{" "}
              <Link to="/page/privacy-policy" className="text-brand-600">
                Privacy Policy
              </Link>
              .
            </label>
            <Button type="submit" className="w-full">
              Create account
            </Button>
          </form>
        </>
      )}
    </AuthFrame>
  );
}

/** OAuth 2.0 consent screen (authorization code + PKCE). */
export function OAuthConsent({ route }: { route: Route }) {
  const client = oauthClients.find((c) => c.id === route.query.get("client_id")) ?? oauthClients[0];
  const toast = useStore((s) => s.toast);
  const [account, setAccount] = useState("users");
  if (!client) return null;
  return (
    <AuthFrame
      audience={account === "users" ? "users" : "members"}
      title={`Authorize ${client.name}`}
      subtitle={`${client.type} client · ${client.grants.join(", ")}`}
    >
      <Field label="Sign in as">
        <Select value={account} onChange={(e) => setAccount(e.target.value)}>
          <option value="users">Aditya Pratama (staff)</option>
          <option value="members">Rina Halim (member)</option>
        </Select>
      </Field>
      <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-800">
        <p className="mb-2 text-sm font-medium">This app will be able to:</p>
        <ul className="space-y-2 text-sm">
          {client.scopes.map((s) => (
            <li key={s} className="flex gap-2">
              <LuShieldCheck className="mt-0.5 shrink-0 text-emerald-600" />
              <span>
                <code className="text-xs">{s}</code> — {scopeDescriptions[s]}
              </span>
            </li>
          ))}
        </ul>
      </div>
      {!client.trusted && (
        <Callout tone="warning" title="Unverified client">
          Only approve if you initiated this request. MCP rules may still require human approval per tool
          call.
        </Callout>
      )}
      <div className="grid grid-cols-2 gap-2">
        <Button
          variant="secondary"
          onClick={() => {
            toast("Access denied · error=access_denied returned", "info");
            navigate("/");
          }}
        >
          Deny
        </Button>
        <Button
          icon={<LuSmartphone />}
          onClick={() => {
            toast("Authorization code issued (mock)");
            navigate("/");
          }}
        >
          Allow
        </Button>
      </div>
    </AuthFrame>
  );
}
