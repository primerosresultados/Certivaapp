import { useEffect, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link, useLocation, useParams } from "wouter";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/useAuth";
import { queryClient, apiRequest, getAccessToken } from "@/lib/queryClient";
import { apiErrorMessage } from "@/lib/apiError";
import {
  ArrowLeft,
  ArrowDown,
  ArrowUp,
  Copy,
  ExternalLink,
  FileVideo,
  Link2,
  Pencil,
  Plus,
  Trash2,
  Upload,
  Youtube,
  Award,
  CheckCircle2,
  FolderPlus,
  FileDown,
  FileCheck2,
} from "lucide-react";
import {
  toEmbedUrl,
  type CertificateType,
  type Course,
  type CourseVideo,
  type CourseVideoGroup,
  type QuizQuestion,
  type EnrollmentWithStudent,
} from "@shared/schema";

type CourseDetailData = Course & { groups: CourseVideoGroup[]; videos: CourseVideo[]; questions: QuizQuestion[] };

const NO_GROUP = "none";

const statusLabel: Record<string, string> = {
  pendiente: "Pendiente",
  aprobado: "Aprobado",
  reprobado: "Reprobado",
};

function StatusBadge({ status }: { status: string }) {
  const variant = status === "aprobado" ? "default" : status === "reprobado" ? "destructive" : "secondary";
  return <Badge variant={variant}>{statusLabel[status] ?? status}</Badge>;
}

/** Upload straight to Supabase Storage with the signed URL, reporting progress. */
function uploadToSignedUrl(signedUrl: string, file: File, onProgress: (pct: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const body = new FormData();
    body.append("cacheControl", "3600");
    body.append("", file);
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", signedUrl);
    xhr.setRequestHeader("x-upsert", "false");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve();
      let message = "La subida falló";
      try {
        message = JSON.parse(xhr.responseText)?.message || message;
      } catch {}
      if (xhr.status === 413) message = "El archivo es demasiado grande para el almacenamiento configurado";
      reject(new Error(message));
    };
    xhr.onerror = () => reject(new Error("Se cortó la conexión durante la subida"));
    xhr.send(body);
  });
}

// ---------------- Videos ----------------

