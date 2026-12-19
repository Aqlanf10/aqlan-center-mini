import Link from "next/link";
import { getCephReferenceSet, getCephStudy, getPatient, listPatientDocuments } from "@/lib/db";
import { CephTracer } from "@/components/CephTracer";
import { requireSession } from "@/lib/session";
import { getAccessibleCephPatientId } from "@/lib/ceph-page-access";
import { verifyMiniCephRaster } from "@/lib/mini-ortho-ceph-trace";
import { notFound, redirect } from "next/navigation";

export const dynamic = "force-dynamic";

/**
 * Legacy Ceph archive viewer (/ceph/[id]).
 *
 * Strictly read-only & printable for historical studies — creation and editing
 * are disabled here so the unified orthodontic studio inside the patient record
 * is the single tracing path. Links to the unified editor ONLY when patient,
 * case, and lateral ceph raster identity are all verified.
 */
export default async function CephWorkspacePage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) redirect("/login");

  const { id: raw } = await params;
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0) {
    return <p className="p-6 text-sm text-red-700">رقم التحليل غير صالح.</p>;
  }

  const patientId = await getAccessibleCephPatientId(session, id);
  if (patientId === null) notFound();

  const study = await getCephStudy(id);
  if (!study || study.analysis.patientId !== patientId) {
    return <p className="p-6 text-sm text-red-700">التحليل غير موجود أو مرفوض.</p>;
  }
  const patient = await getPatient(study.analysis.patientId);
  const refSet = await getCephReferenceSet(study.analysis.refSet);

  // Verify exact patient + orthoCase + active lateral-ceph document linkage before offering a link to the unified editor.
  let verifiedUnifiedHref: string | null = null;
  if (study.analysis.orthoCaseId !== null && typeof listPatientDocuments === "function") {
    try {
      const docs = await listPatientDocuments(patientId);
      const matched = docs.find(
        (doc) =>
          doc.id === study.analysis.documentId &&
          doc.removedAt === null &&
          doc.orthoCaseId === study.analysis.orthoCaseId,
      );
      if (matched) {
        const verifiedRaster = verifyMiniCephRaster(
          { patientId, caseId: study.analysis.orthoCaseId },
          {
            id: matched.id,
            patientId,
            orthoCaseId: matched.orthoCaseId ?? null,
            kind: matched.kind,
            photoView: matched.photoView ?? null,
            photoStage: matched.photoStage ?? null,
            mimeType: matched.mimeType ?? "",
            width: matched.width ?? null,
            height: matched.height ?? null,
            removedAt: matched.removedAt ?? null,
          },
        );
        if (verifiedRaster) {
          verifiedUnifiedHref = `/patients/${patientId}?tab=treatment&sub=ortho&orthoTab=analysis&orthoCaseId=${verifiedRaster.caseId}&cephDoc=${verifiedRaster.documentId}&cephStage=${verifiedRaster.stage}`;
        }
      }
    } catch {
      verifiedUnifiedHref = null;
    }
  }

  return (
    <div className="mx-auto max-w-[1400px] p-4 space-y-3">
      <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-950">
        <div>
          <p className="font-bold">عرض أرشيفي للقراءة والطباعة فقط (مسار الرسم القديم موقوف)</p>
          <p className="mt-0.5 text-amber-900">
            {verifiedUnifiedHref
              ? "تم التحقق من تطابق المريض والحالة والأشعة. يمكنك متابعة الرسم والتعديل في محرر السيفالو الموحّد داخل ملف المريض."
              : "لم يتأكد تطابق هذه الدراسة الأرشيفية مع حالة وأشعة سيفالو نشطة في المحرر الموحّد؛ لذلك تبقى للعرض والطباعة فقط دون تحويل."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {verifiedUnifiedHref && (
            <Link
              href={verifiedUnifiedHref}
              className="rounded-lg bg-slate-900 px-3 py-1.5 font-semibold text-white hover:bg-slate-800"
            >
              فتح في محرر السيفالو الموحّد
            </Link>
          )}
          <Link
            href={`/patients/${patientId}`}
            className="rounded-lg border border-amber-400 bg-white px-3 py-1.5 font-semibold text-amber-950 hover:bg-amber-100"
          >
            العودة لملف المريض
          </Link>
        </div>
      </div>

      <div>
        <h1 className="mb-1 text-lg font-bold text-slate-800">
          أرشيف التحليل السيفالومتري — {patient?.fullName ?? `#${study.analysis.patientId}`}
        </h1>
        <p className="mb-4 text-xs text-slate-500">
          دراسة أرشيفية (#{study.analysis.id} · مستند #{study.analysis.documentId}) للعرض والطباعة فقط دون إنشاء أو تعديل.
        </p>
      </div>

      <CephTracer
        patientName={patient?.fullName ?? ""}
        patientBirthYear={patient?.birthYear ?? null}
        analysis={study.analysis}
        initialLandmarks={study.landmarks}
        stamped={
          study.analysis.status === "completed" && study.measurements.length > 0
            ? study.measurements
            : null
        }
        refValues={refSet?.values ?? null}
        refSetName={refSet?.name ?? null}
        diagnosis={study.diagnosis}
        readOnlyArchive
      />
    </div>
  );
}
