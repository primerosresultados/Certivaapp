import { useEffect, useRef, useState } from "react";
import { useParams } from "wouter";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { CheckCircle2, Circle, Lock, PlayCircle, XCircle, Award, LogOut, Timer, ListChecks } from "lucide-react";

type PublicCourse = {
  course: {
    title: string;
    description: string | null;
    passingScore: number;
    maxAttempts: number;
    secondsPerQuestion: number;
  };
  groups: { id: string; title: string }[];
  videos: { id: string; groupId: string | null; title: string; description: string | null; sourceType: string; url: string }[];
  questionCount: number;
  enrollment: {
    studentName: string | null;
    watchedVideoIds: string[];
    quizStatus: string;
    quizScore: number | null;
    quizAttempts: number;
    quizInProgress: boolean;
    presencialStatus: string;
    hasCertificate: boolean;
  } | null;
};

type QuizResult = {
  score: number;
  passed: boolean;
  correct: number;
  total: number;
  unanswered: number;
  attemptsLeft: number | null;
};

type QuizState =
  | { status: "sin_intento" }
  | {
      status: "en_curso";
      index: number;
      total: number;
      secondsPerQuestion: number;
      secondsLeft: number | null;
      question: { id: string; question: string; options: string[] };
    }
  | { status: "terminado"; result: QuizResult };

/** 120 -> "2 minutos", 90 -> "1 minuto y 30 segundos", 30 -> "30 segundos" */
function describeSeconds(total: number): string {
  const m = Math.floor(total / 60);
  const sec = total % 60;
  const parts = [];
  if (m) parts.push(`${m} ${m === 1 ? "minuto" : "minutos"}`);
  if (sec) parts.push(`${sec} segundos`);
  return parts.join(" y ");
}

