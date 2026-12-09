import type { Express, Request, Response } from "express";
import QRCode from "qrcode";
import multer from "multer";
import sharp from "sharp";
import { jsPDF } from "jspdf";
import { nanoid } from "nanoid";
import { z } from "zod";
import { and, asc, count, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "./db";
import { storage } from "./storage";
import {
  createVideoUploadUrl,
  deleteVideoFile,
  uploadActa,
  getActaSignedUrl,
  deleteActa,
} from "./supabaseStorage";
import {
  isAuthenticated,
  requireAdminOrOperator,
  requireAnyRole,
  getBusinessScope,
  isSuperadmin,
} from "./jwtAuth";
import {
  courses,
  courseVideoGroups,
  courseVideos,
  quizQuestions,
  courseEnrollments,
  quizAttempts,
  certificateTypes,
  students,
  companies,
  businesses,
  toEmbedUrl,
  type Course,
  type CourseEnrollment,
  type QuizAttempt,
  type User,
} from "@shared/schema";

// ---------- helpers ----------

function formatRut(rut: string): string {
  const clean = rut.replace(/[^0-9kK]/g, "");
  if (clean.length < 2) return clean;
  const body = clean.slice(0, -1);
  const verifier = clean.slice(-1).toUpperCase();
  let formatted = "";
  for (let i = body.length - 1, j = 0; i >= 0; i--, j++) {
    if (j > 0 && j % 3 === 0) formatted = "." + formatted;
    formatted = body[i] + formatted;
  }
  return `${formatted}-${verifier}`;
}

function todayString(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function addMonths(dateStr: string, months: number): string {
  const d = new Date(dateStr + "T12:00:00");
  d.setMonth(d.getMonth() + months);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Load a course and check the logged-in user can see it. */
async function getCourseForUser(id: string, user: User): Promise<Course | null> {
  const [course] = await db.select().from(courses).where(eq(courses.id, id));
  if (!course) return null;
  if (!isSuperadmin(user) && course.businessId !== user.businessId) return null;
  return course;
}

/** Resolve the student's enrollment from the X-Course-Token header. */
async function getEnrollmentFromToken(req: Request, courseId: string): Promise<CourseEnrollment | null> {
  const token = req.get("x-course-token");
  if (!token) return null;
  const [enrollment] = await db
    .select()
    .from(courseEnrollments)
    .where(and(eq(courseEnrollments.accessToken, token), eq(courseEnrollments.courseId, courseId)));
  return enrollment ?? null;
}

async function getPublishedCourseByToken(token: string): Promise<Course | null> {
  const [course] = await db.select().from(courses).where(eq(courses.publicToken, token));
  if (!course || !course.isPublished) return null;
  return course;
}

/**
 * Groups, videos and questions of a course. Videos come in the order the
 * student sees them: group by group (in group order), ungrouped ones last.
 */
async function getCourseContent(courseId: string) {
  const [groups, rawVideos, questions] = await Promise.all([
    db
      .select()
      .from(courseVideoGroups)
      .where(eq(courseVideoGroups.courseId, courseId))
      .orderBy(asc(courseVideoGroups.position), asc(courseVideoGroups.createdAt)),
    db
      .select()
      .from(courseVideos)
      .where(eq(courseVideos.courseId, courseId))
      .orderBy(asc(courseVideos.position), asc(courseVideos.createdAt)),
    db
      .select()
      .from(quizQuestions)
      .where(eq(quizQuestions.courseId, courseId))
      .orderBy(asc(quizQuestions.position), asc(quizQuestions.createdAt)),
  ]);
  const groupOrder = new Map(groups.map((g, i) => [g.id, i]));
  const rank = (groupId: string | null) => (groupId && groupOrder.has(groupId) ? groupOrder.get(groupId)! : groups.length);
  // Array.prototype.sort is stable, so the position order is kept inside each group
  const videos = [...rawVideos].sort((a, b) => rank(a.groupId) - rank(b.groupId));
  return { groups, videos, questions };
}

/** What the student's browser gets: never includes the correct answers. */
function studentView(
  course: Course,
  content: Awaited<ReturnType<typeof getCourseContent>>,
  enrollment: CourseEnrollment | null,
  student?: { name: string } | null,
  quizInProgress = false,
) {
  return {
    course: {
      title: course.title,
      description: course.description,
      passingScore: course.passingScore,
      maxAttempts: course.maxAttempts,
      secondsPerQuestion: course.secondsPerQuestion,
    },
    groups: content.groups.map((g) => ({ id: g.id, title: g.title })),
    videos: content.videos.map((v) => ({
      id: v.id,
      groupId: v.groupId,
      title: v.title,
      description: v.description,
      sourceType: v.sourceType,
      url: v.sourceType === "url" ? toEmbedUrl(v.url) ?? v.url : v.url,
    })),
    // Questions are served one at a time by the quiz endpoints (each one is timed)
    questionCount: content.questions.length,
    enrollment: enrollment
      ? {
          studentName: student?.name ?? null,
          watchedVideoIds: enrollment.watchedVideoIds,
          quizStatus: enrollment.quizStatus,
          quizScore: enrollment.quizScore,
          quizAttempts: enrollment.quizAttempts,
          quizInProgress,
          presencialStatus: enrollment.presencialStatus,
          hasCertificate: !!enrollment.certificateId,
        }
      : null,
  };
}

/**
 * The online course behind a certificate, if it was issued from one.
 * `withScores` adds the quiz score and in-person grade (internal views only).
 */
export async function getCourseRecordForCertificate(certificateId: string, withScores: boolean) {
  const [row] = await db
    .select({ enrollment: courseEnrollments, courseTitle: courses.title, courseId: courses.id })
    .from(courseEnrollments)
    .innerJoin(courses, eq(courseEnrollments.courseId, courses.id))
    .where(eq(courseEnrollments.certificateId, certificateId));
  if (!row) return null;
  const e = row.enrollment;
  return {
    courseId: row.courseId,
    courseTitle: row.courseTitle,
    quizPassedAt: e.quizPassedAt,
    presencialStatus: e.presencialStatus,
    presencialDate: e.presencialDate,
    ...(withScores
      ? {
          quizScore: e.quizScore,
          quizAttempts: e.quizAttempts,
          presencialScore: e.presencialScore,
          presencialNotes: e.presencialNotes,
          presencialExaminer: e.presencialExaminer,
          hasPresencialDocument: !!e.presencialDocumentPath,
        }
      : {}),
  };
}

// ---------- timed quiz ----------

// Extra seconds accepted after a question's limit, to absorb network latency
const ANSWER_GRACE_MS = 5000;

async function getOpenAttempt(enrollmentId: string): Promise<QuizAttempt | null> {
  const [attempt] = await db
    .select()
    .from(quizAttempts)
    .where(and(eq(quizAttempts.enrollmentId, enrollmentId), eq(quizAttempts.status, "en_curso")))
    .orderBy(desc(quizAttempts.createdAt))
    .limit(1);
  return attempt ?? null;
}

async function reloadAttempt(id: string): Promise<QuizAttempt> {
  const [attempt] = await db.select().from(quizAttempts).where(eq(quizAttempts.id, id));
  return attempt;
}

/**
 * Save the attempt's progress. When the last question is answered it grades the
 * attempt and updates the enrollment. Guarded on currentIndex so a double submit
 * can't skip a question.
 */
async function persistProgress(
  attempt: QuizAttempt,
  answers: Record<string, number>,
  index: number,
  questionStartedAt: Date,
  course: Course,
): Promise<QuizAttempt> {
  const guard = and(
    eq(quizAttempts.id, attempt.id),
    eq(quizAttempts.status, "en_curso"),
    eq(quizAttempts.currentIndex, attempt.currentIndex),
  );
  if (index < attempt.questionIds.length) {
    const [row] = await db.update(quizAttempts).set({ answers, currentIndex: index, questionStartedAt }).where(guard).returning();
    return row ?? reloadAttempt(attempt.id);
  }

  const total = attempt.questionIds.length;
  const questions = await db.select().from(quizQuestions).where(inArray(quizQuestions.id, attempt.questionIds));
  const correct = questions.filter((q) => answers[q.id] === q.correctIndex).length;
  const score = total > 0 ? Math.round((correct / total) * 100) : 0;
  const passed = score >= course.passingScore;

  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(quizAttempts)
      .set({ answers, currentIndex: index, status: "terminado", score, passed, finishedAt: new Date() })
      .where(guard)
      .returning();
    if (!row) {
      const [current] = await tx.select().from(quizAttempts).where(eq(quizAttempts.id, attempt.id));
      return current;
    }
    const [enrollment] = await tx.select().from(courseEnrollments).where(eq(courseEnrollments.id, attempt.enrollmentId));
    const alreadyPassed = enrollment.quizStatus === "aprobado";
    await tx
      .update(courseEnrollments)
      .set({
        quizScore: Math.max(score, enrollment.quizScore ?? 0),
        quizStatus: passed || alreadyPassed ? "aprobado" : "reprobado",
        quizPassedAt: alreadyPassed ? enrollment.quizPassedAt : passed ? new Date() : null,
        updatedAt: new Date(),
      })
      .where(eq(courseEnrollments.id, enrollment.id));
    return row;
  });
}

/** Record the answer to the current question and move to the next one. */
function recordAnswer(attempt: QuizAttempt, answer: number, now: Date, course: Course): Promise<QuizAttempt> {
  const questionId = attempt.questionIds[attempt.currentIndex];
  return persistProgress(attempt, { ...attempt.answers, [questionId]: answer }, attempt.currentIndex + 1, now, course);
}

/**
 * The clock keeps running on the server even if the student closes the page:
 * every question whose time ran out counts as unanswered, and the next one's
 * clock started the moment the previous one expired.
 */
async function expireAndAdvance(attempt: QuizAttempt, course: Course): Promise<QuizAttempt> {
  const limitMs = course.secondsPerQuestion * 1000;
  if (attempt.status !== "en_curso" || !limitMs || !attempt.questionStartedAt) return attempt;
  const now = Date.now();
  let index = attempt.currentIndex;
  let startedAt = attempt.questionStartedAt.getTime();
  const answers = { ...attempt.answers };
  while (index < attempt.questionIds.length && now > startedAt + limitMs + ANSWER_GRACE_MS) {
    answers[attempt.questionIds[index]] = -1;
    index++;
    startedAt += limitMs;
  }
  if (index === attempt.currentIndex) return attempt;
  return persistProgress(attempt, answers, index, new Date(startedAt), course);
}

/** What the student's screen needs: the current question (never the answer) or the result. */
async function quizState(attempt: QuizAttempt, course: Course): Promise<Record<string, unknown>> {
  const total = attempt.questionIds.length;
  if (attempt.status === "en_curso") {
    const questionId = attempt.questionIds[attempt.currentIndex];
    const [question] = await db.select().from(quizQuestions).where(eq(quizQuestions.id, questionId));
    if (!question) {
      // The question was deleted mid-attempt: skip it
      return quizState(await recordAnswer(attempt, -1, new Date(), course), course);
    }
    const limitMs = course.secondsPerQuestion * 1000;
    const elapsed = Date.now() - (attempt.questionStartedAt?.getTime() ?? Date.now());
    return {
      status: "en_curso",
      index: attempt.currentIndex,
      total,
      secondsPerQuestion: course.secondsPerQuestion,
      secondsLeft: limitMs ? Math.max(0, Math.ceil((limitMs - elapsed) / 1000)) : null,
      question: { id: question.id, question: question.question, options: question.options },
    };
  }
  const [enrollment] = await db.select().from(courseEnrollments).where(eq(courseEnrollments.id, attempt.enrollmentId));
  const questions = await db.select().from(quizQuestions).where(inArray(quizQuestions.id, attempt.questionIds));
  const correct = questions.filter((q) => attempt.answers[q.id] === q.correctIndex).length;
  return {
    status: "terminado",
    result: {
      score: attempt.score,
      passed: attempt.passed,
      correct,
      total,
      unanswered: Object.values(attempt.answers).filter((a) => a === -1).length,
      attemptsLeft: course.maxAttempts > 0 ? Math.max(course.maxAttempts - enrollment.quizAttempts, 0) : null,
    },
  };
}

/** Everything the examiner's page needs, from the token printed in the exam PDF. */
async function getExamByToken(token: string) {
  if (!token || token.length < 16) return null;
  const [enrollment] = await db.select().from(courseEnrollments).where(eq(courseEnrollments.examToken, token));
  if (!enrollment) return null;
  const [course] = await db.select().from(courses).where(eq(courses.id, enrollment.courseId));
  const student = await storage.getStudent(enrollment.studentId);
  if (!course || !student) return null;
  const [company] = student.companyId
    ? await db.select({ name: companies.name }).from(companies).where(eq(companies.id, student.companyId))
    : [];
  const [business] = course.businessId
    ? await db.select({ name: businesses.name }).from(businesses).where(eq(businesses.id, course.businessId))
    : [];
  const type = course.certificateTypeId ? await storage.getCertificateType(course.certificateTypeId) : undefined;
  return {
    enrollment,
    course,
    student,
    companyName: company?.name ?? null,
    businessName: business?.name ?? "",
    certificationName: type?.name ?? "",
  };
}

// ---------- in-person exam ----------

const actaMulter = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } }).single("file");

