import { apiFetch } from './auth';

// Client for the web UI's devices (design 119 S1, /api/devices). The server
// is the gate: the admin scope, or the desktop app's own door as the host.
// This client only sends {device_id, code, scopes}.

export interface DeviceRow {
  id: string;
  name: string;
  route?: string;
  scopes?: string[];
  created?: string;
  last_seen?: string;
  approved_at?: string;
  revoked_at?: string;
  code_expires?: string;
}

export const DEVICE_SCOPES = ['view', 'control', 'files', 'browser', 'ports', 'admin'] as const;

export type DeviceState = 'pending' | 'expired' | 'approved' | 'revoked';

const zeroTime = (t?: string) => !t || t.startsWith('0001-');

export function deviceState(d: DeviceRow, now = Date.now()): DeviceState {
  if (!zeroTime(d.revoked_at)) return 'revoked';
  if (!zeroTime(d.approved_at)) return 'approved';
  if (zeroTime(d.code_expires) || Date.parse(d.code_expires!) < now) return 'expired';
  return 'pending';
}

async function readJSON(resp: Response): Promise<any> {
  try {
    return await resp.json();
  } catch {
    return {};
  }
}

async function post(path: string, body: unknown): Promise<any> {
  const resp = await apiFetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const out = await readJSON(resp);
  if (!resp.ok) throw new Error(out?.error || `request failed (${resp.status})`);
  return out;
}

export async function listDevices(): Promise<{ devices: DeviceRow[]; auditFailures: number }> {
  const resp = await apiFetch('api/devices');
  const out = await readJSON(resp);
  if (!resp.ok) throw new Error(out?.error || `request failed (${resp.status})`);
  return { devices: Array.isArray(out?.devices) ? out.devices : [], auditFailures: Number(out?.audit_failures || 0) };
}

export function approveDevice(id: string, code: string, scopes: string[]): Promise<any> {
  return post('api/devices/approve', { device_id: id, code, scopes });
}

export function revokeDevice(id: string): Promise<any> {
  return post('api/devices/revoke', { device_id: id });
}

export function revokeAllDevices(): Promise<any> {
  return post('api/devices/revoke_all', {});
}
