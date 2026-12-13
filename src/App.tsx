import React, { useState, useEffect } from 'react';
import { RelayProvider, useRelay } from './context/RelayContext';
import { DevicePresenceBar } from './components/DevicePresenceBar';
import { NavigationDrawer } from './components/NavigationDrawer';
import { BottomNavigation } from './components/BottomNavigation';
import { MobileConnectionFlow } from './components/MobileConnectionFlow';
import { TerminalScreen } from './screens/TerminalScreen';
import { ExplorerScreen } from './screens/ExplorerScreen';
import { SourceControlScreen } from './screens/SourceControlScreen';
import { PreviewScreen } from './screens/PreviewScreen';
import { MoreScreen } from './screens/MoreScreen';
import { LaptopApp } from './screens/LaptopApp';
import { SimpleDownloadPortal } from './screens/SimpleDownloadPortal';
import { ReconciliationModal } from './components/ReconciliationModal';
import { ProjectSwitchDrawer } from './components/ProjectSwitchDrawer';
import { isDesktopShell } from './utils/platform';
import { queuePairLink } from './utils/pairingLink';
import { AddToHomeScreenHint } from './components/AddToHomeScreenHint';

function AppContent() {
  const { 
    activeFrontend, 
    setActiveFrontend, 
    connectionStep, 
    setIsDrawerOpen, 
    isWorkspacePickerOpen,
    setIsWorkspacePickerOpen,
    mobileNav,
    setReconciliationPromptOpen,
    disconnectMobile,
  } = useRelay();

  // The Android app calls this when a scanned QR code opens it while it is already running.
  // A new scan always pairs again (it may be another PC), even if a phone session is open.
  const connectedRef = React.useRef(connectionStep === 'connected');
  connectedRef.current = connectionStep === 'connected';
  useEffect(() => {
    const w = window as unknown as { __ltHandlePairUri?: (uri: string) => void };
    w.__ltHandlePairUri = (uri: string) => {
      queuePairLink(uri);
      if (connectedRef.current) disconnectMobile();
    };
    return () => {
      delete w.__ltHandlePairUri;
    };
  }, [disconnectMobile]);

  // Check URL query parameters for view overrides (e.g. ?view=mobile or ?view=laptop for E2E tests)
  useEffect(() => {
    // The installed Windows app is the PC host only: always show the laptop view.
    if (isDesktopShell()) {
      setActiveFrontend('laptop');
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const view = params.get('view');
    if (view === 'mobile' || view === 'laptop' || view === 'portal') {
      setActiveFrontend(view as any);
    }
  }, [setActiveFrontend]);

  // Render Mobile Screen based on Flowchart Navigation
  const renderMobileContent = () => {
    if (connectionStep !== 'connected') {
      return <MobileConnectionFlow />;
    }

    switch (mobileNav) {
      case 'explorer':
        return <ExplorerScreen />;
      case 'terminal':
        return <TerminalScreen />;
      case 'git':
        return <SourceControlScreen />;
      case 'run':
        // Run & Debug and Preview are one screen now: project tasks are its first tab.
        return <PreviewScreen key="run" initialCategory="tasks" />;
      case 'preview':
        return <PreviewScreen key="preview" />;
      case 'screen':
        // Screenshots of the PC (from the Screen tab's button or /screenshot in an AI chat).
        return <PreviewScreen key="screen" initialCategory="screen" />;
      case 'settings':
        // Settings now live on the More screen.
        return <MoreScreen onSwitchToTerminal={() => {}} />;
      case 'more':
        return <MoreScreen onSwitchToTerminal={() => {}} />;
      default:
        return <TerminalScreen />;
    }
  };

  // Inside the Windows desktop app, never render the phone UI or the download portal,
  // even if something tries to switch views.
  useEffect(() => {
    if (isDesktopShell() && activeFrontend !== 'laptop') {
      setActiveFrontend('laptop');
    }
  }, [activeFrontend, setActiveFrontend]);

  // Check if developer view parameter is set
  const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
  const isDevMode = params?.has('view') || params?.has('dev');

  // Default view is the pure 2-option download portal
  if (!isDevMode && activeFrontend === 'portal') {
    return <SimpleDownloadPortal />;
  }

  return (
    <div className="h-screen h-[100dvh] bg-[#07080a] text-zinc-100 flex flex-col font-sans select-none overflow-hidden">
      {/* Main Viewport */}
      {activeFrontend === 'portal' ? (
        <SimpleDownloadPortal />
      ) : (
        <div className={`flex-1 flex items-center justify-center overflow-hidden bg-[#07080a] min-h-0 ${activeFrontend === 'laptop' ? 'p-0' : 'p-0 md:p-3'}`}>
          {activeFrontend === 'laptop' ? (
            // The PC host fills its own window: no inner frame or fake window chrome.
            <div className="w-full h-full overflow-hidden flex flex-col bg-[#14161c]">
              <LaptopApp />
            </div>
          ) : (
            <div className="w-full max-w-[430px] md:h-[860px] md:max-h-[96vh] h-[100dvh] bg-[#121419] md:rounded-2xl md:border border-[#272a33] shadow-xl flex flex-col overflow-hidden relative">
              <AddToHomeScreenHint />

              {connectionStep === 'connected' && (
                <DevicePresenceBar
                  onOpenProjectDrawer={() => setIsWorkspacePickerOpen(true)}
                  onOpenReconciliation={() => setReconciliationPromptOpen(true)}
                  onOpenDrawer={() => setIsDrawerOpen(true)}
                />
              )}

              <NavigationDrawer />

              <main className="flex-1 flex flex-col min-h-0 overflow-hidden relative bg-[#121419]">
                {renderMobileContent()}
              </main>

              {connectionStep === 'connected' && <BottomNavigation />}

              <ReconciliationModal />
              <ProjectSwitchDrawer
                isOpen={isWorkspacePickerOpen}
                onClose={() => setIsWorkspacePickerOpen(false)}
                onManageWorkspaces={() => setIsWorkspacePickerOpen(false)}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function App() {
  return (
    <RelayProvider>
      <AppContent />
    </RelayProvider>
  );
}

export default App;
