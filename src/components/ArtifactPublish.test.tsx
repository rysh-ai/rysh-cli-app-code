// CW-N1 (root out/cw-n1-design.md A.4 + B.3; security-lead ledger 1174): Publish link sends only fixed choices and a
// checked label; the link shows in this window only and is cleared on close; the comment queue shows a count and
// sends fixed ## lines. Synthetic token only.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const send = vi.hoisted(() => vi.fn());
vi.mock('../utils/commands', () => ({ sendCommand: (...a: unknown[]) => send(...a) }));

import { ArtifactPublish, labelOK } from './ArtifactPublish';
import { handleDiffMessage } from '../utils/diffApi';
import { handleArtifactCommentsMessage, resetArtifactComments } from '../utils/artifactComments';

const TOKEN = 'fake-artifact-token-for-tests-only';
const publishCalls = () => send.mock.calls.filter((c) => c[0] === 'artifact_publish').map((c) => c[1]);
const lines = () => send.mock.calls.filter((c) => c[0] === 'submit_input').map((c) => c[1].text);
const reply = (data: Record<string, unknown>) => {
  const calls = publishCalls();
  const id = calls[calls.length - 1].request_id;
  act(() => {
    handleDiffMessage({ type: 'artifact_publish', data: { request_id: id, ...data } });
  });
};

describe('ArtifactPublish', () => {
  beforeEach(() => {
    send.mockReset();
    resetArtifactComments();
  });

  it('publishes with fixed choices and shows the link once, cleared on close', async () => {
    render(<ArtifactPublish paneId="pane-1" name="report.html" />);
    fireEvent.click(screen.getByRole('button', { name: 'Publish link…' }));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '86400' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Let teammates comment' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: ' Q4 numbers ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    expect(publishCalls()).toHaveLength(1);
    const { request_id, ...params } = publishCalls()[0];
    expect(request_id).toMatch(/^dr-/);
    expect(params).toEqual({ pane_id: 'pane-1', name: 'report.html', ttl_seconds: 86400, comments: true, label: 'Q4 numbers' });
    reply({ url: `https://rysh.example/ga#${TOKEN}`, link_id: 'l-1', expires_at: '2026-11-28T14:00:00Z' });
    await waitFor(() => expect((screen.getByTestId('artifact-link') as HTMLInputElement).value).toBe(`https://rysh.example/ga#${TOKEN}`));
    expect(screen.getByText('Anyone with this link can view this artifact until it expires.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Publish link…' }));
    expect(screen.queryByTestId('artifact-link')).toBeNull();
    expect(document.body.innerHTML.includes(TOKEN)).toBe(false);
    expect(lines()).toEqual([]);
  });

  it('refuses a bad label before any request, and explains a refusal', async () => {
    render(<ArtifactPublish paneId="pane-1" name="report.html" />);
    fireEvent.click(screen.getByRole('button', { name: 'Publish link…' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'a‮b' } });
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    expect(publishCalls()).toHaveLength(0);
    expect(screen.getByRole('alert').textContent).toMatch(/label/);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    reply({ error: 'forbidden', message: 'publish: only a workspace owner or admin can publish a link' });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Only a workspace owner or admin can publish a link.'));
    expect(screen.queryByTestId('artifact-link')).toBeNull();
  });

  it('unpublishes with the fixed ## line', async () => {
    render(<ArtifactPublish paneId="pane-1" name="report.html" />);
    fireEvent.click(screen.getByRole('button', { name: 'Publish link…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    reply({ url: `https://rysh.example/ga#${TOKEN}`, link_id: 'l-1', expires_at: '2026-11-28T14:00:00Z' });
    await waitFor(() => screen.getByRole('button', { name: 'Unpublish' }));
    fireEvent.click(screen.getByRole('button', { name: 'Unpublish' }));
    expect(send.mock.calls.filter((c) => c[0] === 'submit_input').map((c) => c[1])).toEqual([
      { text: '##artifact unpublish report.html', mode: 'rysh', pane_id: 'pane-1' },
    ]);
  });

  it('shows waiting comments as a count and sends or drops them with fixed lines', () => {
    render(<ArtifactPublish paneId="pane-1" name="report.html" />);
    expect(screen.queryByTestId('artifact-comment-count')).toBeNull();
    act(() => {
      expect(handleArtifactCommentsMessage({ type: 'artifact_comments', data: { pane_id: 'pane-1', name: 'report.html', queued: 2 } })).toBe(true);
      handleArtifactCommentsMessage({ type: 'artifact_comments', data: { pane_id: 'pane-1', name: 'other.html', queued: 9 } });
    });
    expect(screen.getByTestId('artifact-comment-count').textContent).toBe('2 comments waiting');
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send to the agent' }));
    expect(lines()).toEqual(['##artifact comments report.html', '##artifact comments send report.html']);
    expect(screen.queryByTestId('artifact-comment-count')).toBeNull();
  });

  it('labelOK follows the one-line, 80-character, no-control rule', () => {
    expect(labelOK('')).toBe(true);
    expect(labelOK('Q4 numbers')).toBe(true);
    expect(labelOK('x'.repeat(80))).toBe(true);
    expect(labelOK('x'.repeat(81))).toBe(false);
    for (const bad of ['a\nb', 'a\tb', 'a\u0000b', 'a\u001bb', 'a\u0085b', 'a‮b', 'a⁦b']) expect(labelOK(bad)).toBe(false);
  });
});
