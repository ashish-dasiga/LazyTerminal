import React, { useEffect, useState } from 'react';
import {
  ArrowDownToLine,
  CheckCircle2,
  FolderOpen,
  GitBranch,
  Apple,
  Laptop,
  ShieldCheck,
  Smartphone,
  Sparkles,
  SquareTerminal,
  Wifi,
} from 'lucide-react';

// Installers are built in CI and attached to GitHub Releases (see .github/workflows/release.yml).
// "releases/latest/download/<name>" always points at the newest release's file.
const GITHUB_REPO: string = (import.meta as any).env?.VITE_GITHUB_REPO || 'ashish-dasiga/LazyTerminal';
const RELEASE_DOWNLOAD_BASE = `https://github.com/${GITHUB_REPO}/releases/latest/download`;
export const APK_URL = `${RELEASE_DOWNLOAD_BASE}/LazyTerminal.apk`;
export const EXE_URL = `${RELEASE_DOWNLOAD_BASE}/LazyTerminal-Windows-Setup.exe`;
export const DMG_URL = `${RELEASE_DOWNLOAD_BASE}/LazyTerminal-Mac.dmg`;

type DeviceKind = 'android' | 'windows' | 'mac' | 'other';

function detectDevice(): DeviceKind {
  if (typeof navigator === 'undefined') return 'other';
  const ua = navigator.userAgent || '';
  if (/Android/i.test(ua)) return 'android';
  if (/Windows/i.test(ua)) return 'windows';
  // iPhones and iPads also say "Mac OS X"; only a real Mac reports Macintosh without them.
  if (/Macintosh/i.test(ua) && !/iPhone|iPad|iPod/i.test(ua)) return 'mac';
  return 'other';
}

const STEPS: Record<'apk' | 'exe' | 'dmg', string[]> = {
  dmg: [
    'Open LazyTerminal-Mac.dmg and drag Lazy Terminal into Applications.',
    'The first time, open it, click Done, then go to System Settings > Privacy & Security and click Open Anyway. The app is free and not notarized by Apple.',
    'Lazy Terminal shows a 6-digit pairing code. If macOS asks, allow incoming network connections.',
  ],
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

const FEATURES = [
  {
    icon: <SquareTerminal className="w-5 h-5" />,
    title: 'Real terminal',
    body: 'PowerShell and CMD on Windows, or zsh on a Mac. Sessions keep running when the phone sleeps.',
  },
  {
    icon: <FolderOpen className="w-5 h-5" />,
    title: 'Your whole PC',
    body: 'Browse every drive or folder, open and edit files, and start web servers you can preview on the phone.',
  },
  {
    icon: <GitBranch className="w-5 h-5" />,
    title: 'Git and GitHub',
    body: 'Commit, push and pull, or create a new GitHub repository straight from the phone.',
  },
  {
    icon: <Sparkles className="w-5 h-5" />,
    title: 'Free AI coding',
    body: 'Install and sign in to Antigravity and Gemini CLI on your PC, then drive them from your phone.',
  },
];

export function SimpleDownloadPortal() {
  const [downloadingApk, setDownloadingApk] = useState(false);
  const [downloadingExe, setDownloadingExe] = useState(false);
  const [downloadingDmg, setDownloadingDmg] = useState(false);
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

  const flash = (set: (v: boolean) => void) => () => {
    set(true);
    setTimeout(() => set(false), 2500);
  };

  const apkCard = (
    <DownloadCard
      key="apk"
      href={APK_URL}
      onClick={flash(setDownloadingApk)}
      started={downloadingApk}
      title="Download APK"
      platform="Android phone"
      detail="Android 5 or newer"
      recommended={device === 'android'}
      icon={<Smartphone className="w-6 h-6" />}
      steps={STEPS.apk}
      testId="download-apk"
    />
  );

  const exeCard = (
    <DownloadCard
      key="exe"
      href={EXE_URL}
      onClick={flash(setDownloadingExe)}
      started={downloadingExe}
      title="Download EXE"
      platform="Windows PC"
      detail="Windows 10 or 11 · 64-bit"
      recommended={device === 'windows'}
      icon={<Laptop className="w-6 h-6" />}
      steps={STEPS.exe}
      testId="download-exe"
    />
  );

  const dmgCard = (
    <DownloadCard
      key="dmg"
      href={DMG_URL}
      onClick={flash(setDownloadingDmg)}
      started={downloadingDmg}
      title="Download for Mac"
      platform="Mac"
      detail="macOS 12 or newer · any Mac"
      recommended={device === 'mac'}
      icon={<Apple className="w-6 h-6" />}
      steps={STEPS.dmg}
      testId="download-dmg"
    />
  );

  // Put the download for the visitor's own device first.
  const cards =
    device === 'android'
      ? [apkCard, exeCard, dmgCard]
      : device === 'mac'
        ? [dmgCard, exeCard, apkCard]
        : [exeCard, dmgCard, apkCard];

  return (
    <div className="relative min-h-screen min-h-[100dvh] w-full bg-black text-zinc-100 overflow-x-hidden font-sans">
      {/* soft glow behind the icon, in the cat's pink */}
      <div
        aria-hidden
        className="pointer-events-none absolute left-1/2 top-0 -translate-x-1/2 w-[900px] h-[600px] opacity-40 blur-[120px]"
        style={{ background: 'radial-gradient(closest-side, rgba(244,143,177,0.22), rgba(99,102,241,0.10) 60%, transparent)' }}
      />

      <main className="relative mx-auto w-full max-w-5xl px-5 sm:px-8">
        {/* Hero */}
        <section className="pt-10 sm:pt-16 pb-10 flex flex-col items-center text-center">
          <img
            src={iconUrl}
            alt="Lazy Terminal Icon"
            className="w-40 h-auto sm:w-52 select-none mix-blend-screen"
            onError={(e) => {
              (e.target as HTMLImageElement).src = './icon.jpeg';
            }}
          />
          <h1 className="mt-6 text-4xl sm:text-6xl font-bold tracking-tight text-white">Lazy Terminal</h1>
          <p className="mt-4 max-w-xl text-base sm:text-lg text-zinc-300 leading-relaxed">
            Code on your computer from the couch. Your phone runs the terminal, files, Git and AI tools on your Windows
            PC or Mac over Wi-Fi.
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2 text-xs">
            <Pill icon={<ShieldCheck className="w-3.5 h-3.5" />}>Free, no account</Pill>
            <Pill icon={<Wifi className="w-3.5 h-3.5" />}>Stays on your Wi-Fi</Pill>
            <Pill>{version ? `Latest: ${version}` : 'Latest release'}</Pill>
          </div>
        </section>

        {/* Downloads */}
        <section aria-label="Downloads" className="grid gap-5 md:grid-cols-3">
          {cards}
        </section>

        {/* How it works */}
        <section className="mt-16">
          <h2 className="text-center text-sm font-semibold uppercase tracking-[0.2em] text-zinc-500">How it works</h2>
          <ol className="mt-6 grid gap-4 sm:grid-cols-3">
            {[
              ['Install on your PC', 'The PC app runs quietly and shows a 6-digit pairing code.'],
              ['Install on your phone', 'Use the same Wi-Fi network as your PC.'],
              ['Pair and go', 'Type the code once. Your phone now controls the PC.'],
            ].map(([title, body], i) => (
              <li key={title} className="rounded-2xl border border-white/10 bg-white/[0.03] p-5">
                <span className="inline-flex w-7 h-7 items-center justify-center rounded-full bg-pink-300/15 text-pink-200 text-xs font-mono font-semibold">
                  {i + 1}
                </span>
                <p className="mt-3 text-sm font-semibold text-white">{title}</p>
                <p className="mt-1 text-sm text-zinc-400 leading-relaxed">{body}</p>
              </li>
            ))}
          </ol>
        </section>

        {/* Features */}
        <section className="mt-16">
          <h2 className="text-center text-sm font-semibold uppercase tracking-[0.2em] text-zinc-500">What you can do</h2>
          <div className="mt-6 grid gap-4 sm:grid-cols-2">
            {FEATURES.map((f) => (
              <div key={f.title} className="flex gap-4 rounded-2xl border border-white/10 bg-white/[0.03] p-5">
                <div className="shrink-0 w-10 h-10 rounded-xl bg-white text-black flex items-center justify-center">
                  {f.icon}
                </div>
                <div>
                  <p className="text-sm font-semibold text-white">{f.title}</p>
                  <p className="mt-1 text-sm text-zinc-400 leading-relaxed">{f.body}</p>
                </div>
              </div>
            ))}
          </div>
        </section>

        <footer className="mt-16 mb-10 flex flex-col sm:flex-row items-center justify-between gap-3 border-t border-white/10 pt-6 text-xs text-zinc-500">
          <span>Nothing leaves your network. No cloud relay, no sign-up, no fees.</span>
          <span className="font-mono">{`> lazy terminal`}</span>
        </footer>
      </main>
    </div>
  );
}

function Pill({ icon, children }: { icon?: React.ReactNode; children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.04] px-3 py-1 text-zinc-300">
      {icon}
      {children}
    </span>
  );
}