function GroupDialog({
  courseId,
  group,
  open,
  onClose,
}: {
  courseId: string;
  group: CourseVideoGroup | null;
  open: boolean;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const [title, setTitle] = useState("");
  useEffect(() => {
    if (open) setTitle(group?.title ?? "");
  }, [open, group]);

  const saveMutation = useMutation({
    mutationFn: async () =>
      group
        ? apiRequest("PATCH", `/api/courses/${courseId}/groups/${group.id}`, { title })
        : apiRequest("POST", `/api/courses/${courseId}/groups`, { title }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [`/api/courses/${courseId}`] });
      onClose();
    },
    onError: (error) =>
      toast({ title: "No se pudo guardar el grupo", description: apiErrorMessage(error), variant: "destructive" }),
  });

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{group ? "Renombrar grupo" : "Nuevo grupo"}</DialogTitle>
          <DialogDescription>Los grupos ordenan las cápsulas por tema, por ejemplo «Seguridad» o «Operación».</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (title.trim()) saveMutation.mutate();
          }}
          className="space-y-2"
        >
          <Label htmlFor="group-title">Nombre del grupo</Label>
          <Input id="group-title" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus data-testid="input-group-title" />
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            onClick={() => saveMutation.mutate()}
            disabled={!title.trim() || saveMutation.isPending}
            data-testid="button-save-group"
          >
            {group ? "Guardar" : "Crear grupo"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function VideosTab({ course, canEdit }: { course: CourseDetailData; canEdit: boolean }) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [sourceType, setSourceType] = useState<"url" | "file">("url");
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [groupId, setGroupId] = useState<string>(NO_GROUP);
  const [progress, setProgress] = useState<number | null>(null);
  const [toDelete, setToDelete] = useState<CourseVideo | null>(null);
  const [groupDialog, setGroupDialog] = useState<{ open: boolean; group: CourseVideoGroup | null }>({ open: false, group: null });
  const [groupToDelete, setGroupToDelete] = useState<CourseVideoGroup | null>(null);
  const key = [`/api/courses/${course.id}`];
  const groups = course.groups ?? [];

  const reset = () => {
    setTitle("");
    setUrl("");
    setFile(null);
    setProgress(null);
    setSourceType("url");
  };

  const openAdd = (forGroup: string | null) => {
    reset();
    setGroupId(forGroup ?? NO_GROUP);
    setOpen(true);
  };

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: key });
    queryClient.invalidateQueries({ queryKey: ["/api/courses"] });
  };

  const addMutation = useMutation({
    mutationFn: async () => {
      let finalUrl = url;
      if (sourceType === "file") {
        if (!file) throw new Error("Elige un archivo de video");
        const res = await apiRequest("POST", `/api/courses/${course.id}/videos/upload-url`, { mimeType: file.type });
        const { signedUrl, publicUrl } = await res.json();
        setProgress(0);
        await uploadToSignedUrl(signedUrl, file, setProgress);
        finalUrl = publicUrl;
      }
      await apiRequest("POST", `/api/courses/${course.id}/videos`, {
        title,
        sourceType,
        url: finalUrl,
        groupId: groupId === NO_GROUP ? null : groupId,
      });
    },
    onSuccess: () => {
      invalidate();
      setOpen(false);
      reset();
      toast({ title: "Cápsula agregada" });
    },
    onError: (error) => {
      setProgress(null);
      toast({ title: "No se pudo agregar la cápsula", description: apiErrorMessage(error), variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => apiRequest("DELETE", `/api/courses/${course.id}/videos/${id}`),
    onSuccess: () => {
      invalidate();
      setToDelete(null);
    },
    onError: (error) =>
      toast({ title: "No se pudo eliminar", description: apiErrorMessage(error), variant: "destructive" }),
  });

  const reorderMutation = useMutation({
    mutationFn: async (ids: string[]) => apiRequest("POST", `/api/courses/${course.id}/videos/reorder`, { ids }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key }),
  });

  const moveToGroupMutation = useMutation({
    mutationFn: async ({ videoId, target }: { videoId: string; target: string }) =>
      apiRequest("PATCH", `/api/courses/${course.id}/videos/${videoId}`, { groupId: target === NO_GROUP ? null : target }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key }),
    onError: (error) =>
      toast({ title: "No se pudo mover", description: apiErrorMessage(error), variant: "destructive" }),
  });

  const reorderGroupsMutation = useMutation({
    mutationFn: async (ids: string[]) => apiRequest("POST", `/api/courses/${course.id}/groups/reorder`, { ids }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key }),
  });

  const deleteGroupMutation = useMutation({
    mutationFn: async (id: string) => apiRequest("DELETE", `/api/courses/${course.id}/groups/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: key });
      setGroupToDelete(null);
    },
    onError: (error) =>
      toast({ title: "No se pudo eliminar el grupo", description: apiErrorMessage(error), variant: "destructive" }),
  });

  // Videos arrive in the student's order (group by group, ungrouped last)
  const number = new Map(course.videos.map((v, i) => [v.id, i + 1]));
  const groupIds = new Set(groups.map((g) => g.id));
  const sections = [
    ...groups.map((g) => ({ group: g as CourseVideoGroup | null, videos: course.videos.filter((v) => v.groupId === g.id) })),
    { group: null, videos: course.videos.filter((v) => !v.groupId || !groupIds.has(v.groupId)) },
  ];

  const moveWithin = (list: CourseVideo[], index: number, dir: -1 | 1) => {
    const ids = list.map((v) => v.id);
    const target = index + dir;
    if (target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target], ids[index]];
    reorderMutation.mutate(ids);
  };

  const moveGroup = (index: number, dir: -1 | 1) => {
    const ids = groups.map((g) => g.id);
    const target = index + dir;
    if (target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target], ids[index]];
    reorderGroupsMutation.mutate(ids);
  };

  const urlValid = sourceType === "file" ? !!file : !!toEmbedUrl(url);
  const busy = addMutation.isPending;

  const renderVideo = (video: CourseVideo, i: number, list: CourseVideo[]) => (
    <li key={video.id} className="flex flex-wrap sm:flex-nowrap items-center gap-3 p-3" data-testid={`row-video-${video.id}`}>
      <span className="w-7 h-7 rounded-full bg-muted flex items-center justify-center text-xs font-medium shrink-0">
        {number.get(video.id)}
      </span>
      {video.sourceType === "file" ? (
        <FileVideo className="w-5 h-5 text-muted-foreground shrink-0" />
      ) : (
        <Youtube className="w-5 h-5 text-muted-foreground shrink-0" />
      )}
      <div className="flex-1 min-w-0">
        <p className="font-medium truncate">{video.title}</p>
        <a
          href={video.url}
          target="_blank"
          rel="noreferrer"
          className="text-xs text-muted-foreground hover:underline truncate block"
        >
          {video.sourceType === "file" ? "Archivo subido" : video.url}
        </a>
      </div>
      {canEdit && (
        <div className="flex items-center gap-1 shrink-0">
          {groups.length > 0 && (
            <Select
              value={video.groupId && groupIds.has(video.groupId) ? video.groupId : NO_GROUP}
              onValueChange={(target) => moveToGroupMutation.mutate({ videoId: video.id, target })}
            >
              <SelectTrigger className="h-8 w-40 text-xs" aria-label="Mover a grupo" data-testid={`select-video-group-${video.id}`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {groups.map((g) => (
                  <SelectItem key={g.id} value={g.id}>
                    {g.title}
                  </SelectItem>
                ))}
                <SelectItem value={NO_GROUP}>Sin grupo</SelectItem>
              </SelectContent>
            </Select>
          )}
          <Button variant="ghost" size="icon" disabled={i === 0} onClick={() => moveWithin(list, i, -1)} aria-label="Subir">
            <ArrowUp className="w-4 h-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            disabled={i === list.length - 1}
            onClick={() => moveWithin(list, i, 1)}
            aria-label="Bajar"
          >
            <ArrowDown className="w-4 h-4" />
          </Button>
          <Button variant="ghost" size="icon" onClick={() => setToDelete(video)} aria-label="Eliminar">
            <Trash2 className="w-4 h-4" />
          </Button>
        </div>
      )}
    </li>
  );

  return (
    <Card>
      <CardHeader className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 space-y-0">
        <div>
          <CardTitle>Cápsulas</CardTitle>
          <CardDescription>
            Agrúpalas por tema. El alumno las ve en este orden y debe verlas todas para rendir el quiz.
          </CardDescription>
        </div>
        {canEdit && (
          <div className="flex gap-2 shrink-0">
            <Button variant="outline" onClick={() => setGroupDialog({ open: true, group: null })} data-testid="button-add-group">
              <FolderPlus className="w-4 h-4 mr-2" />
              Nuevo grupo
            </Button>
            <Button onClick={() => openAdd(null)} data-testid="button-add-video">
              <Plus className="w-4 h-4 mr-2" />
              Agregar cápsula
            </Button>
          </div>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {course.videos.length === 0 && groups.length === 0 ? (
          <p className="text-sm text-muted-foreground py-8 text-center">
            Este curso todavía no tiene cápsulas. Puedes crear grupos primero o agregar cápsulas directamente.
          </p>
        ) : (
          sections.map(({ group, videos }) => {
            if (!group && videos.length === 0) return null;
            const gi = group ? groups.findIndex((g) => g.id === group.id) : -1;
            return (
              <section key={group?.id ?? NO_GROUP} className="rounded-lg border" data-testid={`group-${group?.id ?? NO_GROUP}`}>
                {(group || groups.length > 0) && (
                  <div className="flex items-center gap-2 bg-muted/50 px-3 py-2 rounded-t-lg">
                    <div className="flex-1 min-w-0">
                      <p className="font-semibold truncate">{group ? group.title : "Sin grupo"}</p>
                      <p className="text-xs text-muted-foreground">
                        {videos.length} {videos.length === 1 ? "cápsula" : "cápsulas"}
                      </p>
                    </div>
                    {canEdit && group && (
                      <div className="flex items-center gap-1 shrink-0">
                        <Button variant="ghost" size="sm" onClick={() => openAdd(group.id)}>
                          <Plus className="w-4 h-4 mr-1" />
                          Cápsula
                        </Button>
                        <Button variant="ghost" size="icon" disabled={gi === 0} onClick={() => moveGroup(gi, -1)} aria-label="Subir grupo">
                          <ArrowUp className="w-4 h-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          disabled={gi === groups.length - 1}
                          onClick={() => moveGroup(gi, 1)}
                          aria-label="Bajar grupo"
                        >
                          <ArrowDown className="w-4 h-4" />
                        </Button>
                        <Button variant="ghost" size="icon" onClick={() => setGroupDialog({ open: true, group })} aria-label="Renombrar grupo">
                          <Pencil className="w-4 h-4" />
                        </Button>
                        <Button variant="ghost" size="icon" onClick={() => setGroupToDelete(group)} aria-label="Eliminar grupo">
                          <Trash2 className="w-4 h-4" />
                        </Button>
                      </div>
                    )}
                  </div>
                )}
                {videos.length === 0 ? (
                  <p className="text-sm text-muted-foreground px-3 py-4">Este grupo no tiene cápsulas todavía.</p>
                ) : (
                  <ul className="divide-y">{videos.map((v, i) => renderVideo(v, i, videos))}</ul>
                )}
              </section>
            );
          })
        )}
      </CardContent>

      <GroupDialog
        courseId={course.id}
        group={groupDialog.group}
        open={groupDialog.open}
        onClose={() => setGroupDialog({ open: false, group: null })}
      />

      <Dialog
        open={open}
        onOpenChange={(v) => {
          if (busy) return;
          setOpen(v);
          if (!v) reset();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Agregar cápsula</DialogTitle>
            <DialogDescription>Pega un enlace de YouTube o Vimeo, o sube un archivo MP4.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="video-title">Título</Label>
              <Input id="video-title" value={title} onChange={(e) => setTitle(e.target.value)} disabled={busy} />
            </div>
            {groups.length > 0 && (
              <div className="space-y-2">
                <Label>Grupo</Label>
                <Select value={groupId} onValueChange={setGroupId} disabled={busy}>
                  <SelectTrigger data-testid="select-new-video-group">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {groups.map((g) => (
                      <SelectItem key={g.id} value={g.id}>
                        {g.title}
                      </SelectItem>
                    ))}
                    <SelectItem value={NO_GROUP}>Sin grupo</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
            <RadioGroup
              value={sourceType}
              onValueChange={(v) => setSourceType(v as "url" | "file")}
              className="grid grid-cols-2 gap-3"
              disabled={busy}
            >
              <Label
                htmlFor="src-url"
                className="flex items-center gap-2 rounded-lg border p-3 cursor-pointer has-[:checked]:bg-primary/5 has-[:checked]:border-primary"
              >
                <RadioGroupItem value="url" id="src-url" />
                <Link2 className="w-4 h-4" />
                Enlace
              </Label>
              <Label
                htmlFor="src-file"
                className="flex items-center gap-2 rounded-lg border p-3 cursor-pointer has-[:checked]:bg-primary/5 has-[:checked]:border-primary"
              >
                <RadioGroupItem value="file" id="src-file" />
                <Upload className="w-4 h-4" />
                Subir archivo
              </Label>
            </RadioGroup>
            {sourceType === "url" ? (
              <div className="space-y-2">
                <Label htmlFor="video-url">Enlace de YouTube o Vimeo</Label>
                <Input
                  id="video-url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://www.youtube.com/watch?v=..."
                  disabled={busy}
                />
                {url && !toEmbedUrl(url) && (
                  <p className="text-xs text-destructive">No reconozco ese enlace. Usa uno de YouTube o Vimeo.</p>
                )}
                <p className="text-xs text-muted-foreground">
                  Tip: en YouTube súbelo como «No listado» para que solo lo vean tus alumnos.
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                <Label htmlFor="video-file">Archivo (MP4, WebM o MOV)</Label>
                <Input
                  id="video-file"
                  type="file"
                  accept="video/mp4,video/webm,video/quicktime"
                  onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                  disabled={busy}
                />
                {file && (
                  <p className="text-xs text-muted-foreground">
                    {file.name} · {(file.size / (1024 * 1024)).toFixed(1)} MB
                  </p>
                )}
                {progress !== null && (
                  <div className="space-y-1">
                    <Progress value={progress} />
                    <p className="text-xs text-muted-foreground">Subiendo… {progress}%</p>
                  </div>
                )}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setOpen(false);
                reset();
              }}
              disabled={busy}
            >
              Cancelar
            </Button>
            <Button
              onClick={() => addMutation.mutate()}
              disabled={!title.trim() || !urlValid || busy}
              data-testid="button-save-video"
            >
              {busy ? "Guardando..." : "Agregar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!toDelete} onOpenChange={(v) => !v && setToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Eliminar esta cápsula?</AlertDialogTitle>
            <AlertDialogDescription>
              «{toDelete?.title}» se quitará del curso
              {toDelete?.sourceType === "file" ? " y el archivo se borrará del almacenamiento" : ""}.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={() => toDelete && deleteMutation.mutate(toDelete.id)}>Eliminar</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!groupToDelete} onOpenChange={(v) => !v && setGroupToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Eliminar el grupo «{groupToDelete?.title}»?</AlertDialogTitle>
            <AlertDialogDescription>Sus cápsulas no se borran: quedan en «Sin grupo».</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={() => groupToDelete && deleteGroupMutation.mutate(groupToDelete.id)}>
              Eliminar grupo
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

// ---------------- Quiz ----------------

function QuestionDialog({
  courseId,
  question,
  open,
  onClose,
}: {
  courseId: string;
  question: QuizQuestion | null;
  open: boolean;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const [text, setText] = useState("");
  const [options, setOptions] = useState<string[]>(["", ""]);
  const [correctIndex, setCorrectIndex] = useState(0);

  useEffect(() => {
    if (!open) return;
    setText(question?.question ?? "");
    setOptions(question?.options?.length ? [...question.options] : ["", "", ""]);
    setCorrectIndex(question?.correctIndex ?? 0);
  }, [open, question]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      const body = { question: text, options: options.map((o) => o.trim()), correctIndex };
      if (question) {
        await apiRequest("PATCH", `/api/courses/${courseId}/questions/${question.id}`, body);
      } else {
        await apiRequest("POST", `/api/courses/${courseId}/questions`, body);
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [`/api/courses/${courseId}`] });
      queryClient.invalidateQueries({ queryKey: ["/api/courses"] });
      onClose();
    },
    onError: (error) =>
      toast({ title: "No se pudo guardar la pregunta", description: apiErrorMessage(error), variant: "destructive" }),
  });

  const valid = text.trim().length >= 3 && options.length >= 2 && options.every((o) => o.trim());

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{question ? "Editar pregunta" : "Nueva pregunta"}</DialogTitle>
          <DialogDescription>Marca la alternativa correcta. El alumno no la verá.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="q-text">Pregunta</Label>
            <Textarea id="q-text" value={text} onChange={(e) => setText(e.target.value)} rows={2} />
          </div>
          <div className="space-y-2">
            <Label>Alternativas</Label>
            <RadioGroup value={String(correctIndex)} onValueChange={(v) => setCorrectIndex(Number(v))} className="space-y-2">
              {options.map((opt, i) => (
                <div key={i} className="flex items-center gap-2">
                  <RadioGroupItem value={String(i)} id={`opt-${i}`} aria-label={`Marcar alternativa ${i + 1} como correcta`} />
                  <Input
                    value={opt}
                    onChange={(e) => setOptions(options.map((o, j) => (j === i ? e.target.value : o)))}
                    placeholder={`Alternativa ${i + 1}`}
                  />
                  <Button
                    variant="ghost"
                    size="icon"
                    disabled={options.length <= 2}
                    onClick={() => {
                      setOptions(options.filter((_, j) => j !== i));
                      if (correctIndex >= i && correctIndex > 0) setCorrectIndex(correctIndex - 1);
                    }}
                    aria-label="Quitar alternativa"
                  >
                    <Trash2 className="w-4 h-4" />
                  </Button>
                </div>
              ))}
            </RadioGroup>
            {options.length < 6 && (
              <Button variant="outline" size="sm" onClick={() => setOptions([...options, ""])}>
                <Plus className="w-4 h-4 mr-1" />
                Agregar alternativa
              </Button>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button onClick={() => saveMutation.mutate()} disabled={!valid || saveMutation.isPending} data-testid="button-save-question">
            {saveMutation.isPending ? "Guardando..." : "Guardar"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function QuizTab({ course, canEdit }: { course: CourseDetailData; canEdit: boolean }) {
  const { toast } = useToast();
  const [editing, setEditing] = useState<QuizQuestion | null>(null);
  const [open, setOpen] = useState(false);
  const [toDelete, setToDelete] = useState<QuizQuestion | null>(null);

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => apiRequest("DELETE", `/api/courses/${course.id}/questions/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [`/api/courses/${course.id}`] });
      queryClient.invalidateQueries({ queryKey: ["/api/courses"] });
      setToDelete(null);
    },
    onError: (error) =>
      toast({ title: "No se pudo eliminar", description: apiErrorMessage(error), variant: "destructive" }),
  });

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
        <div>
          <CardTitle>Quiz</CardTitle>
          <CardDescription>
            Aprueba con {course.passingScore}% o más ·{" "}
            {course.maxAttempts === 0 ? "intentos ilimitados" : `${course.maxAttempts} intentos`}
          </CardDescription>
        </div>
        {canEdit && (
          <Button
            onClick={() => {
              setEditing(null);
              setOpen(true);
            }}
            data-testid="button-add-question"
          >
            <Plus className="w-4 h-4 mr-2" />
            Agregar pregunta
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-3">
        {course.questions.length === 0 ? (
          <p className="text-sm text-muted-foreground py-8 text-center">Todavía no hay preguntas.</p>
        ) : (
          course.questions.map((q, i) => (
            <div key={q.id} className="rounded-lg border p-4" data-testid={`row-question-${q.id}`}>
              <div className="flex items-start justify-between gap-3">
                <p className="font-medium">
                  {i + 1}. {q.question}
                </p>
                {canEdit && (
                  <div className="flex gap-1 shrink-0">
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={() => {
                        setEditing(q);
                        setOpen(true);
                      }}
                      aria-label="Editar"
                    >
                      <Pencil className="w-4 h-4" />
                    </Button>
                    <Button variant="ghost" size="icon" onClick={() => setToDelete(q)} aria-label="Eliminar">
                      <Trash2 className="w-4 h-4" />
                    </Button>
                  </div>
                )}
              </div>
              <ul className="mt-2 space-y-1 text-sm">
                {q.options.map((opt, j) => (
                  <li
                    key={j}
                    className={
                      j === q.correctIndex
                        ? "flex items-center gap-2 rounded-md bg-primary/10 px-2 py-1 font-medium"
                        : "flex items-center gap-2 px-2 py-1 text-muted-foreground"
                    }
                  >
                    {j === q.correctIndex ? (
                      <CheckCircle2 className="w-4 h-4 text-primary" />
                    ) : (
                      <span className="w-4 h-4" />
                    )}
                    {opt}
                  </li>
                ))}
              </ul>
            </div>
          ))
        )}
      </CardContent>

      <QuestionDialog courseId={course.id} question={editing} open={open} onClose={() => setOpen(false)} />

      <AlertDialog open={!!toDelete} onOpenChange={(v) => !v && setToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Eliminar esta pregunta?</AlertDialogTitle>
            <AlertDialogDescription>{toDelete?.question}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={() => toDelete && deleteMutation.mutate(toDelete.id)}>Eliminar</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

// ---------------- Alumnos ----------------

function authHeaders(): Record<string, string> {
  const token = getAccessToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function readError(res: Response, fallback: string): Promise<string> {
  const data = await res.json().catch(() => null);
  return data?.message || fallback;
}

/** Download the exam "acta" PDF the examiner takes to the in-person exam. */
async function downloadExamPdf(courseId: string, e: EnrollmentWithStudent) {
  const res = await fetch(`/api/courses/${courseId}/enrollments/${e.id}/exam-pdf`, { headers: authHeaders() });
  if (!res.ok) throw new Error(await readError(res, "No se pudo generar el PDF"));
  const blob = await res.blob();
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = `Acta-examen-${e.studentRut}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(href);
}

async function openActa(courseId: string, enrollmentId: string) {
  // Open the tab first so the browser doesn't block it as a popup
  const tab = window.open("", "_blank");
  const res = await fetch(`/api/courses/${courseId}/enrollments/${enrollmentId}/presencial/document`, { headers: authHeaders() });
  if (!res.ok) {
    tab?.close();
    throw new Error(await readError(res, "No se pudo abrir el acta"));
  }
  const { url } = await res.json();
  if (tab) tab.location.href = url;
  else window.location.href = url;
}

async function uploadActaFile(courseId: string, enrollmentId: string, file: File) {
  const body = new FormData();
  body.append("file", file);
  const res = await fetch(`/api/courses/${courseId}/enrollments/${enrollmentId}/presencial/document`, {
    method: "POST",
    headers: authHeaders(),
    body,
  });
  if (!res.ok) throw new Error(await readError(res, "No se pudo subir el acta"));
}

function PresencialDialog({
  courseId,
  enrollment,
  onClose,
}: {
  courseId: string;
  enrollment: EnrollmentWithStudent | null;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const [status, setStatus] = useState("pendiente");
  const [score, setScore] = useState("");
  const [date, setDate] = useState("");
  const [notes, setNotes] = useState("");
  const [examiner, setExaminer] = useState("");
  const [file, setFile] = useState<File | null>(null);

  useEffect(() => {
    if (!enrollment) return;
    setStatus(enrollment.presencialStatus);
    setScore(enrollment.presencialScore ?? "");
    setDate(enrollment.presencialDate ?? new Date().toISOString().slice(0, 10));
    setNotes(enrollment.presencialNotes ?? "");
    setExaminer(enrollment.presencialExaminer ?? "");
    setFile(null);
  }, [enrollment]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      await apiRequest("PATCH", `/api/courses/${courseId}/enrollments/${enrollment!.id}/presencial`, {
        presencialStatus: status,
        presencialScore: score || null,
        presencialDate: date || null,
        presencialNotes: notes || null,
        presencialExaminer: examiner || null,
      });
      if (file) await uploadActaFile(courseId, enrollment!.id, file);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [`/api/courses/${courseId}/enrollments`] });
      toast({ title: "Examen presencial guardado" });
      onClose();
    },
    onError: (error) =>
      toast({ title: "No se pudo guardar", description: apiErrorMessage(error), variant: "destructive" }),
  });

  return (
    <Dialog open={!!enrollment} onOpenChange={(v) => !v && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Examen presencial</DialogTitle>
          <DialogDescription>
            {enrollment?.studentName} · {enrollment?.studentRut}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label>Resultado</Label>
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger data-testid="select-presencial-status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="pendiente">Pendiente</SelectItem>
                <SelectItem value="aprobado">Aprobado</SelectItem>
                <SelectItem value="reprobado">Reprobado</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor="p-score">Nota (opcional)</Label>
              <Input id="p-score" value={score} onChange={(e) => setScore(e.target.value)} placeholder="Ej: 6,5" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="p-date">Fecha</Label>
              <Input id="p-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="p-examiner">Evaluador</Label>
            <Input id="p-examiner" value={examiner} onChange={(e) => setExaminer(e.target.value)} placeholder="Nombre de quien tomó el examen" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="p-notes">Observaciones (opcional)</Label>
            <Textarea id="p-notes" value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="p-file">
              Acta firmada {enrollment?.hasPresencialDocument ? "(ya hay una; sube otra para reemplazarla)" : "(PDF o foto)"}
            </Label>
            <Input
              id="p-file"
              type="file"
              accept="application/pdf,image/jpeg,image/png,image/webp,image/heic"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              data-testid="input-presencial-file"
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending} data-testid="button-save-presencial">
            Guardar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function StudentsTab({ course, canEdit }: { course: CourseDetailData; canEdit: boolean }) {
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const [presencialFor, setPresencialFor] = useState<EnrollmentWithStudent | null>(null);
  const [issueFor, setIssueFor] = useState<EnrollmentWithStudent | null>(null);
  const { data: enrollments, isLoading } = useQuery<EnrollmentWithStudent[]>({
    queryKey: [`/api/courses/${course.id}/enrollments`],
    staleTime: 0,
  });

  const [pdfLoading, setPdfLoading] = useState<string | null>(null);

  const getPdf = async (e: EnrollmentWithStudent) => {
    setPdfLoading(e.id);
    try {
      await downloadExamPdf(course.id, e);
      queryClient.invalidateQueries({ queryKey: [`/api/courses/${course.id}/enrollments`] });
    } catch (err: any) {
      toast({ title: "No se pudo generar el PDF", description: err.message, variant: "destructive" });
    } finally {
      setPdfLoading(null);
    }
  };

  const viewActa = async (e: EnrollmentWithStudent) => {
    try {
      await openActa(course.id, e.id);
    } catch (err: any) {
      toast({ title: "No se pudo abrir el acta", description: err.message, variant: "destructive" });
    }
  };

  const issueMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await apiRequest("POST", `/api/courses/${course.id}/enrollments/${id}/certificate`);
      return (await res.json()) as { certificateId: string };
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: [`/api/courses/${course.id}/enrollments`] });
      queryClient.invalidateQueries({ queryKey: ["/api/certificates"] });
      setIssueFor(null);
      toast({ title: "Certificado emitido" });
      navigate(`/certificates/${data.certificateId}`);
    },
    onError: (error) =>
      toast({ title: "No se pudo emitir", description: apiErrorMessage(error), variant: "destructive" }),
  });

  const totalVideos = course.videos.length;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Avance de los alumnos</CardTitle>
        <CardDescription>
          Aparecen al entrar al curso con su RUT. Cuando aprueban el quiz, descarga el acta en PDF y envíala a quien toma
          el examen presencial; el evaluador sube el resultado escaneando su QR (o lo registras tú). Con ambos aprobados
          emites el certificado.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <Skeleton className="h-32" />
        ) : !enrollments || enrollments.length === 0 ? (
          <p className="text-sm text-muted-foreground py-8 text-center">Ningún alumno ha entrado todavía.</p>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Alumno</TableHead>
                  <TableHead>Cápsulas</TableHead>
                  <TableHead>Quiz online</TableHead>
                  <TableHead>Examen presencial</TableHead>
                  <TableHead className="text-right">Certificado</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {enrollments.map((e) => {
                  const watched = e.watchedVideoIds.filter((id) => course.videos.some((v) => v.id === id)).length;
                  const canIssue =
                    canEdit && !e.certificateId && e.quizStatus === "aprobado" && e.presencialStatus === "aprobado";
                  return (
                    <TableRow key={e.id} data-testid={`row-enrollment-${e.id}`}>
                      <TableCell>
                        <p className="font-medium">{e.studentName}</p>
                        <p className="text-xs text-muted-foreground">
                          {e.studentRut}
                          {e.companyName ? ` · ${e.companyName}` : ""}
                        </p>
                      </TableCell>
                      <TableCell className="text-sm">
                        {watched}/{totalVideos}
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <StatusBadge status={e.quizStatus} />
                          {e.quizScore !== null && <span className="text-sm text-muted-foreground">{e.quizScore}%</span>}
                        </div>
                        <p className="text-xs text-muted-foreground mt-1">
                          {e.quizAttempts} {e.quizAttempts === 1 ? "intento" : "intentos"}
                        </p>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <StatusBadge status={e.presencialStatus} />
                          {e.presencialScore && <span className="text-sm text-muted-foreground">{e.presencialScore}</span>}
                          {canEdit && (
                            <Button variant="ghost" size="icon" onClick={() => setPresencialFor(e)} aria-label="Registrar examen presencial">
                              <Pencil className="w-4 h-4" />
                            </Button>
                          )}
                        </div>
                        {e.presencialExaminer && (
                          <p className="text-xs text-muted-foreground mt-1">
                            {e.presencialSource === "evaluador" ? "Subido por " : "Evaluador: "}
                            {e.presencialExaminer}
                          </p>
                        )}
                        <div className="flex flex-wrap gap-1 mt-1">
                          {canEdit && e.quizStatus === "aprobado" && !e.certificateId && (
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-7 text-xs"
                              onClick={() => getPdf(e)}
                              disabled={pdfLoading === e.id}
                              data-testid={`button-exam-pdf-${e.id}`}
                            >
                              <FileDown className="w-3.5 h-3.5 mr-1" />
                              {pdfLoading === e.id ? "Generando…" : "Acta PDF"}
                            </Button>
                          )}
                          {e.hasPresencialDocument && (
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-7 text-xs"
                              onClick={() => viewActa(e)}
                              data-testid={`button-view-acta-${e.id}`}
                            >
                              <FileCheck2 className="w-3.5 h-3.5 mr-1" />
                              Ver acta firmada
                            </Button>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="text-right">
                        {e.certificateId ? (
                          <Link href={`/certificates/${e.certificateId}`}>
                            <Button variant="outline" size="sm">
                              <Award className="w-4 h-4 mr-1" />
                              Ver
                            </Button>
                          </Link>
                        ) : canIssue ? (
                          <Button
                            size="sm"
                            onClick={() => setIssueFor(e)}
                            disabled={!course.certificateTypeId}
                            title={!course.certificateTypeId ? "Asocia un tipo de certificado en Ajustes" : undefined}
                            data-testid={`button-issue-${e.id}`}
                          >
                            Emitir
                          </Button>
                        ) : (
                          <span className="text-xs text-muted-foreground">Pendiente</span>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>

      <PresencialDialog courseId={course.id} enrollment={presencialFor} onClose={() => setPresencialFor(null)} />

      <AlertDialog open={!!issueFor} onOpenChange={(v) => !v && setIssueFor(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Emitir el certificado?</AlertDialogTitle>
            <AlertDialogDescription>
              Se emitirá el certificado de {issueFor?.studentName} con fecha de hoy y su código QR de validación.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => issueFor && issueMutation.mutate(issueFor.id)}
              disabled={issueMutation.isPending}
            >
              Emitir
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

// ---------------- Ajustes ----------------

function SettingsTab({ course, canEdit }: { course: CourseDetailData; canEdit: boolean }) {
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const [title, setTitle] = useState(course.title);
  const [description, setDescription] = useState(course.description ?? "");
  const [certificateTypeId, setCertificateTypeId] = useState(course.certificateTypeId ?? "");
  const [passingScore, setPassingScore] = useState(String(course.passingScore));
  const [maxAttempts, setMaxAttempts] = useState(String(course.maxAttempts));
  const [secondsPerQuestion, setSecondsPerQuestion] = useState(String(course.secondsPerQuestion));
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { data: types } = useQuery<CertificateType[]>({ queryKey: ["/api/certificate-types"] });

  const saveMutation = useMutation({
    mutationFn: async () =>
      apiRequest("PATCH", `/api/courses/${course.id}`, {
        title,
        description: description || null,
        certificateTypeId,
        passingScore: Number(passingScore),
        maxAttempts: Number(maxAttempts),
        secondsPerQuestion: Number(secondsPerQuestion),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [`/api/courses/${course.id}`] });
      queryClient.invalidateQueries({ queryKey: ["/api/courses"] });
      toast({ title: "Cambios guardados" });
    },
    onError: (error) =>
      toast({ title: "No se pudo guardar", description: apiErrorMessage(error), variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: async () => apiRequest("DELETE", `/api/courses/${course.id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/courses"] });
      navigate("/courses");
    },
    onError: (error) =>
      toast({ title: "No se pudo eliminar", description: apiErrorMessage(error), variant: "destructive" }),
  });

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Ajustes del curso</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 max-w-xl">
          <div className="space-y-2">
            <Label htmlFor="s-title">Título</Label>
            <Input id="s-title" value={title} onChange={(e) => setTitle(e.target.value)} disabled={!canEdit} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="s-desc">Descripción</Label>
            <Textarea id="s-desc" value={description} onChange={(e) => setDescription(e.target.value)} rows={3} disabled={!canEdit} />
          </div>
          <div className="space-y-2">
            <Label>Certificación que entrega</Label>
            <Select value={certificateTypeId} onValueChange={setCertificateTypeId} disabled={!canEdit}>
              <SelectTrigger>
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
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor="s-score">Puntaje mínimo (%)</Label>
              <Input
                id="s-score"
                type="number"
                min={1}
                max={100}
                value={passingScore}
                onChange={(e) => setPassingScore(e.target.value)}
                disabled={!canEdit}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="s-attempts">Intentos (0 = sin límite)</Label>
              <Input
                id="s-attempts"
                type="number"
                min={0}
                max={50}
                value={maxAttempts}
                onChange={(e) => setMaxAttempts(e.target.value)}
                disabled={!canEdit}
              />
            </div>
          </div>
          <div className="space-y-2">
            <Label>Tiempo para cada pregunta</Label>
            <Select value={secondsPerQuestion} onValueChange={setSecondsPerQuestion} disabled={!canEdit}>
              <SelectTrigger className="max-w-xs" data-testid="select-seconds-per-question">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(
                  [
                    ["30", "30 segundos"],
                    ["60", "1 minuto"],
                    ["90", "1 minuto y medio"],
                    ["120", "2 minutos"],
                    ["180", "3 minutos"],
                    ["300", "5 minutos"],
                    ["0", "Sin límite"],
                  ] as const
                ).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
                {!["30", "60", "90", "120", "180", "300", "0"].includes(secondsPerQuestion) && (
                  <SelectItem value={secondsPerQuestion}>{secondsPerQuestion} segundos</SelectItem>
                )}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              El alumno ve un cronómetro. Si se acaba el tiempo, la pregunta cuenta como no respondida y pasa a la siguiente.
            </p>
          </div>
          {canEdit && (
            <Button onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending || title.trim().length < 2 || !certificateTypeId}>
              {saveMutation.isPending ? "Guardando..." : "Guardar cambios"}
            </Button>
          )}
        </CardContent>
      </Card>

      {canEdit && (
        <Card className="border-destructive/40">
          <CardHeader>
            <CardTitle className="text-destructive">Eliminar curso</CardTitle>
            <CardDescription>
              Se borran sus videos, preguntas y el avance de los alumnos. Los certificados ya emitidos se mantienen.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button variant="destructive" onClick={() => setConfirmDelete(true)}>
              <Trash2 className="w-4 h-4 mr-2" />
              Eliminar curso
            </Button>
          </CardContent>
        </Card>
      )}

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Eliminar «{course.title}»?</AlertDialogTitle>
            <AlertDialogDescription>Esta acción no se puede deshacer.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={() => deleteMutation.mutate()}>Eliminar</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// ---------------- Page ----------------

export default function CourseDetail() {
  const { id } = useParams<{ id: string }>();
  const { toast } = useToast();
  const { user } = useAuth();
  const canEdit = user?.role !== "auditor";
  const { data: course, isLoading } = useQuery<CourseDetailData>({ queryKey: [`/api/courses/${id}`] });
  const { data: types } = useQuery<CertificateType[]>({ queryKey: ["/api/certificate-types"] });

  const publishMutation = useMutation({
    mutationFn: async (isPublished: boolean) => apiRequest("PATCH", `/api/courses/${id}`, { isPublished }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [`/api/courses/${id}`] });
      queryClient.invalidateQueries({ queryKey: ["/api/courses"] });
    },
    onError: (error) =>
      toast({ title: "No se pudo publicar", description: apiErrorMessage(error), variant: "destructive" }),
  });

  if (isLoading) {
    return (
      <div className="p-6 space-y-4">
        <Skeleton className="h-10 w-72" />
        <Skeleton className="h-64" />
      </div>
    );
  }
  if (!course) {
    return <div className="p-6 text-muted-foreground">Curso no encontrado.</div>;
  }

  const publicUrl = `${window.location.origin}/curso/${course.publicToken}`;

  return (
    <div className="p-6 space-y-6">
      <div className="space-y-3">
        <Link href="/courses" className="text-sm text-muted-foreground hover:text-foreground inline-flex items-center gap-1">
          <ArrowLeft className="w-4 h-4" />
          Cursos online
        </Link>
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold" data-testid="text-page-title">{course.title}</h1>
            <p className="text-sm text-muted-foreground flex items-center gap-1.5 mt-1">
              <Award className="w-4 h-4" />
              {types?.find((t) => t.id === course.certificateTypeId)?.name ?? "Sin certificación asociada"}
            </p>
            {course.description && <p className="text-muted-foreground mt-1">{course.description}</p>}
          </div>
          <label className="flex items-center gap-3 rounded-lg border px-4 py-2 shrink-0">
            <Switch
              checked={course.isPublished}
              onCheckedChange={(v) => publishMutation.mutate(v)}
              disabled={!canEdit || publishMutation.isPending}
              data-testid="switch-publish-course"
            />
            <span className="text-sm font-medium">{course.isPublished ? "Publicado" : "Borrador"}</span>
          </label>
        </div>
      </div>

      <Card className={course.isPublished ? "bg-primary/5" : ""}>
        <CardContent className="p-4 flex flex-col sm:flex-row sm:items-center gap-3">
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium">Enlace para los alumnos</p>
            <p className="text-sm text-muted-foreground truncate">{publicUrl}</p>
            {!course.isPublished && (
              <p className="text-xs text-muted-foreground mt-1">Publica el curso para que el enlace funcione.</p>
            )}
          </div>
          <div className="flex gap-2 shrink-0">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                navigator.clipboard.writeText(publicUrl);
                toast({ title: "Enlace copiado" });
              }}
              data-testid="button-copy-course-link"
            >
              <Copy className="w-4 h-4 mr-1" />
              Copiar
            </Button>
            <a href={publicUrl} target="_blank" rel="noreferrer">
              <Button variant="outline" size="sm">
                <ExternalLink className="w-4 h-4 mr-1" />
                Abrir
              </Button>
            </a>
          </div>
        </CardContent>
      </Card>

      <Tabs defaultValue="videos">
        <TabsList>
          <TabsTrigger value="videos">Cápsulas ({course.videos.length})</TabsTrigger>
          <TabsTrigger value="quiz">Quiz ({course.questions.length})</TabsTrigger>
          <TabsTrigger value="students">Alumnos</TabsTrigger>
          <TabsTrigger value="settings">Ajustes</TabsTrigger>
        </TabsList>
        <TabsContent value="videos" className="mt-4">
          <VideosTab course={course} canEdit={canEdit} />
        </TabsContent>
        <TabsContent value="quiz" className="mt-4">
          <QuizTab course={course} canEdit={canEdit} />
        </TabsContent>
        <TabsContent value="students" className="mt-4">
          <StudentsTab course={course} canEdit={canEdit} />
        </TabsContent>
        <TabsContent value="settings" className="mt-4">
          <SettingsTab key={course.updatedAt?.toString()} course={course} canEdit={canEdit} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