/** multer wrapper that answers with a readable message instead of a 500. */
function actaUpload(req: Request, res: Response, next: () => void) {
  actaMulter(req, res, (err: any) => {
    if (err) {
      return res.status(400).json({
        message: err?.code === "LIMIT_FILE_SIZE" ? "El archivo supera los 10 MB." : "No se pudo leer el archivo",
      });
    }
    next();
  });
}

function formatDateCl(value: Date | string | null | undefined): string {
  if (!value) return "";
  const d = typeof value === "string" ? new Date(value.length === 10 ? value + "T12:00:00" : value) : value;
  return d.toLocaleDateString("es-CL", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "America/Santiago" });
}

type ExamPdfData = {
  businessName: string;
  businessLogoUrl: string | null;
  certificationName: string;
  courseTitle: string;
  studentName: string;
  studentRut: string;
  companyName: string | null;
  quizScore: number | null;
  quizAttempts: number;
  quizPassedAt: Date | null;
  examUrl: string;
  examCode: string;
};

async function loadLogo(url: string | null): Promise<{ data: string; w: number; h: number } | null> {
  if (!url) return null;
  try {
    let input: Buffer;
    if (url.startsWith("data:")) {
      input = Buffer.from(url.split(",")[1] ?? "", "base64");
    } else {
      const r = await fetch(url);
      if (!r.ok) return null;
      input = Buffer.from(await r.arrayBuffer());
    }
    const out = await sharp(input)
      .resize(400, 160, { fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: 85 })
      .toBuffer({ resolveWithObject: true });
    return { data: `data:image/jpeg;base64,${out.data.toString("base64")}`, w: out.info.width, h: out.info.height };
  } catch {
    return null;
  }
}

