import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Check,
  Clock,
  MapPin,
  RefreshCw,
  RotateCcw,
  SwitchCamera,
  X,
} from 'lucide-react';
import { captureWatermarkedVideoFrame } from '../lib/imageProof';
import type { PunchAction } from '../../server/types';

const ACTION_META: Record<
  PunchAction,
  { label: string; buttonLabel: string; badgeClass: string }
> = {
  time_in: {
    label: 'Time In',
    buttonLabel: 'Confirm & Time In',
    badgeClass: 'border-[var(--ok-border)] bg-[var(--ok-soft)] text-[var(--ok)]',
  },
  break_out: {
    label: 'Break Out',
    buttonLabel: 'Confirm & Start Break',
    badgeClass: 'border-[var(--warn-border)] bg-[var(--warn-soft)] text-[var(--warn)]',
  },
  break_in: {
    label: 'Break In',
    buttonLabel: 'Confirm & End Break',
    badgeClass: 'border-[var(--info-border)] bg-[var(--info-soft)] text-[var(--info)]',
  },
  time_out: {
    label: 'Time Out',
    buttonLabel: 'Confirm & Time Out',
    badgeClass: 'border-[var(--danger-border)] bg-[var(--danger-soft)] text-[var(--danger)]',
  },
};

export interface PunchCameraModalProps {
  open: boolean;
  action: PunchAction | null;
  employeeName: string;
  branchName: string;
  serverTimeOffsetMs: number;
  submitting: boolean;
  submitError?: string;
  onClose: () => void;
  onConfirm: (proofDataUrl: string) => Promise<void> | void;
  onOpenTimeCorrection: () => void;
}

function formatLivePhtTimestamp(offsetMs: number): string {
  const dt = new Date(Date.now() + offsetMs);
  const datePart = dt.toLocaleDateString('en-PH', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: 'short',
    day: '2-digit',
  });
  const timePart = dt.toLocaleTimeString('en-PH', {
    timeZone: 'Asia/Manila',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });
  return `${datePart} ${timePart} PHT`;
}

