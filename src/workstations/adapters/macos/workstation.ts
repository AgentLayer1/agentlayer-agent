import type { Workstation } from '@/workstations/contract';
import { macAlert } from './notify';

/** The Mac itself: it can't open a session or show the sidebar, but its notifications reach the operator anywhere. */
export const macosWorkstation: Workstation = { isHere: () => false, alert: macAlert };
