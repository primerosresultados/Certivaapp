import { sql } from 'drizzle-orm';
import {
  index,
  jsonb,
  pgTable,
  timestamp,
  varchar,
  text,
  integer,
  boolean,
  date,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import { relations } from "drizzle-orm";

// Session storage table
export const sessions = pgTable(
  "sessions",
  {
    sid: varchar("sid").primaryKey(),
    sess: jsonb("sess").notNull(),
    expire: timestamp("expire").notNull(),
  },
  (table) => [index("IDX_session_expire").on(table.expire)],
);

// Businesses (tenants) table for SaaS multi-tenancy
export const businesses = pgTable("businesses", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: varchar("name", { length: 255 }).notNull(),
  slug: varchar("slug", { length: 100 }).notNull().unique(),
  description: text("description"),
  logoUrl: text("logo_url"),
  infoLink: text("info_link"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertBusinessSchema = createInsertSchema(businesses).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertBusiness = z.infer<typeof insertBusinessSchema>;
export type Business = typeof businesses.$inferSelect;

// User roles - now includes superadmin
export const userRoles = ["superadmin", "admin", "operator", "auditor"] as const;
export type UserRole = typeof userRoles[number];

// User storage table - with businessId for multi-tenancy
export const users = pgTable("users", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  email: varchar("email").unique().notNull(),
  passwordHash: varchar("password_hash", { length: 255 }),
  firstName: varchar("first_name"),
  lastName: varchar("last_name"),
  profileImageUrl: varchar("profile_image_url"),
  role: varchar("role", { length: 20 }).notNull().default("operator"),
  businessId: varchar("business_id").references(() => businesses.id),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("idx_users_business").on(table.businessId),
]);

export const usersRelations = relations(users, ({ one }) => ({
  business: one(businesses, {
    fields: [users.businessId],
    references: [businesses.id],
  }),
}));

export const businessesRelations = relations(businesses, ({ many }) => ({
  users: many(users),
  certificateTypes: many(certificateTypes),
  certificates: many(certificates),
  companies: many(companies),
  students: many(students),
}));

export const insertUserSchema = createInsertSchema(users).omit({
  id: true,
  passwordHash: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertUser = z.infer<typeof insertUserSchema>;
export type UpsertUser = typeof users.$inferInsert;
export type User = typeof users.$inferSelect;

// Certificate type categories
export const certificateCategories = ["cursos", "capacitaciones", "certificaciones"] as const;
export type CertificateCategory = typeof certificateCategories[number];

// Client Companies - companies that contract training services
export const companies = pgTable("companies", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: varchar("name", { length: 255 }).notNull(),
  rut: varchar("rut", { length: 20 }),
  address: text("address"),
  contactName: varchar("contact_name", { length: 255 }),
  contactEmail: varchar("contact_email", { length: 255 }),
  contactPhone: varchar("contact_phone", { length: 50 }),
  businessId: varchar("business_id").references(() => businesses.id),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("idx_companies_business").on(table.businessId),
  index("idx_companies_rut").on(table.rut),
]);

export const companiesRelations = relations(companies, ({ one, many }) => ({
  business: one(businesses, {
    fields: [companies.businessId],
    references: [businesses.id],
  }),
  students: many(students),
}));

export const insertCompanySchema = createInsertSchema(companies).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertCompany = z.infer<typeof insertCompanySchema>;
export type Company = typeof companies.$inferSelect;

// Students - people who receive training/certifications
export const students = pgTable("students", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: varchar("name", { length: 255 }).notNull(),
  rut: varchar("rut", { length: 20 }).notNull(),
  email: varchar("email", { length: 255 }),
  phone: varchar("phone", { length: 50 }),
  companyId: varchar("company_id").references(() => companies.id),
  businessId: varchar("business_id").references(() => businesses.id),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("idx_students_business").on(table.businessId),
  index("idx_students_company").on(table.companyId),
  index("idx_students_rut").on(table.rut),
]);

export const studentsRelations = relations(students, ({ one, many }) => ({
  business: one(businesses, {
    fields: [students.businessId],
    references: [businesses.id],
  }),
  company: one(companies, {
    fields: [students.companyId],
    references: [companies.id],
  }),
  certificates: many(certificates),
}));

export const insertStudentSchema = createInsertSchema(students).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertStudent = z.infer<typeof insertStudentSchema>;
export type Student = typeof students.$inferSelect;

// Student with company info
export type StudentWithCompany = Student & {
  company?: Company | null;
};

// Certificate Types - with businessId and category
export const certificateTypes = pgTable("certificate_types", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: varchar("name", { length: 255 }).notNull(),
  description: text("description"),
  category: varchar("category", { length: 50 }).notNull().default("cursos"),
  validityMonths: integer("validity_months").notNull().default(12),
  footerText: text("footer_text"),
  businessId: varchar("business_id").references(() => businesses.id),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("idx_certificate_types_business").on(table.businessId),
  index("idx_certificate_types_category").on(table.category),
]);

// Signers for certificate types - people who sign the certificates
export const certificateTypeSigners = pgTable("certificate_type_signers", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  certificateTypeId: varchar("certificate_type_id").notNull().references(() => certificateTypes.id, { onDelete: "cascade" }),
  name: varchar("name", { length: 255 }).notNull(),
  position: varchar("position", { length: 255 }).notNull(),
  signatureUrl: text("signature_url"),
  displayOrder: integer("display_order").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("idx_signers_certificate_type").on(table.certificateTypeId),
]);

