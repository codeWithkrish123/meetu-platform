export type MediaErrorKind =
  | "INSECURE_CONTEXT"
  | "UNSUPPORTED_BROWSER"
  | "PERMISSION_DENIED"
  | "DEVICE_NOT_FOUND"
  | "DEVICE_IN_USE"
  | "CONSTRAINT_ERROR"
  | "UNKNOWN_MEDIA_ERROR";

export interface FriendlyMediaError {
  kind: MediaErrorKind;
  title: string;
  message: string;
}

export interface MediaDeviceChoices {
  audioInputs: MediaDeviceInfo[];
  videoInputs: MediaDeviceInfo[];
  audioOutputs: MediaDeviceInfo[];
}

export function mapMediaError(err: unknown): FriendlyMediaError {
  if (typeof window !== "undefined" && !window.isSecureContext) {
    return {
      kind: "INSECURE_CONTEXT",
      title: "HTTPS required for camera and microphone",
      message:
        "Browsers block camera and microphone access on insecure HTTP pages (except localhost). Open this meeting over HTTPS.",
    };
  }

  const name = err instanceof Error ? err.name : "";
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return {
      kind: "PERMISSION_DENIED",
      title: "Camera or microphone permission denied",
      message:
        "Allow camera/microphone access in your browser site settings and click Retry, or join with your camera and mic turned off.",
    };
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return {
      kind: "DEVICE_NOT_FOUND",
      title: "No camera or microphone found",
      message:
        "No matching media device was detected. Connect a device and retry, or join without media.",
    };
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return {
      kind: "DEVICE_IN_USE",
      title: "Device is already in use",
      message:
        "Your camera or microphone is currently locked by another app or browser tab. Close the other app and click Retry.",
    };
  }
  if (name === "OverconstrainedError" || name === "ConstraintNotSatisfiedError") {
    return {
      kind: "CONSTRAINT_ERROR",
      title: "Selected device unavailable",
      message:
        "The chosen camera or microphone is no longer available. Switch to default devices and retry.",
    };
  }

  return {
    kind: "UNKNOWN_MEDIA_ERROR",
    title: "Could not access media devices",
    message:
      "Check your device permissions and hardware, or join with camera and microphone off.",
  };
}

export function checkMediaSupport(): FriendlyMediaError | null {
  if (typeof window === "undefined") {
    return null;
  }
  if (!window.isSecureContext) {
    return mapMediaError(new Error("InsecureContext"));
  }
  if (
    !navigator.mediaDevices?.getUserMedia ||
    typeof RTCPeerConnection === "undefined"
  ) {
    return {
      kind: "UNSUPPORTED_BROWSER",
      title: "Browser does not support WebRTC calls",
      message:
        "Use an up-to-date version of Chrome, Edge, Firefox, or Safari over HTTPS.",
    };
  }
  return null;
}

export async function acquireLocalMedia(options: {
  audio: boolean;
  video: boolean;
  audioDeviceId?: string;
  videoDeviceId?: string;
  noiseSuppression?: boolean;
}): Promise<{ stream: MediaStream | null; error: FriendlyMediaError | null }> {
  const supportError = checkMediaSupport();
  if (supportError) {
    return { stream: null, error: supportError };
  }

  if (!options.audio && !options.video) {
    return { stream: null, error: null };
  }

  const audioConstraint: boolean | MediaTrackConstraints = options.audio
    ? options.audioDeviceId || options.noiseSuppression !== undefined
      ? {
          ...(options.audioDeviceId
            ? { deviceId: { exact: options.audioDeviceId } }
            : {}),
          ...(options.noiseSuppression !== undefined
            ? {
                noiseSuppression: options.noiseSuppression,
                echoCancellation: true,
                autoGainControl: true,
              }
            : {}),
        }
      : true
    : false;
  const videoConstraint: boolean | MediaTrackConstraints = options.video
    ? options.videoDeviceId
      ? {
          deviceId: { exact: options.videoDeviceId },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        }
      : { width: { ideal: 1280 }, height: { ideal: 720 } }
    : false;

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: audioConstraint,
      video: videoConstraint,
    });
    return { stream, error: null };
  } catch (err) {
    return { stream: null, error: mapMediaError(err) };
  }
}

