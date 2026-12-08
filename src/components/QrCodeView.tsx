import React, { useMemo } from 'react';
import QRCode from 'qrcode';

interface QrCodeViewProps {
  value: string;
  size?: number;
  fgColor?: string;
  bgColor?: string;
  className?: string;
  /** Draws the app icon in the middle (uses high error correction so the code still scans). */
  includeIcon?: boolean;
  /** Quiet-zone width in modules. Scanners need at least 2-4. */
  margin?: number;
  ariaLabel?: string;
}

/**
 * Renders a standards-compliant QR code (via the `qrcode` library) as one SVG path.
 */
export function QrCodeView({
  value,
  size = 180,
  fgColor = '#ffffff',
  bgColor = '#0a0d14',
  className = '',
  includeIcon = true,
  margin = 2,
  ariaLabel,
}: QrCodeViewProps) {
  const { pathData, count } = useMemo(() => {
    try {
      const qr = QRCode.create(value || ' ', { errorCorrectionLevel: includeIcon ? 'H' : 'M' });
      const n = qr.modules.size;
      const total = n + margin * 2;
      let d = '';
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
          if (qr.modules.get(x, y)) d += `M${x + margin} ${y + margin}h1v1h-1z`;
        }
      }
      return { pathData: d, count: total };
    } catch {
      return { pathData: '', count: 1 };
    }
  }, [value, includeIcon, margin]);

  return (
    <div
      className={`relative inline-flex items-center justify-center p-2 rounded-xl border border-[#232838] shadow-2xl ${className}`}
      style={{ width: size + 16, height: size + 16, backgroundColor: bgColor }}
    >
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${count} ${count}`}
        shapeRendering="crispEdges"
        role="img"
        aria-label={ariaLabel || 'QR code'}
        data-qr-value={value}
      >
        <rect width={count} height={count} fill={bgColor} />
        <path d={pathData} fill={fgColor} />
      </svg>

      {includeIcon && (
        <div
          className="absolute inset-0 m-auto rounded-lg overflow-hidden border border-[#30384a] bg-black shadow-lg flex items-center justify-center"
          style={{ width: size * 0.2, height: size * 0.2 }}
        >
          <img src="/icon.jpeg" alt="" className="w-full h-full object-cover" />
        </div>
      )}
    </div>
  );
}
