import React, { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { Camera, X, AlertCircle, Loader2 } from 'lucide-react';
import { parsePairingPayload, PairingTarget } from '../utils/pairingLink';

interface QrScannerProps {
  onDetected: (target: PairingTarget) => void;
  onClose: () => void;
}

type BarcodeDetectorLike = {
  detect: (source: CanvasImageSource) => Promise<Array<{ rawValue: string }>>;
};

function describeCameraError(err: unknown): string {
  const name = (err as { name?: string })?.name || '';
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
    return 'Camera permission was denied. To scan, allow the camera for Lazy Terminal in Android Settings > Apps > Lazy Terminal > Permissions. You can also type the PC address and code below instead.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return 'No camera was found on this phone. Type the PC address and pairing code instead.';
  }
  if (name === 'NotReadableError') {
    return 'The camera is busy in another app. Close that app and try again, or type the address and code instead.';
  }
  return 'The camera could not be opened. Type the PC address and pairing code instead.';
}

/**
 * Full-screen camera view that reads the pairing QR code shown on the PC.
 * Uses the browser's BarcodeDetector when the WebView has it, otherwise decodes frames with jsQR.
 * The camera stops as soon as a valid Lazy Terminal code is found or the view closes.
 */
export function QrScanner({ onDetected, onClose }: QrScannerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState<'starting' | 'scanning' | 'error'>('starting');
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const doneRef = useRef(false);
  const onDetectedRef = useRef(onDetected);
  onDetectedRef.current = onDetected;

  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;
    let lastRejected = '';

    const stop = () => {
      if (timer) clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
    };

    const handleText = (text: string) => {
      if (!text || doneRef.current) return;
      const parsed = parsePairingPayload(text);
      if (parsed.ok) {
        doneRef.current = true;
        stop();
        onDetectedRef.current(parsed.target);
      } else if (text !== lastRejected) {
        lastRejected = text;
        setHint(parsed.error);
      }
    };

    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setStatus('error');
        setError('This phone does not allow camera access here. Type the PC address and pairing code instead.');
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
      } catch (err) {
        if (!cancelled) {
          setStatus('error');
          setError(describeCameraError(err));
        }
        return;
      }
      if (cancelled) {
        stop();
        return;
      }
      const video = videoRef.current!;
      video.srcObject = stream;
      video.setAttribute('playsinline', 'true');
      await video.play().catch(() => {});
      setStatus('scanning');

      const Detector = (window as unknown as {
        BarcodeDetector?: new (opts: { formats: string[] }) => BarcodeDetectorLike;
      }).BarcodeDetector;
      let detector: BarcodeDetectorLike | null = null;
      try {
        detector = Detector ? new Detector({ formats: ['qr_code'] }) : null;
      } catch {
        detector = null;
      }

      const tick = async () => {
        if (cancelled || doneRef.current) return;
        const canvas = canvasRef.current;
        if (video.readyState >= 2 && canvas && video.videoWidth > 0) {
          try {
            if (detector) {
              const codes = await detector.detect(video);
              if (codes[0]?.rawValue) handleText(codes[0].rawValue);
            } else {
              // Decode a centred square, scaled down: faster and enough for a QR on a laptop screen.
              const side = Math.min(video.videoWidth, video.videoHeight);
              const target = Math.min(640, side);
              canvas.width = target;
              canvas.height = target;
              const ctx = canvas.getContext('2d', { willReadFrequently: true });
              if (ctx) {
                ctx.drawImage(
                  video,
                  (video.videoWidth - side) / 2,
                  (video.videoHeight - side) / 2,
                  side,
                  side,
                  0,
                  0,
                  target,
                  target,
                );
                const img = ctx.getImageData(0, 0, target, target);
                const found = jsQR(img.data, target, target, { inversionAttempts: 'attemptBoth' });
                if (found?.data) handleText(found.data);
              }
            }
          } catch {
            // A failed frame is not fatal: try the next one.
            detector = null;
          }
        }
        timer = setTimeout(tick, 180);
      };
      tick();
    };

    start();
    return () => {
      cancelled = true;
      stop();
    };
  }, []);

  return (
    <div
      className="fixed inset-0 z-50 bg-black flex flex-col text-zinc-100"
      role="dialog"
      aria-label="Scan QR code"
      data-testid="qr-scanner"
    >
      <div className="flex items-center justify-between px-4 py-3 bg-black/80 shrink-0">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Camera className="w-4 h-4 text-zinc-300" />
          Scan the QR code on your PC
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close scanner"
          className="p-2 rounded-full bg-white/10 hover:bg-white/20 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="relative flex-1 overflow-hidden flex items-center justify-center">
        <video ref={videoRef} className="absolute inset-0 w-full h-full object-cover" muted playsInline />
        <canvas ref={canvasRef} className="hidden" />

        {status === 'scanning' && (
          <div className="relative w-64 h-64 max-w-[75vw] max-h-[75vw] rounded-2xl border-2 border-white/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]" />
        )}

        {status === 'starting' && (
          <div className="relative flex items-center gap-2 text-sm text-zinc-300">
            <Loader2 className="w-4 h-4 animate-spin" /> Opening camera...
          </div>
        )}

        {status === 'error' && error && (
          <div className="relative mx-6 p-4 rounded-xl bg-[#1a1d26] border border-red-500/30 text-xs text-red-200 space-y-3" role="alert">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 text-red-400 mt-0.5" />
              <span className="leading-relaxed">{error}</span>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="w-full h-10 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold cursor-pointer"
            >
              Enter address and code manually
            </button>
          </div>
        )}
      </div>

      {status === 'scanning' && (
        <div className="px-5 py-4 bg-black/80 text-center text-xs text-zinc-300 space-y-1 shrink-0">
          <div>Point the camera at the QR code in the Lazy Terminal window on your PC.</div>
          {hint && (
            <div className="text-amber-300" role="status">
              {hint}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default QrScanner;