export async function acquireLocalMediaWithFallback(options: {
  audio: boolean;
  video: boolean;
  audioDeviceId?: string;
  videoDeviceId?: string;
  noiseSuppression?: boolean;
}): Promise<{
  stream: MediaStream | null;
  audioEnabled: boolean;
  videoEnabled: boolean;
  error: FriendlyMediaError | null;
}> {
  const primary = await acquireLocalMedia(options);
  if (primary.stream || (!options.audio && !options.video)) {
    return {
      stream: primary.stream,
      audioEnabled: Boolean(primary.stream && options.audio),
      videoEnabled: Boolean(primary.stream && options.video),
      error: primary.error,
    };
  }

  const fatal =
    primary.error?.kind === "INSECURE_CONTEXT" ||
    primary.error?.kind === "UNSUPPORTED_BROWSER";
  if (fatal || !(options.audio && options.video)) {
    return {
      stream: null,
      audioEnabled: false,
      videoEnabled: false,
      error: primary.error,
    };
  }

  // Fallback 1: keep microphone working if camera is unavailable/denied.
  const audioOnly = await acquireLocalMedia({
    audio: true,
    video: false,
    audioDeviceId: options.audioDeviceId,
    noiseSuppression: options.noiseSuppression,
  });
  if (audioOnly.stream) {
    return {
      stream: audioOnly.stream,
      audioEnabled: true,
      videoEnabled: false,
      error: primary.error,
    };
  }

  // Fallback 2: keep camera working if microphone is unavailable/denied.
  const videoOnly = await acquireLocalMedia({
    audio: false,
    video: true,
    videoDeviceId: options.videoDeviceId,
  });
  if (videoOnly.stream) {
    return {
      stream: videoOnly.stream,
      audioEnabled: false,
      videoEnabled: true,
      error: primary.error,
    };
  }

  return {
    stream: null,
    audioEnabled: false,
    videoEnabled: false,
    error: primary.error,
  };
}

export function stopMediaStream(stream: MediaStream | null | undefined): void {
  if (!stream) {
    return;
  }
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore already-stopped track errors during teardown.
    }
  }
}

export async function listMediaDevices(): Promise<MediaDeviceChoices> {
  if (
    typeof navigator === "undefined" ||
    !navigator.mediaDevices?.enumerateDevices
  ) {
    return { audioInputs: [], videoInputs: [], audioOutputs: [] };
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return {
      audioInputs: devices.filter((d) => d.kind === "audioinput"),
      videoInputs: devices.filter((d) => d.kind === "videoinput"),
      audioOutputs: devices.filter((d) => d.kind === "audiooutput"),
    };
  } catch {
    return { audioInputs: [], videoInputs: [], audioOutputs: [] };
  }
}

export async function playTestSound(audioOutputDeviceId?: string): Promise<void> {
  if (typeof window === "undefined") {
    return;
  }

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioCtx) {
    return;
  }

  const ctx = new AudioCtx();
  try {
    const now = ctx.currentTime;
    const notes = [523.25, 659.25];

    if (
      audioOutputDeviceId &&
      "setSinkId" in ctx &&
      typeof (ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> })
        .setSinkId === "function"
    ) {
      await (
        ctx as AudioContext & { setSinkId: (id: string) => Promise<void> }
      )
        .setSinkId(audioOutputDeviceId)
        .catch(() => undefined);
    }

    notes.forEach((freq, index) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = now + index * 0.14;

      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, start);

      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.11, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.34);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.36);
    });

    await new Promise<void>((resolve) => {
      window.setTimeout(() => {
        void ctx.close().catch(() => undefined);
        resolve();
      }, 600);
    });
  } catch {
    void ctx.close().catch(() => undefined);
  }
}
