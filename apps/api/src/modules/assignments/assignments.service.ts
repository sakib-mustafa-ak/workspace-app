import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  and,
  asc,
  assignmentSubmissions,
  courseAssignments,
  DATABASE,
  desc,
  eq,
  inArray,
  isNull,
  users,
  workspaceMembers,
  type AssignmentSubmissionRow,
  type CourseAssignmentRow,
  type Db,
} from '@repo/database';
import { WorkspaceMembersRepository } from '../workspaces/repositories/workspace-members.repository';
import { WorkspacesRepository } from '../workspaces/repositories/workspaces.repository';
import {
  type CreateAssignmentDto,
  type SubmitAssignmentLinkDto,
  normalizeAssignmentDueAt,
  normalizeAssignmentIdempotencyKey,
  normalizeAssignmentInstructions,
  normalizeAssignmentTimezone,
  normalizeAssignmentTitle,
} from './assignments.dto';
import {
  ASSIGNMENT_DRIVE_CLIENT,
  type AssignmentDriveClient,
} from './drive-client';
import {
  type AssignmentFileStatus,
  parseGoogleDriveFileLink,
  sanitizePathSegment,
  validateSubmissionFile,
  verifyFileMagicBytes,
} from './drive-link';
import { buildStoreZip } from './zip-archive';

export type SubmissionTimingStatus = 'ON_TIME' | 'LATE' | 'MISSING';

export interface AssignmentSummaryView {
  id: string;
  workspaceId: string;
  title: string;
  instructions: string;
  dueAt: string;
  dueTimezone: string;
  driveAccountEmail: string | null;
  createdAt: string;
  submittedCount?: number;
  readyCount?: number;
  totalStudents?: number;
  mySubmissionStatus?: SubmissionTimingStatus;
  myFileStatus?: AssignmentFileStatus | null;
}

export interface SubmissionView {
  id: string;
  driveFileId: string;
  driveUrl: string;
  submittedAt: string;
  replacedAt: string | null;
  submissionStatus: Exclude<SubmissionTimingStatus, 'MISSING'>;
  fileStatus: AssignmentFileStatus;
  fileStatusDetail: string | null;
  driveFileName: string | null;
  driveMimeType: string | null;
  driveFileSize: number | null;
  lastCheckedAt: string;
}

export interface RosterRowView {
  studentUserId: string;
  studentId: string | null;
  displayName: string;
  email: string;
  submissionStatus: SubmissionTimingStatus;
  fileStatus: AssignmentFileStatus | null;
  fileStatusDetail: string | null;
  submittedAt: string | null;
  replacedAt: string | null;
  driveUrl: string | null;
  driveFileName: string | null;
  lastCheckedAt: string | null;
}

export type DriveConnectionStatus = 'CONNECTED' | 'RECONNECT_REQUIRED';

export interface VerifiedCourseDriveConnection {
  userId: string;
  email: string;
  displayName: string;
  isCurrentUser: boolean;
}

export interface AssignmentDetailView {
  course: { id: string; name: string; slug: string };
  assignment: AssignmentSummaryView;
  role: string;
  canManage: boolean;
  driveOAuthConfigured: boolean;
  driveConnectionStatus: DriveConnectionStatus;
  facultyDriveEmail: string | null;
  myStudentId: string | null;
  mySubmission: SubmissionView | null;
  roster?: RosterRowView[];
}

export type SaveSummaryCounts = {
  saved: number;
  needsAccess: number;
  wrongFilename: number;
  unsupportedFile: number;
  failed: number;
  skippedRows: {
    studentId: string | null;
    displayName: string;
    reason: string;
  }[];
};

function isLecturerRole(role: string): boolean {
  return role === 'OWNER' || role === 'ADMIN';
}

function computeTimingStatus(
  submittedAt: Date | null,
  dueAt: Date,
): SubmissionTimingStatus {
  if (!submittedAt) return 'MISSING';
  return submittedAt.getTime() <= dueAt.getTime() ? 'ON_TIME' : 'LATE';
}