interface DownloadCardProps {
  href: string;
  onClick: () => void;
  started: boolean;
  title: string;
  platform: string;
  detail: string;
  recommended: boolean;
  icon: React.ReactNode;
  steps: string[];
  testId: string;
}

function DownloadCard({ href, onClick, started, title, platform, detail, recommended, icon, steps, testId }: DownloadCardProps) {
  return (
    <div
      data-testid={testId}
      className={`relative flex flex-col rounded-3xl border p-6 text-left transition-colors ${
        recommended ? 'border-pink-300/40 bg-white/[0.06]' : 'border-white/10 bg-white/[0.03]'
      }`}
    >
      {recommended && (
        <span className="absolute -top-3 right-6 rounded-full bg-pink-200 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-black">
          For this device
        </span>
      )}
      <div className="flex items-center gap-3">
        <div className="w-12 h-12 rounded-2xl bg-white/10 text-white flex items-center justify-center">{icon}</div>
        <div>
          <p className="text-lg font-semibold text-white">{platform}</p>
          <p className="text-xs text-zinc-400">{detail}</p>
        </div>
      </div>

      <a
        href={href}
        onClick={onClick}
        className="group mt-5 flex items-center justify-center gap-2 rounded-2xl bg-white px-5 py-3.5 text-sm font-semibold text-black hover:bg-zinc-200 active:scale-[0.99] transition"
      >
        {started ? (
          <>
            <CheckCircle2 className="w-4 h-4 text-emerald-600" /> Download started
          </>
        ) : (
          <>
            <ArrowDownToLine className="w-4 h-4 group-hover:translate-y-0.5 transition-transform" /> {title}
          </>
        )}
      </a>

      <ol className="mt-5 space-y-2.5">
        {steps.map((step, i) => (
          <li key={i} className="flex gap-3 text-sm text-zinc-400 leading-relaxed">
            <span className="shrink-0 mt-0.5 w-5 h-5 rounded-full border border-white/15 text-[10px] text-zinc-300 flex items-center justify-center font-mono">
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
