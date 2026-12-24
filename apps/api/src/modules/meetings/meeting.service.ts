import type { AppEnv } from "../../config/env.js";
import { AppError } from "../../middleware/errorHandler.js";
import {
  type MeetingDocument,
  MeetingModel,
  type MeetingStatus,
} from "../../models/meeting.model.js";
import {
  type ParticipantDocument,
  ParticipantModel,
  type ParticipantStatus,
} from "../../models/participant.model.js";
import {
  generateCapabilityToken,
  generateParticipantId,
  generateRoomId,
  hashCapabilityToken,
  type IceServerConfig,
  type MeetingRole,
  resolveIceServers,
  signSocketToken,
  verifyCapabilityToken,
} from "../../utils/tokens.js";
import type { MeetingRealtimePublisher } from "../../realtime/socketServer.js";
import type { MeteredTurnService } from "../turn/meteredTurn.service.js";
import type {
  CreateMeetingInput,
  JoinMeetingInput,
} from "./meeting.schemas.js";

export interface SafeMeetingDto {
  roomId: string;
  title: string;
  status: MeetingStatus;
  maxParticipants: 2;
  createdAt: string;
  startedAt?: string;
  endedAt?: string;
  inviteExpiresAt: string;
}

export interface SafeParticipantDto {
  participantId: string;
  displayName: string;
  role: MeetingRole;
  status: ParticipantStatus;
  joinedAt: string;
  lastSeenAt: string;
  leftAt?: string;
}

export interface CreateMeetingResult {
  meeting: SafeMeetingDto;
  inviteUrl: string;
  hostToken: string;
}

export interface JoinMeetingResult {
  roomId: string;
  participant: SafeParticipantDto;
  participantSessionToken: string;
  socketToken: string;
  iceServers: IceServerConfig[];
}

export function toSafeMeetingDto(doc: MeetingDocument): SafeMeetingDto {
  const dto: SafeMeetingDto = {
    roomId: doc.roomId,
    title: doc.title,
    status: doc.status,
    maxParticipants: 2,
    createdAt: doc.createdAt.toISOString(),
    inviteExpiresAt: doc.inviteExpiresAt.toISOString(),
  };
  if (doc.startedAt) {
    dto.startedAt = doc.startedAt.toISOString();
  }
  if (doc.endedAt) {
    dto.endedAt = doc.endedAt.toISOString();
  }
  return dto;
}

export function toSafeParticipantDto(
  doc: ParticipantDocument,
): SafeParticipantDto {
  const dto: SafeParticipantDto = {
    participantId: doc.participantId,
    displayName: doc.displayName,
    role: doc.role,
    status: doc.status,
    joinedAt: doc.joinedAt.toISOString(),
    lastSeenAt: doc.lastSeenAt.toISOString(),
  };
  if (doc.leftAt) {
    dto.leftAt = doc.leftAt.toISOString();
  }
  return dto;
}

function isMeetingExpired(doc: MeetingDocument, now: Date): boolean {
  if (doc.status !== "WAITING" && doc.status !== "ACTIVE") {
    return false;
  }
  if (doc.roomExpiresAt && now > doc.roomExpiresAt) {
    return true;
  }
  if (
    doc.status === "WAITING" &&
    doc.activeParticipantIds.length === 0 &&
    now > doc.inviteExpiresAt
  ) {
    return true;
  }
  return false;
}

async function applyExpiryIfNeeded(
  doc: MeetingDocument,
  now: Date,
): Promise<MeetingDocument> {
  if (!isMeetingExpired(doc, now)) {
    return doc;
  }

  const expired = await MeetingModel.findOneAndUpdate(
    { _id: doc._id, status: { $in: ["WAITING", "ACTIVE"] } },
    { $set: { status: "EXPIRED", activeParticipantIds: [] } },
    { returnDocument: "after" },
  );

  if (expired) {
    await ParticipantModel.updateMany(
      { meetingId: expired._id, status: { $ne: "LEFT" } },
      { $set: { status: "LEFT", leftAt: now } },
    );
    return expired;
  }

  const reloaded = await MeetingModel.findById(doc._id);
  return reloaded ?? doc;
}

