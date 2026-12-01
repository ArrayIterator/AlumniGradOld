import { LuBadgeCheck, LuCircleX } from "react-icons/lu";
import { Button, Card } from "../../components/ui";
import { certificates, formatDate, INSTITUTION } from "../../lib/fixtures";

/** Public certificate verification by certificate number. */
export function CertificateVerify({ certNo }: { certNo: string }) {
  const cert = certificates.find((c) => c.certNo === certNo);
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6 dark:bg-slate-950">
      <Card className="w-full max-w-md text-center">
        {cert ? (
          <div className="space-y-3">
            <LuBadgeCheck className="mx-auto text-emerald-600" size={48} />
            <h1 className="text-xl font-semibold">Certificate verified</h1>
            <p className="font-mono text-sm">{cert.certNo}</p>
            <dl className="grid grid-cols-2 gap-2 text-left text-sm">
              <dt className="text-slate-500">Participant</dt>
              <dd>{cert.participant}</dd>
              <dt className="text-slate-500">Event</dt>
              <dd>{cert.eventTitle}</dd>
              <dt className="text-slate-500">Issued</dt>
              <dd>{formatDate(cert.issuedAt)}</dd>
              <dt className="text-slate-500">Issuer</dt>
              <dd>{INSTITUTION.name}</dd>
            </dl>
          </div>
        ) : (
          <div className="space-y-3">
            <LuCircleX className="mx-auto text-rose-600" size={48} />
            <h1 className="text-xl font-semibold">No matching certificate</h1>
            <p className="font-mono text-sm">{certNo}</p>
          </div>
        )}
        <Button variant="ghost" className="mt-4" to="/">
          Back to site
        </Button>
      </Card>
    </div>
  );
}
