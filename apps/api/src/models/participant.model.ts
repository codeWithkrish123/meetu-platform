import mongoose, { type HydratedDocument, Schema, type Types } from "mongoose";
import type { MeetingRole } from "../utils/tokens.js";

export type ParticipantStatus =
  | "JOINING"
  | "CONNECTED"
  | "RECONNECTING"
  | "DISCONNECTED"
  | "LEFT";

export interface ParticipantRecord {
  participantId: string;
  meetingId: Types.ObjectId;
  role: MeetingRole;
  displayName: string;
  sessionTokenHash: string;
  status: ParticipantStatus;
  joinedAt: Date;
  lastSeenAt: Date;
  leftAt?: Date;
  reconnectUntil?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export type ParticipantDocument = HydratedDocument<ParticipantRecord>;

const participantSchema = new Schema<ParticipantRecord>(
  {
    participantId: { type: String, required: true, unique: true, index: true },
    meetingId: {
      type: Schema.Types.ObjectId,
      ref: "Meeting",
      required: true,
    },
    role: { type: String, enum: ["HOST", "GUEST"], required: true },
    displayName: { type: String, required: true, trim: true, maxlength: 60 },
    sessionTokenHash: { type: String, required: true, unique: true },
    status: {
      type: String,
      enum: ["JOINING", "CONNECTED", "RECONNECTING", "DISCONNECTED", "LEFT"],
      required: true,
      default: "JOINING",
    },
    joinedAt: { type: Date, required: true },
    lastSeenAt: { type: Date, required: true },
    leftAt: { type: Date },
    reconnectUntil: { type: Date },
  },
  {
    timestamps: true,
    collection: "participants",
  },
);

participantSchema.index({ meetingId: 1, joinedAt: 1 });
participantSchema.index({ meetingId: 1, status: 1 });

export const ParticipantModel =
  (mongoose.models.Participant as mongoose.Model<ParticipantRecord> | undefined) ??
  mongoose.model<ParticipantRecord>("Participant", participantSchema);