function assertMeetingOpen(doc: MeetingDocument): void {
  if (doc.status === "ENDED") {
    throw new AppError(410, "MEETING_ENDED", "This meeting has ended.");
  }
  if (doc.status === "EXPIRED") {
    throw new AppError(410, "MEETING_EXPIRED", "This meeting has expired.");
  }
}

function computeReconnectUntil(now: Date, graceSeconds: number): Date {
  return new Date(now.getTime() + graceSeconds * 1000);
}

export type MeetingServiceEnv = Pick<
  AppEnv,
  | "webOrigins"
  | "tokenHashPepper"
  | "sessionSigningSecret"
  | "inviteTtlMinutes"
  | "reconnectGraceSeconds"
  | "stunUrls"
  | "turnUrl"
  | "turnUsername"
  | "turnCredential"
> &
  Partial<
    Pick<
      AppEnv,
      | "cloudflareTurnKeyId"
      | "cloudflareTurnApiToken"
      | "cloudflareTurnTtlSeconds"
    >
  >;

export class MeetingService {
  private publisher?: MeetingRealtimePublisher;
  private turnService?: MeteredTurnService;

  constructor(
    private readonly env: MeetingServiceEnv,
    publisher?: MeetingRealtimePublisher,
    turnService?: MeteredTurnService,
  ) {
    this.publisher = publisher;
    this.turnService = turnService;
  }

  setRealtimePublisher(publisher: MeetingRealtimePublisher): void {
    this.publisher = publisher;
  }

  setTurnService(turnService: MeteredTurnService): void {
    this.turnService = turnService;
  }

  async getIceServers(): Promise<IceServerConfig[]> {
    if (this.turnService) {
      return this.turnService.getIceServers();
    }
    return resolveIceServers(this.env);
  }

  async createMeeting(input: CreateMeetingInput): Promise<CreateMeetingResult> {
    const now = new Date();
    const roomId = generateRoomId();
    const hostParticipantId = generateParticipantId();
    const rawInviteToken = generateCapabilityToken();
    const rawHostToken = generateCapabilityToken();

    const inviteTokenHash = hashCapabilityToken(
      rawInviteToken,
      this.env.tokenHashPepper,
    );
    const hostCapabilityHash = hashCapabilityToken(
      rawHostToken,
      this.env.tokenHashPepper,
    );

    const inviteExpiresAt = new Date(
      now.getTime() + this.env.inviteTtlMinutes * 60_000,
    );
    const roomExpiresAt = new Date(
      now.getTime() + Math.max(this.env.inviteTtlMinutes * 2, 24 * 60) * 60_000,
    );

    const meeting = await MeetingModel.create({
      roomId,
      title: input.title ?? "One-to-One Meeting",
      hostDisplayName: input.hostDisplayName,
      status: "WAITING",
      hostParticipantId,
      activeParticipantIds: [],
      inviteTokenHash,
      hostCapabilityHash,
      maxParticipants: 2,
      inviteExpiresAt,
      roomExpiresAt,
    });

    const baseWebOrigin = this.env.webOrigins[0] ?? "http://localhost:3000";
    const inviteUrl = `${baseWebOrigin}/meeting/${roomId}/join?token=${encodeURIComponent(rawInviteToken)}`;

    return {
      meeting: toSafeMeetingDto(meeting),
      inviteUrl,
      hostToken: rawHostToken,
    };
  }

  async getMeetingMetadata(roomId: string): Promise<SafeMeetingDto> {
    const meeting = await MeetingModel.findOne({ roomId });
    if (!meeting) {
      throw new AppError(404, "ROOM_NOT_FOUND", "Meeting room not found.");
    }
    const current = await applyExpiryIfNeeded(meeting, new Date());
    return toSafeMeetingDto(current);
  }

  async joinMeeting(
    roomId: string,
    input: JoinMeetingInput,
  ): Promise<JoinMeetingResult> {
    const now = new Date();
    const found = await MeetingModel.findOne({ roomId });
    if (!found) {
      throw new AppError(404, "ROOM_NOT_FOUND", "Meeting room not found.");
    }
    const meeting = await applyExpiryIfNeeded(found, now);

    if (input.mode === "host") {
      return this.joinAsHost(meeting, input, now);
    }
    if (input.mode === "guest") {
      return this.joinAsGuest(meeting, input, now);
    }
    return this.reconnectParticipant(meeting, input.participantSessionToken, now);
  }

