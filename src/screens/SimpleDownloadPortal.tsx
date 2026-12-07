import React, { useState, useEffect } from 'react';
import { Smartphone, Laptop, CheckCircle2, ShieldCheck, ArrowDownToLine } from 'lucide-react';
import { useRelay } from '../context/RelayContext';

// Installers are built in CI and attached to GitHub Releases (see .github/workflows/release.yml).
// "releases/latest/download/<name>" always points at the newest release's file.
const GITHUB_REPO: string = (import.meta as any).env?.VITE_GITHUB_REPO || 'ashish-dasiga/LazyTerminal';
const RELEASE_DOWNLOAD_BASE = `https://github.com/${GITHUB_REPO}/releases/latest/download`;
export const APK_URL = `${RELEASE_DOWNLOAD_BASE}/LazyTerminal.apk`;
export const EXE_URL = `${RELEASE_DOWNLOAD_BASE}/LazyTerminal-Windows-Setup.exe`;

type DeviceKind = 'android' | 'windows' | 'other';

function detectDevice(): DeviceKind {
  if (typeof navigator === 'undefined') return 'other';
  const ua = navigator.userAgent || '';
  if (/Android/i.test(ua)) return 'android';
  if (/Windows/i.test(ua)) return 'windows';
  return 'other';
}

const STEPS: Record<'apk' | 'exe', string[]> = {
  exe: [
    'Run LazyTerminal-Windows-Setup.exe. If Windows SmartScreen appears, choose More info, then Run anyway.',
    'Follow the setup wizard: accept the license, pick a folder, and keep the shortcuts.',
    'Lazy Terminal opens and shows a 6-digit pairing code. Allow it through the firewall on private networks.',
  ],
  apk: [
    'Open the downloaded LazyTerminal.apk on your phone.',
    'If asked, allow your browser or Files app to install unknown apps, then tap Install.',
    'Connect the phone to the same Wi-Fi as your PC, open Lazy Terminal, and enter the PC address and pairing code.',
  ],
};

export function SimpleDownloadPortal() {
  const { setActiveFrontend } = useRelay();
  const [downloadingApk, setDownloadingApk] = useState(false);
  const [downloadingExe, setDownloadingExe] = useState(false);
  const [iconUrl, setIconUrl] = useState('/icon.jpeg');
  const [device, setDevice] = useState<DeviceKind>('other');
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const p = window.location.pathname;
      const base = p.endsWith('/') ? p : p + '/';
      setIconUrl(`${base}icon.jpeg`);
    }
    setDevice(detectDevice());

    // Show the latest released version when GitHub is reachable; the links work without it.
    let cancelled = false;
    fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json' },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data && typeof data.tag_name === 'string') setVersion(data.tag_name);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const handleDownloadApk = () => {
    setDownloadingApk(true);
    setTimeout(() => setDownloadingApk(false), 2500);
  };

  const handleDownloadExe = () => {
    setDownloadingExe(true);
    setTimeout(() => setDownloadingExe(false), 2500);
  };

  const versionLabel = version ? version : 'Latest';

  const apkCard = (
    <DownloadCard
      key="apk"
      href={APK_URL}
      onClick={handleDownloadApk}
      started={downloadingApk}
      title="Download APK"
      subtitle={`Android Phone App • ${versionLabel}`}
      recommended={device === 'android'}
      accent="emerald"
      icon={<Smartphone className="w-5 h-5" />}
      steps={STEPS.apk}
      testId="download-apk"
    />
  );

  const exeCard = (
    <DownloadCard
      key="exe"
      href={EXE_URL}
      onClick={handleDownloadExe}
      started={downloadingExe}
      title="Download EXE"
      subtitle={`Windows PC Installer • x64 • ${versionLabel}`}
      recommended={device === 'windows'}
      accent="sky"
      icon={<Laptop className="w-5 h-5" />}
      steps={STEPS.exe}
      testId="download-exe"
    />
  );

  // Put the download for the visitor's own device first.
  const cards = device === 'android' ? [apkCard, exeCard] : [exeCard, apkCard];

  return (
    <div className="min-h-screen min-h-[100dvh] w-full bg-[#07080a] text-zinc-100 flex flex-col items-center justify-center p-6 relative overflow-y-auto overflow-x-hidden select-none font-sans">
      {/* Ambient background glow themed to icon */}
      <div
        className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[520px] h-[520px] rounded-full pointer-events-none opacity-20 blur-[120px]"
        style={{
          background: 'radial-gradient(circle, rgba(56, 189, 248, 0.35) 0%, rgba(37, 99, 235, 0.2) 50%, transparent 80%)'
        }}
      />

      <main className="relative z-10 w-full max-w-md flex flex-col items-center text-center py-6">
        {/* App Icon */}
        <div className="relative group mb-6">
          <div className="absolute -inset-1.5 rounded-2xl bg-gradient-to-tr from-cyan-500/20 via-blue-600/20 to-sky-400/20 blur-md opacity-75 group-hover:opacity-100 transition duration-300" />
          <img
            src={iconUrl}
            alt="Lazy Terminal Icon"
            className="relative w-24 h-24 sm:w-28 sm:h-28 rounded-2xl object-cover border border-[#272d3d] shadow-2xl transition duration-200 group-hover:scale-[1.02]"
            onError={(e) => {
              (e.target as HTMLImageElement).src = './icon.jpeg';
            }}
          />
        </div>

        {/* Title & Tagline */}
        <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-white mb-2">
          Lazy Terminal
        </h1>
        <p className="text-sm sm:text-base text-zinc-400 max-w-sm mb-2 leading-relaxed">
          Control your Windows PC from your Android phone over Wi-Fi.
        </p>
        <p className="text-xs text-zinc-500 max-w-sm mb-8 leading-relaxed">
          Install the PC app on your computer and the phone app on your phone.
        </p>

        {/* 2 Simple Download Options */}
        <div className="w-full flex flex-col gap-4">{cards}</div>

        {/* Option to launch directly in browser */}
        <div className="mt-5">
          <button
            type="button"
            onClick={() => setActiveFrontend('mobile')}
            className="text-xs text-zinc-400 hover:text-sky-400 underline underline-offset-4 transition-colors cursor-pointer"
          >
            Or open Mobile Web App directly in browser &rarr;
          </button>
        </div>

        {/* Minimalist Trust & Security Footer */}
        <div className="mt-8 flex items-center gap-2 text-xs text-zinc-500">
          <ShieldCheck className="w-4 h-4 text-zinc-400" />
          <span>100% Free & Local • No Cloud Relay</span>
        </div>
      </main>
    </div>
  );
}

