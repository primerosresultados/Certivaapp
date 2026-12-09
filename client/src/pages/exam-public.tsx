import { useEffect, useState } from "react";
import { useParams } from "wouter";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { CheckCircle2, XCircle, ClipboardCheck, Camera } from "lucide-react";

type ExamInfo = {
  businessName: string;
  courseTitle: string;
  certificationName: string;
  studentName: string;
  studentRut: string;
  companyName: string | null;
  quizScore: number | null;
  quizPassedAt: string | null;
  presencial: {
    status: string;
    score: string | null;
    date: string | null;
    examiner: string | null;
    hasDocument: boolean;
    recordedAt: string | null;
  };
  locked: boolean;
};

function todayLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function formatDate(value: string | null): string {
  if (!value) return "";
  const d = new Date(value.length === 10 ? value + "T12:00:00" : value);
  return d.toLocaleDateString("es-CL", { day: "2-digit", month: "2-digit", year: "numeric" });
}

/** Page the examiner opens from the QR in the exam PDF to record the result and upload the signed record. */
export default function ExamPublic() {
  const { token } = useParams<{ token: string }>();
  const [info, setInfo] = useState<ExamInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [status, setStatus] = useState<string>("");
  const [score, setScore] = useState("");
  const [date, setDate] = useState(todayLocal());
  const [examiner, setExaminer] = useState("");
  const [notes, setNotes] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const load = async () => {
    try {
      const res = await fetch(`/api/public/exams/${token}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "No se pudo cargar el examen");
      setInfo(data);
    } catch (e: any) {
      setLoadError(e.message);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const submit = async () => {
    if (!file) return;
    setSending(true);
    setError(null);
    try {
      const body = new FormData();
      body.append("presencialStatus", status);
      body.append("presencialScore", score);
      body.append("presencialDate", date);
      body.append("presencialExaminer", examiner);
      body.append("presencialNotes", notes);
      body.append("file", file);
      const res = await fetch(`/api/public/exams/${token}`, { method: "POST", body });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "No se pudo guardar el resultado");
      setDone(true);
      await load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSending(false);
    }
  };

  if (loadError) {
    return (
      <Shell>
        <Card>
          <CardContent className="py-16 text-center space-y-2">
            <XCircle className="w-10 h-10 mx-auto text-muted-foreground" />
            <p className="font-medium">{loadError}</p>
            <p className="text-sm text-muted-foreground">Revisa el código QR o consulta con la empresa.</p>
          </CardContent>
        </Card>
      </Shell>
    );
  }

  if (!info) {
    return (
      <Shell>
        <p className="text-center text-muted-foreground py-16">Cargando…</p>
      </Shell>
    );
  }

  const canSubmit = !!status && examiner.trim().length >= 3 && !!date && !!file && !sending;

  return (
    <Shell>
      <div className="space-y-6">
        <div>
          <p className="text-sm text-muted-foreground">{info.businessName}</p>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <ClipboardCheck className="w-6 h-6" />
            Examen presencial
          </h1>
          <p className="text-muted-foreground">
            {info.certificationName}
            {info.certificationName ? " · " : ""}
            {info.courseTitle}
          </p>
        </div>

        <Card>
          <CardContent className="p-5 grid gap-3 sm:grid-cols-2 text-sm">
            <div>
              <p className="text-muted-foreground">Operario</p>
              <p className="font-medium">{info.studentName}</p>
            </div>
            <div>
              <p className="text-muted-foreground">RUT</p>
              <p className="font-medium">{info.studentRut}</p>
            </div>
            {info.companyName && (
              <div>
                <p className="text-muted-foreground">Empresa</p>
                <p className="font-medium">{info.companyName}</p>
              </div>
            )}
            <div>
              <p className="text-muted-foreground">Etapa online</p>
              <p className="font-medium">
                Aprobada{info.quizScore !== null ? ` con ${info.quizScore}%` : ""}
                {info.quizPassedAt ? ` el ${formatDate(info.quizPassedAt)}` : ""}
              </p>
            </div>
          </CardContent>
        </Card>

        {info.locked ? (
          <Card className={done ? "bg-primary/5 border-primary/30" : undefined}>
            <CardContent className="p-5 flex items-start gap-3">
              <CheckCircle2 className="w-6 h-6 text-primary shrink-0" />
              <div className="space-y-1">
                <p className="font-semibold">
                  {done ? "¡Listo! El resultado quedó registrado." : "El resultado de este examen ya fue registrado."}
                </p>
                <p className="text-sm text-muted-foreground">
                  {info.presencial.status === "aprobado" ? "Aprobado" : info.presencial.status === "reprobado" ? "Reprobado" : "Registrado"}
                  {info.presencial.score ? ` · nota ${info.presencial.score}` : ""}
                  {info.presencial.date ? ` · ${formatDate(info.presencial.date)}` : ""}
                  {info.presencial.examiner ? ` · ${info.presencial.examiner}` : ""}
                </p>
                <p className="text-sm text-muted-foreground">
                  La empresa revisará el acta y emitirá el certificado. Si hay un error, avísale a la empresa.
                </p>
              </div>
            </CardContent>
          </Card>
        ) : (
          <Card>
            <CardHeader>
              <CardTitle>Registrar el resultado</CardTitle>
              <CardDescription>Completa los datos y sube una foto o PDF del acta firmada.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <div className="space-y-2">
                <Label>Resultado</Label>
                <RadioGroup value={status} onValueChange={setStatus} className="grid grid-cols-2 gap-3">
                  <Label
                    htmlFor="r-ok"
                    className="flex items-center gap-2 rounded-lg border p-3 cursor-pointer font-normal has-[:checked]:bg-primary/5 has-[:checked]:border-primary"
                  >
                    <RadioGroupItem value="aprobado" id="r-ok" />
                    Aprobado
                  </Label>
                  <Label
                    htmlFor="r-ko"
                    className="flex items-center gap-2 rounded-lg border p-3 cursor-pointer font-normal has-[:checked]:bg-destructive/5 has-[:checked]:border-destructive"
                  >
                    <RadioGroupItem value="reprobado" id="r-ko" />
                    Reprobado
                  </Label>
                </RadioGroup>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-2">
                  <Label htmlFor="e-score">Nota (opcional)</Label>
                  <Input id="e-score" value={score} onChange={(e) => setScore(e.target.value)} placeholder="Ej: 6,5" />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="e-date">Fecha del examen</Label>
                  <Input id="e-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="e-examiner">Tu nombre (evaluador)</Label>
                <Input
                  id="e-examiner"
                  value={examiner}
                  onChange={(e) => setExaminer(e.target.value)}
                  autoComplete="name"
                  data-testid="input-examiner-name"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="e-notes">Observaciones (opcional)</Label>
                <Textarea id="e-notes" value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="e-file" className="flex items-center gap-2">
                  <Camera className="w-4 h-4" />
                  Acta firmada (foto o PDF, hasta 10 MB)
                </Label>
                <Input
                  id="e-file"
                  type="file"
                  accept="application/pdf,image/*"
                  onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                  data-testid="input-exam-file"
                />
              </div>
              {error && <p className="text-sm text-destructive">{error}</p>}
              <Button onClick={submit} disabled={!canSubmit} className="w-full sm:w-auto" data-testid="button-submit-exam">
                {sending ? "Enviando…" : "Guardar resultado"}
              </Button>
              <p className="text-xs text-muted-foreground">Una vez guardado, solo la empresa puede modificarlo.</p>
            </CardContent>
          </Card>
        )}
      </div>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-background">
      <main className="max-w-2xl mx-auto px-4 py-8 sm:py-12">{children}</main>
    </div>
  );
}