export const certificateTypeSignersRelations = relations(certificateTypeSigners, ({ one }) => ({
  certificateType: one(certificateTypes, {
    fields: [certificateTypeSigners.certificateTypeId],
    references: [certificateTypes.id],
  }),
}));

export const insertCertificateTypeSignerSchema = createInsertSchema(certificateTypeSigners).omit({
  id: true,
  createdAt: true,
});

export type InsertCertificateTypeSigner = z.infer<typeof insertCertificateTypeSignerSchema>;
export type CertificateTypeSigner = typeof certificateTypeSigners.$inferSelect;

// Logos for certificate types - logos of certifying entities
export const certificateTypeLogos = pgTable("certificate_type_logos", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  certificateTypeId: varchar("certificate_type_id").notNull().references(() => certificateTypes.id, { onDelete: "cascade" }),
  name: varchar("name", { length: 255 }),
  logoUrl: text("logo_url"),
  displayOrder: integer("display_order").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("idx_logos_certificate_type").on(table.certificateTypeId),
]);

export const certificateTypeLogosRelations = relations(certificateTypeLogos, ({ one }) => ({
  certificateType: one(certificateTypes, {
    fields: [certificateTypeLogos.certificateTypeId],
    references: [certificateTypes.id],
  }),
}));

export const insertCertificateTypeLogoSchema = createInsertSchema(certificateTypeLogos).omit({
  id: true,
  createdAt: true,
});

export type InsertCertificateTypeLogo = z.infer<typeof insertCertificateTypeLogoSchema>;
export type CertificateTypeLogo = typeof certificateTypeLogos.$inferSelect;

// Custom Fields for certificate types - dynamic fields that can be added to certificates
export const customFields = pgTable("custom_fields", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  certificateTypeId: varchar("certificate_type_id").notNull().references(() => certificateTypes.id, { onDelete: "cascade" }),
  fieldName: varchar("field_name", { length: 100 }).notNull(),
  fieldLabel: varchar("field_label", { length: 255 }).notNull(),
  fieldType: varchar("field_type", { length: 50 }).notNull().default("text"),
  isRequired: boolean("is_required").notNull().default(false),
  displayOrder: integer("display_order").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("idx_custom_fields_certificate_type").on(table.certificateTypeId),
]);

export const customFieldsRelations = relations(customFields, ({ one }) => ({
  certificateType: one(certificateTypes, {
    fields: [customFields.certificateTypeId],
    references: [certificateTypes.id],
  }),
}));

export const insertCustomFieldSchema = createInsertSchema(customFields).omit({
  id: true,
  createdAt: true,
});

export type InsertCustomField = z.infer<typeof insertCustomFieldSchema>;
export type CustomField = typeof customFields.$inferSelect;

export const certificateTypesRelations = relations(certificateTypes, ({ one, many }) => ({
  business: one(businesses, {
    fields: [certificateTypes.businessId],
    references: [businesses.id],
  }),
  certificates: many(certificates),
  signers: many(certificateTypeSigners),
  logos: many(certificateTypeLogos),
  customFields: many(customFields),
}));

export const insertCertificateTypeSchema = createInsertSchema(certificateTypes).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertCertificateType = z.infer<typeof insertCertificateTypeSchema>;
export type CertificateType = typeof certificateTypes.$inferSelect;

// Extended certificate type with signers, logos and custom fields
export type CertificateTypeWithDetails = CertificateType & {
  signers: CertificateTypeSigner[];
  logos: CertificateTypeLogo[];
  customFields: CustomField[];
};

