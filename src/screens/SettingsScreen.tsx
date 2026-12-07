import React from 'react';
import { useRelay } from '../context/RelayContext';
import { Settings, Laptop, Shield, Type } from 'lucide-react';

export function SettingsScreen() {
  const { 
    device,
    sessions,
    fontSize,
    setFontSize,
    disconnectMobile,
  } = useRelay();

  const detectedShellTitle =
    sessions.find((s) => s.type === 'powershell')?.title || 'Windows PowerShell';

  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-4 bg-[#121419] text-zinc-100 font-sans">
      {/* Header */}
      <div>
        <div className="flex items-center gap-2">
          <Settings className="w-4 h-4 text-zinc-400" />
          <h2 className="text-sm font-semibold text-zinc-100 tracking-tight">Settings</h2>
        </div>
        <p className="text-xs text-zinc-400 mt-0.5">
          Paired PC, connection, and terminal preferences.
        </p>
      </div>

      {/* 2. Windows PC Connection & Key Management */}
      <div className="p-3.5 bg-[#16181e] border border-[#252831] rounded-lg space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Laptop className="w-4 h-4 text-zinc-400" />
            <h3 className="text-xs font-semibold text-zinc-100">Paired Windows PC</h3>
          </div>
          <span className={`text-[10px] font-mono px-2 py-0.5 rounded ${
            device.isOnline ? 'bg-emerald-950/40 text-emerald-300 border border-emerald-800/40' : 'bg-amber-950/40 text-amber-300 border border-amber-800/40'
          }`}>
            {device.isOnline ? 'Online' : 'Offline'}
          </span>
        </div>

        <div className="p-2.5 bg-[#121419] rounded border border-[#242732] space-y-1.5 font-mono text-xs">
          <div className="flex justify-between text-zinc-400">
            <span>Host Device:</span>
            <span className="text-zinc-200">{device.deviceName}</span>
          </div>
          <div className="flex justify-between text-zinc-400">
            <span>Operating System:</span>
            <span className="text-zinc-300">{device.os}</span>
          </div>
          <div className="flex justify-between text-zinc-400">
            <span>IP Address & Port:</span>
            <span className="text-zinc-200">{device.ip}:{device.port}</span>
          </div>
          <div className="flex justify-between text-zinc-400">
            <span>Terminal Shell:</span>
            <span className="text-zinc-300">{detectedShellTitle}</span>
          </div>
        </div>

        <button
          onClick={disconnectMobile}
          className="w-full py-2 text-xs text-rose-300 bg-rose-950/20 hover:bg-rose-950/40 border border-rose-900/40 rounded-md cursor-pointer transition-colors"
        >
          Disconnect from this PC
        </button>
      </div>

      {/* 3. Terminal & Editor Preferences */}
      <div className="p-3.5 bg-[#16181e] border border-[#252831] rounded-lg space-y-3">
        <div className="flex items-center gap-2">
          <Type className="w-4 h-4 text-zinc-400" />
          <h3 className="text-xs font-semibold text-zinc-100">Editor & Terminal Typography</h3>
        </div>

        <div className="flex items-center justify-between text-xs">
          <span className="text-zinc-400">Terminal Font Size</span>
          <div className="flex items-center gap-1 font-mono">
            {[11, 13, 15].map((size) => (
              <button
                key={size}
                onClick={() => setFontSize(size)}
                className={`px-2.5 py-1 rounded text-xs cursor-pointer transition-colors ${
                  fontSize === size
                    ? 'bg-blue-600 text-white font-medium'
                    : 'bg-[#1b1e26] text-zinc-400 hover:text-zinc-200 border border-[#272a34]'
                }`}
              >
                {size}px
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 4. Security Policy */}
      <div className="p-3 bg-[#13151a] border border-[#20232c] rounded-lg flex items-center gap-3 text-xs text-zinc-400 font-mono">
        <Shield className="w-4 h-4 text-emerald-400 shrink-0" />
        <span>Local Wi-Fi only · No cloud relay · Commands need a pairing-code session</span>
      </div>
    </div>
  );
}

export default SettingsScreen;
