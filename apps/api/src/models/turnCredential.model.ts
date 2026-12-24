import mongoose, { type HydratedDocument, Schema } from "mongoose";

export interface TurnCredentialRecord {
  appName: string;
  username: string;
  apiKey: string;
  label: string;
  expiryInSeconds: number;
  propagationReadyAt: Date;
  rotateAt: Date;
  expiresAt: Date;
  lastUsageInGB: number;
  lastUsageCheckedAt?: Date;
  disabledAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export type TurnCredentialDocument = HydratedDocument<TurnCredentialRecord>;

const turnCredentialSchema = new Schema<TurnCredentialRecord>(
  {
    appName: { type: String, required: true, trim: true, lowercase: true },
    username: { type: String, required: true, unique: true, trim: true },
    apiKey: { type: String, required: true, trim: true },
    label: { type: String, required: true, trim: true, maxlength: 64 },
    expiryInSeconds: { type: Number, required: true },
    propagationReadyAt: { type: Date, required: true },
    rotateAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
    lastUsageInGB: { type: Number, required: true, default: 0 },
    lastUsageCheckedAt: { type: Date },
    disabledAt: { type: Date },
  },
  {
    timestamps: true,
    collection: "turnCredentials",
  },
);

turnCredentialSchema.index({ appName: 1, expiresAt: -1 });
turnCredentialSchema.index({ appName: 1, rotateAt: 1 });

export const TurnCredentialModel =
  (mongoose.models.TurnCredential as mongoose.Model<TurnCredentialRecord> | undefined) ??
  mongoose.model<TurnCredentialRecord>("TurnCredential", turnCredentialSchema);