function formatClock(totalSeconds: number): string {
  const s = Math.max(0, totalSeconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Countdown for the current question. Calls onExpire once when it reaches zero. */
function QuestionTimer({
  questionId,
  secondsLeft,
  secondsPerQuestion,
  onExpire,
}: {
  questionId: string;
  secondsLeft: number;
  secondsPerQuestion: number;
  onExpire: () => void;
}) {
  const [left, setLeft] = useState(secondsLeft);
  const expired = useRef(false);
  const onExpireRef = useRef(onExpire);
  onExpireRef.current = onExpire;

  useEffect(() => {
    const deadline = Date.now() + secondsLeft * 1000;
    expired.current = false;
    setLeft(secondsLeft);
    const tick = () => {
      const remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      setLeft(remaining);
      if (remaining === 0 && !expired.current) {
        expired.current = true;
        onExpireRef.current();
      }
    };
    const id = window.setInterval(tick, 250);
    return () => window.clearInterval(id);
  }, [questionId, secondsLeft]);

  const urgent = left <= 10;
  const warning = left <= 30;
  const pct = secondsPerQuestion > 0 ? (left / secondsPerQuestion) * 100 : 0;
  return (
    <div className="space-y-2" role="timer" aria-live="off" aria-label={`Tiempo restante ${formatClock(left)}`}>
      <div
        className={`flex items-center justify-center gap-2 rounded-xl py-3 font-mono text-4xl font-bold tabular-nums transition-colors ${
          urgent ? "bg-destructive/10 text-destructive animate-pulse" : warning ? "bg-amber-500/10 text-amber-600" : "bg-muted"
        }`}
        data-testid="text-quiz-timer"
      >
        <Timer className="w-7 h-7" />
        {formatClock(left)}
      </div>
      <div className="h-1.5 rounded-full bg-muted overflow-hidden">
        <div
          className={`h-full transition-[width] duration-300 ease-linear ${urgent ? "bg-destructive" : warning ? "bg-amber-500" : "bg-primary"}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

const storageKey = (token: string) => `course-access-${token}`;

function readToken(token: string): string | null {
  try {
    return localStorage.getItem(storageKey(token));
  } catch {
    return null;
  }
}

async function call<T>(url: string, accessToken: string | null, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(accessToken ? { "X-Course-Token": accessToken } : {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.message || "Ocurrió un error");
  return data as T;
}

export default function CoursePublic() {
  const { token } = useParams<{ token: string }>();
  const [accessToken, setAccessToken] = useState<string | null>(() => readToken(token));
  const [data, setData] = useState<PublicCourse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [rut, setRut] = useState("");
  const [enterError, setEnterError] = useState<string | null>(null);
  const [entering, setEntering] = useState(false);
  const [activeVideo, setActiveVideo] = useState(0);
  const [quiz, setQuiz] = useState<QuizState | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [quizError, setQuizError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const sendingRef = useRef(false);
  const [showQuiz, setShowQuiz] = useState(false);

  const load = async (tok = accessToken) => {
    try {
      const d = await call<PublicCourse>(`/api/public/courses/${token}`, tok);
      if (tok && !d.enrollment) {
        // Stored token no longer valid
        try {
          localStorage.removeItem(storageKey(token));
        } catch {}
        setAccessToken(null);
      }
      setData(d);
      if (d.enrollment) {
        const firstPending = d.videos.findIndex((v) => !d.enrollment!.watchedVideoIds.includes(v.id));
        setActiveVideo(firstPending === -1 ? 0 : firstPending);
        if (d.enrollment.quizInProgress) setShowQuiz(true);
      }
    } catch (e: any) {
      setLoadError(e.message);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const enter = async () => {
    setEntering(true);
    setEnterError(null);
    try {
      const { accessToken: tok } = await call<{ accessToken: string }>(`/api/public/courses/${token}/enter`, null, {
        method: "POST",
        body: JSON.stringify({ rut }),
      });
      try {
        localStorage.setItem(storageKey(token), tok);
      } catch {}
      setAccessToken(tok);
      await load(tok);
    } catch (e: any) {
      setEnterError(e.message);
    } finally {
      setEntering(false);
    }
  };

  const logout = () => {
    try {
      localStorage.removeItem(storageKey(token));
    } catch {}
    setAccessToken(null);
    setQuiz(null);
    setShowQuiz(false);
    load(null);
  };

  const markWatched = async (videoId: string) => {
    await call(`/api/public/courses/${token}/videos/${videoId}/watched`, accessToken, { method: "POST" });
    await load();
  };

  // Starts a new attempt, or resumes the one in progress (its clock never stopped)
  const startQuiz = async () => {
    setSubmitting(true);
    setQuizError(null);
    try {
      const next = await call<QuizState>(`/api/public/courses/${token}/quiz/start`, accessToken, { method: "POST" });
      setSelected(null);
      setQuiz(next);
      await load();
    } catch (e: any) {
      setQuizError(e.message);
    } finally {
      setSubmitting(false);
    }
  };

  // answer = null when the time ran out
  const sendAnswer = async (answer: number | null) => {
    if (quiz?.status !== "en_curso" || sendingRef.current) return;
    sendingRef.current = true;
    setSubmitting(true);
    setQuizError(null);
    try {
      const next = await call<QuizState>(`/api/public/courses/${token}/quiz/answer`, accessToken, {
        method: "POST",
        body: JSON.stringify({ questionId: quiz.question.id, answer }),
      });
      setSelected(null);
      setQuiz(next);
      if (next.status === "terminado") await load();
    } catch (e: any) {
      setQuizError(e.message);
    } finally {
      sendingRef.current = false;
      setSubmitting(false);
    }
  };

  if (loadError) {
    return (
      <Shell>
        <Card>
          <CardContent className="py-16 text-center space-y-2">
            <XCircle className="w-10 h-10 mx-auto text-muted-foreground" />
            <p className="font-medium">{loadError}</p>
            <p className="text-sm text-muted-foreground">Revisa el enlace o consulta con tu empresa.</p>
          </CardContent>
        </Card>
      </Shell>
    );
  }

  if (!data) {
    return (
      <Shell>
        <p className="text-center text-muted-foreground py-16">Cargando…</p>
      </Shell>
    );
  }

  const { course, videos, groups, questionCount, enrollment } = data;

  // ---- Entry with RUT ----
  if (!enrollment) {
    return (
      <Shell>
        <Card className="max-w-md mx-auto">
          <CardHeader>
            <CardTitle>{course.title}</CardTitle>
            {course.description && <CardDescription>{course.description}</CardDescription>}
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Este curso tiene {videos.length} {videos.length === 1 ? "cápsula" : "cápsulas"} y un quiz final. Ingresa con tu
              RUT para comenzar o retomar donde quedaste.
            </p>
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                enter();
              }}
            >
              <div className="space-y-2">
                <Label htmlFor="rut">RUT</Label>
                <Input
                  id="rut"
                  value={rut}
                  onChange={(e) => setRut(e.target.value)}
                  placeholder="12.345.678-9"
                  autoComplete="off"
                  inputMode="text"
                  data-testid="input-course-rut"
                />
              </div>
              {enterError && <p className="text-sm text-destructive">{enterError}</p>}
              <Button type="submit" className="w-full" disabled={entering || rut.trim().length < 7} data-testid="button-enter-course">
                {entering ? "Ingresando…" : "Ingresar"}
              </Button>
            </form>
          </CardContent>
        </Card>
      </Shell>
    );
  }

  const watched = new Set(enrollment.watchedVideoIds);
  const watchedCount = videos.filter((v) => watched.has(v.id)).length;
  const allWatched = watchedCount === videos.length;
  const passed = enrollment.quizStatus === "aprobado";
  const outOfAttempts = !passed && course.maxAttempts > 0 && enrollment.quizAttempts >= course.maxAttempts;
  const video = videos[activeVideo];
  const quizRunning = quiz?.status === "en_curso";
  const timed = course.secondsPerQuestion > 0;
  const result = quiz?.status === "terminado" ? quiz.result : null;

  // Sidebar: one section per group (in course order), ungrouped capsules last
  const indexed = videos.map((v, i) => ({ v, i }));
  const groupIds = new Set(groups.map((g) => g.id));
  const sections = [
    ...groups.map((g) => ({ key: g.id, title: g.title, items: indexed.filter(({ v }) => v.groupId === g.id) })),
    {
      key: "otros",
      title: groups.length > 0 ? "Otras cápsulas" : null,
      items: indexed.filter(({ v }) => !v.groupId || !groupIds.has(v.groupId)),
    },
  ].filter((section) => section.items.length > 0);
  const progressPct = videos.length + 1 > 0 ? Math.round(((watchedCount + (passed ? 1 : 0)) / (videos.length + 1)) * 100) : 0;

  return (
    <Shell>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div>
            <p className="text-sm text-muted-foreground">Hola, {enrollment.studentName}</p>
            <h1 className="text-2xl font-bold">{course.title}</h1>
          </div>
          <Button variant="ghost" size="sm" onClick={logout} className="self-start sm:self-auto">
            <LogOut className="w-4 h-4 mr-1" />
            No soy yo
          </Button>
        </div>

        <div className="space-y-1">
          <Progress value={progressPct} />
          <p className="text-xs text-muted-foreground">Avance del curso: {progressPct}%</p>
        </div>

        {passed && (
          <Card className="bg-primary/5 border-primary/30">
            <CardContent className="p-5 flex items-start gap-3">
              <Award className="w-6 h-6 text-primary shrink-0" />
              <div>
                <p className="font-semibold">¡Aprobaste la parte online con {enrollment.quizScore}%!</p>
                <p className="text-sm text-muted-foreground">
                  {enrollment.hasCertificate
                    ? "Tu certificado ya fue emitido. Pídelo a tu empresa."
                    : enrollment.presencialStatus === "aprobado"
                      ? "También aprobaste el examen presencial. Tu certificado está en proceso de emisión."
                      : "El siguiente paso es el examen presencial. Tu certificado se emite cuando lo apruebes."}
                </p>
              </div>
            </CardContent>
          </Card>
        )}

        <div className="grid gap-6 lg:grid-cols-[1fr_300px]">
          <div className="space-y-4 min-w-0">
            {showQuiz ? (
              <Card>
                <CardHeader>
                  <CardTitle>Quiz final</CardTitle>
                  <CardDescription>
                    {questionCount} {questionCount === 1 ? "pregunta" : "preguntas"} · necesitas {course.passingScore}% para
                    aprobar
                    {course.maxAttempts > 0
                      ? ` · te quedan ${Math.max(course.maxAttempts - enrollment.quizAttempts, 0)} de ${course.maxAttempts} intentos`
                      : ""}
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-6">
                  {quiz?.status === "en_curso" ? (
                    <div className="space-y-5">
                      <div className="flex items-center justify-between text-sm text-muted-foreground">
                        <span>
                          Pregunta {quiz.index + 1} de {quiz.total}
                        </span>
                        {timed && <span>{describeSeconds(quiz.secondsPerQuestion)} por pregunta</span>}
                      </div>
                      {quiz.secondsLeft !== null && (
                        <QuestionTimer
                          questionId={quiz.question.id}
                          secondsLeft={quiz.secondsLeft}
                          secondsPerQuestion={quiz.secondsPerQuestion}
                          onExpire={() => sendAnswer(null)}
                        />
                      )}
                      <p className="text-lg font-medium" data-testid="text-quiz-question">
                        {quiz.question.question}
                      </p>
                      <RadioGroup
                        value={selected !== null ? String(selected) : ""}
                        onValueChange={(v) => setSelected(Number(v))}
                        className="space-y-2"
                        disabled={submitting}
                      >
                        {quiz.question.options.map((opt, j) => (
                          <Label
                            key={j}
                            htmlFor={`${quiz.question.id}-${j}`}
                            className="flex items-center gap-3 rounded-lg border p-3 cursor-pointer font-normal has-[:checked]:bg-primary/5 has-[:checked]:border-primary"
                          >
                            <RadioGroupItem value={String(j)} id={`${quiz.question.id}-${j}`} />
                            {opt}
                          </Label>
                        ))}
                      </RadioGroup>
                      {quizError && <p className="text-sm text-destructive">{quizError}</p>}
                      <Button
                        onClick={() => sendAnswer(selected)}
                        disabled={submitting || selected === null}
                        className="w-full sm:w-auto"
                        data-testid="button-answer-question"
                      >
                        {submitting ? "Enviando…" : quiz.index + 1 === quiz.total ? "Responder y terminar" : "Responder y seguir"}
                      </Button>
                    </div>
                  ) : (
                    <>
                      {result && (
                        <div className={`rounded-lg p-4 ${result.passed ? "bg-primary/10" : "bg-destructive/10"}`} data-testid="quiz-result">
                          <p className="font-semibold flex items-center gap-2">
                            {result.passed ? (
                              <CheckCircle2 className="w-5 h-5 text-primary" />
                            ) : (
                              <XCircle className="w-5 h-5 text-destructive" />
                            )}
                            {result.passed ? "¡Aprobado!" : "No alcanzaste el puntaje"} · {result.score}% ({result.correct} de{" "}
                            {result.total})
                          </p>
                          {result.unanswered > 0 && (
                            <p className="text-sm mt-1">
                              Se te acabó el tiempo en {result.unanswered}{" "}
                              {result.unanswered === 1 ? "pregunta" : "preguntas"}.
                            </p>
                          )}
                          {!result.passed && result.attemptsLeft !== null && (
                            <p className="text-sm mt-1">
                              {result.attemptsLeft > 0
                                ? `Puedes volver a intentarlo. Te quedan ${result.attemptsLeft} ${result.attemptsLeft === 1 ? "intento" : "intentos"}.`
                                : "Ya no te quedan intentos. Contacta a tu empresa."}
                            </p>
                          )}
                        </div>
                      )}
                      {passed || outOfAttempts ? (
                        !result && (
                          <p className="text-sm text-muted-foreground">
                            {passed ? "Ya aprobaste este quiz." : "Ya usaste todos tus intentos. Contacta a tu empresa."}
                          </p>
                        )
                      ) : (
                        <div className="space-y-4">
                          {enrollment.quizInProgress ? (
                            <p className="text-sm">
                              Tienes un quiz en curso. El tiempo siguió corriendo mientras no estabas: las preguntas cuyo
                              tiempo se acabó cuentan como no respondidas.
                            </p>
                          ) : (
                            <ul className="space-y-2 text-sm">
                              <li className="flex gap-2">
                                <ListChecks className="w-4 h-4 mt-0.5 shrink-0 text-muted-foreground" />
                                Verás una pregunta a la vez y no podrás volver atrás.
                              </li>
                              {timed && (
                                <li className="flex gap-2">
                                  <Timer className="w-4 h-4 mt-0.5 shrink-0 text-muted-foreground" />
                                  Tienes {describeSeconds(course.secondsPerQuestion)} para cada pregunta. Si se acaba el
                                  tiempo, pasa a la siguiente y cuenta como no respondida.
                                </li>
                              )}
                              <li className="flex gap-2">
                                <Lock className="w-4 h-4 mt-0.5 shrink-0 text-muted-foreground" />
                                Al comenzar se usa un intento. Si cierras la página, el tiempo sigue corriendo.
                              </li>
                            </ul>
                          )}
                          {quizError && <p className="text-sm text-destructive">{quizError}</p>}
                          <Button onClick={startQuiz} disabled={submitting} data-testid="button-start-quiz">
                            {submitting
                              ? "Cargando…"
                              : enrollment.quizInProgress
                                ? "Continuar quiz"
                                : result
                                  ? "Volver a intentar"
                                  : "Comenzar quiz"}
                          </Button>
                        </div>
                      )}
                    </>
                  )}
                </CardContent>
              </Card>
            ) : video ? (
              <Card className="overflow-hidden">
                <div className="aspect-video bg-black">
                  {video.sourceType === "file" ? (
                    <video
                      key={video.id}
                      src={video.url}
                      controls
                      controlsList="nodownload"
                      className="w-full h-full"
                      onEnded={() => !watched.has(video.id) && markWatched(video.id)}
                    />
                  ) : (
                    <iframe
                      key={video.id}
                      src={video.url}
                      title={video.title}
                      className="w-full h-full"
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
                      allowFullScreen
                    />
                  )}
                </div>
                <CardContent className="p-5 space-y-3">
                  <h2 className="font-semibold text-lg">{video.title}</h2>
                  {video.description && <p className="text-sm text-muted-foreground">{video.description}</p>}
                  {watched.has(video.id) ? (
                    <p className="text-sm text-primary flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4" /> Cápsula completada
                    </p>
                  ) : video.sourceType === "file" ? (
                    <p className="text-sm text-muted-foreground">Se marca como visto al terminar el video.</p>
                  ) : (
                    <Button onClick={() => markWatched(video.id)} data-testid="button-mark-watched">
                      Ya vi esta cápsula
                    </Button>
                  )}
                  {watched.has(video.id) && activeVideo < videos.length - 1 && (
                    <Button variant="outline" onClick={() => setActiveVideo(activeVideo + 1)}>
                      Siguiente cápsula
                    </Button>
                  )}
                </CardContent>
              </Card>
            ) : (
              <Card>
                <CardContent className="py-10 text-center text-muted-foreground">Este curso no tiene cápsulas.</CardContent>
              </Card>
            )}
          </div>

          <Card className="h-fit">
            <CardContent className="p-3 space-y-1">
              {sections.map((section) => (
                <div key={section.key} className="space-y-1">
                  {section.title && (
                    <p className="px-3 pt-2 pb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      {section.title}
                    </p>
                  )}
                  {section.items.map(({ v, i }) => {
                    const isActive = !showQuiz && i === activeVideo;
                    return (
                      <button
                        key={v.id}
                        onClick={() => {
                          setShowQuiz(false);
                          setActiveVideo(i);
                        }}
                        disabled={quizRunning}
                        className={`w-full flex items-center gap-2 rounded-md px-3 py-2 text-left text-sm disabled:opacity-50 disabled:cursor-not-allowed ${isActive ? "bg-muted font-medium" : "hover:bg-muted/60"}`}
                      >
                        {watched.has(v.id) ? (
                          <CheckCircle2 className="w-4 h-4 text-primary shrink-0" />
                        ) : isActive ? (
                          <PlayCircle className="w-4 h-4 shrink-0" />
                        ) : (
                          <Circle className="w-4 h-4 text-muted-foreground shrink-0" />
                        )}
                        <span className="truncate">{v.title}</span>
                      </button>
                    );
                  })}
                </div>
              ))}
              <button
                onClick={() => allWatched && setShowQuiz(true)}
                disabled={!allWatched}
                className={`w-full flex items-center gap-2 rounded-md px-3 py-2 text-left text-sm ${showQuiz ? "bg-muted font-medium" : allWatched ? "hover:bg-muted/60" : "text-muted-foreground cursor-not-allowed"}`}
                data-testid="button-open-quiz"
              >
                {passed ? (
                  <CheckCircle2 className="w-4 h-4 text-primary shrink-0" />
                ) : allWatched ? (
                  <Circle className="w-4 h-4 shrink-0" />
                ) : (
                  <Lock className="w-4 h-4 shrink-0" />
                )}
                Quiz final
              </button>
              {!allWatched && (
                <p className="text-xs text-muted-foreground px-3 pt-1">Mira todas las cápsulas para desbloquear el quiz.</p>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-background">
      <main className="max-w-6xl mx-auto px-4 py-8 sm:py-12">{children}</main>
    </div>
  );
}