interface DownloadCardProps {
  href: string;
  onClick: () => void;
  started: boolean;
  title: string;
  subtitle: string;
  recommended: boolean;
  accent: 'emerald' | 'sky';
  icon: React.ReactNode;
  steps: string[];
  testId: string;
}

function DownloadCard({ href, onClick, started, title, subtitle, recommended, accent, icon, steps, testId }: DownloadCardProps) {
  const accentClasses =
    accent === 'emerald'
      ? { badge: 'bg-emerald-500/10 border-emerald-500/20 text-emerald-400', started: 'text-emerald-400' }
      : { badge: 'bg-sky-500/10 border-sky-500/20 text-sky-400', started: 'text-sky-400' };

  return (
    <div
      data-testid={testId}
      className={`w-full rounded-xl border bg-[#0d1016] text-left overflow-hidden shadow-lg ${
        recommended ? 'border-blue-500/50' : 'border-[#262c3c]'
      }`}
    >
      <a
        href={href}
        onClick={onClick}
        className="group relative flex items-center justify-between w-full px-5 py-4 bg-[#12151d] hover:bg-[#181c26] active:scale-[0.99] transition-all duration-200 cursor-pointer"
      >
        <div className="flex items-center gap-3.5">
          <div className={`w-10 h-10 rounded-lg border flex items-center justify-center group-hover:scale-105 transition-transform ${accentClasses.badge}`}>
            {icon}
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-white group-hover:text-blue-400 transition-colors">{title}</span>
              {recommended && (
                <span className="text-[10px] font-medium uppercase tracking-wide px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-300 border border-blue-500/30">
                  For this device
                </span>
              )}
            </div>
            <div className="text-xs text-zinc-400 font-mono">{subtitle}</div>
          </div>
        </div>

        <div className="flex items-center gap-2 text-zinc-400 group-hover:text-white">
          {started ? (
            <span className={`flex items-center gap-1.5 text-xs font-medium ${accentClasses.started}`}>
              <CheckCircle2 className="w-4 h-4" /> Started
            </span>
          ) : (
            <ArrowDownToLine className="w-5 h-5 group-hover:translate-y-0.5 transition-transform" />
          )}
        </div>
      </a>

      <ol className="px-5 py-3 space-y-1.5 border-t border-[#1d2230]">
        {steps.map((step, i) => (
          <li key={i} className="flex gap-2.5 text-xs text-zinc-400 leading-relaxed">
            <span className="shrink-0 w-4 h-4 mt-[1px] rounded-full bg-[#1b2030] text-[10px] text-zinc-300 flex items-center justify-center font-mono">
              {i + 1}
            </span>
            <span>{step}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

export default SimpleDownloadPortal;
