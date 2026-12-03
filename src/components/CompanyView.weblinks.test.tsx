import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { CompanyView, sectionWebLink } from './CompanyView';
import { useStore } from '../store';
import type { CompanySnapshot } from '../types';

// CC2-2 (0.2.21): every company section links to where the web does what the app cannot (the gap list G4-G13:
// channels, phone, services, Books writes, settings), opened in the system browser (target=_blank ->
// externalLink). https only, or http on this machine; no link for any other server.

vi.mock('../utils/commands', () => ({ sendCommand: () => {} }));

const CID = '11111111-1111-1111-1111-111111111111';
const snap = (server_url = 'https://rysh.ai') =>
  ({
    company: { id: CID, server_url },
    orders: [],
    enquiries: [],
    services: [],
    channels: [],
    activity: [],
    link: { connected: true, live: true, auth_failed: false, last_fetch: '' },
  }) as unknown as CompanySnapshot;

afterEach(() => {
  act(() => useStore.setState({ companySnapshot: null } as never));
});

describe('sectionWebLink', () => {
  it('each section goes to its web tab', () => {
    const base = `https://rysh.ai/ai-native-company/${CID}`;
    expect(sectionWebLink(snap(), 'orders')).toBe(`${base}/site`);
    expect(sectionWebLink(snap(), 'enquiries')).toBe(`${base}/site`);
    expect(sectionWebLink(snap(), 'email')).toBe(`${base}/overview`);
    expect(sectionWebLink(snap(), 'phone')).toBe(`${base}/phone`);
    expect(sectionWebLink(snap(), 'services')).toBe(`${base}/overview`);
    expect(sectionWebLink(snap(), 'books')).toBe(`${base}/books`);
    expect(sectionWebLink(snap(), 'activity')).toBe(`${base}/overview`);
  });
  it('no link for a server that is not https (or local http)', () => {
    expect(sectionWebLink(snap('http://rysh.example'), 'orders')).toBe('');
    expect(sectionWebLink(snap('file:///etc'), 'orders')).toBe('');
    expect(sectionWebLink(snap('http://127.0.0.1:8080'), 'phone')).toBe(`http://127.0.0.1:8080/ai-native-company/${CID}/phone`);
  });
});

describe('CompanyView: Open on the web', () => {
  it('the link follows the section and opens in the browser', () => {
    act(() => useStore.getState().setCompanySnapshot(snap()));
    render(<CompanyView paneId="p1" />);
    const a = () => screen.getByRole('link', { name: /open on the web/i });
    expect(a().getAttribute('href')).toBe(`https://rysh.ai/ai-native-company/${CID}/site`);
    expect(a().getAttribute('target')).toBe('_blank');
    expect(a().getAttribute('rel')).toContain('noreferrer');
    fireEvent.click(screen.getByText('Phone'));
    expect(a().getAttribute('href')).toBe(`https://rysh.ai/ai-native-company/${CID}/phone`);
  });
  it('no link when the server is not safe to open', () => {
    act(() => useStore.getState().setCompanySnapshot(snap('http://rysh.example')));
    render(<CompanyView paneId="p1" />);
    expect(screen.queryByRole('link', { name: /open on the web/i })).toBeNull();
  });
});