// Certificate type with business
export type CertificateTypeWithBusiness = CertificateType & {
  business?: Business | null;
  customFields?: CustomField[];
};

// Certificates - with businessId and studentId
export const certificates = pgTable("certificates", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  certificateNumber: varchar("certificate_number", { length: 50 }).notNull().unique(),
  studentName: varchar("student_name", { length: 255 }).notNull(),
  studentRut: varchar("student_rut", { length: 20 }).notNull(),
  studentId: varchar("student_id").references(() => students.id),
  certificateTypeId: varchar("certificate_type_id").notNull().references(() => certificateTypes.id),
  equipment: varchar("equipment", { length: 255 }),
  nomenclature: varchar("nomenclature", { length: 255 }),
  customFieldValues: jsonb("custom_field_values"),
  issueDate: date("issue_date").notNull(),
  expiryDate: date("expiry_date").notNull(),
  qrCode: text("qr_code"),
  validationUrl: varchar("validation_url", { length: 500 }),
  isActive: boolean("is_active").notNull().default(true),
  businessId: varchar("business_id").references(() => businesses.id),
  createdById: varchar("created_by_id").references(() => users.id),
  importBatchId: varchar("import_batch_id"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("idx_certificates_rut").on(table.studentRut),
  index("idx_certificates_number").on(table.certificateNumber),
  index("idx_certificates_type").on(table.certificateTypeId),
  index("idx_certificates_business").on(table.businessId),
  index("idx_certificates_student").on(table.studentId),
  index("idx_certificates_batch").on(table.importBatchId),
]);

export const certificatesRelations = relations(certificates, ({ one }) => ({
  certificateType: one(certificateTypes, {
    fields: [certificates.certificateTypeId],
    references: [certificateTypes.id],
  }),
  student: one(students, {
    fields: [certificates.studentId],
    references: [students.id],
  }),
  createdBy: one(users, {
    fields: [certificates.createdById],
    references: [users.id],
  }),
  business: one(businesses, {
    fields: [certificates.businessId],
    references: [businesses.id],
  }),
}));

export const insertCertificateSchema = createInsertSchema(certificates).omit({
  id: true,
  qrCode: true,
  validationUrl: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertCertificate = z.infer<typeof insertCertificateSchema>;
export type Certificate = typeof certificates.$inferSelect;

// Extended certificate type with relations
export type CertificateWithType = Certificate & {
  certificateType: CertificateTypeWithBusiness;
};

// Import batch tracking - with businessId
export const importBatches = pgTable("import_batches", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  fileName: varchar("file_name", { length: 255 }).notNull(),
  importType: varchar("import_type", { length: 50 }).notNull().default("certificates"),
  totalRecords: integer("total_records").notNull().default(0),
  successfulRecords: integer("successful_records").notNull().default(0),
  failedRecords: integer("failed_records").notNull().default(0),
  status: varchar("status", { length: 50 }).notNull().default("pending"),
  errors: jsonb("errors"),
  businessId: varchar("business_id").references(() => businesses.id),
  importedById: varchar("imported_by_id").references(() => users.id),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("idx_import_batches_business").on(table.businessId),
]);

export const importBatchesRelations = relations(importBatches, ({ one }) => ({
  business: one(businesses, {
    fields: [importBatches.businessId],
    references: [businesses.id],
  }),
  importedBy: one(users, {
    fields: [importBatches.importedById],
    references: [users.id],
  }),
}));

export type ImportBatch = typeof importBatches.$inferSelect;

// Certificate Templates - design templates for PDFs
export const certificateTemplates = pgTable("certificate_templates", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: varchar("name", { length: 255 }).notNull(),
  description: text("description"),
  templateKey: varchar("template_key", { length: 50 }).notNull(),
  primaryColor: varchar("primary_color", { length: 20 }).notNull().default("#3B82F6"),
  secondaryColor: varchar("secondary_color", { length: 20 }).notNull().default("#1E40AF"),
  accentColor: varchar("accent_color", { length: 20 }).notNull().default("#93C5FD"),
  isDefault: boolean("is_default").notNull().default(false),
  businessId: varchar("business_id").references(() => businesses.id),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("idx_certificate_templates_business").on(table.businessId),
]);

export const certificateTemplatesRelations = relations(certificateTemplates, ({ one }) => ({
  business: one(businesses, {
    fields: [certificateTemplates.businessId],
    references: [businesses.id],
  }),
}));

