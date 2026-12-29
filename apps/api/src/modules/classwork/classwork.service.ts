import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  and,
  classworkPosts,
  DATABASE,
  desc,
  eq,
  isNull,
  users,
  type ClassworkPostRow,
  type Db,
} from '@repo/database';
import { WorkspaceMembersRepository } from '../workspaces/repositories/workspace-members.repository';
import { WorkspacesRepository } from '../workspaces/repositories/workspaces.repository';
import {
  type CreateClassworkDto,
  type UpdateClassworkDto,
  normalizeClassworkIdempotencyKey,
  normalizeClassworkInstructions,
  normalizeClassworkResourceUrl,
  normalizeClassworkTopic,
} from './classwork.dto';

export interface ClassworkPostView {
  id: string;
  workspaceId: string;
  topic: string;
  instructions: string;
  resourceUrl: string | null;
  publishedAt: string;
  updatedAt: string;
  edited: boolean;
  authorName: string;
}

export interface ClassworkListResponse {
  course: { id: string; name: string; slug: string };
  role: string;
  canPublish: boolean;
  posts: ClassworkPostView[];
}

function isLecturerRole(role: string): boolean {
  return role === 'OWNER' || role === 'ADMIN';
}

@Injectable()
export class ClassworkService {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(WorkspaceMembersRepository)
    private readonly members: WorkspaceMembersRepository,
    @Inject(WorkspacesRepository)
    private readonly workspaces: WorkspacesRepository,
  ) {}

  async list(
    workspaceId: string,
    userId: string,
  ): Promise<ClassworkListResponse> {
    const membership = await this.requireActiveMember(workspaceId, userId);
    const course = await this.requireEligibleCourse(workspaceId);

    const rows = await this.db
      .select({
        id: classworkPosts.id,
        workspaceId: classworkPosts.workspaceId,
        topic: classworkPosts.topic,
        instructions: classworkPosts.instructions,
        resourceUrl: classworkPosts.resourceUrl,
        publishedAt: classworkPosts.publishedAt,
        updatedAt: classworkPosts.updatedAt,
        authorName: users.displayName,
      })
      .from(classworkPosts)
      .innerJoin(users, eq(users.id, classworkPosts.authorId))
      .where(
        and(
          eq(classworkPosts.workspaceId, workspaceId),
          isNull(classworkPosts.deletedAt),
        ),
      )
      .orderBy(desc(classworkPosts.publishedAt), desc(classworkPosts.id))
      .limit(100);

    return {
      course: { id: course.id, name: course.name, slug: course.slug },
      role: membership.role,
      canPublish: isLecturerRole(membership.role),
      posts: rows.map((row) => ({
        id: row.id,
        workspaceId: row.workspaceId,
        topic: row.topic,
        instructions: row.instructions,
        resourceUrl: row.resourceUrl,
        publishedAt: row.publishedAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        edited: row.updatedAt.getTime() > row.publishedAt.getTime(),
        authorName: row.authorName,
      })),
    };
  }

  async create(
    workspaceId: string,
    userId: string,
    dto: CreateClassworkDto,
  ): Promise<ClassworkPostView> {
    await this.requireLecturer(workspaceId, userId);
    await this.requireEligibleCourse(workspaceId);

    const topic = normalizeClassworkTopic(dto.topic ?? '');
    const instructions = normalizeClassworkInstructions(dto.instructions ?? '');
    const resourceUrl = normalizeClassworkResourceUrl(dto.resourceUrl);
    const idempotencyKey = normalizeClassworkIdempotencyKey(dto.idempotencyKey);

    if (idempotencyKey) {
      const existing = await this.findByIdempotencyKey(
        workspaceId,
        userId,
        idempotencyKey,
      );
      if (existing) {
        return this.resolveIdempotentHit(
          existing,
          topic,
          instructions,
          resourceUrl,
        );
      }
    }

    const now = new Date();
    let created: ClassworkPostRow | undefined;
    try {
      const [inserted] = await this.db
        .insert(classworkPosts)
        .values({
          workspaceId,
          authorId: userId,
          topic,
          instructions,
          resourceUrl,
          idempotencyKey,
          publishedAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      created = inserted;
    } catch (error) {
      if (idempotencyKey && isPgUniqueViolation(error)) {
        const existing = await this.findByIdempotencyKey(
          workspaceId,
          userId,
          idempotencyKey,
        );
        if (existing) {
          return this.resolveIdempotentHit(
            existing,
            topic,
            instructions,
            resourceUrl,
          );
        }
      }
      throw error;
    }

    if (!created) {
      throw new Error('Failed to publish classwork post.');
    }

    const authorName = await this.findAuthorName(created.authorId);
    return toPostView(created, authorName);
  }

  async update(
    workspaceId: string,
    postId: string,
    userId: string,
    dto: UpdateClassworkDto,
  ): Promise<ClassworkPostView> {
    await this.requireLecturer(workspaceId, userId);
    await this.requireEligibleCourse(workspaceId);

    const patch: {
      topic?: string;
      instructions?: string;
      resourceUrl?: string | null;
      updatedAt: Date;
    } = {
      updatedAt: new Date(),
    };

    if (dto.topic !== undefined) {
      patch.topic = normalizeClassworkTopic(dto.topic);
    }
    if (dto.instructions !== undefined) {
      patch.instructions = normalizeClassworkInstructions(dto.instructions);
    }
    if (dto.resourceUrl !== undefined) {
      patch.resourceUrl = normalizeClassworkResourceUrl(dto.resourceUrl);
    }

    if (
      patch.topic === undefined &&
      patch.instructions === undefined &&
      patch.resourceUrl === undefined
    ) {
      throw new BadRequestException('Provide at least one field to update.');
    }

    // Never touch `publishedAt` on edit so original publication date and ordering stay fixed.
    const [updated] = await this.db
      .update(classworkPosts)
      .set(patch)
      .where(
        and(
          eq(classworkPosts.id, postId),
          eq(classworkPosts.workspaceId, workspaceId),
          isNull(classworkPosts.deletedAt),
        ),
      )
      .returning();

    if (!updated) {
      throw new NotFoundException('Classwork post not found.');
    }

    const authorName = await this.findAuthorName(updated.authorId);
    return {
      id: updated.id,
      workspaceId: updated.workspaceId,
      topic: updated.topic,
      instructions: updated.instructions,
      resourceUrl: updated.resourceUrl,
      publishedAt: updated.publishedAt.toISOString(),
      updatedAt: updated.updatedAt.toISOString(),
      edited: updated.updatedAt.getTime() > updated.publishedAt.getTime(),
      authorName,
    };
  }

  private async requireActiveMember(workspaceId: string, userId: string) {
    const membership = await this.members.findByWorkspaceAndUser(
      workspaceId,
      userId,
    );
    if (!membership) {
      throw new ForbiddenException('Course access denied.');
    }
    return membership;
  }

  private async requireLecturer(workspaceId: string, userId: string) {
    const membership = await this.requireActiveMember(workspaceId, userId);
    if (!isLecturerRole(membership.role)) {
      throw new ForbiddenException(
        'Only faculty can publish or edit classwork.',
      );
    }
    return membership;
  }

  private async requireEligibleCourse(workspaceId: string) {
    const course = await this.workspaces.findById(workspaceId);
    if (!course) {
      throw new NotFoundException('Course not found.');
    }
    if (!course.classworkEnabled) {
      throw new ForbiddenException(
        'Classwork is only available for eligible courses.',
      );
    }
    return course;
  }

  private async findByIdempotencyKey(
    workspaceId: string,
    authorId: string,
    idempotencyKey: string,
  ): Promise<ClassworkPostRow | undefined> {
    const [existing] = await this.db
      .select()
      .from(classworkPosts)
      .where(
        and(
          eq(classworkPosts.workspaceId, workspaceId),
          eq(classworkPosts.authorId, authorId),
          eq(classworkPosts.idempotencyKey, idempotencyKey),
          isNull(classworkPosts.deletedAt),
        ),
      )
      .limit(1);
    return existing;
  }

  private async resolveIdempotentHit(
    existing: ClassworkPostRow,
    topic: string,
    instructions: string,
    resourceUrl: string | null,
  ): Promise<ClassworkPostView> {
    if (
      existing.topic !== topic ||
      existing.instructions !== instructions ||
      existing.resourceUrl !== resourceUrl
    ) {
      throw new ConflictException(
        'This publish request was already saved with different content. Refresh to view it or start a new post.',
      );
    }
    const authorName = await this.findAuthorName(existing.authorId);
    return toPostView(existing, authorName);
  }

  private async findAuthorName(authorId: string): Promise<string> {
    const [author] = await this.db
      .select({ displayName: users.displayName })
      .from(users)
      .where(eq(users.id, authorId))
      .limit(1);
    return author?.displayName ?? 'Faculty';
  }
}

function toPostView(
  row: ClassworkPostRow,
  authorName: string,
): ClassworkPostView {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    topic: row.topic,
    instructions: row.instructions,
    resourceUrl: row.resourceUrl,
    publishedAt: row.publishedAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    edited: row.updatedAt.getTime() > row.publishedAt.getTime(),
    authorName,
  };
}

function isPgUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as { code?: unknown; cause?: unknown };
  if (record.code === '23505') return true;
  if (record.cause && typeof record.cause === 'object') {
    return (record.cause as { code?: unknown }).code === '23505';
  }
  return false;
}
