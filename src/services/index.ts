import { env } from '@/config/env';
import type { Backend } from './backend';
import { DemoBackend } from './demo/demoBackend';
import { DesktopBackend, isDesktop } from './desktopBackend';
import { SupabaseBackend } from './supabaseBackend';

export const backend: Backend = isDesktop() ? new DesktopBackend() : env.localDemo ? new DemoBackend() : new SupabaseBackend();
/** Set only inside the Electron app — gives access to the turnstile/Telegram controls. */
export const desktop = backend instanceof DesktopBackend ? backend : null;
/** Set only on the website — reads the cash-desk PC's mirror (api/kassa.ts). */
export const web = backend instanceof SupabaseBackend ? backend : null;
export { BackendError } from './backend';
export type { Backend, LiveTopic } from './backend';

export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');
