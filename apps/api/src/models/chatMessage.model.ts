import mongoose, { type HydratedDocument, Schema, type Types } from "mongoose";

export interface ChatMessageRecord {
  messageId: string;
  meetingId: Types.ObjectId;
  senderParticipantId: string;
  senderDisplayName: string;
  type: "TEXT";
  text: string;
  createdAt: Date;
}

export type ChatMessageDocument = HydratedDocument<ChatMessageRecord>;

const chatMessageSchema = new Schema<ChatMessageRecord>(
  {
    messageId: { type: String, required: true },
    meetingId: {
      type: Schema.Types.ObjectId,
      ref: "Meeting",
      required: true,
    },
    senderParticipantId: { type: String, required: true },
    senderDisplayName: { type: String, required: true, trim: true, maxlength: 60 },
    type: { type: String, enum: ["TEXT"], required: true, default: "TEXT" },
    text: { type: String, required: true, trim: true },
    createdAt: { type: Date, required: true, default: () => new Date() },
  },
  {
    timestamps: false,
    collection: "chatMessages",
  },
);

chatMessageSchema.index({ meetingId: 1, messageId: 1 }, { unique: true });
chatMessageSchema.index({ meetingId: 1, createdAt: -1, messageId: -1 });

export const ChatMessageModel =
  (mongoose.models.ChatMessage as mongoose.Model<ChatMessageRecord> | undefined) ??
  mongoose.model<ChatMessageRecord>("ChatMessage", chatMessageSchema);
