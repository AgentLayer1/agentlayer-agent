import type { NoteAdapter } from '@/notes/adapter';
import { noticeAdapter } from '@/notes/notice';
import type { AlertAdapter } from '@/responsibilities/alerts';
import { reportAdapter } from '@/reports/notes';
import type { SessionLauncher } from '@/sessions/launch';
import { appWorkstation } from '@/workstations/adapters/app/workstation';
import { macosWorkstation } from '@/workstations/adapters/macos/workstation';
import type { Workstation } from '@/workstations/contract';

/** Every workstation the plugin works with. A new one is an adapter folder and a line here. */
export const WORKSTATIONS: readonly Workstation[] = [appWorkstation, macosWorkstation];

/** The workstation this process runs under, read from its environment; undefined under none. */
export const workstationHere = (env: Readonly<Record<string, string | undefined>>): Workstation | undefined =>
  WORKSTATIONS.find((station) => station.isHere(env));

/** Every way to open a session; with none that can be reached from here, a Start prints what to run by hand. */
export const LAUNCHERS: readonly SessionLauncher[] = WORKSTATIONS.flatMap(({ isHere, start }) => (start ? [{ isHere, start }] : []));

/** Every way to show the operator a notification, first choice first: the Mac app's own, then the Mac's plain one. */
export const ALERT_ADAPTERS: readonly AlertAdapter[] = WORKSTATIONS.flatMap((station) => station.alert ?? []);

/** Every place a note can reach the operator. */
export const NOTE_ADAPTERS: readonly NoteAdapter[] = [reportAdapter, noticeAdapter(ALERT_ADAPTERS)];