  private async joinAsHost(
    meeting: MeetingDocument,
    input: Extract<JoinMeetingInput, { mode: "host" }>,
    now: Date,
  ): Promise<JoinMeetingResult> {
    assertMeetingOpen(meeting);

    const validHost = verifyCapabilityToken(
      input.hostToken,
      meeting.hostCapabilityHash,
      this.env.tokenHashPepper,
    );
    if (!validHost) {
      throw new AppError(
        401,
        "INVALID_HOST_TOKEN",
        "Host credential is invalid.",
      );
    }

    const hostSessionToken = generateCapabilityToken();
    const sessionTokenHash = hashCapabilityToken(
      hostSessionToken,
      this.env.tokenHashPepper,
    );
    const reconnectUntil = computeReconnectUntil(
      now,
      this.env.reconnectGraceSeconds,
    );

    const existingHost = await ParticipantModel.findOne({
      meetingId: meeting._id,
      participantId: meeting.hostParticipantId,
    });

    // If host already joined and has not intentionally left, recover idempotently.
    if (existingHost && existingHost.status !== "LEFT") {
      existingHost.sessionTokenHash = sessionTokenHash;
      existingHost.lastSeenAt = now;
      existingHost.reconnectUntil = reconnectUntil;
      if (input.displayName) {
        existingHost.displayName = input.displayName;
      }
      await existingHost.save();

      return this.buildJoinResponse(meeting.roomId, existingHost, hostSessionToken);
    }

    // Atomically reserve a slot for hostParticipantId (max 2 active participants).
    const claimed = await MeetingModel.findOneAndUpdate(
      {
        _id: meeting._id,
        status: { $in: ["WAITING", "ACTIVE"] },
        activeParticipantIds: { $ne: meeting.hostParticipantId },
        $expr: { $lt: [{ $size: "$activeParticipantIds" }, 2] },
      },
      {
        $push: { activeParticipantIds: meeting.hostParticipantId },
        $set: { status: "ACTIVE" },
      },
      { returnDocument: "after" },
    );

    if (!claimed) {
      const latest = await MeetingModel.findById(meeting._id);
      if (latest) {
        assertMeetingOpen(latest);
      }
      throw new AppError(
        409,
        "ROOM_FULL",
        "This meeting already has two active participants.",
      );
    }

    if (!claimed.startedAt) {
      await MeetingModel.updateOne(
        { _id: claimed._id, startedAt: { $exists: false } },
        { $set: { startedAt: now } },
      );
    }

    try {
      let hostDoc: ParticipantDocument;
      if (existingHost) {
        existingHost.status = "JOINING";
        existingHost.sessionTokenHash = sessionTokenHash;
        existingHost.joinedAt = now;
        existingHost.lastSeenAt = now;
        existingHost.leftAt = undefined;
        existingHost.reconnectUntil = reconnectUntil;
        if (input.displayName) {
          existingHost.displayName = input.displayName;
        }
        hostDoc = await existingHost.save();
      } else {
        hostDoc = await ParticipantModel.create({
          participantId: meeting.hostParticipantId,
          meetingId: meeting._id,
          role: "HOST",
          displayName: input.displayName ?? meeting.hostDisplayName ?? "Host",
          sessionTokenHash,
          status: "JOINING",
          joinedAt: now,
          lastSeenAt: now,
          reconnectUntil,
        });
      }

      return this.buildJoinResponse(meeting.roomId, hostDoc, hostSessionToken);
    } catch (err) {
      await MeetingModel.updateOne(
        { _id: meeting._id },
        { $pull: { activeParticipantIds: meeting.hostParticipantId } },
      );
      throw err;
    }
  }