export function PunchCameraModal({
  open,
  action,
  employeeName,
  branchName,
  serverTimeOffsetMs,
  submitting,
  submitError,
  onClose,
  onConfirm,
  onOpenTimeCorrection,
}: PunchCameraModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [cameraState, setCameraState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [cameraError, setCameraError] = useState('');
  const [capturedUrl, setCapturedUrl] = useState<string | null>(null);
  const [capturedKb, setCapturedKb] = useState<number | null>(null);
  const [liveStamp, setLiveStamp] = useState(() => formatLivePhtTimestamp(serverTimeOffsetMs));

  const stopStream = useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const startCamera = useCallback(
    async (mode: 'user' | 'environment') => {
      stopStream();
      setCameraState('loading');
      setCameraError('');

      if (!window.isSecureContext && window.location.hostname !== 'localhost') {
        setCameraState('error');
        setCameraError(
          'Live camera requires a secure HTTPS connection on smartphones. Please open the HTTPS link or contact HR.'
        );
        return;
      }

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCameraState('error');
        setCameraError(
          'This browser does not support live camera capture. Please open this page in Chrome or Safari.'
        );
        return;
      }

      try {
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: mode },
              width: { ideal: 1280 },
              height: { ideal: 960 },
            },
            audio: false,
          });
        } catch {
          // Fallback to any available video device if facingMode constraint fails
          stream = await navigator.mediaDevices.getUserMedia({
            video: true,
            audio: false,
          });
        }

        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        setCameraState('ready');
      } catch (err) {
        const name = (err as DOMException)?.name ?? '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setCameraError(
            'Camera permission was denied. Allow camera access in your browser site settings, then tap Retry.'
          );
        } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          setCameraError('No camera was detected on this device.');
        } else if (name === 'NotReadableError' || name === 'TrackStartError') {
          setCameraError(
            'Your camera is currently in use by another app. Close the other app and tap Retry.'
          );
        } else {
          setCameraError('Could not start the live camera. Please check camera permissions and retry.');
        }
        setCameraState('error');
      }
    },
    [stopStream]
  );

  // Start/stop camera when modal opens, closes, or switches between live & preview
  useEffect(() => {
    if (!open || !action) {
      stopStream();
      setCapturedUrl(null);
      setCapturedKb(null);
      setCameraError('');
      return;
    }

    if (!capturedUrl) {
      void startCamera(facingMode);
    }

    return () => {
      stopStream();
    };
  }, [open, action, facingMode, capturedUrl, startCamera, stopStream]);

  // Keep live PHT clock ticking inside viewfinder
  useEffect(() => {
    if (!open || capturedUrl) return;
    setLiveStamp(formatLivePhtTimestamp(serverTimeOffsetMs));
    const id = window.setInterval(() => {
      setLiveStamp(formatLivePhtTimestamp(serverTimeOffsetMs));
    }, 1000);
    return () => window.clearInterval(id);
  }, [open, capturedUrl, serverTimeOffsetMs]);

  if (!open || !action) return null;

  const meta = ACTION_META[action];

  const handleCapture = () => {
    if (!videoRef.current || cameraState !== 'ready') return;
    try {
      const stamp = formatLivePhtTimestamp(serverTimeOffsetMs);
      const { dataUrl, approxKb } = captureWatermarkedVideoFrame(videoRef.current, {
        employeeName,
        branchName,
        actionLabel: meta.label,
        timestampPht: stamp,
        mirror: facingMode === 'user',
      });
      stopStream();
      setCapturedUrl(dataUrl);
      setCapturedKb(approxKb);
    } catch (err) {
      setCameraError((err as Error).message);
      setCameraState('error');
    }
  };

  const handleRetake = () => {
    setCapturedUrl(null);
    setCapturedKb(null);
  };

  const handleFlipCamera = () => {
    setFacingMode((prev) => (prev === 'user' ? 'environment' : 'user'));
  };

  const handleClose = () => {
    if (submitting) return;
    stopStream();
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Photo Proof for ${meta.label}`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-4 backdrop-blur-sm"
    >
      <div className="w-full max-w-md overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${meta.badgeClass}`}
              >
                <Camera className="h-3 w-3" />
                {meta.label}
              </span>
              {branchName && (
                <span className="inline-flex items-center gap-1 truncate text-xs text-[var(--ink-muted)]">
                  <MapPin className="h-3 w-3 shrink-0" />
                  <span className="truncate">{branchName}</span>
                </span>
              )}
            </div>
            <p className="mt-0.5 truncate text-xs font-medium text-[var(--ink)]">{employeeName}</p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={submitting}
            className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink)] disabled:opacity-40"
            aria-label="Close camera"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Camera / Preview Viewport */}
        <div className="relative aspect-[4/3] w-full bg-black overflow-hidden">
          {capturedUrl ? (
            <img
              src={capturedUrl}
              alt={`${meta.label} proof preview`}
              className="h-full w-full object-cover"
            />
          ) : cameraState === 'error' ? (
            <div className="flex h-full flex-col items-center justify-center p-5 text-center text-white">
              <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-red-500/20 text-red-300">
                <AlertTriangle className="h-6 w-6" />
              </div>
              <p className="text-sm font-semibold">Live Camera Required</p>
              <p className="mt-1.5 max-w-xs text-xs leading-relaxed text-white/80">{cameraError}</p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => void startCamera(facingMode)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-black hover:bg-white/90"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Retry Camera
                </button>
                <button
                  type="button"
                  onClick={() => {
                    stopStream();
                    onClose();
                    onOpenTimeCorrection();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/25 bg-white/10 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/20"
                >
                  File Time Correction
                </button>
              </div>
            </div>
          ) : (
            <>
              <video
                ref={videoRef}
                playsInline
                muted
                autoPlay
                className={`h-full w-full object-cover ${
                  facingMode === 'user' ? '-scale-x-100' : ''
                }`}
              />
              {cameraState === 'loading' && (
                <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/70 text-white">
                  <Camera className="h-7 w-7 animate-pulse text-white/80" />
                  <p className="mt-2 text-xs text-white/80">Starting camera...</p>
                </div>
              )}

              {/* Flip camera button */}
              {cameraState === 'ready' && (
                <button
                  type="button"
                  onClick={handleFlipCamera}
                  className="absolute right-3 top-3 inline-flex items-center gap-1 rounded-full bg-black/60 px-2.5 py-1.5 text-[11px] font-medium text-white backdrop-blur-sm hover:bg-black/80"
                  title="Switch front/back camera"
                >
                  <SwitchCamera className="h-3.5 w-3.5" />
                  Flip
                </button>
              )}

              {/* Live watermark preview bar */}
              {cameraState === 'ready' && (
                <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/50 to-transparent px-3.5 pb-2.5 pt-6 text-white">
                  <p className="truncate text-xs font-semibold">
                    {meta.label.toUpperCase()} · {employeeName}
                  </p>
                  <p className="mt-0.5 flex items-center gap-1.5 truncate font-mono text-[10px] text-white/85">
                    <Clock className="h-3 w-3 shrink-0" />
                    <span>
                      {branchName ? `${branchName} · ` : ''}
                      {liveStamp}
                    </span>
                  </p>
                </div>
              )}
            </>
          )}
        </div>

        {/* Error banner from server submission */}
        {submitError && (
          <div className="border-t border-[var(--danger-border)] bg-[var(--danger-soft)] px-4 py-2.5 text-xs font-medium text-[var(--danger)]">
            {submitError}
          </div>
        )}

        {/* Footer Controls */}
        <div className="space-y-2.5 border-t border-[var(--border)] bg-[var(--surface)] px-4 py-3.5">
          {action === 'time_out' && capturedUrl && (
            <p className="rounded-lg border border-[var(--warn-border)] bg-[var(--warn-soft)] px-3 py-2 text-[11px] text-[var(--warn)]">
              Confirming will end your shift for today. Make sure your photo is clear before
              submitting.
            </p>
          )}

          {capturedUrl ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleRetake}
                disabled={submitting}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-2.5 text-xs font-semibold text-[var(--ink)] hover:bg-[var(--border)]/40 disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Retake
              </button>
              <button
                type="button"
                onClick={() => void onConfirm(capturedUrl)}
                disabled={submitting}
                className="inline-flex flex-[1.6] items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2.5 text-xs font-semibold text-white shadow-sm hover:opacity-95 disabled:opacity-50"
              >
                <Check className="h-4 w-4" />
                {submitting ? 'Submitting...' : meta.buttonLabel}
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleClose}
                className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] px-4 py-2.5 text-xs font-semibold text-[var(--ink)] hover:bg-[var(--border)]/40"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleCapture}
                disabled={cameraState !== 'ready'}
                className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-4 py-2.5 text-xs font-semibold text-white shadow-sm hover:opacity-95 disabled:opacity-40"
              >
                <Camera className="h-4 w-4" />
                Capture Live Photo
              </button>
            </div>
          )}

          <p className="text-center text-[11px] text-[var(--ink-muted)]">
            {capturedUrl
              ? `Ready to submit (${capturedKb ?? 0} KB JPEG · watermarked).`
              : 'Position yourself clearly at your branch before capturing. Gallery uploads are disabled.'}
          </p>
        </div>
      </div>
    </div>
  );
}
