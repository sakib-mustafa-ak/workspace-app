import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DATABASE } from '@repo/database';
import { WorkspaceMembersRepository } from '../workspaces/repositories/workspace-members.repository';
import { WorkspacesRepository } from '../workspaces/repositories/workspaces.repository';
import { ClassworkService } from './classwork.service';

describe('ClassworkService', () => {
  let service: ClassworkService;
  let members: { findByWorkspaceAndUser: jest.Mock };
  let workspaces: { findById: jest.Mock };
  let db: {
    select: jest.Mock;
    insert: jest.Mock;
    update: jest.Mock;
  };

  beforeEach(async () => {
    members = { findByWorkspaceAndUser: jest.fn() };
    workspaces = { findById: jest.fn() };
    db = { select: jest.fn(), insert: jest.fn(), update: jest.fn() };

    const module = await Test.createTestingModule({
      providers: [
        ClassworkService,
        { provide: DATABASE, useValue: db },
        { provide: WorkspaceMembersRepository, useValue: members },
        { provide: WorkspacesRepository, useValue: workspaces },
      ],
    }).compile();

    service = module.get(ClassworkService);
  });

  it('denies outsiders from listing classwork', async () => {
    members.findByWorkspaceAndUser.mockResolvedValue(undefined);
    await expect(service.list('w1', 'outsider')).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('denies students (VIEWER) from publishing or editing classwork', async () => {
    members.findByWorkspaceAndUser.mockResolvedValue({
      workspaceId: 'w1',
      userId: 'student',
      role: 'VIEWER',
      status: 'ACTIVE',
      deletedAt: null,
    });

    await expect(
      service.create('w1', 'student', {
        topic: 'Topic',
        instructions: 'Instructions',
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      service.update('w1', 'p1', 'student', { topic: 'Updated' }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('rejects whitespace-only topic/instructions and non-HTTP(S) resource URLs', async () => {
    members.findByWorkspaceAndUser.mockResolvedValue({
      workspaceId: 'w1',
      userId: 'faculty',
      role: 'OWNER',
      status: 'ACTIVE',
      deletedAt: null,
    });
    workspaces.findById.mockResolvedValue({
      id: 'w1',
      name: 'CS 101',
      slug: 'cs-101',
      classworkEnabled: true,
    });

    await expect(
      service.create('w1', 'faculty', {
        topic: '   ',
        instructions: 'Valid body',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.create('w1', 'faculty', {
        topic: 'Valid topic',
        instructions: '\n  \t ',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.create('w1', 'faculty', {
        topic: 'Valid topic',
        instructions: 'Valid body',
        resourceUrl: 'javascript:alert(1)',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.create('w1', 'faculty', {
        topic: 'Valid topic',
        instructions: 'Valid body',
        resourceUrl: 'not a url',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('preserves publishedAt and updates only edited fields on PATCH', async () => {
    const publishedAt = new Date('2026-12-29T10:00:00.000Z');
    const updatedAt = new Date('2026-12-30T08:00:00.000Z');
    members.findByWorkspaceAndUser.mockResolvedValue({
      workspaceId: 'w1',
      userId: 'faculty',
      role: 'ADMIN',
      status: 'ACTIVE',
      deletedAt: null,
    });
    workspaces.findById.mockResolvedValue({
      id: 'w1',
      name: 'CS 101',
      slug: 'cs-101',
      classworkEnabled: true,
    });

    let capturedSet: Record<string, unknown> | undefined;
    db.update.mockReturnValue({
      set: (payload: Record<string, unknown>) => {
        capturedSet = payload;
        return {
          where: () => ({
            returning: () =>
              Promise.resolve([
                {
                  id: 'p1',
                  workspaceId: 'w1',
                  authorId: 'faculty',
                  topic: 'Edited topic',
                  instructions: 'Line 1\n\nLine 2',
                  resourceUrl: null,
                  publishedAt,
                  createdAt: publishedAt,
                  updatedAt,
                  deletedAt: null,
                },
              ]),
          }),
        };
      },
    });
    db.select.mockReturnValue({
      from: () => ({
        where: () => ({
          limit: () => Promise.resolve([{ displayName: 'Prof. Ada' }]),
        }),
      }),
    });

    const result = await service.update('w1', 'p1', 'faculty', {
      topic: '  Edited topic  ',
      instructions: 'Line 1\n\nLine 2',
      resourceUrl: '   ',
    });

    expect(capturedSet?.publishedAt).toBeUndefined();
    expect(capturedSet?.topic).toBe('Edited topic');
    expect(capturedSet?.resourceUrl).toBeNull();
    expect(result.publishedAt).toBe(publishedAt.toISOString());
    expect(result.edited).toBe(true);
    expect(result.authorName).toBe('Prof. Ada');
  });

  it('denies classwork list, create, and update on non-eligible personal workspaces', async () => {
    members.findByWorkspaceAndUser.mockResolvedValue({
      workspaceId: 'personal-1',
      userId: 'owner-1',
      role: 'OWNER',
      status: 'ACTIVE',
      deletedAt: null,
    });
    workspaces.findById.mockResolvedValue({
      id: 'personal-1',
      name: 'Personal Workspace',
      slug: 'personal-ws',
      classworkEnabled: false,
    });

    await expect(service.list('personal-1', 'owner-1')).rejects.toThrow(
      ForbiddenException,
    );
    await expect(
      service.create('personal-1', 'owner-1', {
        topic: 'Topic',
        instructions: 'Instructions',
      }),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      service.update('personal-1', 'p1', 'owner-1', { topic: 'Edited' }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('reuses the committed post on matching idempotencyKey retry and rejects mismatched reuse or blank keys', async () => {
    const publishedAt = new Date('2026-12-30T09:00:00.000Z');
    members.findByWorkspaceAndUser.mockResolvedValue({
      workspaceId: 'w1',
      userId: 'faculty',
      role: 'OWNER',
      status: 'ACTIVE',
      deletedAt: null,
    });
    workspaces.findById.mockResolvedValue({
      id: 'w1',
      name: 'CS 101',
      slug: 'cs-101',
      classworkEnabled: true,
    });

    await expect(
      service.create('w1', 'faculty', {
        topic: 'Topic',
        instructions: 'Instructions',
        idempotencyKey: '   ',
      }),
    ).rejects.toThrow(BadRequestException);

    const committedRow = {
      id: 'p-idem',
      workspaceId: 'w1',
      authorId: 'faculty',
      topic: 'Lecture 3',
      instructions: 'Read chapter 3.',
      resourceUrl: null,
      idempotencyKey: 'key-1',
      publishedAt,
      createdAt: publishedAt,
      updatedAt: publishedAt,
      deletedAt: null,
    };

    db.select
      .mockReturnValueOnce({
        from: () => ({
          where: () => ({
            limit: () => Promise.resolve([committedRow]),
          }),
        }),
      })
      .mockReturnValueOnce({
        from: () => ({
          where: () => ({
            limit: () => Promise.resolve([{ displayName: 'Prof. Ada' }]),
          }),
        }),
      });

    const retried = await service.create('w1', 'faculty', {
      topic: 'Lecture 3',
      instructions: 'Read chapter 3.',
      idempotencyKey: 'key-1',
    });
    expect(retried.id).toBe('p-idem');
    expect(db.insert).not.toHaveBeenCalled();

    db.select.mockReturnValueOnce({
      from: () => ({
        where: () => ({
          limit: () => Promise.resolve([committedRow]),
        }),
      }),
    });
    await expect(
      service.create('w1', 'faculty', {
        topic: 'Different topic',
        instructions: 'Read chapter 3.',
        idempotencyKey: 'key-1',
      }),
    ).rejects.toThrow(ConflictException);
  });
});
