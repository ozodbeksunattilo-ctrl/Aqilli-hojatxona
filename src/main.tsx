import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, HashRouter } from 'react-router-dom';
import { installDomGuard } from './lib/domGuard';
import { App } from './App';
import { AuthProvider } from './auth/AuthProvider';
import { ThemeProvider } from './hooks/useTheme';
import { ToastProvider } from './components/ui/Toast';
import { ErrorBoundary } from './components/layout/ErrorBoundary';
import { I18nProvider } from './i18n/I18nProvider';
import { startUsbBridge } from './lib/usbBridge';
import { UsbBridgeBanner } from './components/usb/UsbBridgeBanner';
import '@fontsource-variable/inter';
import '@fontsource/jetbrains-mono/500.css';
import './index.css';

installDomGuard();
// Web version on the cash-desk PC: counts passages from the USB adapter (no-op elsewhere).
startUsbBridge();

// The desktop app loads index.html from disk (file://), where only hash URLs work.
const Router = window.desktop ? HashRouter : BrowserRouter;

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <ThemeProvider>
        <I18nProvider>
          <ToastProvider>
            <Router future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
              <AuthProvider>
                <App />
              </AuthProvider>
            </Router>
            {!window.desktop && <UsbBridgeBanner />}
          </ToastProvider>
        </I18nProvider>
      </ThemeProvider>
    </ErrorBoundary>
  </React.StrictMode>,
);
