// The one capture interface: web (getUserMedia + AudioWorklet) or native (Rust shell). Everything after it never knows which.
// Frames are 100 ms of 16 kHz mono PCM16.

export const AudioSourceKind = { Web: "web", Native: "native" } as const;
export type AudioSourceKind = (typeof AudioSourceKind)[keyof typeof AudioSourceKind];

export const AudioSourceErrorKind = {
  PermissionDenied: "permission_denied",
  DeviceLost: "device_lost",
  Interrupted: "interrupted",
  Failed: "failed",
} as const;
export type AudioSourceErrorKind = (typeof AudioSourceErrorKind)[keyof typeof AudioSourceErrorKind];

export interface AudioSourceError {
  kind: AudioSourceErrorKind;
  message: string;
}

export type Unsubscribe = () => void;

export interface AudioSourceStartOptions {
  deviceId?: string;
}

export interface AudioSource {
  kind: AudioSourceKind;
  start(options: AudioSourceStartOptions): Promise<void>;
  stop(): Promise<void>;
  onFrame(cb: (pcm: Int16Array) => void): Unsubscribe;
  onLevel(cb: (level: number) => void): Unsubscribe;
  onError(cb: (error: AudioSourceError) => void): Unsubscribe;
}