function toSubmissionView(
  row: AssignmentSubmissionRow,
  dueAt: Date,
): SubmissionView {
  const timing = computeTimingStatus(row.submittedAt, dueAt);
  return {
    id: row.id,
    driveFileId: row.driveFileId,
    driveUrl: row.driveUrl,
    submittedAt: row.submittedAt.toISOString(),
    replacedAt: row.replacedAt ? row.replacedAt.toISOString() : null,
    submissionStatus: timing === 'MISSING' ? 'ON_TIME' : timing,
    fileStatus: row.fileStatus as AssignmentFileStatus,
    fileStatusDetail: row.fileStatusDetail,
    driveFileName: row.driveFileName,
    driveMimeType: row.driveMimeType,
    driveFileSize: row.driveFileSize,
    lastCheckedAt: row.lastCheckedAt.toISOString(),
  };
}

@Injectable()
export class AssignmentsService {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(WorkspaceMembersRepository)
    private readonly members: WorkspaceMembersRepository,
    @Inject(WorkspacesRepository)
    private readonly workspaces: WorkspacesRepository,
    @Inject(ASSIGNMENT_DRIVE_CLIENT)
    private readonly driveClient: AssignmentDriveClient,
  ) {}

  async list(workspaceId: string, userId: string) {
    const membership = await this.requireActiveMember(workspaceId, userId);
    const course = await this.requireEligibleCourse(workspaceId);
    const canManage = isLecturerRole(membership.role);

    const assignments = await this.db
      .select()
      .from(courseAssignments)
      .where(
        and(
          eq(courseAssignments.workspaceId, workspaceId),
          isNull(courseAssignments.deletedAt),
        ),
      )
      .orderBy(desc(courseAssignments.dueAt), desc(courseAssignments.id))
      .limit(100);

    const assignmentIds = assignments.map((a) => a.id);
    const submissions =
      assignmentIds.length === 0
        ? []
        : await this.db
            .select()
            .from(assignmentSubmissions)
            .where(
              and(
                eq(assignmentSubmissions.workspaceId, workspaceId),
                inArray(assignmentSubmissions.assignmentId, assignmentIds),
                ...(canManage
                  ? []
                  : [eq(assignmentSubmissions.studentUserId, userId)]),
              ),
            );

    const studentsCount = canManage
      ? (await this.listEnrolledStudents(workspaceId)).length
      : undefined;
    const availableDriveConnections = canManage
      ? await this.listVerifiedDriveConnections(workspaceId, userId)
      : undefined;

    return {
      course: { id: course.id, name: course.name, slug: course.slug },
      role: membership.role,
      canManage,
      ...(canManage
        ? {
            driveOAuthConfigured: this.driveClient.isOAuthConfigured(),
            availableDriveConnections,
          }
        : {}),
      myStudentId: membership.studentId ?? null,
      assignments: assignments.map((a) => {
        if (canManage) {
          const rows = submissions.filter((s) => s.assignmentId === a.id);
          return {
            id: a.id,
            workspaceId: a.workspaceId,
            title: a.title,
            instructions: a.instructions,
            dueAt: a.dueAt.toISOString(),
            dueTimezone: a.dueTimezone,
            driveAccountEmail: a.driveAccountEmail,
            createdAt: a.createdAt.toISOString(),
            submittedCount: rows.length,
            readyCount: rows.filter((r) => r.fileStatus === 'READY').length,
            totalStudents: studentsCount,
          };
        }
        const mine = submissions.find((s) => s.assignmentId === a.id);
        return {
          id: a.id,
          workspaceId: a.workspaceId,
          title: a.title,
          instructions: a.instructions,
          dueAt: a.dueAt.toISOString(),
          dueTimezone: a.dueTimezone,
          driveAccountEmail: a.driveAccountEmail,
          createdAt: a.createdAt.toISOString(),
          mySubmissionStatus: computeTimingStatus(
            mine?.submittedAt ?? null,
            a.dueAt,
          ),
          myFileStatus: mine ? (mine.fileStatus as AssignmentFileStatus) : null,
        };
      }),
    };
  }

  async create(workspaceId: string, userId: string, dto: CreateAssignmentDto) {
    await this.requireLecturer(workspaceId, userId);
    await this.requireEligibleCourse(workspaceId);

    const title = normalizeAssignmentTitle(dto.title ?? '');
    const instructions = normalizeAssignmentInstructions(
      dto.instructions ?? '',
    );
    const dueAt = normalizeAssignmentDueAt(dto.dueAt ?? '');
    const dueTimezone = normalizeAssignmentTimezone(dto.dueTimezone ?? '');
    const idempotencyKey = normalizeAssignmentIdempotencyKey(
      dto.idempotencyKey,
    );

    const availableConnections = await this.listVerifiedDriveConnections(
      workspaceId,
      userId,
    );
    if (availableConnections.length === 0) {
      throw new BadRequestException(
        'Connect Google Drive before publishing an assignment.',
      );
    }

    const requestedDriveEmail = dto.driveAccountEmail?.trim() ?? '';
    let driveAccountEmail: string;
    if (requestedDriveEmail) {
      const matched = availableConnections.find(
        (conn) =>
          conn.email.toLowerCase() === requestedDriveEmail.toLowerCase(),
      );
      if (!matched) {
        throw new BadRequestException(
          'Select a verified Google Drive connection authorized for this course.',
        );
      }
      driveAccountEmail = matched.email;
    } else {
      driveAccountEmail = availableConnections[0].email;
    }

    if (idempotencyKey) {
      const existing = await this.findAssignmentByIdempotencyKey(
        workspaceId,
        userId,
        idempotencyKey,
      );
      if (existing) {
        if (
          existing.title !== title ||
          existing.instructions !== instructions ||
          existing.dueAt.getTime() !== dueAt.getTime() ||
          existing.dueTimezone !== dueTimezone
        ) {
          throw new ConflictException(
            'This publish request was already saved with different details.',
          );
        }
        return this.toAssignmentSummary(existing);
      }
    }

    const now = new Date();
    const [created] = await this.db
      .insert(courseAssignments)
      .values({
        workspaceId,
        authorId: userId,
        title,
        instructions,
        dueAt,
        dueTimezone,
        driveAccountEmail,
        idempotencyKey,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    if (!created) {
      throw new Error('Failed to create assignment.');
    }
    return this.toAssignmentSummary(created);
  }

  async getDetail(
    workspaceId: string,
    assignmentId: string,
    userId: string,
  ): Promise<AssignmentDetailView> {
    const membership = await this.requireActiveMember(workspaceId, userId);
    const course = await this.requireEligibleCourse(workspaceId);
    const assignment = await this.requireAssignment(workspaceId, assignmentId);
    const canManage = isLecturerRole(membership.role);

    const driveState = await this.resolveAssignmentDriveState(
      workspaceId,
      assignment,
    );

    if (!canManage) {
      const [mine] = await this.db
        .select()
        .from(assignmentSubmissions)
        .where(
          and(
            eq(assignmentSubmissions.assignmentId, assignmentId),
            eq(assignmentSubmissions.studentUserId, userId),
          ),
        )
        .limit(1);

      const summary = this.toAssignmentSummary(assignment);
      return {
        course: { id: course.id, name: course.name, slug: course.slug },
        assignment:
          driveState.status === 'CONNECTED'
            ? { ...summary, driveAccountEmail: driveState.facultyDriveEmail }
            : { ...summary, driveAccountEmail: null },
        role: membership.role,
        canManage: false,
        driveOAuthConfigured: this.driveClient.isOAuthConfigured(),
        driveConnectionStatus: driveState.status,
        facultyDriveEmail: driveState.facultyDriveEmail,
        myStudentId: membership.studentId ?? null,
        mySubmission: mine ? toSubmissionView(mine, assignment.dueAt) : null,
      };
    }

    const [students, submissions] = await Promise.all([
      this.listEnrolledStudents(workspaceId),
      this.db
        .select()
        .from(assignmentSubmissions)
        .where(eq(assignmentSubmissions.assignmentId, assignmentId)),
    ]);

    const submissionByUser = new Map(
      submissions.map((s) => [s.studentUserId, s]),
    );

    const roster: RosterRowView[] = students
      .map((student) => {
        const sub = submissionByUser.get(student.userId);
        return {
          studentUserId: student.userId,
          studentId: student.studentId,
          displayName: student.displayName,
          email: student.email,
          submissionStatus: computeTimingStatus(
            sub?.submittedAt ?? null,
            assignment.dueAt,
          ),
          fileStatus: sub ? (sub.fileStatus as AssignmentFileStatus) : null,
          fileStatusDetail: sub?.fileStatusDetail ?? null,
          submittedAt: sub ? sub.submittedAt.toISOString() : null,
          replacedAt: sub?.replacedAt ? sub.replacedAt.toISOString() : null,
          driveUrl: sub?.driveUrl ?? null,
          driveFileName: sub?.driveFileName ?? null,
          lastCheckedAt: sub ? sub.lastCheckedAt.toISOString() : null,
        };
      })
      .sort((a, b) => {
        const idA = a.studentId ?? '';
        const idB = b.studentId ?? '';
        const idCmp = idA.localeCompare(idB);
        if (idCmp !== 0) return idCmp;
        return a.displayName.localeCompare(b.displayName);
      });

    return {
      course: { id: course.id, name: course.name, slug: course.slug },
      assignment: this.toAssignmentSummary(assignment),
      role: membership.role,
      canManage: true,
      driveOAuthConfigured: this.driveClient.isOAuthConfigured(),
      driveConnectionStatus: driveState.status,
      facultyDriveEmail: driveState.facultyDriveEmail,
      myStudentId: membership.studentId ?? null,
      mySubmission: null,
      roster,
    };
  }

  async submitLink(
    workspaceId: string,
    assignmentId: string,
    userId: string,
    dto: SubmitAssignmentLinkDto,
  ): Promise<SubmissionView> {
    const membership = await this.requireActiveMember(workspaceId, userId);
    await this.requireEligibleCourse(workspaceId);
    const assignment = await this.requireAssignment(workspaceId, assignmentId);

    if (isLecturerRole(membership.role)) {
      throw new ForbiddenException(
        'Only enrolled students can submit assignment links.',
      );
    }

    const studentId = membership.studentId?.trim();
    if (!studentId) {
      throw new BadRequestException(
        'Your course roster entry is missing a student ID. Ask your instructor to assign your student ID before submitting.',
      );
    }

    const { fileId, canonicalUrl } = parseGoogleDriveFileLink(
      dto.driveUrl ?? '',
    );

    const driveState = await this.resolveAssignmentDriveState(
      workspaceId,
      assignment,
    );
    if (driveState.status !== 'CONNECTED' || !driveState.facultyDriveEmail) {
      throw new ConflictException(
        'This assignment requires the instructor to reconnect Google Drive before students can share and submit files.',
      );
    }

    const inspection = await this.inspectForStudent(
      driveState.instructorIds,
      fileId,
      studentId,
      driveState.facultyDriveEmail,
    );

    const now = new Date();
    const [existing] = await this.db
      .select()
      .from(assignmentSubmissions)
      .where(
        and(
          eq(assignmentSubmissions.assignmentId, assignmentId),
          eq(assignmentSubmissions.studentUserId, userId),
        ),
      )
      .limit(1);

    if (!existing) {
      const [inserted] = await this.db
        .insert(assignmentSubmissions)
        .values({
          assignmentId,
          workspaceId,
          studentUserId: userId,
          driveFileId: fileId,
          driveUrl: canonicalUrl,
          submittedAt: now,
          replacedAt: null,
          fileStatus: inspection.fileStatus,
          fileStatusDetail: inspection.fileStatusDetail,
          driveFileName: inspection.driveFileName,
          driveMimeType: inspection.driveMimeType,
          driveFileSize: inspection.driveFileSize,
          lastCheckedAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      if (!inserted) {
        throw new Error('Failed to record assignment submission.');
      }
      return toSubmissionView(inserted, assignment.dueAt);
    }

    const isReplacement = existing.driveFileId !== fileId;
    const [updated] = await this.db
      .update(assignmentSubmissions)
      .set({
        driveFileId: fileId,
        driveUrl: canonicalUrl,
        // Preserve original submittedAt; only set/update replacedAt when changing to a different file.
        replacedAt: isReplacement ? now : existing.replacedAt,
        fileStatus: inspection.fileStatus,
        fileStatusDetail: inspection.fileStatusDetail,
        driveFileName: inspection.driveFileName,
        driveMimeType: inspection.driveMimeType,
        driveFileSize: inspection.driveFileSize,
        lastCheckedAt: now,
        updatedAt: now,
      })
      .where(eq(assignmentSubmissions.id, existing.id))
      .returning();

    if (!updated) {
      throw new Error('Failed to update assignment submission.');
    }
    return toSubmissionView(updated, assignment.dueAt);
  }

  async recheckSubmission(
    workspaceId: string,
    assignmentId: string,
    studentUserId: string,
    actorUserId: string,
  ): Promise<SubmissionView> {
    const actorMembership = await this.requireActiveMember(
      workspaceId,
      actorUserId,
    );
    await this.requireEligibleCourse(workspaceId);
    const assignment = await this.requireAssignment(workspaceId, assignmentId);

    const canManage = isLecturerRole(actorMembership.role);
    if (!canManage && actorUserId !== studentUserId) {
      throw new ForbiddenException('You can only recheck your own submission.');
    }

    const studentMembership = await this.members.findByWorkspaceAndUser(
      workspaceId,
      studentUserId,
    );
    const studentId = studentMembership?.studentId?.trim();
    if (!studentMembership || !studentId) {
      throw new BadRequestException(
        'Student does not have an authoritative student ID on the course roster.',
      );
    }

    const [existing] = await this.db
      .select()
      .from(assignmentSubmissions)
      .where(
        and(
          eq(assignmentSubmissions.assignmentId, assignmentId),
          eq(assignmentSubmissions.studentUserId, studentUserId),
        ),
      )
      .limit(1);
    if (!existing) {
      throw new NotFoundException('No submission found for this student.');
    }

    const driveState = await this.resolveAssignmentDriveState(
      workspaceId,
      assignment,
    );

    const inspection = await this.inspectForStudent(
      driveState.instructorIds,
      existing.driveFileId,
      studentId,
      driveState.targetEmail,
    );

    const now = new Date();
    const [updated] = await this.db
      .update(assignmentSubmissions)
      .set({
        fileStatus: inspection.fileStatus,
        fileStatusDetail: inspection.fileStatusDetail,
        driveFileName: inspection.driveFileName,
        driveMimeType: inspection.driveMimeType,
        driveFileSize: inspection.driveFileSize,
        lastCheckedAt: now,
        updatedAt: now,
      })
      .where(eq(assignmentSubmissions.id, existing.id))
      .returning();

    if (!updated) {
      throw new Error('Failed to update submission status.');
    }
    return toSubmissionView(updated, assignment.dueAt);
  }

  async downloadSubmissionFile(
    workspaceId: string,
    assignmentId: string,
    studentUserId: string,
    actorUserId: string,
  ): Promise<{ buffer: Buffer; filename: string; mimeType: string }> {
    await this.requireLecturer(workspaceId, actorUserId);
    await this.requireEligibleCourse(workspaceId);
    const assignment = await this.requireAssignment(workspaceId, assignmentId);

    const studentMembership = await this.members.findByWorkspaceAndUser(
      workspaceId,
      studentUserId,
    );
    const studentId = studentMembership?.studentId?.trim();
    if (!studentMembership || !studentId) {
      throw new BadRequestException(
        'Student is missing an authoritative course student ID.',
      );
    }

    const [submission] = await this.db
      .select()
      .from(assignmentSubmissions)
      .where(
        and(
          eq(assignmentSubmissions.assignmentId, assignmentId),
          eq(assignmentSubmissions.studentUserId, studentUserId),
        ),
      )
      .limit(1);
    if (!submission) {
      throw new NotFoundException('No submission found for this student.');
    }

    const driveState = await this.resolveAssignmentDriveState(
      workspaceId,
      assignment,
    );

    // Recheck Drive metadata before downloading because name/permissions/content may have changed.
    const inspection = await this.inspectForStudent(
      driveState.instructorIds,
      submission.driveFileId,
      studentId,
      driveState.targetEmail,
    );
    const now = new Date();
    await this.db
      .update(assignmentSubmissions)
      .set({
        fileStatus: inspection.fileStatus,
        fileStatusDetail: inspection.fileStatusDetail,
        driveFileName: inspection.driveFileName,
        driveMimeType: inspection.driveMimeType,
        driveFileSize: inspection.driveFileSize,
        lastCheckedAt: now,
        updatedAt: now,
      })
      .where(eq(assignmentSubmissions.id, submission.id));

    if (inspection.fileStatus !== 'READY' || !inspection.extension) {
      throw new UnprocessableEntityException({
        code: inspection.fileStatus,
        message:
          inspection.fileStatusDetail ??
          'Submission file is not ready for download.',
      });
    }

    const downloaded = await this.driveClient.downloadFile(
      driveState.instructorIds,
      submission.driveFileId,
      { targetAccountEmail: driveState.targetEmail },
    );
    if (!downloaded.ok) {
      const nextStatus: AssignmentFileStatus =
        downloaded.reason === 'NEEDS_ACCESS' ||
        downloaded.reason === 'NOT_CONNECTED'
          ? 'NEEDS_ACCESS'
          : 'UNSUPPORTED_FILE';
      await this.db
        .update(assignmentSubmissions)
        .set({
          fileStatus: nextStatus,
          fileStatusDetail: downloaded.message,
          lastCheckedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(assignmentSubmissions.id, submission.id));
      throw new UnprocessableEntityException({
        code: nextStatus,
        message: downloaded.message,
      });
    }

    if (!verifyFileMagicBytes(downloaded.buffer, inspection.extension)) {
      const detail = `Downloaded bytes do not match a valid ${inspection.extension.toUpperCase()} file.`;
      await this.db
        .update(assignmentSubmissions)
        .set({
          fileStatus: 'UNSUPPORTED_FILE',
          fileStatusDetail: detail,
          lastCheckedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(assignmentSubmissions.id, submission.id));
      throw new UnprocessableEntityException({
        code: 'UNSUPPORTED_FILE',
        message: detail,
      });
    }

    const filename = `${studentId}.${inspection.extension}`;
    const mimeType =
      inspection.extension === 'pdf' ? 'application/pdf' : 'application/zip';
    return { buffer: downloaded.buffer, filename, mimeType };
  }

  async buildAssignmentZip(
    workspaceId: string,
    assignmentId: string,
    actorUserId: string,
  ): Promise<{
    buffer: Buffer;
    zipFilename: string;
    summary: SaveSummaryCounts;
  }> {
    await this.requireLecturer(workspaceId, actorUserId);
    const course = await this.requireEligibleCourse(workspaceId);
    const assignment = await this.requireAssignment(workspaceId, assignmentId);

    const [students, submissions] = await Promise.all([
      this.listEnrolledStudents(workspaceId),
      this.db
        .select()
        .from(assignmentSubmissions)
        .where(eq(assignmentSubmissions.assignmentId, assignmentId)),
    ]);

    const submissionByUser = new Map(
      submissions.map((s) => [s.studentUserId, s]),
    );
    const courseFolder = sanitizePathSegment(course.name, 'course');
    const assignmentFolder = sanitizePathSegment(
      assignment.title,
      'assignment',
    );

    const summary: SaveSummaryCounts = {
      saved: 0,
      needsAccess: 0,
      wrongFilename: 0,
      unsupportedFile: 0,
      failed: 0,
      skippedRows: [],
    };
    const entries: { path: string; data: Buffer }[] = [];

    for (const student of students) {
      const sub = submissionByUser.get(student.userId);
      if (!sub) continue;
      try {
        const file = await this.downloadSubmissionFile(
          workspaceId,
          assignmentId,
          student.userId,
          actorUserId,
        );
        entries.push({
          path: `${courseFolder}/${assignmentFolder}/${file.filename}`,
          data: file.buffer,
        });
        summary.saved += 1;
      } catch (err) {
        const response =
          err instanceof UnprocessableEntityException
            ? (err.getResponse() as { code?: string; message?: string })
            : undefined;
        const code = response?.code;
        if (code === 'NEEDS_ACCESS') summary.needsAccess += 1;
        else if (code === 'WRONG_FILENAME') summary.wrongFilename += 1;
        else if (code === 'UNSUPPORTED_FILE') summary.unsupportedFile += 1;
        else summary.failed += 1;

        summary.skippedRows.push({
          studentId: student.studentId,
          displayName: student.displayName,
          reason:
            response?.message ??
            (err instanceof Error ? err.message : 'Download failed'),
        });
      }
    }

    const buffer = buildStoreZip(entries);
    const rawZipName = `${courseFolder}-${assignmentFolder}`
      .replace(/[^A-Za-z0-9._-]+/g, '_')
      .replace(/^_+|_+$/g, '');
    const zipFilename = `${rawZipName || 'assignment-submissions'}.zip`;
    return { buffer, zipFilename, summary };
  }

  private async inspectForStudent(
    instructorIds: string[],
    fileId: string,
    studentId: string,
    facultyDriveEmail: string | null,
  ): Promise<{
    fileStatus: AssignmentFileStatus;
    fileStatusDetail: string | null;
    driveFileName: string | null;
    driveMimeType: string | null;
    driveFileSize: number | null;
    extension: 'pdf' | 'zip' | null;
  }> {
    const outcome = await this.driveClient.inspectFile(instructorIds, fileId, {
      targetAccountEmail: facultyDriveEmail,
    });
    if (!outcome.ok) {
      return {
        fileStatus: 'NEEDS_ACCESS',
        fileStatusDetail:
          outcome.reason === 'NOT_CONNECTED'
            ? 'The Google Drive connection for this assignment was changed or removed. Reconnect Google Drive before verifying submissions.'
            : outcome.message,
        driveFileName: null,
        driveMimeType: null,
        driveFileSize: null,
        extension: null,
      };
    }

    const validation = validateSubmissionFile(
      outcome.metadata,
      studentId,
      facultyDriveEmail,
    );
    return {
      fileStatus: validation.fileStatus,
      fileStatusDetail: validation.fileStatusDetail,
      driveFileName: outcome.metadata.name || null,
      driveMimeType: outcome.metadata.mimeType || null,
      driveFileSize: outcome.metadata.size,
      extension: validation.extension,
    };
  }

  private toAssignmentSummary(a: CourseAssignmentRow): AssignmentSummaryView {
    return {
      id: a.id,
      workspaceId: a.workspaceId,
      title: a.title,
      instructions: a.instructions,
      dueAt: a.dueAt.toISOString(),
      dueTimezone: a.dueTimezone,
      driveAccountEmail: a.driveAccountEmail,
      createdAt: a.createdAt.toISOString(),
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
        'Only course instructors can manage assignments and view the full roster.',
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
        'Assignments are only available for eligible courses.',
      );
    }
    return course;
  }

  private async requireAssignment(workspaceId: string, assignmentId: string) {
    const [row] = await this.db
      .select()
      .from(courseAssignments)
      .where(
        and(
          eq(courseAssignments.id, assignmentId),
          eq(courseAssignments.workspaceId, workspaceId),
          isNull(courseAssignments.deletedAt),
        ),
      )
      .limit(1);
    if (!row) {
      throw new NotFoundException('Assignment not found.');
    }
    return row;
  }

  private async findAssignmentByIdempotencyKey(
    workspaceId: string,
    authorId: string,
    idempotencyKey: string,
  ): Promise<CourseAssignmentRow | undefined> {
    const [row] = await this.db
      .select()
      .from(courseAssignments)
      .where(
        and(
          eq(courseAssignments.workspaceId, workspaceId),
          eq(courseAssignments.authorId, authorId),
          eq(courseAssignments.idempotencyKey, idempotencyKey),
          isNull(courseAssignments.deletedAt),
        ),
      )
      .limit(1);
    return row;
  }

  private async listEnrolledStudents(workspaceId: string) {
    return this.db
      .select({
        userId: workspaceMembers.userId,
        studentId: workspaceMembers.studentId,
        displayName: users.displayName,
        email: users.email,
      })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.status, 'ACTIVE'),
          eq(workspaceMembers.role, 'VIEWER'),
          isNull(workspaceMembers.deletedAt),
        ),
      );
  }

  private async listVerifiedDriveConnections(
    workspaceId: string,
    currentUserId?: string,
  ): Promise<VerifiedCourseDriveConnection[]> {
    const instructorIds = await this.listInstructorUserIds(
      workspaceId,
      currentUserId,
    );
    if (instructorIds.length === 0) return [];
    const connected =
      await this.driveClient.listConnectedAccounts(instructorIds);
    if (connected.length === 0) return [];

    const userRows = await this.db
      .select({ id: users.id, displayName: users.displayName })
      .from(users)
      .where(
        inArray(
          users.id,
          connected.map((c) => c.userId),
        ),
      );
    const displayNameById = new Map(userRows.map((u) => [u.id, u.displayName]));

    return connected.map((entry) => ({
      userId: entry.userId,
      email: entry.email,
      displayName: displayNameById.get(entry.userId) ?? 'Instructor',
      isCurrentUser: Boolean(currentUserId && entry.userId === currentUserId),
    }));
  }

  private async resolveAssignmentDriveState(
    workspaceId: string,
    assignment: CourseAssignmentRow,
  ): Promise<{
    instructorIds: string[];
    status: DriveConnectionStatus;
    facultyDriveEmail: string | null;
    targetEmail: string | null;
  }> {
    const instructorIds = await this.listInstructorUserIds(
      workspaceId,
      assignment.authorId,
    );
    const connected =
      await this.driveClient.listConnectedAccounts(instructorIds);
    const boundEmail = assignment.driveAccountEmail?.trim() ?? '';
    if (!boundEmail) {
      return {
        instructorIds,
        status: 'RECONNECT_REQUIRED',
        facultyDriveEmail: null,
        targetEmail: null,
      };
    }

    const matched = connected.find(
      (entry) => entry.email.toLowerCase() === boundEmail.toLowerCase(),
    );
    if (!matched) {
      return {
        instructorIds,
        status: 'RECONNECT_REQUIRED',
        facultyDriveEmail: null,
        targetEmail: boundEmail,
      };
    }

    return {
      instructorIds,
      status: 'CONNECTED',
      facultyDriveEmail: matched.email,
      targetEmail: matched.email,
    };
  }

  private async listInstructorUserIds(
    workspaceId: string,
    preferredUserId?: string,
  ): Promise<string[]> {
    const rows = await this.db
      .select({
        userId: workspaceMembers.userId,
        role: workspaceMembers.role,
        createdAt: workspaceMembers.createdAt,
      })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.status, 'ACTIVE'),
          inArray(workspaceMembers.role, ['OWNER', 'ADMIN']),
          isNull(workspaceMembers.deletedAt),
        ),
      )
      .orderBy(asc(workspaceMembers.createdAt), asc(workspaceMembers.userId));

    const rank = (row: { userId: string; role: string }) => {
      if (preferredUserId && row.userId === preferredUserId) return 0;
      if (row.role === 'OWNER') return 1;
      return 2;
    };

    return [...rows].sort((a, b) => rank(a) - rank(b)).map((r) => r.userId);
  }
}
