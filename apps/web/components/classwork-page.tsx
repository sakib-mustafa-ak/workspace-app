"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowLeft,
  BookOpen,
  Calendar,
  ExternalLink,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
} from "lucide-react";
import { ApiError } from "@/lib/api";
import { CourseSectionTabs } from "@/components/course-section-tabs";
import { PrimaryModeNav } from "@/components/primary-mode-nav";
import {
  classworkApi,
  createPublishIdempotencyKey,
  formatPublicationDate,
  getCourseRoleLabel,
  replaceEditedPost,
  upsertPublishedPost,
  validateClassworkInput,
  type ClassworkFieldErrors,
  type ClassworkFormValues,
  type ClassworkPageData,
  type ClassworkPost,
} from "@/lib/classwork";

function ClassworkForm({
  heading,
  submitLabel,
  initialValues,
  saving,
  saveError,
  onSubmit,
  onCancel,
}: {
  heading: string;
  submitLabel: string;
  initialValues: ClassworkFormValues;
  saving: boolean;
  saveError: string | null;
  onSubmit: (values: ClassworkFormValues) => Promise<void>;
  onCancel: () => void;
}) {
  const [topic, setTopic] = useState(initialValues.topic);
  const [instructions, setInstructions] = useState(initialValues.instructions);
  const [resourceUrl, setResourceUrl] = useState(initialValues.resourceUrl);
  const [fieldErrors, setFieldErrors] = useState<ClassworkFieldErrors>({});

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const { errors } = validateClassworkInput({
      topic,
      instructions,
      resourceUrl,
    });
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;
    await onSubmit({ topic, instructions, resourceUrl });
  }

  return (
    <form
      noValidate
      onSubmit={(e) => void handleSubmit(e)}
      className="min-w-0 rounded-xl border border-surface-700 bg-surface-900/70 p-4 sm:p-5"
    >
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 className="text-base font-semibold text-surface-100">{heading}</h2>
        <button
          type="button"
          onClick={onCancel}
          className="rounded-lg px-2.5 py-1 text-xs text-surface-400 hover:bg-surface-800 hover:text-surface-200"
        >
          Cancel
        </button>
      </div>

      {saveError && (
        <div
          role="alert"
          className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-300"
        >
          <span className="min-w-0 flex-1 break-words">{saveError}</span>
          <button
            type="submit"
            disabled={saving}
            className="shrink-0 rounded border border-red-400/40 px-2.5 py-1 font-medium text-red-200 hover:bg-red-500/20 disabled:opacity-50"
          >
            Retry
          </button>
        </div>
      )}

      <div className="space-y-4">
        <div>
          <label
            htmlFor="classwork-topic"
            className="mb-1.5 block text-xs font-medium text-surface-300"
          >
            Topic
          </label>
          <input
            id="classwork-topic"
            name="topic"
            type="text"
            value={topic}
            onChange={(e) => {
              setTopic(e.target.value);
              if (fieldErrors.topic)
                setFieldErrors((prev) => ({ ...prev, topic: undefined }));
            }}
            placeholder="e.g. Lecture 4: Relational Algebra & Joins"
            className="w-full min-w-0 rounded-lg border border-surface-700 bg-surface-950/70 px-3 py-2.5 text-sm text-surface-100 outline-none placeholder:text-surface-500 focus:border-primary-500"
          />
          {fieldErrors.topic && (
            <p role="alert" className="mt-1.5 text-xs text-red-400">
              {fieldErrors.topic}
            </p>
          )}
        </div>

        <div>
          <label
            htmlFor="classwork-instructions"
            className="mb-1.5 block text-xs font-medium text-surface-300"
          >
            Instructions
          </label>
          <textarea
            id="classwork-instructions"
            name="instructions"
            rows={4}
            value={instructions}
            onChange={(e) => {
              setInstructions(e.target.value);
              if (fieldErrors.instructions)
                setFieldErrors((prev) => ({
                  ...prev,
                  instructions: undefined,
                }));
            }}
            placeholder="What students should read, prepare, or complete..."
            className="w-full min-w-0 rounded-lg border border-surface-700 bg-surface-950/70 px-3 py-2.5 text-sm leading-relaxed text-surface-100 outline-none placeholder:text-surface-500 focus:border-primary-500"
          />
          {fieldErrors.instructions && (
            <p role="alert" className="mt-1.5 text-xs text-red-400">
              {fieldErrors.instructions}
            </p>
          )}
        </div>

        <div>
          <label
            htmlFor="classwork-resource-url"
            className="mb-1.5 block text-xs font-medium text-surface-300"
          >
            Resource link{" "}
            <span className="font-normal text-surface-500">(optional)</span>
          </label>
          <input
            id="classwork-resource-url"
            name="resourceUrl"
            type="url"
            value={resourceUrl}
            onChange={(e) => {
              setResourceUrl(e.target.value);
              if (fieldErrors.resourceUrl)
                setFieldErrors((prev) => ({
                  ...prev,
                  resourceUrl: undefined,
                }));
            }}
            placeholder="https://example.edu/slides/lecture-4"
            className="w-full min-w-0 rounded-lg border border-surface-700 bg-surface-950/70 px-3 py-2.5 text-sm text-surface-100 outline-none placeholder:text-surface-500 focus:border-primary-500"
          />
          {fieldErrors.resourceUrl && (
            <p role="alert" className="mt-1.5 text-xs text-red-400">
              {fieldErrors.resourceUrl}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="submit"
            disabled={saving}
            className="gold-accent inline-flex min-h-10 items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium disabled:opacity-50"
          >
            {saving && <Loader2 size={14} className="animate-spin" />}
            {saving ? "Saving..." : submitLabel}
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={onCancel}
            className="min-h-10 rounded-lg border border-surface-700 px-4 py-2 text-sm text-surface-300 hover:bg-surface-800 disabled:opacity-50"
          >
            Cancel
          </button>
        </div>
      </div>
    </form>
  );
}

function ClassworkPostCard({
  post,
  isLatest,
  canEdit,
  isEditing,
  saving,
  saveError,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
}: {
  post: ClassworkPost;
  isLatest: boolean;
  canEdit: boolean;
  isEditing: boolean;
  saving: boolean;
  saveError: string | null;
  onStartEdit: () => void;
  onCancelEdit: () => void;
  onSaveEdit: (values: ClassworkFormValues) => Promise<void>;
}) {
  if (isEditing) {
    return (
      <ClassworkForm
        heading="Edit classwork"
        submitLabel="Save changes"
        initialValues={{
          topic: post.topic,
          instructions: post.instructions,
          resourceUrl: post.resourceUrl ?? "",
        }}
        saving={saving}
        saveError={saveError}
        onSubmit={onSaveEdit}
        onCancel={onCancelEdit}
      />
    );
  }

  return (
    <article
      data-post-id={post.id}
      className={`min-w-0 rounded-xl border p-4 sm:p-5 ${
        isLatest
          ? "border-warm-400/40 bg-surface-900/75"
          : "border-surface-800 bg-surface-900/40"
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
            {isLatest && (
              <span className="rounded-full border border-warm-400/40 bg-warm-400/15 px-2.5 py-0.5 font-medium text-warm-300">
                Latest
              </span>
            )}
            <span className="inline-flex items-center gap-1.5 text-surface-400">
              <Calendar size={12} aria-hidden="true" />
              <time dateTime={post.publishedAt}>
                {formatPublicationDate(post.publishedAt)}
              </time>
            </span>
            {post.edited && (
              <span className="text-surface-500">· Edited</span>
            )}
          </div>
          <h3 className="break-words text-base font-semibold text-surface-100 sm:text-lg">
            {post.topic}
          </h3>
        </div>

        {canEdit && (
          <button
            type="button"
            onClick={onStartEdit}
            className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-lg border border-surface-700 px-3 py-1.5 text-xs font-medium text-surface-300 hover:bg-surface-800 hover:text-surface-100"
          >
            <Pencil size={12} aria-hidden="true" />
            Edit
          </button>
        )}
      </div>

      <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-relaxed text-surface-200">
        {post.instructions}
      </p>

      {post.resourceUrl && (
        <div className="mt-4">
          <a
            href={post.resourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex max-w-full items-center gap-2 rounded-lg border border-surface-700 bg-surface-950/60 px-3 py-2 text-xs font-medium text-warm-300 transition-colors hover:border-warm-400/50 hover:bg-surface-800"
          >
            <ExternalLink size={13} className="shrink-0" aria-hidden="true" />
            <span className="truncate">Open resource</span>
          </a>
        </div>
      )}
    </article>
  );
}

export function ClassworkPage() {
  const { workspaceId } = useParams<{ workspaceId: string }>();
  const [data, setData] = useState<ClassworkPageData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const publishKeyRef = useRef<string | null>(null);

  function startCreate() {
    publishKeyRef.current = createPublishIdempotencyKey();
    setEditingId(null);
    setSaveError(null);
    setCreating(true);
  }

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await classworkApi.list(workspaceId);
      setData(next);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Could not load Today’s classwork. Try again.",
      );
    } finally {
      setLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handlePublish(values: ClassworkFormValues) {
    if (saving) return;
    const { normalized } = validateClassworkInput(values);
    if (!normalized) return;
    setSaving(true);
    setSaveError(null);
    const idempotencyKey =
      publishKeyRef.current ??
      (publishKeyRef.current = createPublishIdempotencyKey());
    try {
      const created = await classworkApi.create(workspaceId, {
        ...normalized,
        idempotencyKey,
      });
      setData((prev) =>
        prev
          ? { ...prev, posts: upsertPublishedPost(prev.posts, created) }
          : prev,
      );
      publishKeyRef.current = null;
      setCreating(false);
    } catch (err) {
      setSaveError(
        err instanceof ApiError
          ? err.message
          : "Could not publish classwork. Your text is still here.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleEdit(postId: string, values: ClassworkFormValues) {
    if (saving) return;
    const { normalized } = validateClassworkInput(values);
    if (!normalized) return;
    setSaving(true);
    setSaveError(null);
    try {
      const updated = await classworkApi.update(
        workspaceId,
        postId,
        normalized,
      );
      setData((prev) =>
        prev
          ? { ...prev, posts: replaceEditedPost(prev.posts, updated) }
          : prev,
      );
      setEditingId(null);
    } catch (err) {
      setSaveError(
        err instanceof ApiError
          ? err.message
          : "Could not save changes. Your text is still here.",
      );
    } finally {
      setSaving(false);
    }
  }

  if (loading && !data) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6">
        <div role="status" className="animate-pulse space-y-4">
          <div className="h-7 w-48 rounded bg-surface-800" />
          <div className="h-36 rounded-xl bg-surface-900" />
          <span className="sr-only">Loading Today’s classwork</span>
        </div>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6">
        <div
          role="alert"
          className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-300"
        >
          <p>{error}</p>
          <button
            type="button"
            onClick={() => void load()}
            className="mt-3 rounded-lg border border-red-400/40 px-3 py-1.5 text-xs font-medium text-red-200 hover:bg-red-500/20"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  if (!data) return null;

  const [latestPost, ...earlierPosts] = data.posts;
  const roleLabel = getCourseRoleLabel(data.role, data.canPublish);

  return (
    <div className="mx-auto w-full max-w-3xl min-w-0 flex-1 overflow-x-hidden px-4 py-6 sm:px-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <PrimaryModeNav active="courses" />
        <div className="flex flex-wrap items-center gap-3">
          <CourseSectionTabs workspaceId={workspaceId} active="classwork" />
          <Link
            href="/courses"
            className="inline-flex items-center gap-1.5 text-xs text-surface-400 hover:text-surface-200 focus-visible:outline-2 focus-visible:outline-primary-400"
          >
            <ArrowLeft size={13} aria-hidden="true" />
            Back to Courses
          </Link>
        </div>
      </div>

      <header className="mb-6 flex flex-wrap items-start justify-between gap-4 border-b border-surface-800 pb-5">
        <div className="min-w-0 flex-1">
          <div className="mb-1.5 flex flex-wrap items-center gap-2 text-[11px] font-medium uppercase tracking-[0.16em] text-surface-400">
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <BookOpen size={12} className="shrink-0" aria-hidden="true" />
              <span className="truncate">{data.course.name}</span>
            </span>
            <span
              data-course-role={roleLabel}
              className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold tracking-normal normal-case ${
                data.canPublish
                  ? "border-warm-400/40 bg-warm-400/15 text-warm-300"
                  : "border-surface-700 bg-surface-800 text-surface-300"
              }`}
            >
              {roleLabel}
            </span>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-surface-100">
            Today’s classwork
          </h1>
          <p className="mt-1.5 text-sm text-surface-400">
            Topic, instructions, and links for class.
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            aria-label="Refresh classwork"
            onClick={() => void load()}
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-surface-800 text-surface-400 hover:bg-surface-800 hover:text-surface-200"
          >
            <RefreshCw size={15} className={loading ? "animate-spin" : ""} />
          </button>

          {data.canPublish && !creating && (
            <button
              type="button"
              onClick={startCreate}
              className="gold-accent inline-flex min-h-10 items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium"
            >
              <Plus size={15} aria-hidden="true" />
              Post classwork
            </button>
          )}
        </div>
      </header>

      <div className="space-y-6">
        {data.canPublish && creating && (
          <ClassworkForm
            heading="Post classwork"
            submitLabel="Publish classwork"
            initialValues={{ topic: "", instructions: "", resourceUrl: "" }}
            saving={saving}
            saveError={saveError}
            onSubmit={handlePublish}
            onCancel={() => {
              publishKeyRef.current = null;
              setCreating(false);
              setSaveError(null);
            }}
          />
        )}

        {!latestPost ? (
          <section
            aria-label="No classwork posted"
            className="rounded-xl border border-surface-800 bg-surface-900/40 p-6 text-center"
          >
            <p className="text-sm text-surface-300">No classwork posted yet.</p>
            {data.canPublish && !creating && (
              <button
                type="button"
                onClick={startCreate}
                className="gold-accent mt-4 inline-flex min-h-10 items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium"
              >
                <Plus size={15} aria-hidden="true" />
                Post classwork
              </button>
            )}
          </section>
        ) : (
          <>
            <section aria-labelledby="latest-classwork-heading" className="space-y-3">
              <h2
                id="latest-classwork-heading"
                className="text-xs font-medium uppercase tracking-[0.14em] text-surface-500"
              >
                Current
              </h2>
              <ClassworkPostCard
                post={latestPost}
                isLatest={true}
                canEdit={data.canPublish}
                isEditing={data.canPublish && editingId === latestPost.id}
                saving={saving}
                saveError={saveError}
                onStartEdit={() => {
                  setCreating(false);
                  setSaveError(null);
                  setEditingId(latestPost.id);
                }}
                onCancelEdit={() => {
                  setEditingId(null);
                  setSaveError(null);
                }}
                onSaveEdit={(values) => handleEdit(latestPost.id, values)}
              />
            </section>

            {earlierPosts.length > 0 && (
              <section
                aria-labelledby="earlier-classwork-heading"
                className="space-y-3"
              >
                <h2
                  id="earlier-classwork-heading"
                  className="text-xs font-medium uppercase tracking-[0.14em] text-surface-500"
                >
                  Earlier posts
                </h2>
                <div className="space-y-3">
                  {earlierPosts.map((post) => (
                    <ClassworkPostCard
                      key={post.id}
                      post={post}
                      isLatest={false}
                      canEdit={data.canPublish}
                      isEditing={data.canPublish && editingId === post.id}
                      saving={saving}
                      saveError={saveError}
                      onStartEdit={() => {
                        setCreating(false);
                        setSaveError(null);
                        setEditingId(post.id);
                      }}
                      onCancelEdit={() => {
                        setEditingId(null);
                        setSaveError(null);
                      }}
                      onSaveEdit={(values) => handleEdit(post.id, values)}
                    />
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