export const insertCertificateTemplateSchema = createInsertSchema(certificateTemplates).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertCertificateTemplate = z.infer<typeof insertCertificateTemplateSchema>;
export type CertificateTemplate = typeof certificateTemplates.$inferSelect;

// Stats type for dashboard
export type DashboardStats = {
  totalCertificates: number;
  activeCertificates: number;
  expiredCertificates: number;
  expiringSoon: number;
  recentCertificates: CertificateWithType[];
};

// User with business info
export type UserWithBusiness = User & {
  business?: Business | null;
};

// ============= CURSOS ONLINE (videos + quiz) =============

// Course: videos + quiz that a student completes online before the in-person exam
export const courses = pgTable("courses", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  title: varchar("title", { length: 255 }).notNull(),
  description: text("description"),
  certificateTypeId: varchar("certificate_type_id").references(() => certificateTypes.id, { onDelete: "set null" }),
  // Token used in the public link the business shares with students
  publicToken: varchar("public_token", { length: 40 }).notNull().unique(),
  // Minimum score (0-100) to pass the online quiz
  passingScore: integer("passing_score").notNull().default(70),
  // Max quiz attempts per student (0 = unlimited)
  maxAttempts: integer("max_attempts").notNull().default(3),
  // Seconds the student has to answer each question (0 = no limit)
  secondsPerQuestion: integer("seconds_per_question").notNull().default(120),
  isPublished: boolean("is_published").notNull().default(false),
  businessId: varchar("business_id").references(() => businesses.id),
  createdById: varchar("created_by_id").references(() => users.id),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("idx_courses_business").on(table.businessId),
]);

export const courseVideoSources = ["url", "file"] as const;
export type CourseVideoSource = typeof courseVideoSources[number];

// Groups to organise a course's videos ("cápsulas")
export const courseVideoGroups = pgTable("course_video_groups", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  courseId: varchar("course_id").notNull().references(() => courses.id, { onDelete: "cascade" }),
  title: varchar("title", { length: 255 }).notNull(),
  position: integer("position").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("idx_course_video_groups_course").on(table.courseId),
]);

export const courseVideos = pgTable("course_videos", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  courseId: varchar("course_id").notNull().references(() => courses.id, { onDelete: "cascade" }),
  // Optional group; deleting the group leaves the video ungrouped
  groupId: varchar("group_id").references(() => courseVideoGroups.id, { onDelete: "set null" }),
  title: varchar("title", { length: 255 }).notNull(),
  description: text("description"),
  // "url" = YouTube/Vimeo link, "file" = uploaded MP4 in Supabase Storage
  sourceType: varchar("source_type", { length: 10 }).notNull().default("url"),
  url: text("url").notNull(),
  position: integer("position").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("idx_course_videos_course").on(table.courseId),
]);

export const quizQuestions = pgTable("quiz_questions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  courseId: varchar("course_id").notNull().references(() => courses.id, { onDelete: "cascade" }),
  question: text("question").notNull(),
  options: jsonb("options").$type<string[]>().notNull(),
  correctIndex: integer("correct_index").notNull(),
  position: integer("position").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("idx_quiz_questions_course").on(table.courseId),
]);

export const enrollmentQuizStatuses = ["pendiente", "aprobado", "reprobado"] as const;
export type EnrollmentQuizStatus = typeof enrollmentQuizStatuses[number];
export const presencialStatuses = ["pendiente", "aprobado", "reprobado"] as const;
export type PresencialStatus = typeof presencialStatuses[number];

