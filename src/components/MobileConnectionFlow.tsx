import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useRelay } from '../context/RelayContext';
import { 
  AlertCircle, 
  Loader2, 
  ShieldCheck,
  CheckCircle2,
  RefreshCw,
  Settings,
  Wifi,
  QrCode
} from 'lucide-react';
import { getAppConfig, setHostUrl } from '../services/config';
import { QrScanner } from './QrScanner';
import {
  announcePairing,
  formatPairingCode,
  onPairLink,
  parsePairingPayload,
  PairingTarget,
  takePendingPairLink,
} from '../utils/pairingLink';
import { SetupSteps } from './SetupSteps';

export function MobileConnectionFlow() {
  const { 
    connectionError, 
    setConnectionError, 
    connectWithKey 
  } = useRelay();

  const [tokenInput, setTokenInput] = useState('');
  const [isVerifying, setIsVerifying] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  // Host configuration state
  const [hostUrl, setHostUrlState] = useState(() => getAppConfig().hostBaseUrl);
  const [isEditingHost, setIsEditingHost] = useState(false);
  const [customHostInput, setCustomHostInput] = useState(hostUrl);

  const [showScanner, setShowScanner] = useState(false);
  // In-page camera needs a secure page (https or the Android app); iPhone Safari over Wi-Fi is not.
  const [canUseCamera] = useState(
    () => typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia)
  );
  const [qrNote, setQrNote] = useState<string | null>(null);
  const [progressText, setProgressText] = useState<string | null>(null);
  const busyRef = useRef(false);

  /** Pair with what the QR code (or a lazyterminal:// link) said: no typing needed. */
  const connectToTarget = useCallback(
    async (target: PairingTarget) => {
      if (busyRef.current) return;
      busyRef.current = true;
      setShowScanner(false);
      setValidationError(null);
      setConnectionError(null);
      setQrNote(null);
      setHostUrl(target.hostUrl);
      setHostUrlState(target.hostUrl);
      setCustomHostInput(target.hostUrl);
      setTokenInput(formatPairingCode(target.code));
      setIsVerifying(true);
      const pcName = target.hostName || target.host;
      try {
        setProgressText(`Reaching ${pcName}...`);
        const reachable = await announcePairing(target.hostUrl);
        if (!reachable) {
          setValidationError(
            `Couldn't reach ${pcName} at ${target.hostUrl}. Check that the phone is on the same Wi-Fi as the PC and that Lazy Terminal is open there (and allowed through Windows Firewall).`,
          );
          return;
        }
        setProgressText(`Pairing with ${pcName}...`);
        const ok = await connectWithKey(target.code);
        if (!ok) {
          setQrNote(
            'The QR code on your PC changes after each pairing and when it expires. Scan the one showing now.',
          );
        }
      } finally {
        setProgressText(null);
        setIsVerifying(false);
        busyRef.current = false;
      }
    },
    [connectWithKey, setConnectionError],
  );

  const handlePairingText = useCallback(
    (text: string) => {
      const parsed = parsePairingPayload(text);
      if (!parsed.ok) {
        setValidationError(parsed.error);
        return;
      }
      void connectToTarget(parsed.target);
    },
    [connectToTarget],
  );

  // A QR code scanned with the phone's own camera app (or a pairing link) opened the app.
  useEffect(() => {
    const takeLink = () => {
      const link = takePendingPairLink();
      if (link) handlePairingText(link);
    };
    takeLink();
    return onPairLink(takeLink);
  }, [handlePairingText]);

  const handleSaveHost = () => {
    let clean = customHostInput.trim();
    if (!clean) return;
    if (!clean.startsWith('http://') && !clean.startsWith('https://')) {
      clean = `http://${clean}`;
    }
    setHostUrl(clean);
    setHostUrlState(clean);
    setIsEditingHost(false);
    if (connectionError) setConnectionError(null);
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = tokenInput.trim();

    if (!trimmed) {
      setValidationError('Please enter a pairing code.');
      return;
    }

    if (isVerifying) return;

    // Validate format (expected 6 alphanumeric characters or digits, optionally hyphenated)
    const normalized = trimmed.replace(/[\s-]/g, '');
    if (normalized.length < 6) {
      setValidationError('Pairing code must be 6 digits (e.g. 123-456).');
      return;
    }

    // Auto-save host address if changed
    if (customHostInput.trim()) {
      let clean = customHostInput.trim();
      if (!clean.startsWith('http://') && !clean.startsWith('https://')) {
        clean = `http://${clean}`;
      }
      clean = clean.replace(/\/+$/, '');
      if (clean !== hostUrl) {
        setHostUrl(clean);
        setHostUrlState(clean);
      }
    }

    setValidationError(null);
    setQrNote(null);
    if (connectionError) setConnectionError(null);
    setIsVerifying(true);

    try {
      // Lets the PC show "Connecting" and gives a clear error if the PC can't be reached at all.
      const targetUrl = getAppConfig().hostBaseUrl;
      const reachable = await announcePairing(targetUrl);
      if (!reachable) {
        setValidationError(
          `Couldn't reach the PC at ${targetUrl}. Check the address on the PC screen (including the port), that both devices are on the same Wi-Fi, and that Windows Firewall allows Lazy Terminal.`,
        );
        return;
      }
      await connectWithKey(trimmed);
    } finally {
      setIsVerifying(false);
    }
  };

  const activeError = validationError || connectionError;

  return (
    <div className="flex-1 flex flex-col justify-between p-4 sm:p-6 bg-[#0c0e14] text-zinc-100 font-sans select-none overflow-y-auto relative min-h-full">
      {/* Subtle translucent glass-like brand logo in the background */}
      <div 
        aria-hidden="true" 
        className="absolute inset-0 flex items-center justify-center pointer-events-none overflow-hidden select-none z-0"
      >
        <img
          src="./icon.jpeg"
          alt=""
          className="w-80 h-80 sm:w-96 sm:h-96 rounded-full object-cover opacity-[0.035] blur-[1px] scale-125"
          onError={(e) => {
            (e.target as HTMLImageElement).src = '/icon.jpeg';
          }}
        />
      </div>

      {/* Spacer to balance vertical centering */}
      <div className="hidden sm:block h-2" />

      {/* Main Glassmorphic Pairing Card */}
      <main className="relative z-10 my-auto py-4 max-w-sm w-full mx-auto">
        <div className="bg-[#141722]/85 backdrop-blur-xl border border-white/[0.08] rounded-2xl shadow-2xl p-6 sm:p-7 space-y-6 transition-all duration-200">
          
          {/* Card Header with Real Brand Logo */}
          <div className="text-center space-y-3">
            <div className="relative inline-block mx-auto group">
              <div className="absolute -inset-1 rounded-2xl bg-gradient-to-tr from-cyan-500/20 via-blue-600/20 to-sky-400/20 blur-sm opacity-70 group-hover:opacity-100 transition duration-300" />
              <img
                src="./icon.jpeg"
                alt="Lazy Terminal Logo"
                className="relative w-16 h-16 sm:w-18 sm:h-18 rounded-2xl object-cover border border-[#2b3040] shadow-xl mx-auto transition-transform duration-200 group-hover:scale-105"
                onError={(e) => {
                  (e.target as HTMLImageElement).src = '/icon.jpeg';
                }}
              />
            </div>

            <h1 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
              Connect to Windows PC
            </h1>
            <p className="text-xs text-zinc-400 leading-relaxed max-w-xs mx-auto">
              Scan the QR code shown in Lazy Terminal on your PC, or type its address and pairing code.
            </p>
            <div className="pt-2 max-w-xs mx-auto">
              <SetupSteps
                testId="setup-pairing"
                title="First time? Set up in 3 steps"
                steps={[
                  <>Install and open <span className="text-zinc-200">Lazy Terminal on your PC</span> (Windows or Mac) from 
                    <a href="https://ashish-dasiga.github.io/LazyTerminal/" target="_blank" rel="noreferrer" className="text-blue-400 underline">the download page</a>. It shows a QR code.</>,
                  <>Keep the phone and the PC on the <span className="text-zinc-200">same Wi-Fi</span>.</>,
                  <>Tap <span className="text-zinc-200">Scan QR code</span> below and point it at the code on the PC. Or type the address and 6-digit code shown there.</>,
                ]}
                note="Only needed once: the phone stays paired, even after the PC restarts. If Windows asks about the firewall, allow Lazy Terminal on private networks."
              />
            </div>
          </div>

          {/* Error Message Box (if validation or connection fails) */}
          {activeError && (
            <div 
              role="alert"
              className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/25 text-red-300 text-xs flex items-start gap-2.5 animate-fadeIn"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
              <div className="leading-relaxed break-words flex-1">
                <div className="font-semibold text-red-200 mb-0.5">Connection Failed</div>
                <div>{activeError}</div>
                {qrNote && <div className="mt-1 text-red-200/90">{qrNote}</div>}
                <div className="mt-2 text-[10px] text-zinc-400 leading-tight border-t border-red-500/20 pt-1.5 space-y-0.5">
                  <div>1. Ensure phone & PC are on the same Wi-Fi.</div>
                  <div>2. Check that the Lazy Terminal Companion is open on PC.</div>
                  <div>3. Verify the Host PC IP below matches your PC screen.</div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setValidationError(null);
                    setConnectionError(null);
                    setTokenInput('');
                    document.getElementById('pairing-code-input')?.focus();
                  }}
                  className="mt-2 inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-red-500/15 hover:bg-red-500/25 text-red-200 text-[11px] font-medium cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  Retry
                </button>
              </div>
            </div>
          )}

          {/* QR pairing: the quickest way in */}
          <div className="space-y-3">
            {!canUseCamera ? (
              // iPhone Safari (and other browsers on plain http) can't open the camera inside a
              // web page, but the phone's own Camera app reads the QR code and opens Lazy Terminal.
              <div
                data-testid="camera-app-hint"
                className="w-full rounded-xl px-3.5 py-3 bg-blue-600/10 border border-blue-500/25 text-xs text-blue-100 leading-relaxed flex items-start gap-2.5"
              >
                <QrCode className="w-4 h-4 mt-0.5 shrink-0 text-blue-300" />
                <span>
                  Point your phone's <b>Camera</b> app at the QR code on your PC and tap the link. It opens Lazy Terminal
                  and connects.
                </span>
              </div>
            ) : (
            <button
              type="button"
              onClick={() => {
                setValidationError(null);
                setQrNote(null);
                if (connectionError) setConnectionError(null);
                setShowScanner(true);
              }}
              disabled={isVerifying}
              aria-label="Scan QR Code"
              data-testid="scan-qr-button"
              className="w-full h-12 rounded-xl font-semibold text-sm flex items-center justify-center gap-2 cursor-pointer transition-all duration-150 bg-blue-600 hover:bg-blue-500 active:bg-blue-700 active:scale-[0.99] text-white shadow-md shadow-blue-600/20 disabled:opacity-50"
            >
              {isVerifying && progressText ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{progressText}</span>
                </>
              ) : (
                <>
                  <QrCode className="w-4 h-4" />
                  <span>Scan QR Code</span>
                </>
              )}
            </button>
            )}
            <div className="flex items-center gap-3 text-[10px] uppercase tracking-wider text-zinc-500">
              <span className="flex-1 h-px bg-zinc-700/60" />
              or enter manually
              <span className="flex-1 h-px bg-zinc-700/60" />
            </div>
          </div>

          {/* Dual Input Pairing Form: Host IP + Code */}
          <form onSubmit={handleSubmit} className="space-y-4">
            {/* Host PC IP Field */}
            <div className="space-y-1 text-left">
              <div className="flex items-center justify-between">
                <label 
                  htmlFor="host-ip-input"
                  className="text-[11px] font-semibold text-zinc-300 uppercase tracking-wider block"
                >
                  Host PC LAN Address
                </label>
                <span className="text-[10px] text-zinc-500 font-mono">From PC Screen</span>
              </div>
              <div className="relative">
                <input
                  id="host-ip-input"
                  name="hostAddress"
                  aria-label="Host PC Address"
                  type="text"
                  value={customHostInput}
                  onChange={(e) => {
                    setCustomHostInput(e.target.value);
                    if (validationError) setValidationError(null);
                    if (connectionError) setConnectionError(null);
                  }}
                  onBlur={handleSaveHost}
                  placeholder="http://192.168.1.x:9871"
                  disabled={isVerifying}
                  className="w-full h-11 px-3.5 bg-[#0d1017]/90 border border-zinc-700/60 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 rounded-xl text-xs sm:text-sm font-mono text-white placeholder:text-zinc-600 outline-none transition-all duration-150 disabled:opacity-50"
                />
              </div>
              {customHostInput.includes('10.0.2.2') && (
                <p className="text-[10px] text-amber-400/90 leading-tight pt-0.5">
                  ⚠️ Note: 10.0.2.2 is for emulator only. On a physical phone, replace with your PC&apos;s Wi-Fi IP (e.g. http://192.168.1.x:9871).
                </p>
              )}
            </div>

            {/* Pairing Code Field */}
            <div className="space-y-1.5 text-left">
              <label 
                htmlFor="pairing-code-input"
                className="text-[11px] font-semibold text-zinc-300 uppercase tracking-wider block"
              >
                6-Digit Pairing Code
              </label>

              <div className="relative">
                <input
                  id="pairing-code-input"
                  name="pairingCode"
                  aria-label="Pairing Code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={tokenInput}
                  onChange={(e) => {
                    // Digits only, auto-hyphenated as 123-456 to match the PC screen
                    const digits = e.target.value.replace(/\D/g, '').slice(0, 6);
                    setTokenInput(digits.length > 3 ? `${digits.slice(0, 3)}-${digits.slice(3)}` : digits);
                    if (validationError) setValidationError(null);
                    if (connectionError) setConnectionError(null);
                  }}
                  placeholder="123-456"
                  disabled={isVerifying}
                  className="w-full h-12 sm:h-13 px-4 bg-[#0d1017]/90 border border-zinc-700/60 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 rounded-xl text-base sm:text-lg font-mono font-bold tracking-widest text-center text-white placeholder:text-zinc-600 outline-none transition-all duration-150 disabled:opacity-50"
                />
              </div>
            </div>

            {/* Primary Action Button */}
            <button
              type="submit"
              disabled={!tokenInput.trim() || isVerifying}
              aria-label="Connect to PC"
              className={`w-full h-11 sm:h-12 rounded-xl font-semibold text-xs sm:text-sm flex items-center justify-center gap-2 cursor-pointer transition-all duration-150 shadow-md ${
                tokenInput.trim() && !isVerifying
                  ? 'bg-blue-600 hover:bg-blue-500 active:bg-blue-700 active:scale-[0.99] text-white shadow-blue-600/20'
                  : 'bg-[#1e222c] text-zinc-500 border border-[#2b303d] cursor-not-allowed opacity-60'
              }`}
            >
              {isVerifying ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin text-white" />
                  <span>Connecting to PC...</span>
                </>
              ) : (
                <span>Connect to PC</span>
              )}
            </button>
          </form>

        </div>
      </main>

      {showScanner && (
        <QrScanner onDetected={(target) => void connectToTarget(target)} onClose={() => setShowScanner(false)} />
      )}

      {/* Accessible Footer Security Badge */}
      <footer className="relative z-10 text-center py-2 text-[11px] text-zinc-500 font-mono flex items-center justify-center gap-1.5 shrink-0">
        <ShieldCheck className="w-3.5 h-3.5 text-zinc-400" />
        <span>Same Wi-Fi only · Pairing code required · No cloud relay</span>
      </footer>
    </div>
  );
}

export default MobileConnectionFlow;
