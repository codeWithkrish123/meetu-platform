import mongoose, { type HydratedDocument, Schema } from "mongoose";

export type MeetingStatus = "WAITING" | "ACTIVE" | "ENDED" | "EXPIRED";

export interface MeetingRecord {
  roomId: string;
  title: string;
  hostDisplayName?: string;
  status: MeetingStatus;
  hostParticipantId: string;
  activeParticipantIds: string[];
  inviteTokenHash: string;
  hostCapabilityHash: string;
  maxParticipants: 2;
  startedAt?: Date;
  endedAt?: Date;
  inviteExpiresAt: Date;
  roomExpiresAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export type MeetingDocument = HydratedDocument<MeetingRecord>;

const meetingSchema = new Schema<MeetingRecord>(
  {
    roomId: { type: String, required: true, unique: true, index: true },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    hostDisplayName: { type: String, trim: true, maxlength: 60 },
    status: {
      type: String,
      enum: ["WAITING", "ACTIVE", "ENDED", "EXPIRED"],
      required: true,
      default: "WAITING",
    },
    hostParticipantId: { type: String, required: true },
    activeParticipantIds: { type: [String], required: true, default: [] },
    inviteTokenHash: { type: String, required: true },
    hostCapabilityHash: { type: String, required: true },
    maxParticipants: { type: Number, required: true, default: 2, immutable: true },
    startedAt: { type: Date },
    endedAt: { type: Date },
    inviteExpiresAt: { type: Date, required: true },
    roomExpiresAt: { type: Date },
  },
  {
    timestamps: true,
    collection: "meetings",
  },
);

meetingSchema.index({ status: 1, createdAt: -1 });

export const MeetingModel =
  (mongoose.models.Meeting as mongoose.Model<MeetingRecord> | undefined) ??
  mongoose.model<MeetingRecord>("Meeting", meetingSchema);
