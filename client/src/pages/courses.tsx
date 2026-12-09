import { useEffect, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/useAuth";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { apiErrorMessage } from "@/lib/apiError";
import { Plus, PlayCircle, ListChecks, Users, Award } from "lucide-react";
import type { CertificateType, Course, CourseWithCounts } from "@shared/schema";

export default function Courses() {
  const { toast } = useToast();
  const { user } = useAuth();
  const [, navigate] = useLocation();
  const canEdit = user?.role !== "auditor";
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [certificateTypeId, setCertificateTypeId] = useState("");

  // Coming from "Tipos de Certificados" → "Crear curso": open the form with that certification chosen
  useEffect(() => {
    const tipo = new URLSearchParams(window.location.search).get("tipo");
    if (tipo) {
      setCertificateTypeId(tipo);
      setOpen(true);
      window.history.replaceState(null, "", "/courses");
    }
  }, []);

  const { data: courses, isLoading } = useQuery<CourseWithCounts[]>({ queryKey: ["/api/courses"] });
  const { data: types } = useQuery<CertificateType[]>({ queryKey: ["/api/certificate-types"] });

  const createMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/courses", {
        title,
        description: description || null,
        certificateTypeId,
      });
      return (await res.json()) as Course;
    },
    onSuccess: (course) => {
      queryClient.invalidateQueries({ queryKey: ["/api/courses"] });
      setOpen(false);
      setTitle("");
      setDescription("");
      setCertificateTypeId("");
      navigate(`/courses/${course.id}`);
    },
    onError: (error) => {
      toast({ title: "No se pudo crear el curso", description: apiErrorMessage(error), variant: "destructive" });
    },
  });

  return (
    <div className="p-6 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold" data-testid="text-page-title">Cursos online</h1>
          <p className="text-muted-foreground">
            Videos y quiz que el alumno completa antes del examen presencial
          </p>
        </div>
        {canEdit && (
          <Button onClick={() => setOpen(true)} data-testid="button-create-course">
            <Plus className="w-4 h-4 mr-2" />
            Nuevo curso
          </Button>
        )}
      </div>

      {isLoading ? (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-40 rounded-xl" />
          ))}
        </div>
      ) : courses && courses.length > 0 ? (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {courses.map((course) => (
            <Link key={course.id} href={`/courses/${course.id}`}>
              <Card className="hover-elevate cursor-pointer h-full" data-testid={`card-course-${course.id}`}>
                <CardContent className="p-6 space-y-4">
                  <div className="flex items-start justify-between gap-3">
                    <h3 className="font-semibold leading-snug">{course.title}</h3>
                    <Badge variant={course.isPublished ? "default" : "secondary"} className="shrink-0">
                      {course.isPublished ? "Publicado" : "Borrador"}
                    </Badge>
                  </div>
                  {course.certificateTypeName && (
                    <p className="text-sm text-muted-foreground flex items-center gap-1.5">
                      <Award className="w-4 h-4" />
                      {course.certificateTypeName}
                    </p>
                  )}
                  <div className="flex flex-wrap gap-4 text-sm text-muted-foreground">
                    <span className="flex items-center gap-1.5">
                      <PlayCircle className="w-4 h-4" />
                      {course.videoCount} {course.videoCount === 1 ? "cápsula" : "cápsulas"}
                    </span>
                    <span className="flex items-center gap-1.5">
                      <ListChecks className="w-4 h-4" />
                      {course.questionCount} {course.questionCount === 1 ? "pregunta" : "preguntas"}
                    </span>
                    <span className="flex items-center gap-1.5">
                      <Users className="w-4 h-4" />
                      {course.enrollmentCount} {course.enrollmentCount === 1 ? "alumno" : "alumnos"}
                    </span>
                  </div>
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      ) : (
        <Card>
          <CardContent className="py-16 text-center space-y-3">
            <PlayCircle className="w-10 h-10 mx-auto text-muted-foreground" />
            <p className="font-medium">Todavía no hay cursos</p>
            <p className="text-sm text-muted-foreground max-w-md mx-auto">
              Crea un curso, sube sus cápsulas, arma el quiz y comparte el enlace con los alumnos.
            </p>
          </CardContent>
        </Card>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Nuevo curso</DialogTitle>
            <DialogDescription>Después podrás agregar las cápsulas y las preguntas del quiz.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="course-title">Título</Label>
              <Input
                id="course-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Ej: Operación segura de grúa horquilla"
                data-testid="input-course-title"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="course-description">Descripción (opcional)</Label>
              <Textarea
                id="course-description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={3}
              />
            </div>
            <div className="space-y-2">
              <Label>Certificación que entrega</Label>
              <Select value={certificateTypeId} onValueChange={setCertificateTypeId}>
                <SelectTrigger data-testid="select-course-certificate-type">
                  <SelectValue placeholder="Elige una certificación" />
                </SelectTrigger>
                <SelectContent>
                  {types?.map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      {t.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {types && types.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  Primero crea la certificación en{" "}
                  <Link href="/certificate-types" className="underline">
                    Tipos de Certificados
                  </Link>
                  .
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Al aprobar el quiz y el examen presencial, el alumno recibe este certificado.
                </p>
              )}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancelar
            </Button>
            <Button
              onClick={() => createMutation.mutate()}
              disabled={title.trim().length < 2 || !certificateTypeId || createMutation.isPending}
              data-testid="button-save-course"
            >
              {createMutation.isPending ? "Creando..." : "Crear curso"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