  private async joinAsGuest(
    meeting: MeetingDocument,
    input: Extract<JoinMeetingInput, { mode: "guest" }>,
    now: Date,
  ): Promise<JoinMeetingResult> {
    assertMeetingOpen(meeting);

    const validInvite = verifyCapabilityToken(
      input.inviteToken,
      meeting.inviteTokenHash,
      this.env.tokenHashPepper,
    );
    if (!validInvite) {
      throw new AppError(
        401,
        "INVALID_INVITE_TOKEN",
        "Invitation link is invalid.",
      );
    }

    if (now > meeting.inviteExpiresAt) {
      throw new AppError(
        410,
        "INVITE_EXPIRED",
        "This invitation link has expired.",
      );
    }

    const guestParticipantId = generateParticipantId();
    const guestSessionToken = generateCapabilityToken();
    const sessionTokenHash = hashCapabilityToken(
      guestSessionToken,
      this.env.tokenHashPepper,
    );
    const reconnectUntil = computeReconnectUntil(
      now,
      this.env.reconnectGraceSeconds,
    );

    // Atomically enforce max 2 active participants even under concurrent joins.
    const claimed = await MeetingModel.findOneAndUpdate(
      {
        _id: meeting._id,
        status: { $in: ["WAITING", "ACTIVE"] },
        inviteExpiresAt: { $gt: now },
        $expr: { $lt: [{ $size: "$activeParticipantIds" }, 2] },
      },
      {
        $push: { activeParticipantIds: guestParticipantId },
        $set: { status: "ACTIVE" },
      },
      { returnDocument: "after" },
    );

    if (!claimed) {
      const latest = await MeetingModel.findById(meeting._id);
      if (latest) {
        assertMeetingOpen(latest);
        if (now > latest.inviteExpiresAt) {
          throw new AppError(
            410,
            "INVITE_EXPIRED",
            "This invitation link has expired.",
          );
        }
      }
      throw new AppError(
        409,
        "ROOM_FULL",
        "This meeting already has two active participants.",
      );
    }

    if (!claimed.startedAt) {
      await MeetingModel.updateOne(
        { _id: claimed._id, startedAt: { $exists: false } },
        { $set: { startedAt: now } },
      );
    }

    try {
      const guestDoc = await ParticipantModel.create({
        participantId: guestParticipantId,
        meetingId: meeting._id,
        role: "GUEST",
        displayName: input.displayName,
        sessionTokenHash,
        status: "JOINING",
        joinedAt: now,
        lastSeenAt: now,
        reconnectUntil,
      });

      return this.buildJoinResponse(meeting.roomId, guestDoc, guestSessionToken);
    } catch (err) {
      await MeetingModel.updateOne(
        { _id: meeting._id },
        { $pull: { activeParticipantIds: guestParticipantId } },
      );
      throw err;
    }
  }

  private async reconnectParticipant(
    meeting: MeetingDocument,
    rawSessionToken: string,
    now: Date,
  ): Promise<JoinMeetingResult> {
    assertMeetingOpen(meeting);

    const tokenHash = hashCapabilityToken(
      rawSessionToken,
      this.env.tokenHashPepper,
    );
    const participant = await ParticipantModel.findOne({
      meetingId: meeting._id,
      sessionTokenHash: tokenHash,
    });

    if (!participant) {
      throw new AppError(
        401,
        "INVALID_SESSION",
        "Participant session is invalid.",
      );
    }

    if (participant.status === "LEFT") {
      throw new AppError(
        409,
        "SESSION_LEFT",
        "This participant session has already left the meeting.",
      );
    }

    if (
      (participant.status === "DISCONNECTED" ||
        participant.status === "RECONNECTING") &&
      participant.reconnectUntil &&
      now > participant.reconnectUntil
    ) {
      participant.status = "LEFT";
      participant.leftAt = now;
      await participant.save();
      await MeetingModel.updateOne(
        { _id: meeting._id },
        { $pull: { activeParticipantIds: participant.participantId } },
      );
      throw new AppError(
        401,
        "RECONNECT_EXPIRED",
        "Reconnect grace period has expired.",
      );
    }

    participant.lastSeenAt = now;
    participant.reconnectUntil = computeReconnectUntil(
      now,
      this.env.reconnectGraceSeconds,
    );
    await participant.save();

    return this.buildJoinResponse(meeting.roomId, participant, rawSessionToken);
  }

