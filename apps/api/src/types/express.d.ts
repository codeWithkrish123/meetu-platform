import type { MeetingDocument } from "../models/meeting.model.js";
import type { ParticipantDocument } from "../models/participant.model.js";

declare global {
  namespace Express {
    interface Request {
      requestId: string;
      meetingDoc?: MeetingDocument;
      participantDoc?: ParticipantDocument;
    }
  }
}

export {};