/** A4 "acta" the examiner fills in by hand at the in-person exam. */
async function buildExamPdf(d: ExamPdfData): Promise<Buffer> {
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4", compress: true });
  const W = 210;
  const M = 18;
  const ink: [number, number, number] = [30, 41, 59];
  const muted: [number, number, number] = [100, 116, 139];
  const line: [number, number, number] = [203, 213, 225];
  let y = 18;

  const logo = await loadLogo(d.businessLogoUrl);
  if (logo) {
    let h = 14;
    let w = (logo.w / logo.h) * h;
    if (w > 60) {
      w = 60;
      h = (logo.h / logo.w) * w;
    }
    doc.addImage(logo.data, "JPEG", M, y, w, h);
  }
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(...muted);
  doc.text(d.businessName, W - M, y + 4, { align: "right" });
  doc.text(`Código ${d.examCode}`, W - M, y + 9, { align: "right" });
  y += 24;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(17);
  doc.setTextColor(...ink);
  doc.text("Acta de examen presencial", M, y);
  y += 7;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(11);
  doc.setTextColor(...muted);
  const sub = doc.splitTextToSize(`${d.certificationName}${d.certificationName ? " · " : ""}Curso «${d.courseTitle}»`, W - 2 * M);
  doc.text(sub, M, y);
  y += sub.length * 5 + 6;

  const section = (title: string) => {
    doc.setFillColor(241, 245, 249);
    doc.rect(M, y, W - 2 * M, 8, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.setTextColor(...ink);
    doc.text(title.toUpperCase(), M + 3, y + 5.4);
    y += 13;
  };
  const row = (label: string, value: string) => {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    doc.setTextColor(...muted);
    doc.text(label, M + 3, y);
    doc.setTextColor(...ink);
    doc.setFont("helvetica", "bold");
    doc.text(value || "—", M + 45, y);
    y += 7;
  };
  const blank = (label: string, x: number, width: number) => {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    doc.setTextColor(...muted);
    doc.text(label, x, y);
    doc.setDrawColor(...line);
    doc.setLineWidth(0.3);
    doc.line(x + doc.getTextWidth(label) + 2, y + 0.8, x + width, y + 0.8);
  };

  section("Datos del operario");
  row("Nombre", d.studentName);
  row("RUT", d.studentRut);
  row("Empresa", d.companyName ?? "");
  y += 2;

  section("Etapa online (aprobada)");
  row("Quiz final", d.quizScore !== null ? `${d.quizScore}% de respuestas correctas` : "Aprobado");
  row("Fecha de aprobación", formatDateCl(d.quizPassedAt));
  row("Intentos usados", String(d.quizAttempts));
  y += 2;

  section("Examen presencial · lo completa el evaluador");
  blank("Fecha", M + 3, 80);
  blank("Lugar", M + 88, W - 2 * M - 88);
  y += 10;
  blank("Evaluador", M + 3, 110);
  blank("RUT", M + 118, W - 2 * M - 118);
  y += 10;
  doc.setFont("helvetica", "normal");
  doc.setTextColor(...muted);
  doc.text("Resultado", M + 3, y);
  doc.setDrawColor(...ink);
  doc.setLineWidth(0.4);
  doc.rect(M + 30, y - 4, 4.5, 4.5);
  doc.setTextColor(...ink);
  doc.text("Aprobado", M + 37, y);
  doc.rect(M + 65, y - 4, 4.5, 4.5);
  doc.text("Reprobado", M + 72, y);
  blank("Nota", M + 110, W - 2 * M - 110);
  y += 10;
  doc.setTextColor(...muted);
  doc.text("Observaciones", M + 3, y);
  y += 3;
  doc.setDrawColor(...line);
  doc.setLineWidth(0.3);
  for (let i = 0; i < 3; i++) {
    y += 7;
    doc.line(M + 3, y, W - M, y);
  }
  y += 22;
  const sigW = 70;
  doc.setDrawColor(...ink);
  doc.line(M + 3, y, M + 3 + sigW, y);
  doc.line(W - M - sigW, y, W - M, y);
  doc.setFontSize(9);
  doc.setTextColor(...muted);
  doc.text("Firma del evaluador", M + 3 + sigW / 2, y + 5, { align: "center" });
  doc.text("Firma del operario", W - M - sigW / 2, y + 5, { align: "center" });
  y += 16;

  // How to close the cycle
  const boxH = 46;
  doc.setDrawColor(...line);
  doc.setLineWidth(0.4);
  doc.roundedRect(M, y, W - 2 * M, boxH, 3, 3, "S");
  const qr = await QRCode.toDataURL(d.examUrl, { width: 300, margin: 1 });
  doc.addImage(qr, "PNG", M + 4, y + 4, 38, 38);
  const tx = M + 48;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.setTextColor(...ink);
  doc.text("Después del examen: sube esta acta firmada", tx, y + 10);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9.5);
  doc.setTextColor(...muted);
  const help = doc.splitTextToSize(
    "Escanea el código QR con el celular, marca el resultado y sube una foto o PDF de esta hoja firmada. Con eso se cierra el ciclo y la empresa emite el certificado.",
    W - M - tx - 4,
  );
  doc.text(help, tx, y + 16);
  doc.setFontSize(8);
  doc.textWithLink(d.examUrl, tx, y + 16 + help.length * 4.4 + 3, { url: d.examUrl });

  doc.setFontSize(8);
  doc.setTextColor(...muted);
  doc.text(`Generado el ${formatDateCl(new Date())} · Certiva`, W / 2, 287, { align: "center" });

  return Buffer.from(doc.output("arraybuffer"));
}

// ---------- validation ----------

const courseSchema = z.object({
  title: z.string().trim().min(2, "El título debe tener al menos 2 caracteres"),
  description: z.string().optional().nullable(),
  certificateTypeId: z.string().optional().nullable(),
  passingScore: z.coerce.number().int().min(1).max(100).optional(),
  maxAttempts: z.coerce.number().int().min(0).max(50).optional(),
  secondsPerQuestion: z.coerce.number().int().min(0).max(3600).optional(),
  isPublished: z.boolean().optional(),
});

const videoSchema = z.object({
  title: z.string().trim().min(1, "Título requerido"),
  description: z.string().optional().nullable(),
  sourceType: z.enum(["url", "file"]),
  url: z.string().trim().url("Enlace inválido"),
  groupId: z.string().optional().nullable(),
});

const groupSchema = z.object({
  title: z.string().trim().min(1, "Escribe el nombre del grupo").max(255),
});

const questionSchema = z
  .object({
    question: z.string().trim().min(3, "Escribe la pregunta"),
    options: z.array(z.string().trim().min(1, "Las alternativas no pueden ir vacías")).min(2).max(6),
    correctIndex: z.coerce.number().int().min(0),
  })
  .refine((q) => q.correctIndex < q.options.length, { message: "Marca la alternativa correcta", path: ["correctIndex"] });

const presencialSchema = z.object({
  presencialStatus: z.enum(["pendiente", "aprobado", "reprobado"]),
  presencialScore: z.string().trim().max(20).optional().nullable(),
  presencialDate: z.string().optional().nullable(),
  presencialNotes: z.string().optional().nullable(),
  presencialExaminer: z.string().trim().max(255).optional().nullable(),
});

/** A group id is only accepted if it belongs to the same course. */
async function groupBelongsToCourse(groupId: string, courseId: string): Promise<boolean> {
  const [group] = await db
    .select({ id: courseVideoGroups.id })
    .from(courseVideoGroups)
    .where(and(eq(courseVideoGroups.id, groupId), eq(courseVideoGroups.courseId, courseId)));
  return !!group;
}

function badRequest(res: Response, error: z.ZodError) {
  const first = error.errors[0]?.message ?? "Datos inválidos";
  return res.status(400).json({ message: first, errors: error.flatten().fieldErrors });
}