// One row per student per course: online progress + in-person exam result
export const courseEnrollments = pgTable("course_enrollments", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  courseId: varchar("course_id").notNull().references(() => courses.id, { onDelete: "cascade" }),
  studentId: varchar("student_id").notNull().references(() => students.id, { onDelete: "cascade" }),
  businessId: varchar("business_id").references(() => businesses.id),
  // Opaque token the student's browser uses after entering with their RUT
  accessToken: varchar("access_token", { length: 64 }).notNull().unique(),
  watchedVideoIds: jsonb("watched_video_ids").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  quizStatus: varchar("quiz_status", { length: 20 }).notNull().default("pendiente"),
  quizScore: integer("quiz_score"),
  quizAttempts: integer("quiz_attempts").notNull().default(0),
  quizPassedAt: timestamp("quiz_passed_at"),
  presencialStatus: varchar("presencial_status", { length: 20 }).notNull().default("pendiente"),
  presencialScore: varchar("presencial_score", { length: 20 }),
  presencialDate: date("presencial_date"),
  presencialNotes: text("presencial_notes"),
  presencialRecordedById: varchar("presencial_recorded_by_id").references(() => users.id),
  // Who took the in-person exam and the signed record they uploaded (private storage path)
  presencialExaminer: varchar("presencial_examiner", { length: 255 }),
  presencialDocumentPath: text("presencial_document_path"),
  presencialRecordedAt: timestamp("presencial_recorded_at"),
  // "evaluador" (via the exam link in the PDF) or "admin"
  presencialSource: varchar("presencial_source", { length: 20 }),
  // Token in the exam PDF's QR so the examiner can upload the result
  examToken: varchar("exam_token", { length: 40 }).unique(),
  certificateId: varchar("certificate_id").references(() => certificates.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  uniqueIndex("uq_course_enrollments_course_student").on(table.courseId, table.studentId),
  index("idx_course_enrollments_business").on(table.businessId),
]);

// One row per quiz attempt. While "en_curso" the student answers one question
// at a time; the server times each question (course.secondsPerQuestion).
export const quizAttempts = pgTable("quiz_attempts", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  enrollmentId: varchar("enrollment_id").notNull().references(() => courseEnrollments.id, { onDelete: "cascade" }),
  status: varchar("status", { length: 20 }).notNull().default("terminado"),
  // Snapshot of the question order when the attempt started
  questionIds: jsonb("question_ids").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  currentIndex: integer("current_index").notNull().default(0),
  questionStartedAt: timestamp("question_started_at"),
  // questionId -> chosen option (-1 = time ran out)
  answers: jsonb("answers").$type<Record<string, number>>().notNull().default(sql`'{}'::jsonb`),
  score: integer("score").notNull().default(0),
  passed: boolean("passed").notNull().default(false),
  finishedAt: timestamp("finished_at"),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("idx_quiz_attempts_enrollment").on(table.enrollmentId),
]);

export type Course = typeof courses.$inferSelect;
export type InsertCourse = typeof courses.$inferInsert;
export type CourseVideo = typeof courseVideos.$inferSelect;
export type CourseVideoGroup = typeof courseVideoGroups.$inferSelect;
export type InsertCourseVideo = typeof courseVideos.$inferInsert;
export type QuizQuestion = typeof quizQuestions.$inferSelect;
export type InsertQuizQuestion = typeof quizQuestions.$inferInsert;
export type CourseEnrollment = typeof courseEnrollments.$inferSelect;
export type QuizAttempt = typeof quizAttempts.$inferSelect;

export type CourseWithCounts = Course & {
  videoCount: number;
  questionCount: number;
  enrollmentCount: number;
  certificateTypeName?: string | null;
};

export type CourseRecord = {
  courseId: string;
  courseTitle: string;
  quizPassedAt: string | null;
  presencialStatus: string;
  presencialDate: string | null;
  quizScore?: number | null;
  quizAttempts?: number;
  presencialScore?: string | null;
  presencialNotes?: string | null;
  presencialExaminer?: string | null;
  hasPresencialDocument?: boolean;
};

export type EnrollmentWithStudent = Omit<CourseEnrollment, "accessToken" | "examToken" | "presencialDocumentPath"> & {
  hasPresencialDocument: boolean;
  hasExamLink: boolean;
  studentName: string;
  studentRut: string;
  companyName?: string | null;
};

/**
 * Turn a YouTube or Vimeo link into its embeddable URL.
 * Returns null when the link is not recognised.
 */
export function toEmbedUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^www\.|^m\./, "");
  if (host === "youtu.be") {
    const id = url.pathname.slice(1).split("/")[0];
    return id ? `https://www.youtube.com/embed/${id}` : null;
  }
  if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (url.pathname === "/watch") {
      const id = url.searchParams.get("v");
      return id ? `https://www.youtube.com/embed/${id}` : null;
    }
    const m = url.pathname.match(/^\/(embed|shorts|live)\/([^/?]+)/);
    return m ? `https://www.youtube.com/embed/${m[2]}` : null;
  }
  if (host === "vimeo.com") {
    const m = url.pathname.match(/^\/(\d+)(?:\/([a-zA-Z0-9]+))?/);
    if (!m) return null;
    return `https://player.vimeo.com/video/${m[1]}${m[2] ? `?h=${m[2]}` : ""}`;
  }
  if (host === "player.vimeo.com") {
    return url.toString();
  }
  return null;
}
