export type MeetingRole = "HOST" | "GUEST";

export interface StoredHostDraft {
  hostToken: string;
  inviteUrl: string;
  hostDisplayName?: string;
}

export interface StoredParticipantSession {
  participantId: string;
  participantSessionToken: string;
  displayName: string;
  role: MeetingRole;
}

export interface StoredJoinLaunch {
  socketToken: string;
  iceServers: RTCIceServer[];
}

export interface StoredMediaPrefs {
  audioEnabled: boolean;
  videoEnabled: boolean;
  audioDeviceId?: string;
  videoDeviceId?: string;
  audioOutputDeviceId?: string;
  noiseSuppression?: boolean;
}

function readJson<T>(key: string): T | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    const raw = window.sessionStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota/privacy-mode errors gracefully.
  }
}

function removeKey(key: string): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    // Ignore storage errors gracefully.
  }
}

export function saveHostDraft(roomId: string, draft: StoredHostDraft): void {
  writeJson(`meetu:host:${roomId}`, draft);
}

export function loadHostDraft(roomId: string): StoredHostDraft | null {
  return readJson<StoredHostDraft>(`meetu:host:${roomId}`);
}

export function saveInviteToken(roomId: string, inviteToken: string): void {
  writeJson(`meetu:invite:${roomId}`, { inviteToken });
}

export function loadInviteToken(roomId: string): string | null {
  return readJson<{ inviteToken?: string }>(`meetu:invite:${roomId}`)?.inviteToken ?? null;
}

export function saveParticipantSession(
  roomId: string,
  session: StoredParticipantSession,
): void {
  writeJson(`meetu:session:${roomId}`, session);
}

export function loadParticipantSession(
  roomId: string,
): StoredParticipantSession | null {
  return readJson<StoredParticipantSession>(`meetu:session:${roomId}`);
}

export function saveJoinLaunch(roomId: string, launch: StoredJoinLaunch): void {
  writeJson(`meetu:launch:${roomId}`, launch);
}

export function consumeJoinLaunch(roomId: string): StoredJoinLaunch | null {
  const launch = readJson<StoredJoinLaunch>(`meetu:launch:${roomId}`);
  removeKey(`meetu:launch:${roomId}`);
  return launch;
}

export function saveMediaPrefs(roomId: string, prefs: StoredMediaPrefs): void {
  writeJson(`meetu:prefs:${roomId}`, prefs);
}

export function loadMediaPrefs(roomId: string): StoredMediaPrefs {
  return (
    readJson<StoredMediaPrefs>(`meetu:prefs:${roomId}`) ?? {
      audioEnabled: true,
      videoEnabled: true,
      noiseSuppression: true,
    }
  );
}

export function clearRoomStorage(roomId: string): void {
  removeKey(`meetu:host:${roomId}`);
  removeKey(`meetu:invite:${roomId}`);
  removeKey(`meetu:session:${roomId}`);
  removeKey(`meetu:launch:${roomId}`);
  removeKey(`meetu:prefs:${roomId}`);
}