export function registerCourseRoutes(app: Express) {
  // ============= ADMIN: COURSES =============

  app.get("/api/courses", isAuthenticated, requireAnyRole, async (req: Request, res: Response) => {
    try {
      const scope = getBusinessScope(req.user!);
      const rows = await db
        .select({ course: courses, certificateTypeName: certificateTypes.name })
        .from(courses)
        .leftJoin(certificateTypes, eq(courses.certificateTypeId, certificateTypes.id))
        .where(scope ? eq(courses.businessId, scope) : undefined)
        .orderBy(desc(courses.createdAt));

      const ids = rows.map((r) => r.course.id);
      const countBy = async (table: typeof courseVideos | typeof quizQuestions | typeof courseEnrollments) => {
        if (ids.length === 0) return new Map<string, number>();
        const result = await db
          .select({ courseId: table.courseId, n: count() })
          .from(table)
          .where(inArray(table.courseId, ids))
          .groupBy(table.courseId);
        return new Map(result.map((r) => [r.courseId, Number(r.n)]));
      };
      const [videos, questions, enrollments] = await Promise.all([
        countBy(courseVideos),
        countBy(quizQuestions),
        countBy(courseEnrollments),
      ]);

      res.json(
        rows.map((r) => ({
          ...r.course,
          certificateTypeName: r.certificateTypeName,
          videoCount: videos.get(r.course.id) ?? 0,
          questionCount: questions.get(r.course.id) ?? 0,
          enrollmentCount: enrollments.get(r.course.id) ?? 0,
        })),
      );
    } catch (error) {
      console.error("Error fetching courses:", error);
      res.status(500).json({ message: "Error al obtener los cursos" });
    }
  });

  app.post("/api/courses", isAuthenticated, requireAdminOrOperator, async (req: Request, res: Response) => {
    try {
      const parsed = courseSchema.safeParse(req.body);
      if (!parsed.success) return badRequest(res, parsed.error);
      const user = req.user!;
      const businessId = user.businessId;
      if (!businessId) {
        return res.status(400).json({ message: "Tu usuario no pertenece a una empresa" });
      }
      if (!parsed.data.certificateTypeId) {
        return res.status(400).json({ message: "Elige la certificación que entrega este curso" });
      }
      const type = await storage.getCertificateType(parsed.data.certificateTypeId);
      if (!type || type.businessId !== businessId) {
        return res.status(400).json({ message: "Tipo de certificado inválido" });
      }
      const [course] = await db
        .insert(courses)
        .values({
          ...parsed.data,
          certificateTypeId: parsed.data.certificateTypeId || null,
          publicToken: nanoid(16),
          businessId,
          createdById: user.id,
        })
        .returning();
      res.status(201).json(course);
    } catch (error) {
      console.error("Error creating course:", error);
      res.status(500).json({ message: "Error al crear el curso" });
    }
  });

  app.get("/api/courses/:id", isAuthenticated, requireAnyRole, async (req: Request, res: Response) => {
    try {
      const course = await getCourseForUser(req.params.id, req.user!);
      if (!course) return res.status(404).json({ message: "Curso no encontrado" });
      const content = await getCourseContent(course.id);
      res.json({ ...course, ...content });
    } catch (error) {
      console.error("Error fetching course:", error);
      res.status(500).json({ message: "Error al obtener el curso" });
    }
  });

  app.patch("/api/courses/:id", isAuthenticated, requireAdminOrOperator, async (req: Request, res: Response) => {
    try {
      const course = await getCourseForUser(req.params.id, req.user!);
      if (!course) return res.status(404).json({ message: "Curso no encontrado" });
      const parsed = courseSchema.partial().safeParse(req.body);
      if (!parsed.success) return badRequest(res, parsed.error);
      if (parsed.data.certificateTypeId === "" || parsed.data.certificateTypeId === null) {
        return res.status(400).json({ message: "El curso debe estar asociado a una certificación" });
      }
      if (parsed.data.certificateTypeId) {
        const type = await storage.getCertificateType(parsed.data.certificateTypeId);
        if (!type || type.businessId !== course.businessId) {
          return res.status(400).json({ message: "Tipo de certificado inválido" });
        }
      }
      if (parsed.data.isPublished) {
        if (!(parsed.data.certificateTypeId ?? course.certificateTypeId)) {
          return res.status(400).json({ message: "Asocia el curso a una certificación antes de publicar" });
        }
        const content = await getCourseContent(course.id);
        if (content.questions.length === 0) {
          return res.status(400).json({ message: "Agrega al menos una pregunta al quiz antes de publicar" });
        }
      }
      const [updated] = await db
        .update(courses)
        .set({
          ...parsed.data,
          updatedAt: new Date(),
        })
        .where(eq(courses.id, course.id))
        .returning();
      res.json(updated);
    } catch (error) {
      console.error("Error updating course:", error);
      res.status(500).json({ message: "Error al actualizar el curso" });
    }
  });

  app.delete("/api/courses/:id", isAuthenticated, requireAdminOrOperator, async (req: Request, res: Response) => {
    try {
      const course = await getCourseForUser(req.params.id, req.user!);
      if (!course) return res.status(404).json({ message: "Curso no encontrado" });
      const { videos } = await getCourseContent(course.id);
      const actas = await db
        .select({ path: courseEnrollments.presencialDocumentPath })
        .from(courseEnrollments)
        .where(eq(courseEnrollments.courseId, course.id));
      await db.delete(courses).where(eq(courses.id, course.id));
      await Promise.all([
        ...videos.filter((v) => v.sourceType === "file").map((v) => deleteVideoFile(v.url)),
        ...actas.filter((a) => a.path).map((a) => deleteActa(a.path!)),
      ]);
      res.json({ success: true });
    } catch (error) {
      console.error("Error deleting course:", error);
      res.status(500).json({ message: "Error al eliminar el curso" });
    }
  });

  // ============= ADMIN: VIDEOS =============

  app.post("/api/courses/:id/videos/upload-url", isAuthenticated, requireAdminOrOperator, async (req: Request, res: Response) => {
    try {
      const course = await getCourseForUser(req.params.id, req.user!);
      if (!course) return res.status(404).json({ message: "Curso no encontrado" });
      const mimeType = String(req.body?.mimeType ?? "");
      const result = await createVideoUploadUrl(mimeType, `courses/${course.id}`);
      res.json(result);
    } catch (error: any) {
      console.error("Error creating video upload URL:", error);
      res.status(400).json({ message: error?.message ?? "No se pudo preparar la subida" });
    }
  });

  app.post("/api/courses/:id/videos", isAuthenticated, requireAdminOrOperator, async (req: Request, res: Response) => {
    try {
      const course = await getCourseForUser(req.params.id, req.user!);
      if (!course) return res.status(404).json({ message: "Curso no encontrado" });
      const parsed = videoSchema.safeParse(req.body);
      if (!parsed.success) return badRequest(res, parsed.error);
      if (parsed.data.sourceType === "url" && !toEmbedUrl(parsed.data.url)) {
        return res.status(400).json({ message: "El enlace debe ser de YouTube o Vimeo" });
      }
      if (parsed.data.groupId && !(await groupBelongsToCourse(parsed.data.groupId, course.id))) {
        return res.status(400).json({ message: "Grupo inválido" });
      }
      const [{ maxPos }] = await db
        .select({ maxPos: sql<number>`coalesce(max(${courseVideos.position}), -1)` })
        .from(courseVideos)
        .where(eq(courseVideos.courseId, course.id));
      const [video] = await db
        .insert(courseVideos)
        .values({ ...parsed.data, groupId: parsed.data.groupId || null, courseId: course.id, position: Number(maxPos) + 1 })
        .returning();
      res.status(201).json(video);
    } catch (error) {
      console.error("Error creating video:", error);
      res.status(500).json({ message: "Error al agregar el video" });
    }
  });

  app.patch("/api/courses/:id/videos/:videoId", isAuthenticated, requireAdminOrOperator, async (req: Request, res: Response) => {
    try {
      const course = await getCourseForUser(req.params.id, req.user!);
      if (!course) return res.status(404).json({ message: "Curso no encontrado" });
      const parsed = videoSchema.pick({ title: true, description: true, groupId: true }).partial().safeParse(req.body);
      if (!parsed.success) return badRequest(res, parsed.error);
      const changes: Partial<typeof courseVideos.$inferInsert> = { ...parsed.data };
      if (parsed.data.groupId !== undefined) {
        changes.groupId = parsed.data.groupId || null;
        if (changes.groupId && !(await groupBelongsToCourse(changes.groupId, course.id))) {
          return res.status(400).json({ message: "Grupo inválido" });
        }
        // Moving to another group: it goes to the end of that group
        const [{ maxPos }] = await db
          .select({ maxPos: sql<number>`coalesce(max(${courseVideos.position}), -1)` })
          .from(courseVideos)
          .where(eq(courseVideos.courseId, course.id));
        changes.position = Number(maxPos) + 1;
      }
      const [video] = await db
        .update(courseVideos)
        .set(changes)
        .where(and(eq(courseVideos.id, req.params.videoId), eq(courseVideos.courseId, course.id)))
        .returning();
      if (!video) return res.status(404).json({ message: "Video no encontrado" });
      res.json(video);
    } catch (error) {
      console.error("Error updating video:", error);
      res.status(500).json({ message: "Error al actualizar el video" });
    }
  });

  app.delete("/api/courses/:id/videos/:videoId", isAuthenticated, requireAdminOrOperator, async (req: Request, res: Response) => {
    try {
      const course = await getCourseForUser(req.params.id, req.user!);
      if (!course) return res.status(404).json({ message: "Curso no encontrado" });
      const [video] = await db
        .delete(courseVideos)
        .where(and(eq(courseVideos.id, req.params.videoId), eq(courseVideos.courseId, course.id)))
        .returning();
      if (!video) return res.status(404).json({ message: "Video no encontrado" });
      if (video.sourceType === "file") await deleteVideoFile(video.url);
      res.json({ success: true });
    } catch (error) {
      console.error("Error deleting video:", error);
      res.status(500).json({ message: "Error al eliminar el video" });
    }
  });

  app.post("/api/courses/:id/videos/reorder", isAuthenticated, requireAdminOrOperator, async (req: Request, res: Response) => {
    try {
      const course = await getCourseForUser(req.params.id, req.user!);
      if (!course) return res.status(404).json({ message: "Curso no encontrado" });
      const ids = z.array(z.string()).safeParse(req.body?.ids);
      if (!ids.success) return res.status(400).json({ message: "Orden inválido" });
      await db.transaction(async (tx) => {
        for (let position = 0; position < ids.data.length; position++) {
          const id = ids.data[position];
          await tx
            .update(courseVideos)
            .set({ position })
            .where(and(eq(courseVideos.id, id), eq(courseVideos.courseId, course.id)));
        }
      });
      res.json({ success: true });
    } catch (error) {
      console.error("Error reordering videos:", error);
      res.status(500).json({ message: "Error al ordenar los videos" });
    }
  });

  // ============= ADMIN: VIDEO GROUPS =============

  app.post("/api/courses/:id/groups", isAuthenticated, requireAdminOrOperator, async (req: Request, res: Response) => {
    try {
      const course = await getCourseForUser(req.params.id, req.user!);
      if (!course) return res.status(404).json({ message: "Curso no encontrado" });
      const parsed = groupSchema.safeParse(req.body);
      if (!parsed.success) return badRequest(res, parsed.error);
      const [{ maxPos }] = await db
        .select({ maxPos: sql<number>`coalesce(max(${courseVideoGroups.position}), -1)` })
        .from(courseVideoGroups)
        .where(eq(courseVideoGroups.courseId, course.id));
      const [group] = await db
        .insert(courseVideoGroups)
        .values({ title: parsed.data.title, courseId: course.id, position: Number(maxPos) + 1 })
        .returning();
      res.status(201).json(group);
    } catch (error) {
      console.error("Error creating group:", error);
      res.status(500).json({ message: "Error al crear el grupo" });
    }
  });

  app.patch("/api/courses/:id/groups/:groupId", isAuthenticated, requireAdminOrOperator, async (req: Request, res: Response) => {
    try {
      const course = await getCourseForUser(req.params.id, req.user!);
      if (!course) return res.status(404).json({ message: "Curso no encontrado" });
      const parsed = groupSchema.safeParse(req.body);
      if (!parsed.success) return badRequest(res, parsed.error);
      const [group] = await db
        .update(courseVideoGroups)
        .set({ title: parsed.data.title })
        .where(and(eq(courseVideoGroups.id, req.params.groupId), eq(courseVideoGroups.courseId, course.id)))
        .returning();
      if (!group) return res.status(404).json({ message: "Grupo no encontrado" });
      res.json(group);
    } catch (error) {
      console.error("Error updating group:", error);
      res.status(500).json({ message: "Error al actualizar el grupo" });
    }
  });

  // Deleting a group keeps its videos; they become ungrouped
  app.delete("/api/courses/:id/groups/:groupId", isAuthenticated, requireAdminOrOperator, async (req: Request, res: Response) => {
    try {
      const course = await getCourseForUser(req.params.id, req.user!);
      if (!course) return res.status(404).json({ message: "Curso no encontrado" });
      const [group] = await db
        .delete(courseVideoGroups)
        .where(and(eq(courseVideoGroups.id, req.params.groupId), eq(courseVideoGroups.courseId, course.id)))
        .returning();
      if (!group) return res.status(404).json({ message: "Grupo no encontrado" });
      res.json({ success: true });
    } catch (error) {
      console.error("Error deleting group:", error);
      res.status(500).json({ message: "Error al eliminar el grupo" });
    }
  });

  app.post("/api/courses/:id/groups/reorder", isAuthenticated, requireAdminOrOperator, async (req: Request, res: Response) => {
    try {
      const course = await getCourseForUser(req.params.id, req.user!);
      if (!course) return res.status(404).json({ message: "Curso no encontrado" });
      const ids = z.array(z.string()).safeParse(req.body?.ids);
      if (!ids.success) return res.status(400).json({ message: "Orden inválido" });
      await db.transaction(async (tx) => {
        for (let position = 0; position < ids.data.length; position++) {
          await tx
            .update(courseVideoGroups)
            .set({ position })
            .where(and(eq(courseVideoGroups.id, ids.data[position]), eq(courseVideoGroups.courseId, course.id)));
        }
      });
      res.json({ success: true });
    } catch (error) {
      console.error("Error reordering groups:", error);
      res.status(500).json({ message: "Error al ordenar los grupos" });
    }
  });

  // ============= ADMIN: QUIZ =============

  app.post("/api/courses/:id/questions", isAuthenticated, requireAdminOrOperator, async (req: Request, res: Response) => {
    try {
      const course = await getCourseForUser(req.params.id, req.user!);
      if (!course) return res.status(404).json({ message: "Curso no encontrado" });
      const parsed = questionSchema.safeParse(req.body);
      if (!parsed.success) return badRequest(res, parsed.error);
      const [{ maxPos }] = await db
        .select({ maxPos: sql<number>`coalesce(max(${quizQuestions.position}), -1)` })
        .from(quizQuestions)
        .where(eq(quizQuestions.courseId, course.id));
      const [question] = await db
        .insert(quizQuestions)
        .values({ ...parsed.data, courseId: course.id, position: Number(maxPos) + 1 })
        .returning();
      res.status(201).json(question);
    } catch (error) {
      console.error("Error creating question:", error);
      res.status(500).json({ message: "Error al agregar la pregunta" });
    }
  });

  app.patch("/api/courses/:id/questions/:questionId", isAuthenticated, requireAdminOrOperator, async (req: Request, res: Response) => {
    try {
      const course = await getCourseForUser(req.params.id, req.user!);
      if (!course) return res.status(404).json({ message: "Curso no encontrado" });
      const parsed = questionSchema.safeParse(req.body);
      if (!parsed.success) return badRequest(res, parsed.error);
      const [question] = await db
        .update(quizQuestions)
        .set(parsed.data)
        .where(and(eq(quizQuestions.id, req.params.questionId), eq(quizQuestions.courseId, course.id)))
        .returning();
      if (!question) return res.status(404).json({ message: "Pregunta no encontrada" });
      res.json(question);
    } catch (error) {
      console.error("Error updating question:", error);
      res.status(500).json({ message: "Error al actualizar la pregunta" });
    }
  });

  app.delete("/api/courses/:id/questions/:questionId", isAuthenticated, requireAdminOrOperator, async (req: Request, res: Response) => {
    try {
      const course = await getCourseForUser(req.params.id, req.user!);
      if (!course) return res.status(404).json({ message: "Curso no encontrado" });
      const [question] = await db
        .delete(quizQuestions)
        .where(and(eq(quizQuestions.id, req.params.questionId), eq(quizQuestions.courseId, course.id)))
        .returning();
      if (!question) return res.status(404).json({ message: "Pregunta no encontrada" });
      res.json({ success: true });
    } catch (error) {
      console.error("Error deleting question:", error);
      res.status(500).json({ message: "Error al eliminar la pregunta" });
    }
  });

  // ============= ADMIN: STUDENTS' PROGRESS =============

  app.get("/api/courses/:id/enrollments", isAuthenticated, requireAnyRole, async (req: Request, res: Response) => {
    try {
      const course = await getCourseForUser(req.params.id, req.user!);
      if (!course) return res.status(404).json({ message: "Curso no encontrado" });
      const rows = await db
        .select({
          enrollment: courseEnrollments,
          studentName: students.name,
          studentRut: students.rut,
          companyName: companies.name,
        })
        .from(courseEnrollments)
        .innerJoin(students, eq(courseEnrollments.studentId, students.id))
        .leftJoin(companies, eq(students.companyId, companies.id))
        .where(eq(courseEnrollments.courseId, course.id))
        .orderBy(desc(courseEnrollments.updatedAt));
      res.json(
        rows.map(({ enrollment, studentName, studentRut, companyName }) => {
          const { accessToken, examToken, presencialDocumentPath, ...rest } = enrollment;
          return {
            ...rest,
            hasPresencialDocument: !!presencialDocumentPath,
            hasExamLink: !!examToken,
            studentName,
            studentRut,
            companyName,
          };
        }),
      );
    } catch (error) {
      console.error("Error fetching enrollments:", error);
      res.status(500).json({ message: "Error al obtener el avance de los alumnos" });
    }
  });

  // Register the in-person exam result
  app.patch("/api/courses/:id/enrollments/:enrollmentId/presencial", isAuthenticated, requireAdminOrOperator, async (req: Request, res: Response) => {
    try {
      const course = await getCourseForUser(req.params.id, req.user!);
      if (!course) return res.status(404).json({ message: "Curso no encontrado" });
      const parsed = presencialSchema.safeParse(req.body);
      if (!parsed.success) return badRequest(res, parsed.error);
      const [enrollment] = await db
        .update(courseEnrollments)
        .set({
          presencialStatus: parsed.data.presencialStatus,
          presencialScore: parsed.data.presencialScore || null,
          presencialDate: parsed.data.presencialDate || null,
          presencialNotes: parsed.data.presencialNotes || null,
          presencialExaminer: parsed.data.presencialExaminer || null,
          presencialRecordedById: req.user!.id,
          presencialRecordedAt: new Date(),
          presencialSource: "admin",
          updatedAt: new Date(),
        })
        .where(and(eq(courseEnrollments.id, req.params.enrollmentId), eq(courseEnrollments.courseId, course.id)))
        .returning();
      if (!enrollment) return res.status(404).json({ message: "Alumno no encontrado en este curso" });
      res.json({ success: true });
    } catch (error) {
      console.error("Error saving in-person result:", error);
      res.status(500).json({ message: "Error al guardar el examen presencial" });
    }
  });

  // Attach (or replace) the signed in-person exam record
  app.post(
    "/api/courses/:id/enrollments/:enrollmentId/presencial/document",
    isAuthenticated,
    requireAdminOrOperator,
    actaUpload,
    async (req: Request, res: Response) => {
      try {
        const course = await getCourseForUser(req.params.id, req.user!);
        if (!course) return res.status(404).json({ message: "Curso no encontrado" });
        if (!req.file) return res.status(400).json({ message: "Adjunta el acta firmada" });
        const [enrollment] = await db
          .select()
          .from(courseEnrollments)
          .where(and(eq(courseEnrollments.id, req.params.enrollmentId), eq(courseEnrollments.courseId, course.id)));
        if (!enrollment) return res.status(404).json({ message: "Alumno no encontrado en este curso" });
        const path = await uploadActa(req.file.buffer, req.file.mimetype, `${course.businessId}/${enrollment.id}`);
        await db
          .update(courseEnrollments)
          .set({ presencialDocumentPath: path, updatedAt: new Date() })
          .where(eq(courseEnrollments.id, enrollment.id));
        if (enrollment.presencialDocumentPath) await deleteActa(enrollment.presencialDocumentPath);
        res.json({ success: true });
      } catch (error: any) {
        console.error("Error uploading exam record:", error);
        res.status(400).json({ message: error?.message ?? "No se pudo subir el acta" });
      }
    },
  );

  // Open the signed exam record (short-lived link to private storage)
  app.get("/api/courses/:id/enrollments/:enrollmentId/presencial/document", isAuthenticated, requireAnyRole, async (req: Request, res: Response) => {
    try {
      const course = await getCourseForUser(req.params.id, req.user!);
      if (!course) return res.status(404).json({ message: "Curso no encontrado" });
      const [enrollment] = await db
        .select()
        .from(courseEnrollments)
        .where(and(eq(courseEnrollments.id, req.params.enrollmentId), eq(courseEnrollments.courseId, course.id)));
      if (!enrollment?.presencialDocumentPath) return res.status(404).json({ message: "No hay acta cargada" });
      res.json({ url: await getActaSignedUrl(enrollment.presencialDocumentPath) });
    } catch (error: any) {
      console.error("Error opening exam record:", error);
      res.status(500).json({ message: error?.message ?? "No se pudo abrir el acta" });
    }
  });

  // PDF the examiner takes to the in-person exam; its QR opens the page to upload the result
  app.get("/api/courses/:id/enrollments/:enrollmentId/exam-pdf", isAuthenticated, requireAdminOrOperator, async (req: Request, res: Response) => {
    try {
      const course = await getCourseForUser(req.params.id, req.user!);
      if (!course) return res.status(404).json({ message: "Curso no encontrado" });
      let [enrollment] = await db
        .select()
        .from(courseEnrollments)
        .where(and(eq(courseEnrollments.id, req.params.enrollmentId), eq(courseEnrollments.courseId, course.id)));
      if (!enrollment) return res.status(404).json({ message: "Alumno no encontrado en este curso" });
      if (enrollment.quizStatus !== "aprobado") {
        return res.status(400).json({ message: "El alumno aún no aprueba el quiz online" });
      }
      if (!enrollment.examToken) {
        [enrollment] = await db
          .update(courseEnrollments)
          .set({ examToken: nanoid(24), updatedAt: new Date() })
          .where(eq(courseEnrollments.id, enrollment.id))
          .returning();
      }
      const student = await storage.getStudent(enrollment.studentId);
      if (!student) return res.status(404).json({ message: "Alumno no encontrado" });
      const [company] = student.companyId
        ? await db.select({ name: companies.name }).from(companies).where(eq(companies.id, student.companyId))
        : [];
      const [business] = course.businessId
        ? await db.select().from(businesses).where(eq(businesses.id, course.businessId))
        : [];
      const type = course.certificateTypeId ? await storage.getCertificateType(course.certificateTypeId) : undefined;
      const examUrl = `${req.protocol}://${req.get("host")}/examen/${enrollment.examToken}`;

      const pdf = await buildExamPdf({
        businessName: business?.name ?? "",
        businessLogoUrl: business?.logoUrl ?? null,
        certificationName: type?.name ?? "",
        courseTitle: course.title,
        studentName: student.name,
        studentRut: student.rut,
        companyName: company?.name ?? null,
        quizScore: enrollment.quizScore,
        quizAttempts: enrollment.quizAttempts,
        quizPassedAt: enrollment.quizPassedAt,
        examUrl,
        examCode: enrollment.examToken!.slice(0, 8).toUpperCase(),
      });
      const safeName = student.name.normalize("NFD").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "");
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="Acta-examen-${safeName}.pdf"`);
      res.send(pdf);
    } catch (error) {
      console.error("Error generating exam PDF:", error);
      res.status(500).json({ message: "Error al generar el PDF del examen" });
    }
  });

  // Issue the certificate once the online quiz and the in-person exam are both passed
  app.post("/api/courses/:id/enrollments/:enrollmentId/certificate", isAuthenticated, requireAdminOrOperator, async (req: Request, res: Response) => {
    try {
      const course = await getCourseForUser(req.params.id, req.user!);
      if (!course) return res.status(404).json({ message: "Curso no encontrado" });
      if (!course.certificateTypeId) {
        return res.status(400).json({ message: "El curso no tiene un tipo de certificado asociado" });
      }
      const [enrollment] = await db
        .select()
        .from(courseEnrollments)
        .where(and(eq(courseEnrollments.id, req.params.enrollmentId), eq(courseEnrollments.courseId, course.id)));
      if (!enrollment) return res.status(404).json({ message: "Alumno no encontrado en este curso" });
      if (enrollment.certificateId) return res.status(409).json({ message: "Este alumno ya tiene su certificado" });
      if (enrollment.quizStatus !== "aprobado") return res.status(400).json({ message: "El alumno no ha aprobado el quiz online" });
      if (enrollment.presencialStatus !== "aprobado") return res.status(400).json({ message: "Falta aprobar el examen presencial" });

      const certificateType = await storage.getCertificateType(course.certificateTypeId);
      const student = await storage.getStudent(enrollment.studentId);
      if (!certificateType || !student) return res.status(404).json({ message: "Faltan datos para emitir" });

      const issueDate = todayString();
      const certificate = await storage.createCertificate({
        certificateNumber: `CERT-${new Date().getFullYear()}-${nanoid(8).toUpperCase()}`,
        studentName: student.name,
        studentRut: student.rut,
        studentId: student.id,
        certificateTypeId: certificateType.id,
        issueDate,
        expiryDate: addMonths(issueDate, certificateType.validityMonths),
        businessId: certificateType.businessId,
        createdById: req.user!.id,
        isActive: true,
      });
      const validationUrl = `${req.protocol}://${req.get("host")}/validate/${certificate.id}`;
      const qrDataUrl = await QRCode.toDataURL(validationUrl, { width: 256, margin: 2 });
      await storage.updateCertificate(certificate.id, { qrCode: qrDataUrl, validationUrl });
      await db
        .update(courseEnrollments)
        .set({ certificateId: certificate.id, updatedAt: new Date() })
        .where(eq(courseEnrollments.id, enrollment.id));

      res.status(201).json({ certificateId: certificate.id });
    } catch (error) {
      console.error("Error issuing course certificate:", error);
      res.status(500).json({ message: "Error al emitir el certificado" });
    }
  });

  // ============= PUBLIC: STUDENT SIDE =============

  // Course info + (if the browser already entered) the student's progress
  app.get("/api/public/courses/:token", async (req: Request, res: Response) => {
    try {
      const course = await getPublishedCourseByToken(req.params.token);
      if (!course) return res.status(404).json({ message: "Curso no disponible" });
      const content = await getCourseContent(course.id);
      const enrollment = await getEnrollmentFromToken(req, course.id);
      const student = enrollment ? await storage.getStudent(enrollment.studentId) : null;
      let quizInProgress = false;
      if (enrollment) {
        const attempt = await getOpenAttempt(enrollment.id);
        quizInProgress = !!(attempt && (await expireAndAdvance(attempt, course)).status === "en_curso");
      }
      res.json(studentView(course, content, enrollment, student, quizInProgress));
    } catch (error) {
      console.error("Error fetching public course:", error);
      res.status(500).json({ message: "Error al cargar el curso" });
    }
  });

  // Student enters with their RUT; must already be registered as a student of the business
  app.post("/api/public/courses/:token/enter", async (req: Request, res: Response) => {
    try {
      const course = await getPublishedCourseByToken(req.params.token);
      if (!course) return res.status(404).json({ message: "Curso no disponible" });
      const rawRut = String(req.body?.rut ?? "");
      if (rawRut.replace(/[^0-9kK]/g, "").length < 7) {
        return res.status(400).json({ message: "Ingresa un RUT válido" });
      }
      const student = await storage.getStudentByRut(formatRut(rawRut), course.businessId || undefined);
      if (!student || !student.isActive) {
        return res.status(404).json({
          message: "Tu RUT no está inscrito para este curso. Pide a tu empresa que te registre.",
        });
      }

      let [enrollment] = await db
        .select()
        .from(courseEnrollments)
        .where(and(eq(courseEnrollments.courseId, course.id), eq(courseEnrollments.studentId, student.id)));
      if (!enrollment) {
        [enrollment] = await db
          .insert(courseEnrollments)
          .values({
            courseId: course.id,
            studentId: student.id,
            businessId: course.businessId,
            accessToken: nanoid(40),
          })
          .onConflictDoNothing()
          .returning();
        if (!enrollment) {
          [enrollment] = await db
            .select()
            .from(courseEnrollments)
            .where(and(eq(courseEnrollments.courseId, course.id), eq(courseEnrollments.studentId, student.id)));
        }
      }
      res.json({ accessToken: enrollment.accessToken });
    } catch (error) {
      console.error("Error entering course:", error);
      res.status(500).json({ message: "Error al ingresar al curso" });
    }
  });

  app.post("/api/public/courses/:token/videos/:videoId/watched", async (req: Request, res: Response) => {
    try {
      const course = await getPublishedCourseByToken(req.params.token);
      if (!course) return res.status(404).json({ message: "Curso no disponible" });
      const enrollment = await getEnrollmentFromToken(req, course.id);
      if (!enrollment) return res.status(401).json({ message: "Ingresa con tu RUT" });
      const [video] = await db
        .select({ id: courseVideos.id })
        .from(courseVideos)
        .where(and(eq(courseVideos.id, req.params.videoId), eq(courseVideos.courseId, course.id)));
      if (!video) return res.status(404).json({ message: "Video no encontrado" });
      if (!enrollment.watchedVideoIds.includes(video.id)) {
        await db
          .update(courseEnrollments)
          .set({ watchedVideoIds: [...enrollment.watchedVideoIds, video.id], updatedAt: new Date() })
          .where(eq(courseEnrollments.id, enrollment.id));
      }
      res.json({ success: true });
    } catch (error) {
      console.error("Error marking video watched:", error);
      res.status(500).json({ message: "Error al guardar el avance" });
    }
  });

  // Start the quiz (or resume the one in progress). Starting uses up one attempt.
  app.post("/api/public/courses/:token/quiz/start", async (req: Request, res: Response) => {
    try {
      const course = await getPublishedCourseByToken(req.params.token);
      if (!course) return res.status(404).json({ message: "Curso no disponible" });
      const enrollment = await getEnrollmentFromToken(req, course.id);
      if (!enrollment) return res.status(401).json({ message: "Ingresa con tu RUT" });

      const open = await getOpenAttempt(enrollment.id);
      if (open) {
        const current = await expireAndAdvance(open, course);
        if (current.status === "en_curso") return res.json(await quizState(current, course));
      }

      if (enrollment.quizStatus === "aprobado") return res.status(409).json({ message: "Ya aprobaste este quiz" });
      if (course.maxAttempts > 0 && enrollment.quizAttempts >= course.maxAttempts) {
        return res.status(403).json({ message: "Ya usaste todos tus intentos. Contacta a tu empresa." });
      }
      const { videos, questions } = await getCourseContent(course.id);
      if (videos.some((v) => !enrollment.watchedVideoIds.includes(v.id))) {
        return res.status(400).json({ message: "Primero mira todas las cápsulas del curso" });
      }
      if (questions.length === 0) return res.status(400).json({ message: "Este curso no tiene preguntas" });

      const attempt = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(quizAttempts)
          .values({
            enrollmentId: enrollment.id,
            status: "en_curso",
            questionIds: questions.map((q) => q.id),
            currentIndex: 0,
            questionStartedAt: new Date(),
          })
          .returning();
        await tx
          .update(courseEnrollments)
          .set({ quizAttempts: enrollment.quizAttempts + 1, updatedAt: new Date() })
          .where(eq(courseEnrollments.id, enrollment.id));
        return row;
      });
      res.json(await quizState(attempt, course));
    } catch (error) {
      console.error("Error starting quiz:", error);
      res.status(500).json({ message: "Error al iniciar el quiz" });
    }
  });

  // Current question of the attempt in progress (used after a reload)
  app.get("/api/public/courses/:token/quiz", async (req: Request, res: Response) => {
    try {
      const course = await getPublishedCourseByToken(req.params.token);
      if (!course) return res.status(404).json({ message: "Curso no disponible" });
      const enrollment = await getEnrollmentFromToken(req, course.id);
      if (!enrollment) return res.status(401).json({ message: "Ingresa con tu RUT" });
      const open = await getOpenAttempt(enrollment.id);
      if (!open) return res.json({ status: "sin_intento" });
      res.json(await quizState(await expireAndAdvance(open, course), course));
    } catch (error) {
      console.error("Error loading quiz:", error);
      res.status(500).json({ message: "Error al cargar el quiz" });
    }
  });

  // Answer the current question. `answer: null` = the time ran out on the student's screen.
  app.post("/api/public/courses/:token/quiz/answer", async (req: Request, res: Response) => {
    try {
      const course = await getPublishedCourseByToken(req.params.token);
      if (!course) return res.status(404).json({ message: "Curso no disponible" });
      const enrollment = await getEnrollmentFromToken(req, course.id);
      if (!enrollment) return res.status(401).json({ message: "Ingresa con tu RUT" });
      const body = z
        .object({ questionId: z.string(), answer: z.number().int().min(0).nullable() })
        .safeParse(req.body);
      if (!body.success) return res.status(400).json({ message: "Respuesta inválida" });

      const open = await getOpenAttempt(enrollment.id);
      if (!open) return res.status(409).json({ message: "No tienes un quiz en curso" });

      // Late answers (beyond the limit + a few seconds of network grace) count as unanswered
      const attempt = await expireAndAdvance(open, course);
      if (attempt.status !== "en_curso" || attempt.questionIds[attempt.currentIndex] !== body.data.questionId) {
        return res.json(await quizState(attempt, course));
      }
      const [question] = await db.select().from(quizQuestions).where(eq(quizQuestions.id, body.data.questionId));
      const valid = body.data.answer !== null && !!question && body.data.answer < question.options.length;
      const updated = await recordAnswer(attempt, valid ? body.data.answer! : -1, new Date(), course);
      res.json(await quizState(updated, course));
    } catch (error) {
      console.error("Error answering quiz:", error);
      res.status(500).json({ message: "Error al guardar la respuesta" });
    }
  });

  // ============= PUBLIC: EXAMINER (link/QR in the exam PDF) =============

  app.get("/api/public/exams/:token", async (req: Request, res: Response) => {
    try {
      const data = await getExamByToken(req.params.token);
      if (!data) return res.status(404).json({ message: "Este enlace de examen no existe o ya no está vigente" });
      const { enrollment, course, student, companyName, businessName, certificationName } = data;
      res.json({
        businessName,
        courseTitle: course.title,
        certificationName,
        studentName: student.name,
        studentRut: student.rut,
        companyName,
        quizScore: enrollment.quizScore,
        quizPassedAt: enrollment.quizPassedAt,
        presencial: {
          status: enrollment.presencialStatus,
          score: enrollment.presencialScore,
          date: enrollment.presencialDate,
          examiner: enrollment.presencialExaminer,
          hasDocument: !!enrollment.presencialDocumentPath,
          recordedAt: enrollment.presencialRecordedAt,
        },
        // Once a result is recorded (or the certificate exists) only the business can change it
        locked: enrollment.presencialStatus !== "pendiente" || !!enrollment.certificateId,
      });
    } catch (error) {
      console.error("Error loading exam:", error);
      res.status(500).json({ message: "Error al cargar el examen" });
    }
  });

  app.post("/api/public/exams/:token", actaUpload, async (req: Request, res: Response) => {
    try {
      const data = await getExamByToken(req.params.token);
      if (!data) return res.status(404).json({ message: "Este enlace de examen no existe o ya no está vigente" });
      const { enrollment, course } = data;
      if (enrollment.presencialStatus !== "pendiente" || enrollment.certificateId) {
        return res.status(409).json({ message: "El resultado ya fue registrado. Si hay un error, avisa a la empresa." });
      }
      const parsed = z
        .object({
          presencialStatus: z.enum(["aprobado", "reprobado"], { errorMap: () => ({ message: "Marca si aprobó o reprobó" }) }),
          presencialScore: z.string().trim().max(20).optional(),
          presencialDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Indica la fecha del examen"),
          presencialExaminer: z.string().trim().min(3, "Escribe tu nombre completo").max(255),
          presencialNotes: z.string().trim().max(2000).optional(),
        })
        .safeParse(req.body);
      if (!parsed.success) return badRequest(res, parsed.error);
      if (!req.file) return res.status(400).json({ message: "Sube la foto o el PDF del acta firmada" });

      const path = await uploadActa(req.file.buffer, req.file.mimetype, `${course.businessId}/${enrollment.id}`);
      const [saved] = await db
        .update(courseEnrollments)
        .set({
          presencialStatus: parsed.data.presencialStatus,
          presencialScore: parsed.data.presencialScore || null,
          presencialDate: parsed.data.presencialDate,
          presencialExaminer: parsed.data.presencialExaminer,
          presencialNotes: parsed.data.presencialNotes || null,
          presencialDocumentPath: path,
          presencialRecordedAt: new Date(),
          presencialRecordedById: null,
          presencialSource: "evaluador",
          updatedAt: new Date(),
        })
        // Guard against two examiners submitting at the same time
        .where(and(eq(courseEnrollments.id, enrollment.id), eq(courseEnrollments.presencialStatus, "pendiente")))
        .returning();
      if (!saved) {
        await deleteActa(path);
        return res.status(409).json({ message: "El resultado ya fue registrado. Si hay un error, avisa a la empresa." });
      }
      res.json({ success: true });
    } catch (error: any) {
      console.error("Error saving examiner result:", error);
      res.status(400).json({ message: error?.message ?? "No se pudo guardar el resultado" });
    }
  });
}
