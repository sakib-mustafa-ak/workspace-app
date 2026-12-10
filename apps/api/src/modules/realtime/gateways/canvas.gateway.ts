import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayConnection,
  OnGatewayDisconnect,
  ConnectedSocket,
  MessageBody,
} from '@nestjs/websockets';
import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Server, Socket, type Namespace } from 'socket.io';
import { jwtVerify } from 'jose';
import { TextEncoder } from 'node:util';
import { BoardAccessService } from '../../../common/board-access/board-access.service';
import { BoardPresenceService } from '../../../common/board-access/board-presence.service';
import { canUseBoard } from '../../../common/board-access/board-visibility';

import { UsersService } from '../../users/services/users.service';
import { NotificationsEventBus } from '../../notifications/events/notifications.events';
import { BoardsRepository } from '../../boards/repositories/boards.repository';
import { WorkspaceMembersRepository } from '../../workspaces/repositories/workspace-members.repository';
import { WorkspacesEventBus } from '../../workspaces/events/workspaces.events';
import { AuthEventBus } from '../../auth/events/auth.events';
import { SessionRepository } from '../../auth/repositories/session.repository';
import type {
  PresenceUser,
  ObjectLock,
} from '../interfaces/presence.interface';

export interface AuthenticatedSocket extends Socket {
  userId?: string;
  displayName?: string;
  sessionId?: string;
  impersonatorId?: string;
}