  private async buildJoinResponse(
    roomId: string,
    participant: ParticipantDocument,
    participantSessionToken: string,
  ): Promise<JoinMeetingResult> {
    const socketToken = signSocketToken(
      {
        roomId,
        participantId: participant.participantId,
        role: participant.role,
      },
      this.env.sessionSigningSecret,
    );
    const iceServers = await this.getIceServers();

    return {
      roomId,
      participant: toSafeParticipantDto(participant),
      participantSessionToken,
      socketToken,
      iceServers,
    };
  }

  async authenticateSession(
    roomId: string,
    rawSessionToken: string,
  ): Promise<{ meeting: MeetingDocument; participant: ParticipantDocument }> {
    const found = await MeetingModel.findOne({ roomId });
    if (!found) {
      throw new AppError(404, "ROOM_NOT_FOUND", "Meeting room not found.");
    }
    const meeting = await applyExpiryIfNeeded(found, new Date());

    const tokenHash = hashCapabilityToken(
      rawSessionToken,
      this.env.tokenHashPepper,
    );
    const participant = await ParticipantModel.findOne({
      meetingId: meeting._id,
      sessionTokenHash: tokenHash,
    });
    if (!participant) {
      throw new AppError(
        401,
        "UNAUTHORIZED",
        "Valid participant session required.",
      );
    }

    return { meeting, participant };
  }

  async leaveMeeting(
    meeting: MeetingDocument,
    participant: ParticipantDocument,
  ): Promise<{ participant: SafeParticipantDto }> {
    if (participant.status === "LEFT") {
      return { participant: toSafeParticipantDto(participant) };
    }

    const now = new Date();
    const updated = await ParticipantModel.findOneAndUpdate(
      { _id: participant._id, status: { $ne: "LEFT" } },
      { $set: { status: "LEFT", leftAt: now, lastSeenAt: now } },
      { returnDocument: "after" },
    );

    await MeetingModel.updateOne(
      { _id: meeting._id },
      { $pull: { activeParticipantIds: participant.participantId } },
    );

    if (this.publisher) {
      await this.publisher.notifyParticipantLeft(
        meeting.roomId,
        participant.participantId,
      );
    }

    return {
      participant: toSafeParticipantDto(updated ?? participant),
    };
  }

  async endMeeting(
    meeting: MeetingDocument,
    participant: ParticipantDocument,
  ): Promise<{ meeting: SafeMeetingDto }> {
    if (participant.role !== "HOST") {
      throw new AppError(
        403,
        "FORBIDDEN",
        "Only the host can end this meeting.",
      );
    }

    if (meeting.status === "ENDED") {
      return { meeting: toSafeMeetingDto(meeting) };
    }

    if (meeting.status === "EXPIRED") {
      throw new AppError(410, "MEETING_EXPIRED", "This meeting has expired.");
    }

    const now = new Date();
    const updatedMeeting = await MeetingModel.findOneAndUpdate(
      { _id: meeting._id, status: { $in: ["WAITING", "ACTIVE"] } },
      {
        $set: {
          status: "ENDED",
          endedAt: now,
          activeParticipantIds: [],
        },
      },
      { returnDocument: "after" },
    );

    await ParticipantModel.updateMany(
      { meetingId: meeting._id, status: { $ne: "LEFT" } },
      { $set: { status: "LEFT", leftAt: now, lastSeenAt: now } },
    );

    const resolved = updatedMeeting ?? (await MeetingModel.findById(meeting._id));
    const safeMeeting = toSafeMeetingDto(resolved ?? meeting);

    if (this.publisher) {
      await this.publisher.notifyMeetingEnded(
        safeMeeting.roomId,
        safeMeeting.endedAt ?? now.toISOString(),
      );
    }

    return { meeting: safeMeeting };
  }

  async listParticipants(
    meeting: MeetingDocument,
  ): Promise<{ participants: SafeParticipantDto[] }> {
    const docs = await ParticipantModel.find({ meetingId: meeting._id }).sort({
      joinedAt: 1,
    });
    return {
      participants: docs.map(toSafeParticipantDto),
    };
  }
}