@Injectable()
@WebSocketGateway({
  namespace: '/canvas',
})
export class CanvasGateway
  implements OnGatewayConnection, OnGatewayDisconnect, OnModuleInit
{
  @WebSocketServer()
  server!: Server | Namespace;

  private boardRooms = new Map<string, Map<string, PresenceUser>>();

  private objectLocks = new Map<string, Map<string, ObjectLock>>();

  /** Per-socket, per-board membership cache: a user's workspace membership
   *  does not change mid-session, so the two-DB-query check runs once per
   *  (socket, board) instead of once per relayed event. This is what keeps
   *  real-time stroke segments fast — each object:updated would otherwise
   *  pay 2 DB round-trips on the free tier. */
  private membershipCache = new Map<string, Map<string, boolean>>();
  private accessEpoch = 0;

  private static readonly LOCK_TTL_MS = 30_000;

  /** Caps for attacker-influenceable in-memory maps. Without bounds, an
   *  authenticated user could grow these indefinitely (memory DoS) by
   *  joining random board ids or locking random object ids. */
  private static readonly MAX_BOARDS = 10_000;
  private static readonly MAX_SOCKETS_TRACKED = 10_000;
  private static readonly MAX_LOCKED_BOARDS = 10_000;

  /** socket id -> authenticated user id, so membership cache and room
   *  eviction can find a user's sockets when their membership ends. */
  private socketUsers = new Map<string, string>();

  private readonly jwtSecret: string;
  private validationTimers = new Map<string, ReturnType<typeof setInterval>>();

  constructor(
    @Inject(UsersService) private readonly users: UsersService,
    @Inject(NotificationsEventBus)
    private readonly notificationsBus: NotificationsEventBus,
    @Inject(BoardsRepository)
    private readonly boardsRepo: BoardsRepository,
    @Inject(WorkspaceMembersRepository)
    private readonly membersRepo: WorkspaceMembersRepository,
    @Inject(WorkspacesEventBus)
    private readonly workspacesEvents: WorkspacesEventBus,
    config: ConfigService,
    private readonly access: BoardAccessService,
    private readonly presence: BoardPresenceService,
    @Inject(SessionRepository) private readonly sessions: SessionRepository,
    @Inject(AuthEventBus) private readonly authEvents: AuthEventBus,
  ) {
    const secret = config.get<string>('auth.jwt.access.secret');
    if (!secret) {
      throw new Error('auth.jwt.access.secret is not configured');
    }
    this.jwtSecret = secret;
  }

  onModuleInit(): void {
    this.authEvents.onUserLoggedOut(({ sessionId }) =>
      this.disconnectSession(sessionId),
    );
    this.authEvents.onRefreshTokenReused(({ sessionId }) =>
      this.disconnectSession(sessionId),
    );
    this.authEvents.onPasswordChanged(({ userId }) => {
      for (const socketId of this.socketUsers.keys()) {
        const socket = this.findSocket(socketId);
        if (
          socket &&
          (socket.userId === userId || socket.impersonatorId === userId)
        )
          this.invalidateSocket(socket);
      }
    });
    this.access.onChanged((boardId) => {
      this.accessEpoch++;
      this.membershipCache.clear();
      this.presence.clearBoard(boardId);
      for (const [socketId, userId] of this.socketUsers) {
        const socket = this.findSocket(socketId);
        if (!socket?.rooms.has(`board:${boardId}`)) continue;
        void socket.leave(`board:${boardId}`);
        this.removePresence(boardId, userId);
        this.releaseUserLocks(userId, socketId, boardId);
        socket.emit('board:join:denied', { boardId, reason: 'access_changed' });
      }
    });
    this.notificationsBus.onNotificationCreated((payload) => {
      this.server
        .to(`user:${payload.userId}`)
        .emit('notification:created', payload);
    });

    // Membership changes must take effect immediately: without eviction,
    // a removed member keeps receiving board events until they reconnect.
    this.workspacesEvents.onMemberRemoved(({ workspaceId, userId }) => {
      void this.evictUserFromWorkspace(workspaceId, userId);
    });
    this.workspacesEvents.onMemberRoleChanged(({ workspaceId, userId }) => {
      // A role change can revoke privileges; drop cached decisions now.
      void this.evictUserFromWorkspace(workspaceId, userId);
    });
  }

  private findSocket(socketId: string): AuthenticatedSocket | undefined {
    // Namespaced gateways receive a Namespace; an unnamespaced gateway gets
    // the root Server. Their socket maps live at different depths.
    const sockets = this.server?.sockets;
    return (sockets instanceof Map ? sockets : sockets?.sockets)?.get(
      socketId,
    ) as AuthenticatedSocket | undefined;
  }

  /**
   * Drop all cached membership decisions and board-room presence for one
   * user's sockets, and release their object locks. Called on removal or
   * role change; the next relayed event re-verifies against the DB.
   */
  async evictUserFromWorkspace(
    workspaceId: string,
    userId: string,
  ): Promise<void> {
    this.accessEpoch++;
    let boards: { id: string }[] = [];
    try {
      boards = await this.boardsRepo.listByWorkspace(workspaceId);
    } catch {
      return;
    }

    for (const [socketId, trackedUser] of this.socketUsers) {
      if (trackedUser !== userId) continue;
      this.membershipCache.delete(socketId);

      const socket = this.findSocket(socketId);
      if (!socket) {
        this.socketUsers.delete(socketId);
        continue;
      }
      for (const board of boards) {
        this.presence.leave(socketId, board.id);
        await socket.leave(`board:${board.id}`);
        this.removePresence(board.id, userId);
        socket.emit('board:join:denied', {
          boardId: board.id,
          reason: 'membership_changed',
        });
      }
      this.releaseUserLocks(userId, socketId);
    }
  }

  private trackSocket(socketId: string, userId: string): void {
    if (this.socketUsers.size >= CanvasGateway.MAX_SOCKETS_TRACKED) {
      const oldest = [...this.socketUsers.keys()][0];
      if (oldest !== undefined) this.socketUsers.delete(oldest);
    }
    this.socketUsers.set(socketId, userId);
  }

  private removePresence(boardId: string, userId?: string): void {
    const users = this.boardRooms.get(boardId);
    if (!users || !userId) return;
    if (this.presence.list(boardId).some((user) => user.userId === userId))
      return;
    if (users.delete(userId)) {
      if (users.size === 0) this.boardRooms.delete(boardId);
      else this.boardRooms.set(boardId, users);
      this.server
        .to(`board:${boardId}`)
        .emit('presence:update', Array.from(users.values()));
    }
  }

  async handleConnection(client: AuthenticatedSocket): Promise<void> {
    const token = String(
      client.handshake.auth?.token ?? client.handshake.query?.token ?? '',
    );
    if (!token) {
      client.disconnect();
      return;
    }
    try {
      const secret = new TextEncoder().encode(this.jwtSecret);
      const { payload } = await jwtVerify(token, secret);
      const userId = payload.sub as string;
      const sid =
        typeof payload.sid === 'string' && payload.sid
          ? payload.sid
          : undefined;
      const impersonatorId =
        typeof payload.impersonatorId === 'string' && payload.impersonatorId
          ? payload.impersonatorId
          : undefined;
      if (
        (!sid && !impersonatorId) ||
        (sid && impersonatorId) ||
        !Number.isFinite(payload.exp) ||
        !(await this.validSession(
          userId,
          sid,
          impersonatorId,
          payload.exp! * 1000,
        ))
      ) {
        client.disconnect();
        return;
      }
      const user = await this.users.getProfile(userId);
      if (!user.emailVerifiedAt || user.status !== 'ACTIVE') {
        client.disconnect();
        return;
      }
      client.userId = userId;
      client.sessionId = sid;
      client.impersonatorId = impersonatorId;
      this.trackSocket(client.id, userId);
      // Revalidate each incoming packet, including when revocation occurred on
      // another API instance. Local auth events also evict passive listeners.
      client.use?.((_packet, next) => {
        void this.validSession(userId, sid, impersonatorId, payload.exp! * 1000)
          .then((valid) => {
            if (!valid || !client.userId) {
              this.invalidateSocket(client);
              next(new Error('Session is no longer valid.'));
            } else next();
          })
          .catch(() => {
            this.invalidateSocket(client);
            next(new Error('Session validation failed.'));
          });
      });
      // An established connection is authorized by its live session, rather
      // than disconnecting healthy canvases when the handshake JWT expires.
      // Polling also bounds passive access after revocation on another instance.
      const timer = setInterval(() => {
        void this.validSession(userId, sid, impersonatorId, payload.exp! * 1000)
          .then((valid) => {
            if (!valid) this.invalidateSocket(client);
          })
          .catch(() => this.invalidateSocket(client));
      }, 30_000);
      timer.unref();
      this.validationTimers.set(client.id, timer);
      client.displayName = await this.resolveDisplayName(userId);
      if (
        !client.userId ||
        !(await this.validSession(
          userId,
          sid,
          impersonatorId,
          payload.exp! * 1000,
        ))
      ) {
        this.invalidateSocket(client);
        return;
      }
      await client.join(`user:${userId}`);
      this.syncStaleName(client);
    } catch {
      this.invalidateSocket(client);
    }
  }

  private async validSession(
    userId: string,
    sid?: string,
    impersonatorId?: string,
    tokenExpiresAt?: number,
  ): Promise<boolean> {
    if (sid) {
      const session = await this.sessions.findById(sid);
      return Boolean(
        session &&
        session.userId === userId &&
        session.revokedAt === null &&
        session.expiresAt.getTime() > Date.now(),
      );
    }
    if (
      !impersonatorId ||
      impersonatorId === userId ||
      !tokenExpiresAt ||
      tokenExpiresAt <= Date.now()
    )
      return false;
    const admin = await this.users.getProfile(impersonatorId);
    return (
      admin.status === 'ACTIVE' && admin.deletedAt === null && admin.isAdmin
    );
  }

  private disconnectSession(sessionId: string): void {
    for (const socketId of this.socketUsers.keys()) {
      const socket = this.findSocket(socketId);
      if (socket?.sessionId === sessionId) this.invalidateSocket(socket);
    }
  }

  private invalidateSocket(client: AuthenticatedSocket): void {
    this.accessEpoch++;
    this.handleDisconnect(client);
    client.userId = undefined;
    client.disconnect(true);
  }

  private async resolveDisplayName(userId: string): Promise<string> {
    try {
      const user = await this.users.getProfile(userId);
      return user.displayName || 'Unknown';
    } catch {
      return 'Unknown';
    }
  }

  /**
   * True when the user is an active member of the workspace that owns the
   * board. Resolves the board -> workspace first, then checks membership.
   * Used to keep sockets out of boards they do not belong to.
   *
   * Results are cached per (socket, board) — membership is stable for the
   * life of a socket, and this runs on every relayed object event.
   */
  private async isBoardMember(
    socketId: string,
    userId: string,
    boardId: string,
  ): Promise<boolean> {
    const boardCache = this.membershipCache.get(socketId);
    const cached = boardCache?.get(boardId);
    if (cached !== undefined) return cached;
    const epoch = this.accessEpoch;

    let allowed = false;
    try {
      const board = await this.boardsRepo.findById(boardId);
      if (board) {
        const membership = await this.membersRepo.findByWorkspaceAndUser(
          board.workspaceId,
          userId,
        );
        allowed = Boolean(
          membership &&
          membership.status === 'ACTIVE' &&
          canUseBoard(membership.role, userId, board.accessUserIds),
        );
      }
    } catch {
      allowed = false;
    }

    if (epoch !== this.accessEpoch) return false;
    if (!this.membershipCache.has(socketId)) {
      this.membershipCache.set(socketId, new Map());
    }
    this.membershipCache.get(socketId)!.set(boardId, allowed);
    return allowed;
  }

  private syncStaleName(client: AuthenticatedSocket): void {
    if (!client.userId || !client.displayName) return;
    for (const [boardId, users] of this.boardRooms) {
      const entry = users.get(client.userId);
      if (entry && entry.displayName !== client.displayName) {
        entry.displayName = client.displayName;
        this.boardRooms.set(boardId, users);
        this.server
          .to(`board:${boardId}`)
          .emit('presence:update', Array.from(users.values()));
      }
    }
  }

  handleDisconnect(client: AuthenticatedSocket): void {
    clearInterval(this.validationTimers.get(client.id));
    this.validationTimers.delete(client.id);
    this.presence.leave(client.id);
    this.socketUsers.delete(client.id);
    this.membershipCache.delete(client.id);
    if (client.userId) {
      for (const [boardId, users] of this.boardRooms) {
        if (
          this.presence
            .list(boardId)
            .some((user) => user.userId === client.userId)
        )
          continue;
        if (users.delete(client.userId)) {
          this.boardRooms.set(boardId, users);
          this.server
            .to(`board:${boardId}`)
            .emit('presence:update', Array.from(users.values()));
        }
      }
      this.releaseUserLocks(client.userId, client.id);
    }
  }

  @SubscribeMessage('board:join')
  handleJoinBoard(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() data: { boardId: string },
  ): void {
    if (!client.userId || !data.boardId) return;
    const userId = client.userId;
    void (async () => {
      if (!(await this.isBoardMember(client.id, userId, data.boardId))) {
        client.emit('board:join:denied', { boardId: data.boardId });
        return;
      }
      if (!client.displayName) {
        client.displayName = await this.resolveDisplayName(userId);
      }
      await client.join(`board:${data.boardId}`);
      this.presence.join(
        client.id,
        userId,
        client.displayName || 'Unknown',
        data.boardId,
      );
      if (!this.boardRooms.has(data.boardId)) {
        if (this.boardRooms.size >= CanvasGateway.MAX_BOARDS) {
          const oldest = [...this.boardRooms.keys()][0];
          if (oldest !== undefined) this.boardRooms.delete(oldest);
        }
        this.boardRooms.set(data.boardId, new Map());
      }
      const users = this.boardRooms.get(data.boardId)!;
      users.set(client.userId!, {
        userId: client.userId!,
        displayName: client.displayName || 'Unknown',
        joinedAt: new Date(),
      });
      client.emit('presence:update', Array.from(users.values()));
      client
        .to(`board:${data.boardId}`)
        .emit('presence:update', Array.from(users.values()));
    })();
  }

  @SubscribeMessage('board:leave')
  handleLeaveBoard(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() data: { boardId: string },
  ): void {
    if (!client.userId) return;
    this.presence.leave(client.id, data.boardId);
    void client.leave(`board:${data.boardId}`);
    const users = this.boardRooms.get(data.boardId);
    if (users) {
      if (
        this.presence
          .list(data.boardId)
          .some((user) => user.userId === client.userId)
      )
        return;
      users.delete(client.userId);
      client
        .to(`board:${data.boardId}`)
        .emit('presence:update', Array.from(users.values()));
    }
  }

  @SubscribeMessage('cursor:move')
  handleCursorMove(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() data: { boardId: string; cursor: { x: number; y: number } },
  ): void {
    if (!client.userId) return;
    const users = this.boardRooms.get(data.boardId);
    if (users && users.has(client.userId)) {
      const user = users.get(client.userId)!;
      user.cursor = data.cursor;
      client.to(`board:${data.boardId}`).emit('cursor:moved', {
        userId: client.userId,
        displayName: user.displayName || null,
        cursor: data.cursor,
      });
    }
  }

  @SubscribeMessage('object:created')
  handleObjectCreated(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() data: { boardId: string; object: unknown },
  ): void {
    if (!client.userId || !data.boardId) return;
    void (async () => {
      if (!(await this.isBoardMember(client.id, client.userId!, data.boardId)))
        return;
      client.to(`board:${data.boardId}`).emit('object:created', data.object);
    })();
  }

  @SubscribeMessage('object:updated')
  handleObjectUpdated(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() data: { boardId: string; object: unknown },
  ): void {
    if (!client.userId || !data.boardId) return;
    void (async () => {
      if (!(await this.isBoardMember(client.id, client.userId!, data.boardId)))
        return;
      client.to(`board:${data.boardId}`).emit('object:updated', data.object);
    })();
  }

  @SubscribeMessage('object:deleted')
  handleObjectDeleted(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() data: { boardId: string; objectId: string },
  ): void {
    if (!client.userId || !data.boardId) return;
    void (async () => {
      if (!(await this.isBoardMember(client.id, client.userId!, data.boardId)))
        return;
      client.to(`board:${data.boardId}`).emit('object:deleted', data.objectId);
    })();
  }

  private getBoardLocks(boardId: string): Map<string, ObjectLock> {
    const now = Date.now();
    const locks =
      this.objectLocks.get(boardId) ?? new Map<string, ObjectLock>();
    for (const [objectId, lock] of locks) {
      if (lock.expiresAt <= now) locks.delete(objectId);
    }
    if (!this.objectLocks.has(boardId)) {
      if (this.objectLocks.size >= CanvasGateway.MAX_LOCKED_BOARDS) {
        const oldest = [...this.objectLocks.keys()][0];
        if (oldest !== undefined) this.objectLocks.delete(oldest);
      }
    }
    this.objectLocks.set(boardId, locks);
    return locks;
  }

  private releaseUserLocks(
    userId: string,
    socketId: string,
    onlyBoardId?: string,
  ): void {
    for (const [boardId, locks] of this.objectLocks) {
      if (onlyBoardId && boardId !== onlyBoardId) continue;
      for (const [objectId, lock] of locks) {
        // Only release locks held by THIS socket — a user with multiple
        // tabs must keep the locks owned by their other connections.
        if (lock.userId !== userId || lock.socketId !== socketId) continue;
        locks.delete(objectId);
        this.server.to(`board:${boardId}`).emit('object:unlocked', {
          objectId,
          userId,
        });
      }
      if (locks.size === 0) this.objectLocks.delete(boardId);
    }
  }

  @SubscribeMessage('object:lock')
  handleObjectLock(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() data: { boardId: string; objectId: string },
  ): void {
    if (!client.userId || !data.objectId) return;
    // Lock frames used to be trusted on the room name alone — any authed
    // user could push lock/unlock into arbitrary board rooms.
    void (async () => {
      if (!(await this.isBoardMember(client.id, client.userId!, data.boardId)))
        return;
      this.applyObjectLock(client, data);
    })();
  }

  private applyObjectLock(
    client: AuthenticatedSocket,
    data: { boardId: string; objectId: string },
  ): void {
    const locks = this.getBoardLocks(data.boardId);
    const held = locks.get(data.objectId);
    if (held && held.expiresAt <= Date.now()) {
      // Lock expired — it is free again; drop the stale entry.
      locks.delete(data.objectId);
    }
    const live = locks.get(data.objectId);
    if (live && live.userId !== client.userId) {
      client.emit('object:lock:denied', {
        objectId: data.objectId,
        displayName: live.displayName,
      });
      return;
    }
    locks.set(data.objectId, {
      objectId: data.objectId,
      userId: client.userId!,
      displayName: client.displayName || 'Unknown',
      expiresAt: Date.now() + CanvasGateway.LOCK_TTL_MS,
      socketId: client.id,
    });
    client.to(`board:${data.boardId}`).emit('object:locked', {
      objectId: data.objectId,
      userId: client.userId,
      displayName: client.displayName || 'Unknown',
    });
  }

  @SubscribeMessage('object:unlock')
  handleObjectUnlock(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() data: { boardId: string; objectId: string },
  ): void {
    if (!client.userId || !data.objectId) return;
    void (async () => {
      if (!(await this.isBoardMember(client.id, client.userId!, data.boardId)))
        return;
      this.applyObjectUnlock(client, data);
    })();
  }

  private applyObjectUnlock(
    client: AuthenticatedSocket,
    data: { boardId: string; objectId: string },
  ): void {
    const locks = this.getBoardLocks(data.boardId);
    const held = locks.get(data.objectId);
    if (held && held.userId === client.userId && held.socketId === client.id) {
      locks.delete(data.objectId);
      if (locks.size === 0) this.objectLocks.delete(data.boardId);
      client.to(`board:${data.boardId}`).emit('object:unlocked', {
        objectId: data.objectId,
        userId: client.userId,
      });
    }
  }
}
